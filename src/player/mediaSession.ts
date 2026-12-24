import { cleanup, effect, MediaSession, type MediaMetadata, type MediaSessionPlaybackState } from "nsh";

export interface MediaSessionSink {
  metadata: MediaMetadata | null;
  playbackState: MediaSessionPlaybackState;
  setActionHandler(
    action: "play" | "pause" | "stop",
    handler: (() => void) | null,
  ): void;
}

interface ActiveMediaEntry {
  readonly token: symbol;
  metadata: MediaMetadata | null;
  playbackState: MediaSessionPlaybackState;
  onPlay: (() => void) | null;
  onPause: (() => void) | null;
  onStop: (() => void) | null;
}

const activeEntries: ActiveMediaEntry[] = [];
let sessionSink: MediaSessionSink = MediaSession;
let appliedMetadataKey: string | null = null;
let appliedPlaybackState: MediaSessionPlaybackState = "none";
let appliedHasPlay = false;
let appliedHasPause = false;
let appliedHasStop = false;

/** 供测试替换底层系统媒体会话接收端。 */
export function setMediaSessionSinkForTest(sink: MediaSessionSink | null) {
  sessionSink = sink ?? MediaSession;
  appliedMetadataKey = null;
  appliedPlaybackState = "none";
  appliedHasPlay = false;
  appliedHasPause = false;
  appliedHasStop = false;
}

function metadataKey(metadata: MediaMetadata | null): string | null {
  if (!metadata) return null;
  return `${metadata.title}\u0000${metadata.artist ?? ""}\u0000${metadata.album ?? ""}`;
}

function currentTopEntry(): ActiveMediaEntry | null {
  return activeEntries.length > 0 ? activeEntries[activeEntries.length - 1]! : null;
}

function syncPlatformMediaSession() {
  const top = currentTopEntry();
  const nextMetadata = top?.metadata ?? null;
  const nextMetadataKey = metadataKey(nextMetadata);
  const nextPlaybackState: MediaSessionPlaybackState = top?.playbackState ?? "none";
  const nextHasPlay = Boolean(top?.onPlay);
  const nextHasPause = Boolean(top?.onPause);
  const nextHasStop = Boolean(top?.onStop);

  try {
    if (nextHasPlay !== appliedHasPlay) {
      sessionSink.setActionHandler("play", nextHasPlay ? () => currentTopEntry()?.onPlay?.() : null);
      appliedHasPlay = nextHasPlay;
    }
    if (nextHasPause !== appliedHasPause) {
      sessionSink.setActionHandler("pause", nextHasPause ? () => currentTopEntry()?.onPause?.() : null);
      appliedHasPause = nextHasPause;
    }
    if (nextHasStop !== appliedHasStop) {
      sessionSink.setActionHandler("stop", nextHasStop ? () => currentTopEntry()?.onStop?.() : null);
      appliedHasStop = nextHasStop;
    }
    if (nextMetadataKey !== appliedMetadataKey) {
      sessionSink.metadata = nextMetadata;
      appliedMetadataKey = nextMetadataKey;
    }
    if (nextPlaybackState !== appliedPlaybackState) {
      sessionSink.playbackState = nextPlaybackState;
      appliedPlaybackState = nextPlaybackState;
    }
  } catch {
    // 沙盒能力受限或无平台宿主时静默忽略，不影响播放主流程。
  }
}

export interface PlayerMediaSessionOptions {
  active: () => boolean;
  paused: () => boolean;
  title: () => string;
  artist?: () => string | undefined;
  album?: () => string | undefined;
  onPlay?: () => void;
  onPause?: () => void;
  onStop?: () => void;
}

/**
 * 将当前活跃播放器同步到系统媒体控制（Windows SMTC / Android MediaSession / 耳机媒体键）。
 * 仅在媒体时钟确认起播后激活，并在暂停、切源或退出播放页时自动同步或释放系统会话。
 */
export function bindPlayerMediaSession(options: PlayerMediaSessionOptions) {
  const token = Symbol("player-media-session");

  function removeEntry() {
    const index = activeEntries.findIndex((item) => item.token === token);
    if (index === -1) return false;
    activeEntries.splice(index, 1);
    return true;
  }

  effect(() => {
    const isActive = options.active();
    const isPaused = options.paused();
    const rawTitle = isActive ? options.title().trim() : "";
    if (!isActive || !rawTitle) {
      if (removeEntry()) syncPlatformMediaSession();
      return;
    }

    const rawArtist = options.artist?.()?.trim() || undefined;
    const rawAlbum = options.album?.()?.trim() || undefined;
    const metadata: MediaMetadata = {
      title: rawTitle,
      ...(rawArtist ? { artist: rawArtist } : {}),
      ...(rawAlbum ? { album: rawAlbum } : {}),
    };
    const playbackState: MediaSessionPlaybackState = isPaused ? "paused" : "playing";

    let entry = activeEntries.find((item) => item.token === token);
    if (!entry) {
      entry = {
        token,
        metadata,
        playbackState,
        onPlay: options.onPlay ?? null,
        onPause: options.onPause ?? null,
        onStop: options.onStop ?? null,
      };
      activeEntries.push(entry);
    } else {
      entry.metadata = metadata;
      entry.playbackState = playbackState;
      entry.onPlay = options.onPlay ?? null;
      entry.onPause = options.onPause ?? null;
      entry.onStop = options.onStop ?? null;
    }
    syncPlatformMediaSession();
  });

  cleanup(() => {
    if (removeEntry()) syncPlatformMediaSession();
  });
}
