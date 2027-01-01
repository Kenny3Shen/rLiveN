package com.shenss.rliven;

import android.content.ComponentCallbacks2;
import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.text.TextPaint;
import android.util.Log;
import android.util.LruCache;
import android.view.Choreographer;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowInsets;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class DanmakuOverlay extends View implements Choreographer.FrameCallback {
    private static final int HEADER = 6;
    private static final int STRIDE = 7;
    private static final long CLOSED = -3;
    private static final long FAILED = -2;
    private static final String PLACEHOLDER = "[表情]";
    private static final String MAX_COUNT = " ×9999+";
    private static final int RASTER_PIXELS_PER_FRAME = 192 * 1024;
    private static final int MAX_PENDING_LINES = 12;

    private native long frame(long handle, int[] buffer, boolean reset, int width, int height,
                              float density, int left, int top, int right, int bottom);
    private static native void status(long handle, int code);
    private static native byte[] images(byte[] request);

    private final long handle;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Choreographer choreographer = Choreographer.getInstance();
    private final TextPaint text = new TextPaint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
    private final Paint picture = new Paint(Paint.FILTER_BITMAP_FLAG);
    private final Paint lettering = new Paint(Paint.FILTER_BITMAP_FLAG);
    private final LruCache<Line, Bitmap> letteringCache = new LruCache<Line, Bitmap>(24 * 1024 * 1024) {
        @Override protected int sizeOf(Line key, Bitmap bitmap) {
            return bitmap.getAllocationByteCount();
        }
    };
    private ExecutorService rasterizer;
    private int pendingLines;
    private long bitmapHits;
    private long directLines;
    private int rasterPixels;
    private int rasterLines;
    private int padding;
    private final RectF target = new RectF();
    private final Rect insets = new Rect();
    private final int[] location = new int[2];
    private final int[] words;
    private final float[] metrics;
    private final Line[] layouts;
    private final LruCache<String, Bitmap> bitmaps = new LruCache<String, Bitmap>(4 * 1024 * 1024) {
        @Override protected int sizeOf(String key, Bitmap bitmap) {
            return bitmap.getAllocationByteCount();
        }
    };
    private final LinkedHashSet<String> needed = new LinkedHashSet<>();
    private final LruCache<String, Integer> attempts = new LruCache<>(256);
    private ExecutorService decoder;
    private boolean decoding;
    private boolean watchingMemory;
    private boolean destroyed;
    private boolean reset = true;
    private boolean scheduled;
    private boolean ready;
    private long due;
    private int failures;
    private float density;
    private float stroke;
    private int shadow;
    private int outline;

    public DanmakuOverlay(Context context, long handle, int slots) {
        super(context);
        this.handle = handle;
        layouts = new Line[slots];
        metrics = new float[slots * 2];
        words = new int[HEADER + slots * STRIDE];
        text.setTypeface(Typeface.DEFAULT_BOLD);
        text.setStrokeJoin(Paint.Join.ROUND);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        setFocusable(false);
        setClickable(false);
        setLongClickable(false);
    }

    @Override public boolean dispatchTouchEvent(MotionEvent event) { return false; }

    private boolean active() {
        return !destroyed && isAttachedToWindow() && isShown() && getWindowVisibility() == VISIBLE
                && getWidth() > 0 && getHeight() > 0;
    }

    public void wake() {
        if (!active() || (scheduled && due == 0)) return;
        cancel();
        schedule(0, 0);
    }

    private void schedule(long deadline, long waitMillis) {
        due = deadline;
        scheduled = true;
        choreographer.postFrameCallbackDelayed(this, waitMillis);
    }

    private void cancel() {
        if (scheduled) choreographer.removeFrameCallback(this);
        scheduled = false;
    }

    @Override public void doFrame(long time) {
        scheduled = false;
        if (!active()) return;
        if (due - time > 500_000) {
            schedule(due, 0);
            return;
        }
        try {
            if (!isHardwareAccelerated()) {
                fail();
                return;
            }
            float scale = getResources().getDisplayMetrics().density;
            if (scale != density && !reset) trim();
            density = scale;
            int previousCount = words[0];
            long interval = frame(handle, words, reset, getWidth(), getHeight(), density,
                    insets.left, insets.top, insets.right, insets.bottom);
            if (interval == CLOSED) {
                destroy();
                return;
            }
            if (interval == FAILED) {
                retry();
                return;
            }
            boolean redraw = reset || !ready || previousCount != 0 || words[0] != 0;
            reset = false;
            if (redraw) invalidate();
            if (interval >= 0) {
                long start = due == 0 || time - due > interval ? time : due;
                long next = start + interval;
                schedule(next, Math.max(0, (next - time) / 1_000_000 - 16));
            }
        } catch (LinkageError error) {
            fail();
        } catch (RuntimeException | OutOfMemoryError error) {
            retry();
        }
    }

    private void retry() {
        if (++failures >= 3) {
            fail();
            return;
        }
        try {
            status(handle, 0);
        } catch (LinkageError error) {
            destroy();
            return;
        }
        trim();
        wake();
    }

    private void fail() {
        destroy();
        try {
            status(handle, -1);
        } catch (LinkageError ignored) {
        }
    }

    private static final class Part {
        final String value;
        final boolean image;
        final float offset;

        Part(ByteBuffer bytes, float offset) {
            int length = bytes.getInt();
            image = length < 0;
            value = new String(bytes.array(), bytes.position(), Math.abs(length), StandardCharsets.UTF_8);
            bytes.position(bytes.position() + Math.abs(length));
            this.offset = offset;
        }
    }

    private static final class Line {
        final Part[] parts;
        final float width;
        final float height;
        final float baseline;
        final float size;
        final float countOffset;
        final float leading;
        boolean hasImages;
        boolean hasText;
        boolean pending;
        int rasterColor;
        int count;
        String suffix;

        Line(ByteBuffer bytes, TextPaint paint, float density) {
            int countSlots = bytes.getInt();
            size = paint.getTextSize();
            float advance = 0;
            float measuredHeight = paint.descent() - paint.ascent();
            parts = new Part[bytes.getInt()];
            for (int index = 0; index < parts.length; ++index) {
                Part part = new Part(bytes, advance);
                parts[index] = part;
                if (part.image) {
                    hasImages = true;
                    advance += size * 1.35f + 2 * density;
                    measuredHeight = Math.max(measuredHeight, size * 1.35f);
                } else {
                    hasText = true;
                    advance += paint.measureText(part.value);
                }
            }
            countOffset = advance;
            float slotWidth = countSlots == 0 ? 0 : paint.measureText(MAX_COUNT);
            leading = countSlots == 2 ? slotWidth : 0;
            width = advance + leading + slotWidth;
            height = measuredHeight;
            baseline = (height - paint.ascent() - paint.descent()) / 2;
        }

        String suffix(int value) {
            if (count != value) {
                count = value;
                suffix = count >= 10000 ? MAX_COUNT : " ×" + count;
            }
            return suffix;
        }
    }

    private float[] measureBatch(byte[] packet, float fontSize, boolean fresh) {
        if (fresh) {
            clearLettering();
            Arrays.fill(layouts, null);
        }
        ByteBuffer bytes = ByteBuffer.wrap(packet).order(ByteOrder.LITTLE_ENDIAN);
        text.setTextSize(fontSize * density);
        text.setStyle(Paint.Style.FILL);
        int index = 0;
        while (bytes.hasRemaining()) {
            int slot = bytes.getInt();
            Line line = new Line(bytes, text, density);
            if (layouts[slot] != null) letteringCache.remove(layouts[slot]);
            layouts[slot] = line;
            metrics[index++] = line.width / density;
            metrics[index++] = line.height / density;
        }
        return metrics;
    }

    @Override protected void onDraw(Canvas canvas) {
        if (destroyed || reset) return;
        if (!canvas.isHardwareAccelerated()) {
            fail();
            return;
        }
        try {
            float nextStroke = Float.intBitsToFloat(words[1]) * density;
            if (stroke != nextStroke || shadow != words[2] || outline != words[3]) {
                clearLettering();
            }
            stroke = nextStroke;
            shadow = words[2];
            outline = words[3];
            padding = (int) Math.ceil(stroke + 4 * density);
            rasterPixels = RASTER_PIXELS_PER_FRAME;
            rasterLines = 6;
            boolean report = words[5] != 0;
            float textArea = 0;
            canvas.clipRect(insets.left, insets.top, getWidth() - insets.right, getHeight() - insets.bottom);
            needed.clear();
            for (int index = 0; index < words[0]; ++index) {
                int base = HEADER + index * STRIDE;
                int slot = words[base];
                Line line = layouts[slot];
                float left = Float.intBitsToFloat(words[base + 1]) * density;
                float top = Float.intBitsToFloat(words[base + 2]) * density;
                int alpha = words[base + 4];
                int color = words[base + 3] | (alpha << 24);
                Bitmap raster = line.rasterColor == color ? letteringCache.get(line) : null;
                if (raster == null && line.hasText) enqueueLettering(slot, line, color);
                if (left >= getWidth() - insets.right + padding || left + line.width + padding <= insets.left) continue;
                left += line.leading;
                if (line.hasText) {
                    if (raster == null) directLines++;
                    else bitmapHits++;
                    if (report && !line.hasImages) {
                        float width = Math.min(left + line.countOffset, getWidth() - insets.right) - Math.max(left, insets.left);
                        float height = Math.min(top + line.height, getHeight() - insets.bottom) - Math.max(top, insets.top);
                        textArea += Math.max(0, width) * Math.max(0, height);
                    }
                }
                if (raster == null || line.hasImages || words[base + 6] != 0 || words[base + 5] > 1) {
                    text.setTextSize(line.size);
                }
                if (words[base + 6] != 0) {
                    text.clearShadowLayer();
                    text.setStyle(Paint.Style.STROKE);
                    text.setStrokeWidth(density);
                    text.setColor(color);
                    float edge = left - line.leading;
                    canvas.drawRect(edge, top, edge + line.width, top + line.height, text);
                }
                if (raster != null) {
                    canvas.drawBitmap(raster, left - padding, top - padding, lettering);
                }
                if (raster == null || line.hasImages) {
                    for (Part part : line.parts) {
                        if (part.image) {
                            drawImage(canvas, part.value, left + part.offset + density,
                                    top + line.height / 2, line.size * 1.35f, color);
                        } else if (raster == null) {
                            drawText(canvas, part.value, left + part.offset, top + line.baseline, color);
                        }
                    }
                }
                if (words[base + 5] > 1) {
                    drawText(canvas, line.suffix(words[base + 5]), left + line.countOffset,
                            top + line.baseline, color);
                }
            }
            if (!needed.isEmpty() && !decoding) loadImages();
            if (!ready && words[4] != 0) {
                status(handle, 1);
                ready = true;
            }
            if (report) {
                words[5] = 0;
                Log.i("DanmakuOverlay", "draw handle=" + handle + " visible=" + words[0]
                        + " bitmapHits=" + bitmapHits + " directLines=" + directLines + " pendingLines=" + pendingLines
                        + " textBytes=" + letteringCache.size() + " imageBytes=" + bitmaps.size()
                        + " textPx2=" + Math.round(textArea));
            }
            failures = 0;
        } catch (LinkageError error) {
            fail();
        } catch (RuntimeException | OutOfMemoryError error) {
            retry();
        }
    }

    private void clearLettering() {
        if (rasterizer != null) rasterizer.shutdownNow();
        rasterizer = null;
        pendingLines = 0;
        for (Line line : layouts) {
            if (line != null) line.pending = false;
        }
        letteringCache.evictAll();
    }

    private void enqueueLettering(int slot, Line line, int color) {
        if (line.pending || rasterLines == 0 || pendingLines >= MAX_PENDING_LINES) return;
        int margin = padding;
        int width = (int) Math.ceil(line.countOffset) + 2 * margin;
        int height = (int) Math.ceil(line.height) + 2 * margin;
        if (width <= 0 || width > 4096 || height <= 0 || (long) width * height > rasterPixels) return;
        if (rasterizer == null) rasterizer = Executors.newSingleThreadExecutor();
        ExecutorService owner = rasterizer;
        float scale = density;
        float border = stroke;
        int borderColor = outline;
        int shadowColor = shadow;
        rasterPixels -= width * height;
        rasterLines--;
        pendingLines++;
        line.pending = true;
        owner.execute(() -> {
            Bitmap result = null;
            try {
                Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
                bitmap.setDensity(Bitmap.DENSITY_NONE);
                Canvas layer = new Canvas(bitmap);
                TextPaint paint = new TextPaint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
                paint.setTypeface(Typeface.DEFAULT_BOLD);
                paint.setStrokeJoin(Paint.Join.ROUND);
                paint.setTextSize(line.size);
                for (Part part : line.parts) {
                    if (!part.image) drawText(layer, part.value, margin + part.offset, margin + line.baseline,
                            color, paint, scale, border, borderColor, shadowColor);
                }
                bitmap.prepareToDraw();
                result = bitmap;
            } catch (RuntimeException | OutOfMemoryError ignored) {
            }
            Bitmap finished = result;
            if (!owner.isShutdown()) main.post(() -> {
                if (owner != rasterizer) return;
                pendingLines--;
                line.pending = false;
                if (finished != null && layouts[slot] == line) {
                    line.rasterColor = color;
                    letteringCache.put(line, finished);
                }
            });
        });
    }

    private void drawText(Canvas canvas, String value, float left, float baseline, int color) {
        drawText(canvas, value, left, baseline, color, text, density, stroke, outline, shadow);
    }

    private static void drawText(Canvas canvas, String value, float left, float baseline, int color,
                                 TextPaint text, float density, float stroke, int outline, int shadow) {
        if (stroke > 0) {
            text.clearShadowLayer();
            text.setStyle(Paint.Style.STROKE);
            text.setStrokeWidth(stroke * 2);
            text.setColor(outline);
            text.setAlpha(Color.alpha(outline) * Color.alpha(color) / 255);
            canvas.drawText(value, left, baseline, text);
        }
        text.setStyle(Paint.Style.FILL);
        text.setColor(color);
        text.setShadowLayer(density * 2, 0, density, shadow);
        canvas.drawText(value, left, baseline, text);
    }

    private void drawImage(Canvas canvas, String source, float left, float center, float size, int color) {
        Bitmap bitmap = bitmaps.get(source);
        if (bitmap == null) {
            Integer count = attempts.get(source);
            if (needed.size() < 8 && (count == null || count < 12)) needed.add(source);
            float previous = text.getTextSize();
            text.setTextSize(size * .3f);
            drawText(canvas, PLACEHOLDER, left, center - (text.ascent() + text.descent()) / 2, color);
            text.setTextSize(previous);
        } else {
            picture.setAlpha(Color.alpha(color));
            target.set(left, center - size / 2, left + size, center + size / 2);
            canvas.drawBitmap(bitmap, null, target, picture);
        }
    }

    private static Bitmap decode(ByteBuffer bytes) {
        int length = bytes.getInt();
        if (length == 0) return null;
        int offset = bytes.position();
        bytes.position(offset + length);
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes.array(), offset, length, options);
        int side = Math.max(options.outWidth, options.outHeight);
        if (side <= 0 || side > 8192) return null;
        options.inJustDecodeBounds = false;
        options.inSampleSize = 1;
        while (side / options.inSampleSize > 192) options.inSampleSize *= 2;
        return BitmapFactory.decodeByteArray(bytes.array(), offset, length, options);
    }

    private void loadImages() {
        if (decoder == null) decoder = Executors.newSingleThreadExecutor();
        ExecutorService owner = decoder;
        String[] sources = needed.toArray(new String[0]);
        decoding = true;
        owner.execute(() -> {
            Bitmap[] results = new Bitmap[sources.length];
            try {
                byte[] packet = images(String.join("\n", sources).getBytes(StandardCharsets.UTF_8));
                if (packet != null) {
                    ByteBuffer bytes = ByteBuffer.wrap(packet).order(ByteOrder.LITTLE_ENDIAN);
                    for (int index = 0; index < results.length; ++index) {
                        if (owner.isShutdown()) return;
                        results[index] = decode(bytes);
                    }
                }
            } catch (RuntimeException | LinkageError | OutOfMemoryError ignored) {
                Arrays.fill(results, null);
            }
            if (!owner.isShutdown()) main.post(() -> {
                if (owner != decoder) return;
                boolean loaded = false;
                int delay = 800;
                for (int index = 0; index < results.length; ++index) {
                    String source = sources[index];
                    if (!needed.contains(source)) continue;
                    if (results[index] != null) {
                        loaded = true;
                        delay = 200;
                        bitmaps.put(source, results[index]);
                        attempts.remove(source);
                    } else {
                        Integer count = attempts.get(source);
                        if (count == null || count < 4) delay = 200;
                        attempts.put(source, count == null ? 1 : count + 1);
                    }
                }
                if (loaded) invalidate();
                main.postDelayed(() -> {
                    if (owner != decoder) return;
                    decoding = false;
                    if (active() && !needed.isEmpty()) invalidate();
                }, delay);
            });
        });
    }

    @Override protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        if (!destroyed) {
            getContext().registerComponentCallbacks(memory);
            watchingMemory = true;
            requestApplyInsets();
            wake();
        }
    }

    @Override protected void onDetachedFromWindow() {
        stopWatchingMemory();
        cancel();
        trim();
        super.onDetachedFromWindow();
    }

    @Override public void onVisibilityAggregated(boolean visible) {
        super.onVisibilityAggregated(visible);
        if (visible) wake();
        else {
            cancel();
            trim();
        }
    }

    @Override protected void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        trim();
        requestApplyInsets();
        wake();
    }

    @Override protected void onLayout(boolean changed, int left, int top, int right, int bottom) {
        super.onLayout(changed, left, top, right, bottom);
        if (changed) {
            updateInsets(getRootWindowInsets());
            wake();
        }
    }

    @Override public WindowInsets onApplyWindowInsets(WindowInsets value) {
        updateInsets(value);
        wake();
        return value;
    }

    @SuppressWarnings("deprecation")
    private void updateInsets(WindowInsets value) {
        if (value == null) return;
        if (Build.VERSION.SDK_INT >= 30) {
            android.graphics.Insets bars = value.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            insets.set(bars.left, bars.top, bars.right, bars.bottom);
        } else {
            insets.set(value.getSystemWindowInsetLeft(), value.getSystemWindowInsetTop(),
                    value.getSystemWindowInsetRight(), value.getSystemWindowInsetBottom());
        }
        getLocationInWindow(location);
        View root = getRootView();
        insets.set(Math.max(0, insets.left - location[0]), Math.max(0, insets.top - location[1]),
                Math.max(0, insets.right - root.getWidth() + location[0] + getWidth()),
                Math.max(0, insets.bottom - root.getHeight() + location[1] + getHeight()));
    }

    private final ComponentCallbacks2 memory = new ComponentCallbacks2() {
        @Override public void onConfigurationChanged(Configuration configuration) { }
        @Override public void onLowMemory() { trim(); wake(); }
        @Override public void onTrimMemory(int level) { trim(); wake(); }
    };

    private void trim() {
        main.removeCallbacksAndMessages(null);
        if (decoder != null) decoder.shutdownNow();
        decoder = null;
        decoding = false;
        needed.clear();
        clearLettering();
        bitmaps.evictAll();
        attempts.evictAll();
        Arrays.fill(layouts, null);
        reset = true;
    }

    public void destroy() {
        if (Looper.myLooper() != main.getLooper()) {
            postDestroy();
            return;
        }
        if (destroyed) return;
        destroyed = true;
        stopWatchingMemory();
        cancel();
        trim();
        invalidate();
    }

    private void postDestroy() {
        new Handler(Looper.getMainLooper()).post(this::destroy);
    }

    private void stopWatchingMemory() {
        if (watchingMemory) getContext().unregisterComponentCallbacks(memory);
        watchingMemory = false;
    }
}
