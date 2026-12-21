package com.shenss.rliven;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ImageFormat;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.SurfaceTexture;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Size;
import android.view.Gravity;
import android.view.Surface;
import android.view.TextureView;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.TextView;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.MultiFormatReader;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.common.HybridBinarizer;

import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.Collections;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 应用内扫码取景页。只把识别结果交回本进程，不保存、记录或上传相机画面。
 */
public final class QrScannerActivity extends Activity {
    public static final String RESULT_EXTRA = "scan_result";
    public static final String ERROR_EXTRA = "scan_error";
    public static final int RESULT_SCAN_ERROR = -2;

    private static final int REQUEST_CAMERA = 4102;
    private static final long DECODE_INTERVAL_MS = 180;

    private boolean decoding;
    private final ExecutorService decoder = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());

    private TextureView preview;
    private Size previewSize;
    private CameraDevice camera;
    private CameraCaptureSession session;
    private ImageReader images;
    private boolean continuousFocus;
    private boolean opening;
    private boolean permissionRequested;
    private boolean paused;
    private int generation;
    private long lastDecodeAt;
    private boolean finishingWithResult;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON | WindowManager.LayoutParams.FLAG_SECURE);
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);

        FrameLayout root = new FrameLayout(this);
        preview = new TextureView(this);
        root.addView(preview, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        ScanOverlay overlay = new ScanOverlay(this);
        overlay.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        root.addView(overlay, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        TextView instruction = new TextView(this);
        instruction.setText("将桌面端配置二维码放入取景框");
        instruction.setTextColor(Color.WHITE);
        instruction.setTextSize(18);
        instruction.setGravity(Gravity.CENTER_HORIZONTAL);
        instruction.setPadding(dp(24), dp(56), dp(24), 0);
        root.addView(instruction, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP));

        Button cancel = new Button(this);
        cancel.setText("取消");
        cancel.setContentDescription("取消扫描二维码");
        cancel.setOnClickListener(view -> finish());
        FrameLayout.LayoutParams cancelParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, dp(48), Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        cancelParams.bottomMargin = dp(40);
        root.addView(cancel, cancelParams);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            instruction.setPadding(dp(24), dp(56) + insets.getSystemWindowInsetTop(), dp(24), 0);
            cancelParams.bottomMargin = dp(40) + insets.getSystemWindowInsetBottom();
            cancel.setLayoutParams(cancelParams);
            return insets;
        });
        setContentView(root);

        preview.setSurfaceTextureListener(new TextureView.SurfaceTextureListener() {
            @Override
            public void onSurfaceTextureAvailable(SurfaceTexture texture, int width, int height) {
                startIfAllowed();
            }

            @Override
            public void onSurfaceTextureSizeChanged(SurfaceTexture texture, int width, int height) {
                transformPreview(width, height);
            }

            @Override
            public boolean onSurfaceTextureDestroyed(SurfaceTexture texture) {
                closeCamera();
                return true;
            }

            @Override
            public void onSurfaceTextureUpdated(SurfaceTexture texture) {}
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        paused = false;
        if (preview.isAvailable()) startIfAllowed();
    }

    @Override
    protected void onPause() {
        paused = true;
        generation++;
        closeCamera();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        generation++;
        decoder.shutdownNow();
        super.onDestroy();
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request != REQUEST_CAMERA) return;
        permissionRequested = false;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
            startCamera();
        } else {
            fail("需要相机权限才能扫描二维码。");
        }
    }

    private void startIfAllowed() {
        if (camera != null || opening || finishingWithResult || paused) return;
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            if (permissionRequested) return;
            permissionRequested = true;
            requestPermissions(new String[] { Manifest.permission.CAMERA }, REQUEST_CAMERA);
        } else {
            startCamera();
        }
    }

    private void startCamera() {
        if (camera != null || opening || finishingWithResult || paused) return;
        CameraManager manager = (CameraManager) getSystemService(CAMERA_SERVICE);
        try {
            String chosen = null;
            for (String id : manager.getCameraIdList()) {
                CameraCharacteristics traits = manager.getCameraCharacteristics(id);
                StreamConfigurationMap map = traits.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
                if (map == null || map.getOutputSizes(SurfaceTexture.class) == null
                        || map.getOutputSizes(ImageFormat.YUV_420_888) == null) continue;
                Integer facing = traits.get(CameraCharacteristics.LENS_FACING);
                if (facing != null && facing == CameraCharacteristics.LENS_FACING_BACK) {
                    chosen = id;
                    previewSize = bestSize(map);
                    continuousFocus = supportsContinuousFocus(traits);
                    break;
                }
                if (chosen == null && facing != null && facing == CameraCharacteristics.LENS_FACING_FRONT) {
                    chosen = id;
                    previewSize = bestSize(map);
                    continuousFocus = supportsContinuousFocus(traits);
                }
            }
            if (chosen == null || previewSize == null) {
                fail("没有可用的摄像头。");
                return;
            }
            opening = true;
            manager.openCamera(chosen, new CameraDevice.StateCallback() {
                @Override
                public void onOpened(CameraDevice device) {
                    opening = false;
                    if (finishingWithResult || paused || isFinishing()) {
                        device.close();
                        return;
                    }
                    camera = device;
                    openPreview();
                }

                @Override
                public void onDisconnected(CameraDevice device) {
                    opening = false;
                    device.close();
                    if (camera == device) camera = null;
                    if (!paused) fail("摄像头连接已中断，请重试。");
                }

                @Override
                public void onError(CameraDevice device, int error) {
                    opening = false;
                    device.close();
                    if (camera == device) camera = null;
                    if (!paused && !finishingWithResult) fail("摄像头无法启动，请稍后重试。");
                }
            }, main);
        } catch (CameraAccessException | SecurityException error) {
            opening = false;
            fail("无法访问摄像头，请检查权限后重试。");
        }
    }

    private void openPreview() {
        try {
            SurfaceTexture texture = preview.getSurfaceTexture();
            if (texture == null || camera == null) return;
            texture.setDefaultBufferSize(previewSize.getWidth(), previewSize.getHeight());
            Surface previewSurface = new Surface(texture);
            images = ImageReader.newInstance(previewSize.getWidth(), previewSize.getHeight(),
                    ImageFormat.YUV_420_888, 2);
            images.setOnImageAvailableListener(this::onImageAvailable, main);
            List<Surface> outputs = new ArrayList<>();
            outputs.add(previewSurface);
            outputs.add(images.getSurface());
            camera.createCaptureSession(outputs, new CameraCaptureSession.StateCallback() {
                @Override
                public void onConfigured(CameraCaptureSession configured) {
                    if (camera == null || finishingWithResult || paused) {
                        configured.close();
                        return;
                    }
                    session = configured;
                    try {
                        CaptureRequest.Builder request = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                        request.addTarget(previewSurface);
                        request.addTarget(images.getSurface());
                        if (continuousFocus) {
                            request.set(CaptureRequest.CONTROL_AF_MODE,
                                    CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
                        }
                        configured.setRepeatingRequest(request.build(), null, main);
                        transformPreview(preview.getWidth(), preview.getHeight());
                    } catch (CameraAccessException | IllegalStateException error) {
                        fail("摄像头预览启动失败，请重试。");
                    }
                }

                @Override
                public void onConfigureFailed(CameraCaptureSession configured) {
                    if (!finishingWithResult) fail("摄像头预览启动失败，请重试。");
                }
            }, main);
        } catch (CameraAccessException | IllegalStateException error) {
            fail("无法启动摄像头，请检查权限后重试。");
        }
    }

    private void onImageAvailable(ImageReader reader) {
        if (reader != images || paused || finishingWithResult) return;
        try (Image image = reader.acquireLatestImage()) {
            long now = SystemClock.elapsedRealtime();
            if (image == null || decoding || now - lastDecodeAt < DECODE_INTERVAL_MS) return;
            lastDecodeAt = now;
            int width = image.getWidth();
            int height = image.getHeight();
            int frameGeneration = generation;
            Image.Plane plane = image.getPlanes()[0];
            ByteBuffer buffer = plane.getBuffer();
            int offset = buffer.position();
            byte[] luminance = new byte[width * height];
            for (int row = 0; row < height; row++) {
                buffer.position(offset + row * plane.getRowStride());
                buffer.get(luminance, row * width, width);
            }
            decoding = true;
            decoder.execute(() -> {
                try {
                    decode(luminance, width, height, frameGeneration);
                } finally {
                    main.post(() -> decoding = false);
                }
            });
        }
    }

    private void decode(byte[] luminance, int width, int height, int frameGeneration) {
        try {
            int side = (int) (Math.min(width, height) * 0.88);
            int left = (width - side) / 2;
            int top = (height - side) / 2;
            PlanarYUVLuminanceSource source = new PlanarYUVLuminanceSource(
                    luminance, width, height, left, top, side, side, false);
            Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
            hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
            hints.put(DecodeHintType.POSSIBLE_FORMATS, Collections.singletonList(BarcodeFormat.QR_CODE));
            MultiFormatReader reader = new MultiFormatReader();
            reader.setHints(hints);
            String text = reader.decodeWithState(new BinaryBitmap(new HybridBinarizer(source))).getText();
            if (text == null || text.isEmpty()) return;
            runOnUiThread(() -> succeed(text, frameGeneration));
        } catch (Exception ignored) {
            return;
        }
    }

    private void succeed(String text, int frameGeneration) {
        if (paused || frameGeneration != generation || finishingWithResult || isFinishing()) return;
        finishingWithResult = true;
        closeCamera();
        Intent result = new Intent();
        result.putExtra(RESULT_EXTRA, text);
        setResult(RESULT_OK, result);
        finish();
    }

    private void fail(String message) {
        runOnUiThread(() -> {
            if (finishingWithResult || isFinishing()) return;
            finishingWithResult = true;
            closeCamera();
            Intent result = new Intent();
            result.putExtra(ERROR_EXTRA, message);
            setResult(RESULT_SCAN_ERROR, result);
            finish();
        });
    }

    private void closeCamera() {
        if (session != null) {
            session.close();
            session = null;
        }
        if (images != null) {
            images.close();
            images = null;
        }
        if (camera != null) {
            camera.close();
            camera = null;
        }
    }

    private void transformPreview(int viewWidth, int viewHeight) {
        if (previewSize == null || viewWidth == 0 || viewHeight == 0) return;
        int rotation = getWindowManager().getDefaultDisplay().getRotation();
        RectF viewRect = new RectF(0, 0, viewWidth, viewHeight);
        float centerX = viewWidth / 2f;
        float centerY = viewHeight / 2f;
        Matrix matrix = new Matrix();
        if (rotation == Surface.ROTATION_90 || rotation == Surface.ROTATION_270) {
            RectF bufferRect = new RectF(0, 0, previewSize.getHeight(), previewSize.getWidth());
            bufferRect.offset(centerX - bufferRect.centerX(), centerY - bufferRect.centerY());
            matrix.setRectToRect(viewRect, bufferRect, Matrix.ScaleToFit.FILL);
            float scale = Math.max((float) viewHeight / previewSize.getHeight(),
                    (float) viewWidth / previewSize.getWidth());
            matrix.postScale(scale, scale, centerX, centerY);
            matrix.postRotate(90 * (rotation - 2), centerX, centerY);
        } else if (rotation == Surface.ROTATION_180) {
            matrix.postRotate(180, centerX, centerY);
        }
        preview.setTransform(matrix);
    }

    private static boolean supportsContinuousFocus(CameraCharacteristics traits) {
        int[] modes = traits.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES);
        if (modes == null) return false;
        for (int mode : modes) {
            if (mode == CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE) return true;
        }
        return false;
    }

    private static Size bestSize(StreamConfigurationMap map) {
        Size[] cameraSizes = map.getOutputSizes(ImageFormat.YUV_420_888);
        Size[] textureSizes = map.getOutputSizes(SurfaceTexture.class);
        Size best = null;
        int limit = 1280 * 720;
        for (Size candidate : cameraSizes) {
            long area = (long) candidate.getWidth() * candidate.getHeight();
            if (area > limit) continue;
            boolean supported = false;
            for (Size texture : textureSizes) {
                if (texture.getWidth() == candidate.getWidth() && texture.getHeight() == candidate.getHeight()) {
                    supported = true;
                    break;
                }
            }
            if (!supported) continue;
            if (best == null || area > (long) best.getWidth() * best.getHeight()) best = candidate;
        }
        return best;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private static final class ScanOverlay extends View {
        private final Paint scrim = new Paint();
        private final Paint mark = new Paint(Paint.ANTI_ALIAS_FLAG);

        ScanOverlay(Activity activity) {
            super(activity);
            scrim.setColor(Color.BLACK);
            scrim.setAlpha(153);
            mark.setColor(Color.WHITE);
            mark.setStyle(Paint.Style.STROKE);
            mark.setStrokeWidth(3 * activity.getResources().getDisplayMetrics().density);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            int square = (int) (Math.min(getWidth(), getHeight()) * 0.68);
            int left = (getWidth() - square) / 2;
            int top = (getHeight() - square) / 2;
            int right = left + square;
            int bottom = top + square;
            canvas.drawRect(0, 0, getWidth(), top, scrim);
            canvas.drawRect(0, bottom, getWidth(), getHeight(), scrim);
            canvas.drawRect(0, top, left, bottom, scrim);
            canvas.drawRect(right, top, getWidth(), bottom, scrim);
            int corner = square / 8;
            canvas.drawLine(left, top, left + corner, top, mark);
            canvas.drawLine(left, top, left, top + corner, mark);
            canvas.drawLine(right, top, right - corner, top, mark);
            canvas.drawLine(right, top, right, top + corner, mark);
            canvas.drawLine(left, bottom, left + corner, bottom, mark);
            canvas.drawLine(left, bottom, left, bottom - corner, mark);
            canvas.drawLine(right, bottom, right - corner, bottom, mark);
            canvas.drawLine(right, bottom, right, bottom - corner, mark);
        }
    }
}
