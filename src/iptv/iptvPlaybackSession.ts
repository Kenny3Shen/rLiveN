import { batch, computed, effect, linkedSignal, signal } from "nsh";
import { createIptvReconnect } from "../features/iptv/reconnect";
import { reportFailure } from "../diagnostics";
import type { IptvChannel, IptvPageProps } from "./types";

type MediaIssue = "open" | "decode" | "backend" | "ended";
type MediaProgress = Parameters<NonNullable<IptvPageProps["onMediaProgress"]>>[0];
type MediaSession = {
  id: number;
  url: string;
  channel: IptvChannel;
  onLoad: () => void;
  onProgress: (event: MediaProgress) => void;
  onBuffer: (event: { isBuffering: boolean }) => void;
  onEnd: () => void;
  onError: (code?: string) => void;
};

export function createIptvPlaybackSession(options: {
  channel: () => IptvChannel;
  preview: () => IptvPageProps["mediaPreview"];
  playable: () => boolean;
  autoReconnect: () => boolean;
  onMediaProgress: (event: MediaProgress) => void;
  onActivity?: () => void;
}) {
  const reload = signal(0);
  const lifecycle = () => {
    options.channel();
    options.preview();
    options.playable();
    options.autoReconnect();
    reload();
  };
  const media = linkedSignal<MediaSession | null>(() => { lifecycle(); return null; });
  const mediaIssue = linkedSignal<MediaIssue | null>(() => { lifecycle(); return null; });
  const position = linkedSignal<number | null>(() => { lifecycle(); return null; });
  const reconnectAttempt = linkedSignal(() => { lifecycle(); return 0; });
  const ready = linkedSignal(() => { lifecycle(); return false; });
  const started = linkedSignal(() => { lifecycle(); return false; });
  const paused = linkedSignal(() => { lifecycle(); return false; });
  const buffering = linkedSignal(() => { lifecycle(); return false; });
  let nextMediaId = 0;

  const status = computed(() => {
    if (!options.playable()) return "unsupported";
    if (mediaIssue() === "ended") return "ended";
    if (mediaIssue()) return "error";
    if (reconnectAttempt() > 0) return "reconnecting";
    if (paused()) return "paused";
    if (buffering()) return "buffering";
    if (started()) return "playing";
    return ready() ? "ready" : "connecting";
  });
  const canControl = () => media() !== null;
  const canRetry = () =>
    options.playable() && reconnectAttempt() === 0 && (canControl() || mediaIssue() !== null);

  effect(() => {
    const channel = options.channel();
    const preview = options.preview();
    const automatically = options.autoReconnect();
    reload();

    if (!options.playable()) return;

    const recovery = createIptvReconnect();
    let active = true;
    let localUrl: string | null = null;

    function release() {
      const url = localUrl;
      localUrl = null;
      if (url !== null) preview.close(url);
    }

    function stop(issue: MediaIssue) {
      const action = automatically && (issue === "open" || issue === "decode") ? recovery.schedule(connect) : null;
      if (action?.type === "pending") return;
      const attempt = action?.type === "retry" ? action.attempt : 0;
      batch(() => {
        media.set(null);
        position.set(null);
        ready.set(false);
        started.set(false);
        buffering.set(false);
        mediaIssue.set(attempt ? null : issue);
        reconnectAttempt.set(attempt);
      });
      release();
      options.onActivity?.();
    }

    async function connect() {
      let url: string;
      try {
        url = await preview.open(channel);
      } catch {
        if (active) stop("open");
        return;
      }
      if (!active) {
        preview.close(url);
        return;
      }
      localUrl = url;
      const isCurrent = () => active && media() === current;
      const current: MediaSession = {
        id: ++nextMediaId,
        url,
        channel,
        onLoad() {
          if (!isCurrent()) return;
          batch(() => {
            ready.set(true);
            reconnectAttempt.set(0);
          });
          options.onActivity?.();
        },
        onProgress(event) {
          if (!isCurrent()) return;
          const seconds = event.currentTime;
          if (Number.isFinite(seconds) && seconds >= 0) {
            const previous = position();
            position.set(seconds);
            if (!started() && !paused() && previous !== null && seconds > previous) {
              recovery.reset();
              reconnectAttempt.set(0);
              started.set(true);
              options.onActivity?.();
            }
          }
          options.onMediaProgress(event);
        },
        onBuffer({ isBuffering }) {
          if (!isCurrent() || buffering() === isBuffering) return;
          buffering.set(isBuffering);
          options.onActivity?.();
        },
        onEnd() {
          if (isCurrent()) stop("ended");
        },
        onError(code) {
          if (!isCurrent()) return;
          reportFailure("iptv-render");
          stop(code === "MPV_BACKEND" ? "backend" : "decode");
        },
      };
      media.set(current);
      options.onActivity?.();
    }

    void connect();
    return () => {
      active = false;
      recovery.reset();
      release();
    };
  });

  return {
    status,
    media,
    mediaIssue,
    reconnectAttempt,
    position,
    started,
    paused,
    canControl,
    canRetry,
    retry() {
      if (!canRetry()) return;
      reload.update((value) => value + 1);
      options.onActivity?.();
    },
    togglePause() {
      if (!canControl()) return;
      paused.update((value) => !value);
      options.onActivity?.();
    },
  };
}
