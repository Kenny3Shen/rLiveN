import { signal } from "nsh";
import { Video as NativeVideo, type VideoCard, type VideoPlayback } from "rlive-native";
import { videoErrorText } from "./videoFeed";

type PlaybackHandle = Pick<VideoPlayback, "sessionId" | "url">;
type Phase = "queued" | "loading" | "ready" | "error";

interface Entry {
  phase: Phase;
  sessionId?: string;
  url?: string;
  error?: string;
  retryPrefetch?: boolean;
}

export interface ShortsPlaybackView {
  url?: string;
  error?: string;
}

export interface ShortsPlaybackOptions {
  open?: (item: VideoCard) => Promise<PlaybackHandle>;
  close?: (sessionId: string) => void;
}

export interface ShortsPlayback {
  sync: (current?: VideoCard, previous?: VideoCard, next?: VideoCard) => void;
  retry: (item: VideoCard) => void;
  get: (item?: VideoCard) => ShortsPlaybackView | undefined;
  dispose: () => void;
}

function playbackKey(item: VideoCard): string | undefined {
  return item.kind === "ugc" && item.siteId === "bilibili" ? `${item.id}:${item.cid ?? ""}` : undefined;
}

export function createShortsPlayback(options: ShortsPlaybackOptions = {}): ShortsPlayback {
  const open = options.open ?? ((item: VideoCard) => NativeVideo.open("ugc", item.id, item.cid ? String(item.cid) : null, null));
  const close = options.close ?? ((sessionId: string) => NativeVideo.close(sessionId));
  const entries = signal<ReadonlyMap<string, Entry>>(new Map());
  let window = new Map<string, VideoCard>();
  let activeKey: string | undefined;
  let inFlight = 0;
  let disposed = false;

  function setEntry(key: string, entry?: Entry) {
    const next = new Map(entries());
    if (entry) next.set(key, entry);
    else next.delete(key);
    entries.set(next);
  }

  function update(key: string, changes: Partial<Entry>) {
    const entry = entries().get(key);
    if (entry) setEntry(key, { ...entry, ...changes });
  }

  function remove(key: string) {
    const entry = entries().get(key);
    if (entry?.sessionId) close(entry.sessionId);
    setEntry(key);
  }

  function finish(key: string, handle?: PlaybackHandle, problem?: unknown) {
    inFlight -= 1;
    const entry = entries().get(key);
    if (disposed || entry?.phase !== "loading") {
      if (handle?.sessionId) close(handle.sessionId);
      return;
    }
    if (!window.has(key)) {
      if (handle?.sessionId) close(handle.sessionId);
      setEntry(key);
    } else if (handle) {
      update(key, { phase: "ready", sessionId: handle.sessionId, url: handle.url, error: undefined, retryPrefetch: false });
    } else {
      update(key, { phase: "error", url: undefined, error: videoErrorText(problem, "无法获取视频流。"), retryPrefetch: key !== activeKey });
    }
    pump();
  }

  function pump() {
    if (disposed) return;
    let key: string | undefined;
    if (inFlight === 0) {
      for (const candidate of window.keys()) {
        if (entries().get(candidate)?.phase === "queued") {
          key = candidate;
          break;
        }
      }
    } else if (inFlight < 2 && activeKey && entries().get(activeKey)?.phase === "queued") {
      key = activeKey;
    }
    const item = key && window.get(key);
    if (!key || !item) return;
    update(key, { phase: "loading", error: undefined });
    inFlight += 1;
    let request: Promise<PlaybackHandle>;
    try {
      request = open(item);
    } catch (problem) {
      request = Promise.reject(problem);
    }
    void request.then((handle) => finish(key, handle), (problem) => finish(key, undefined, problem));
  }

  function sync(current?: VideoCard, previous?: VideoCard, next?: VideoCard) {
    if (disposed) return;
    window = new Map();
    for (const item of [current, next, previous]) {
      const key = item && playbackKey(item);
      if (key && item && !window.has(key)) window.set(key, item);
    }
    activeKey = current && playbackKey(current);
    for (const [key, entry] of entries()) {
      if (!window.has(key) && entry.phase !== "loading") remove(key);
    }
    for (const key of window.keys()) {
      const entry = entries().get(key);
      if (!entry) setEntry(key, { phase: "queued" });
      else if (entry.phase === "error" && key === activeKey && entry.retryPrefetch) update(key, { phase: "queued", error: undefined, retryPrefetch: false });
    }
    pump();
  }

  function retry(item: VideoCard) {
    if (disposed) return;
    const key = playbackKey(item);
    const entry = key ? entries().get(key) : undefined;
    if (!key || !entry || entry.phase === "loading" || entry.phase === "queued") return;
    if (entry.sessionId) close(entry.sessionId);
    setEntry(key, { phase: "queued" });
    pump();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const entry of entries().values()) if (entry.sessionId) close(entry.sessionId);
    entries.set(new Map());
    window = new Map();
  }

  return {
    sync,
    retry,
    get: (item) => {
      const key = item && playbackKey(item);
      return key ? entries().get(key) : undefined;
    },
    dispose,
  };
}
