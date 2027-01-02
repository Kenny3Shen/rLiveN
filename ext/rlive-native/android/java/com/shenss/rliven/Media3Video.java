package com.shenss.rliven;

import android.content.Context;
import android.graphics.Matrix;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.TextureView;
import android.widget.FrameLayout;

import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.Timeline;
import androidx.media3.common.VideoSize;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.ResolvingDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.hls.HlsMediaSource;
import androidx.media3.exoplayer.hls.playlist.DefaultHlsPlaylistTracker;
import androidx.media3.exoplayer.hls.playlist.HlsMediaPlaylist;
import androidx.media3.exoplayer.hls.playlist.HlsMultivariantPlaylist;
import androidx.media3.exoplayer.hls.playlist.HlsPlaylist;
import androidx.media3.exoplayer.hls.playlist.HlsPlaylistParser;
import androidx.media3.exoplayer.hls.playlist.HlsPlaylistParserFactory;
import androidx.media3.exoplayer.source.MergingMediaSource;
import androidx.media3.exoplayer.source.ProgressiveMediaSource;
import androidx.media3.exoplayer.upstream.ParsingLoadable;

import org.json.JSONObject;

import java.io.IOException;
import java.net.Proxy;
import java.net.ProxySelector;
import java.net.URI;
import java.util.HashMap;
import java.util.Map;

public final class Media3Video extends FrameLayout {
    private static final int MIB = 1024 * 1024;
    private static final int DEFAULT_PROGRESS_INTERVAL = 250;
    private static final double RELAY_STUCK_TARGET_DURATIONS = 14;
    private static final long LIVE_BUFFER_TIMEOUT_MS = 30000;
    private static final long LIVE_RECOVERY_STABLE_MS = 5000;

    private final long handle;
    private final TextureView texture;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable prepare = this::prepare;
    private final Runnable progress = this::progress;
    private final Runnable liveTimeout = this::liveTimeout;
    private final Timeline.Window window = new Timeline.Window();
    private ExoPlayer player;
    private volatile boolean stopped;
    private String mode = "vod";
    private String source;
    private boolean paused;
    private boolean muted;
    private boolean loaded;
    private boolean directHls;
    private boolean directDash;
    private boolean buffering;
    private boolean sizeReportedZero;
    private long duration;
    private long pendingSeek = C.TIME_UNSET;
    private boolean recoveringLive;
    private long recoveryStartMs = C.TIME_UNSET;
    private float volume = 1;
    private float rate = 1;
    private long progressInterval = DEFAULT_PROGRESS_INTERVAL;
    private int videoWidth;
    private int videoHeight;
    private float pixelRatio = 1;

    private final Player.Listener listener = new Player.Listener() {
        @Override
        public void onEvents(Player current, Player.Events events) {
            if (current != player) return;
            if (events.containsAny(Player.EVENT_PLAYBACK_STATE_CHANGED, Player.EVENT_PLAY_WHEN_READY_CHANGED,
                    Player.EVENT_PLAYBACK_SUPPRESSION_REASON_CHANGED)) {
                main.removeCallbacks(liveTimeout);
                if (waitingForLive(current)) main.postDelayed(liveTimeout, LIVE_BUFFER_TIMEOUT_MS);
            }
            if (events.containsAny(Player.EVENT_TIMELINE_CHANGED, Player.EVENT_IS_PLAYING_CHANGED)
                    && current.isPlaying() && isSlidingLive(current) && current.getCurrentPosition() < 0) {
                catchUpLive(current);
            }
        }

        @Override
        public void onPlaybackStateChanged(int state) {
            if (state == Player.STATE_READY) {
                if (!loaded) {
                    ExoPlayer current = player;
                    if (directDash && current != null && (!canSeek(current)
                            || !current.getCurrentTracks().isTypeSelected(C.TRACK_TYPE_VIDEO)
                            || !current.getCurrentTracks().isTypeSelected(C.TRACK_TYPE_AUDIO))) {
                        current.stop();
                        emitBuffer(false);
                        send("error", "{\"code\":\"DIRECT_UNAVAILABLE\",\"message\":\"音视频分轨直连不可用。\"}");
                        return;
                    }
                    loaded = true;
                    duration = usableDuration();
                    if (current != null && pendingSeek != C.TIME_UNSET) {
                        if (canSeek(current)) {
                            current.seekTo(pendingSeek);
                        }
                        pendingSeek = C.TIME_UNSET;
                    }
                    emitLoad();
                    emitProgress();
                }
                emitBuffer(false);
            } else if (state == Player.STATE_BUFFERING) {
                emitBuffer(true);
            } else if (state == Player.STATE_ENDED) {
                emitBuffer(false);
                emitProgress();
                send("end", "{}");
            }
        }

        @Override
        public void onIsPlayingChanged(boolean isPlaying) {
            if (isPlaying) {
                main.post(progress);
            } else {
                main.removeCallbacks(progress);
            }
        }

        @Override
        public void onRenderedFirstFrame() {
            send("firstFrame", "{}");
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
            ExoPlayer current = player;
            if (error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW
                    && current != null && (loaded || directHls) && catchUpLive(current)) {
                if (loaded) {
                    loaded = false;
                    send("loadStart", "{}");
                }
                current.prepare();
                return;
            }
            emitBuffer(false);
            String code = JSONObject.quote(error.getErrorCodeName());
            send("error", "{\"code\":" + code + ",\"message\":" + code + "}");
        }
    };

