package com.shenss.rliven;

import android.content.Context;
import android.graphics.Matrix;
import android.os.Handler;
import android.os.Looper;
import android.view.TextureView;
import android.view.View;
import android.widget.FrameLayout;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.VideoSize;
import androidx.media3.exoplayer.ExoPlayer;

import org.json.JSONObject;

public final class Media3Video extends FrameLayout {
    private static final int AUDIO_DEFAULT = 0;
    private static final int AUDIO_PLAYBACK = 1;
    private static final float DEFAULT_PROGRESS_INTERVAL = 250;

    private final long handle;
    private final TextureView texture;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable progress = this::progress;
    private ExoPlayer player;
    private String source;
    private boolean paused;
    private boolean muted;
    private boolean repeat;
    private boolean loaded;
    private boolean ended;
    private boolean buffering;
    private boolean sizeReportedZero;
    private long duration;
    private long pendingSeek = C.TIME_UNSET;
    private float volume = 1;
    private float rate = 1;
    private float progressInterval = DEFAULT_PROGRESS_INTERVAL;
    private int audioSession = AUDIO_DEFAULT;
    private int resizeMode = 1;
    private int videoWidth;
    private int videoHeight;
    private float pixelRatio = 1;

    private final Player.Listener listener = new Player.Listener() {
        @Override
        public void onPlaybackStateChanged(int state) {
            if (state == Player.STATE_READY) {
                if (!loaded) {
                    loaded = true;
                    duration = usableDuration();
                    ExoPlayer current = player;
                    if (current != null && pendingSeek != C.TIME_UNSET) {
                        current.seekTo(pendingSeek);
                        pendingSeek = C.TIME_UNSET;
                    }
                    emitLoad();
                    emitProgress();
                }
                emitBuffer(false);
                scheduleProgress();
            } else if (state == Player.STATE_BUFFERING) {
                emitBuffer(true);
            } else if (state == Player.STATE_ENDED) {
                ended = true;
                main.removeCallbacks(progress);
                emitBuffer(false);
                emitProgress();
                send("end", "{}");
            }
        }

        @Override
        public void onIsPlayingChanged(boolean isPlaying) {
            if (isPlaying) {
                scheduleProgress();
            } else {
                main.removeCallbacks(progress);
            }
        }

        @Override
        public void onVideoSizeChanged(VideoSize size) {
            boolean updated = size.width != videoWidth || size.height != videoHeight;
            videoWidth = size.width;
            videoHeight = size.height;
            pixelRatio = size.pixelWidthHeightRatio > 0 ? size.pixelWidthHeightRatio : 1;
            fit();
            if (loaded && updated && sizeReportedZero && videoWidth > 0 && videoHeight > 0) {
                sizeReportedZero = false;
                emitLoad();
            }
        }

        @Override
        public void onPlayerError(PlaybackException error) {
            main.removeCallbacks(progress);
            send("error", "{\"message\":" + JSONObject.quote(error.getErrorCodeName()) + "}");
        }
    };

    public Media3Video(Context context, long handle) {
        super(context);
        this.handle = handle;
        texture = new TextureView(context);
        texture.setOpaque(false);
        addView(texture, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
        player = new ExoPlayer.Builder(context).setHandleAudioBecomingNoisy(true).build();
        player.addListener(listener);
        player.setVideoTextureView(texture);
        applyAudioAttributes();
        applyVolume();
    }

    public View view() {
        return this;
    }

    public void setProp(String name, Object value) {
        if (name == null) {
            return;
        }
        switch (name) {
            case "src":
                setSource(string(value));
                break;
            case "paused":
                setPaused(bool(value));
                break;
            case "muted":
                muted = bool(value);
                applyVolume();
                break;
            case "volume":
                volume = number(value, 1);
                applyVolume();
                break;
            case "rate":
                rate = number(value, 1);
                ExoPlayer rated = player;
                if (rated != null) {
                    applyRate(rated);
                }
                break;
            case "repeat":
                repeat = bool(value);
                ExoPlayer repeated = player;
                if (repeated != null) {
                    applyRepeat(repeated);
                }
                break;
            case "progressUpdateInterval":
                progressInterval = Math.max(16, number(value, DEFAULT_PROGRESS_INTERVAL));
                break;
            case "audioSession":
                audioSession = (int) number(value, AUDIO_DEFAULT);
                applyAudioAttributes();
                break;
            case "resizeMode":
                resizeMode = (int) number(value, 1);
                fit();
                break;
            default:
                break;
        }
    }

    public void command(String name, Object args) {
        if (!"seek".equals(name)) {
            return;
        }
        double seconds = number(args, 0);
        if (!(seconds >= 0) || Double.isInfinite(seconds)) {
            return;
        }
        ExoPlayer current = player;
        if (current == null || source == null) {
            return;
        }
        long position = (long) (seconds * 1000);
        if (!loaded) {
            pendingSeek = position;
            return;
        }
        current.seekTo(position);
        ended = false;
        if (!paused) {
            current.play();
        }
        emitProgress();
        if (!paused) {
            scheduleProgress();
        }
    }

    public void destroy() {
        main.removeCallbacks(progress);
        ExoPlayer current = player;
        if (current != null) {
            current.removeListener(listener);
            current.clearVideoTextureView(texture);
            current.release();
            player = null;
        }
    }

    @Override
    protected void onSizeChanged(int width, int height, int oldWidth, int oldHeight) {
        super.onSizeChanged(width, height, oldWidth, oldHeight);
        fit();
    }

    private void setSource(String next) {
        if (next != null && next.isEmpty()) {
            next = null;
        }
        if (next == null ? source == null : next.equals(source)) {
            return;
        }
        source = next;
        loaded = false;
        ended = false;
        buffering = false;
        sizeReportedZero = false;
        duration = 0;
        videoWidth = 0;
        videoHeight = 0;
        pendingSeek = C.TIME_UNSET;
        main.removeCallbacks(progress);
        ExoPlayer current = player;
        if (current == null) {
            return;
        }
        current.stop();
        if (next == null) {
            current.clearMediaItems();
            return;
        }
        current.setMediaItem(MediaItem.fromUri(next));
        current.setPlayWhenReady(!paused);
        applyRate(current);
        applyRepeat(current);
        current.prepare();
    }

    private void setPaused(boolean value) {
        paused = value;
        ExoPlayer current = player;
        if (current == null) {
            return;
        }
        current.setPlayWhenReady(!value);
        if (value) {
            main.removeCallbacks(progress);
            return;
        }
        if (ended && source != null) {
            ended = false;
            current.seekTo(0);
        }
        scheduleProgress();
    }

    private void applyVolume() {
        ExoPlayer current = player;
        if (current == null) {
            return;
        }
        current.setVolume(muted ? 0 : Math.max(0, Math.min(1, volume)));
    }

    private void applyRate(ExoPlayer current) {
        float value = rate > 0 ? rate : 1;
        if (current.getPlaybackParameters().speed != value) {
            current.setPlaybackSpeed(value);
        }
    }

    private void applyRepeat(ExoPlayer current) {
        current.setRepeatMode(repeat ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF);
    }

    private void applyAudioAttributes() {
        ExoPlayer current = player;
        if (current == null) {
            return;
        }
        if (audioSession == AUDIO_DEFAULT) {
            current.setAudioAttributes(AudioAttributes.DEFAULT, false);
            return;
        }
        AudioAttributes attributes = new AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH)
                .build();
        current.setAudioAttributes(attributes, audioSession == AUDIO_PLAYBACK);
    }

    private void scheduleProgress() {
        main.removeCallbacks(progress);
        main.post(progress);
    }

    private void progress() {
        main.removeCallbacks(progress);
        ExoPlayer current = player;
        if (current == null || !loaded || paused || ended) {
            return;
        }
        if (current.isPlaying()) {
            emitProgress();
        }
        main.postDelayed(progress, (long) Math.max(16, progressInterval));
    }

    private long usableDuration() {
        ExoPlayer current = player;
        long value = current == null ? 0 : current.getDuration();
        return value == C.TIME_UNSET || value < 0 ? 0 : value;
    }

    private void emitLoad() {
        sizeReportedZero = videoWidth == 0 || videoHeight == 0;
        send("load", "{\"duration\":" + number(duration / 1000.0)
                + ",\"size\":{\"width\":" + videoWidth
                + ",\"height\":" + videoHeight + "}}");
    }

    private void emitProgress() {
        ExoPlayer current = player;
        if (current == null) {
            return;
        }
        send("progress", "{\"currentTime\":" + number(current.getCurrentPosition() / 1000.0)
                + ",\"duration\":" + number(usableDuration() / 1000.0) + "}");
    }

    private void emitBuffer(boolean value) {
        if (value == buffering) {
            return;
        }
        buffering = value;
        send("buffer", "{\"isBuffering\":" + (value ? "true" : "false") + "}");
    }

    private void fit() {
        int width = texture.getWidth();
        int height = texture.getHeight();
        if (width == 0 || height == 0 || videoWidth == 0 || videoHeight == 0) {
            return;
        }
        Matrix matrix = new Matrix();
        if (resizeMode != 2) {
            float scaleX = (float) videoWidth / width;
            float scaleY = (float) videoHeight / height;
            float scale = resizeMode == 0
                    ? Math.max((float) width / videoWidth, (float) height / videoHeight)
                    : Math.min((float) width / videoWidth, (float) height / videoHeight);
            matrix.setScale(scaleX * scale, scaleY * scale, width / 2f, height / 2f);
        }
        texture.setTransform(matrix);
        texture.invalidate();
    }

    private void send(String event, String data) {
        emit(handle, event, data);
    }

    private static String string(Object value) {
        return value == null ? null : value.toString();
    }

    private static boolean bool(Object value) {
        if (value instanceof Boolean) {
            return (Boolean) value;
        }
        return value != null && "true".equalsIgnoreCase(value.toString());
    }

    private static float number(Object value, float fallback) {
        if (value instanceof Number) {
            return ((Number) value).floatValue();
        }
        if (value != null) {
            try {
                return Float.parseFloat(value.toString());
            } catch (NumberFormatException ignored) {
                return fallback;
            }
        }
        return fallback;
    }

    private static String number(double value) {
        if (Double.isNaN(value) || Double.isInfinite(value) || value < 0) {
            return "0";
        }
        return Double.toString(value);
    }

    private static native void emit(long handle, String event, String data);
}