    public Media3Video(Context context, long handle) {
        super(context);
        this.handle = handle;
        texture = new TextureView(context);
        texture.setOpaque(false);
        texture.addOnLayoutChangeListener((view, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> fit());
        addView(texture, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
    }

    private DefaultLoadControl loadControl() {
        DefaultLoadControl.Builder builder = new DefaultLoadControl.Builder();
        switch (mode) {
            case "live":
                return builder.setBufferDurationsMs(4000, 12000, 750, 1500).build();
            case "iptv":
                return builder.setBufferDurationsMs(6000, 16000, 750, 2000).build();
            case "short":
                return builder.setBufferDurationsMs(3000, 10000, 500, 1000)
                        .setTargetBufferBytes(12 * MIB).build();
            case "preview":
                return builder.setBufferDurationsMs(1500, 4000, 500, 1000)
                        .setTargetBufferBytes(4 * MIB).build();
            case "multi":
                return builder.setBufferDurationsMs(3000, 8000, 750, 1500)
                        .setTargetBufferBytes(8 * MIB).build();
            default:
                return builder.build();
        }
    }

    private static final class BilibiliLivePlaylists implements HlsPlaylistParserFactory {
        private final int liveSegments;

        BilibiliLivePlaylists(int liveSegments) {
            this.liveSegments = liveSegments;
        }

        @Override
        public ParsingLoadable.Parser<HlsPlaylist> createPlaylistParser() {
            return liveStart(new HlsPlaylistParser());
        }

        @Override
        public ParsingLoadable.Parser<HlsPlaylist> createPlaylistParser(
                HlsMultivariantPlaylist master, HlsMediaPlaylist previous) {
            return liveStart(new HlsPlaylistParser(master, previous));
        }

        private ParsingLoadable.Parser<HlsPlaylist> liveStart(HlsPlaylistParser parser) {
            return (uri, input) -> {
                HlsPlaylist playlist = parser.parse(uri, input);
                if (!(playlist instanceof HlsMediaPlaylist)) return playlist;
                HlsMediaPlaylist media = (HlsMediaPlaylist) playlist;
                if (media.hasEndTag || media.playlistType != HlsMediaPlaylist.PLAYLIST_TYPE_UNKNOWN
                        || (media.startOffsetUs != 0 && media.startOffsetUs != C.TIME_UNSET)
                        || media.segments.size() <= liveSegments) return media;
                int index = media.segments.size() - liveSegments;
                long startUs = media.segments.get(index).relativeStartTimeUs;
                return new HlsMediaPlaylist(media.playlistType, media.baseUri, media.tags, startUs,
                        false, media.startTimeUs, media.hasDiscontinuitySequence, media.discontinuitySequence,
                        media.mediaSequence, media.version, media.targetDurationUs, media.partTargetDurationUs,
                        media.hasIndependentSegments, media.hasEndTag, media.hasProgramDateTime,
                        media.protectionSchemes, media.segments, media.trailingParts, media.serverControl,
                        media.renditionReports, media.interstitials, media.lastSeenInitSegment);
            };
        }
    }

    private static final class DirectSource {
        final String url;
        final String audioUrl;
        final boolean hls;
        final int liveSegments;
        final DataSource.Factory http;

        DirectSource(String url, String audioUrl, boolean hls, int liveSegments,
                     String userAgent, String referrer, String origin) {
            this.url = url;
            this.audioUrl = audioUrl;
            this.hls = hls;
            this.liveSegments = liveSegments;
            Map<String, String> headers = new HashMap<>();
            headers.put("Referer", referrer);
            if (origin != null) headers.put("Origin", origin);
            DefaultHttpDataSource.Factory upstream = new DefaultHttpDataSource.Factory()
                    .setUserAgent(userAgent)
                    .setDefaultRequestProperties(headers)
                    .setAllowCrossProtocolRedirects(true);
            http = new ResolvingDataSource.Factory(upstream, request -> {
                String scheme = request.uri.getScheme();
                if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) {
                    throw new IOException("不支持的媒体协议");
                }
                ProxySelector selector = ProxySelector.getDefault();
                if (selector != null) {
                    for (Proxy proxy : selector.select(URI.create(request.uri.toString()))) {
                        if (proxy.type() != Proxy.Type.DIRECT) throw new IOException("当前代理需要中继");
                    }
                }
                return request;
            });
        }
    }

    private static native DirectSource resolveDirect(String token, String mode);

    private void prepare() {
        if (stopped || source == null) return;
        DirectSource direct = null;
        if (source.startsWith("rlive-")) {
            direct = resolveDirect(source, mode);
            if (direct == null) {
                send("error", "{\"code\":\"DIRECT_UNAVAILABLE\",\"message\":\"媒体直连暂不可用。\"}");
                return;
            }
        }
        directHls = direct != null && direct.hls && "live".equals(mode);
        directDash = direct != null && direct.audioUrl != null;
        player = new ExoPlayer.Builder(getContext())
                .setLoadControl(loadControl())
                .setHandleAudioBecomingNoisy(!"preview".equals(mode))
                .build();
        player.addListener(listener);
        player.setVideoTextureView(texture);
        applyVolume();
        applyRate();
        send("loadStart", "{}");
        Uri uri = Uri.parse(direct == null ? source : direct.url);
        if (direct != null) {
            String mime = direct.hls ? MimeTypes.APPLICATION_M3U8
                    : "live".equals(mode) ? MimeTypes.VIDEO_FLV : MimeTypes.VIDEO_MP4;
            MediaItem item = new MediaItem.Builder().setUri(uri).setMimeType(mime).build();
            if (direct.hls) {
                HlsMediaSource.Factory factory = new HlsMediaSource.Factory(direct.http);
                if (direct.liveSegments > 0) {
                    factory.setPlaylistParserFactory(new BilibiliLivePlaylists(direct.liveSegments));
                }
                player.setMediaSource(factory.createMediaSource(item));
            } else {
                ProgressiveMediaSource.Factory factory = new ProgressiveMediaSource.Factory(direct.http);
                ProgressiveMediaSource primary = factory.createMediaSource(item);
                if (directDash) {
                    MediaItem audio = new MediaItem.Builder().setUri(direct.audioUrl)
                            .setMimeType(MimeTypes.AUDIO_MP4).build();
                    player.setMediaSource(new MergingMediaSource(true, primary, factory.createMediaSource(audio)));
                } else {
                    player.setMediaSource(primary);
                }
            }
        } else if ("127.0.0.1".equals(uri.getHost()) && "index.m3u8".equals(uri.getLastPathSegment())) {
            HlsMediaSource.Factory factory = new HlsMediaSource.Factory(new DefaultDataSource.Factory(getContext()))
                    .setPlaylistTrackerFactory((dataSource, policy, parser, cmcd, executor) ->
                            new DefaultHlsPlaylistTracker(dataSource, policy, parser, cmcd, RELAY_STUCK_TARGET_DURATIONS, executor));
            player.setMediaSource(factory.createMediaSource(MediaItem.fromUri(uri)));
        } else {
            player.setMediaItem(MediaItem.fromUri(uri));
        }
        if (stopped) {
            releasePlayer();
            return;
        }
        player.setPlayWhenReady(!paused);
        player.prepare();
    }

    public void setProp(String name, Object value) {
        if (stopped) return;
        switch (name) {
            case "mode":
                String next = value instanceof String ? (String) value : "vod";
                if (!mode.equals(next)) {
                    mode = next;
                    resetPlayer();
                }
                break;
            case "src":
                setSource(value instanceof String ? (String) value : null);
                break;
            case "paused":
                setPaused(Boolean.TRUE.equals(value));
                break;
            case "muted":
                muted = Boolean.TRUE.equals(value);
                applyVolume();
                break;
            case "volume":
                volume = number(value, 1);
                applyVolume();
                break;
            case "rate":
                rate = number(value, 1);
                applyRate();
                break;
            case "progressUpdateInterval":
                progressInterval = (long) Math.max(16, number(value, DEFAULT_PROGRESS_INTERVAL));
                break;
        }
    }

    public void command(String name, Object args) {
        if (stopped || !"seek".equals(name)) {
            return;
        }
        double seconds = number(args, 0);
        if (!(seconds >= 0) || Double.isInfinite(seconds)) {
            return;
        }
        ExoPlayer current = player;
        if (source == null) {
            return;
        }
        long position = (long) (seconds * 1000);
        if (!loaded) {
            pendingSeek = position;
            return;
        }
        if (current == null || !canSeek(current)) {
            return;
        }
        current.seekTo(position);
        if (!paused) {
            current.play();
        }
        emitProgress();
    }

    public void stopPlayback() {
        stopped = true;
        main.postAtFrontOfQueue(this::releasePlayer);
    }

    public void destroy() {
        stopped = true;
        releasePlayer();
    }

    private void releasePlayer() {
        main.removeCallbacksAndMessages(null);
        ExoPlayer current = player;
        if (current != null) {
            player = null;
            current.removeListener(listener);
            current.setVolume(0);
            current.setPlayWhenReady(false);
            current.stop();
            current.release();
        }
    }

    private void setSource(String next) {
        if (next != null && next.isEmpty()) {
            next = null;
        }
        if (next == null ? source == null : next.equals(source)) {
            return;
        }
        source = next;
        resetPlayer();
    }

    private void resetPlayer() {
        releasePlayer();
        loaded = false;
        buffering = false;
        sizeReportedZero = false;
        duration = 0;
        videoWidth = 0;
        videoHeight = 0;
        pendingSeek = C.TIME_UNSET;
        recoveringLive = false;
        if (!stopped && source != null) {
            main.post(prepare);
        }
    }

    private void setPaused(boolean value) {
        paused = value;
        ExoPlayer current = player;
        if (current == null) {
            return;
        }
        current.setPlayWhenReady(!value);
        if (!value && current.getPlaybackState() == Player.STATE_ENDED) {
            current.seekToDefaultPosition();
        }
    }

    private void applyVolume() {
        ExoPlayer current = player;
        if (current == null) {
            return;
        }
        current.setVolume(muted || "preview".equals(mode) ? 0 : Math.max(0, Math.min(1, volume)));
    }

    private void applyRate() {
        float value = rate > 0 ? rate : 1;
        if (player != null && player.getPlaybackParameters().speed != value) {
            player.setPlaybackSpeed(value);
        }
    }

    private static boolean isSlidingLive(Player current) {
        return current.isCurrentMediaItemLive() && current.isCurrentMediaItemDynamic();
    }

    private boolean waitingForLive(Player current) {
        return (recoveringLive || (loaded && isSlidingLive(current)))
                && current.getPlaybackState() == Player.STATE_BUFFERING && current.getPlayWhenReady()
                && current.getPlaybackSuppressionReason() == Player.PLAYBACK_SUPPRESSION_REASON_NONE;
    }

    private void liveTimeout() {
        ExoPlayer current = player;
        if (current == null || !waitingForLive(current)) return;
        current.stop();
        emitBuffer(false);
        send("error", "{\"code\":\"ERROR_CODE_TIMEOUT\",\"message\":\"直播缓冲超时\"}");
    }

    private boolean catchUpLive(Player current) {
        if (recoveringLive || paused || !current.getPlayWhenReady()
                || current.getPlaybackSuppressionReason() != Player.PLAYBACK_SUPPRESSION_REASON_NONE) return false;
        recoveringLive = true;
        recoveryStartMs = C.TIME_UNSET;
        current.seekToDefaultPosition();
        return true;
    }

    private void progress() {
        if (player == null || !player.isPlaying()) return;
        emitProgress();
        main.postDelayed(progress, progressInterval);
    }

    private static boolean canSeek(ExoPlayer current) {
        return !current.isCurrentMediaItemLive() && current.isCurrentMediaItemSeekable();
    }

    private long usableDuration() {
        ExoPlayer current = player;
        long value = current != null && canSeek(current) ? current.getDuration() : 0;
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
        long position = current.getCurrentPosition();
        if (current.isCurrentMediaItemLive()) {
            current.getCurrentTimeline().getWindow(current.getCurrentMediaItemIndex(), window);
            position += window.getPositionInFirstPeriodMs();
        }
        if (recoveringLive) {
            if (recoveryStartMs == C.TIME_UNSET) recoveryStartMs = position;
            if (position <= recoveryStartMs) return;
            if (position - recoveryStartMs >= LIVE_RECOVERY_STABLE_MS) recoveringLive = false;
        }
        send("progress", "{\"currentTime\":" + number(position / 1000.0)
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
        float scaleX = videoWidth * pixelRatio / width;
        float scaleY = (float) videoHeight / height;
        float scale = "preview".equals(mode) ? Math.min(scaleX, scaleY) : Math.max(scaleX, scaleY);
        matrix.setScale(scaleX / scale, scaleY / scale, width / 2f, height / 2f);
        texture.setTransform(matrix);
        texture.invalidate();
    }

    private void send(String event, String data) {
        if (!stopped) emit(handle, event, data);
    }

    private static float number(Object value, float fallback) {
        return value instanceof Number ? ((Number) value).floatValue() : fallback;
    }

    private static String number(double value) {
        if (Double.isNaN(value) || Double.isInfinite(value) || value < 0) {
            return "0";
        }
        return Double.toString(value);
    }

    private static native void emit(long handle, String event, String data);
}
