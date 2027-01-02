import { signal } from "nsh";
import { Video as NativeVideo, type VideoCard, type VideoPlayback } from "rlive-native";
import { videoErrorText } from "./videoFeed";

type PlaybackHandle = Pick<VideoPlayback, "sessionId" | "url">;
const MAX_IN_FLIGHT = 2;

export interface ShortsPlaybackView {
  url?: string;
  error?: string;
}

type Entry =
  | { phase: "loading"; controller: AbortController }
  | { phase: "ready"; handle: PlaybackHandle }
  | { phase: "error"; error: string; retryPrefetch: boolean };

export interface ShortsPlaybackOptions {
  open?: (item: VideoCard, signal: AbortSignal) => Promise<PlaybackHandle>;
  close?: (sessionId: string) => void;
}

export interface ShortsPlayback {
  sync: (current?: VideoCard, previous?: VideoCard, next?: VideoCard, lookahead?: VideoCard, direction?: -1 | 1) => void;
  retry: (item: VideoCard) => void;
  get: (item?: VideoCard) => ShortsPlaybackView | undefined;
  dispose: () => void;
}

function playbackKey(item: VideoCard): string | undefined {
  return item.kind === "ugc" && item.siteId === "bilibili" ? `${item.id}:${item.cid ?? ""}` : undefined;
}

async function openNative(item: VideoCard, signal: AbortSignal): Promise<PlaybackHandle> {
  const requestId = NativeVideo.createOpenRequest();
  const cancel = () => NativeVideo.cancelOpen(requestId);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await NativeVideo.open("ugc", item.id, item.cid ? String(item.cid) : null, null, requestId);
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}

export function createShortsPlayback(options: ShortsPlaybackOptions = {}): ShortsPlayback {
  const open = options.open ?? openNative;
  const close = options.close ?? ((sessionId: string) => NativeVideo.close(sessionId));
  const entries = signal<ReadonlyMap<string, Entry>>(new Map());
  const window = new Map<string, VideoCard>();
  let activeKey: string | undefined;
  let adjacentKey: string | undefined;
  let disposed = false;

  function release(entry: Entry) {
    if (entry.phase === "loading") entry.controller.abort();
    if (entry.phase === "ready") close(entry.handle.sessionId);
  }

  function finish(key: string, signal: AbortSignal, handle?: PlaybackHandle, problem?: unknown) {
    if (signal.aborted) {
      if (handle) close(handle.sessionId);
      return;
    }
    const updated = new Map(entries());
    updated.set(key, handle ? { phase: "ready", handle } : {
      phase: "error", error: videoErrorText(problem, "无法获取视频流。"), retryPrefetch: key !== activeKey,
    });
    pump(updated);
  }

  function pump(updated: Map<string, Entry>) {
    const candidates = [...window.keys()].filter((key) => {
      const entry = updated.get(key);
      return !entry || entry.phase === "loading";
    });
    const selected = new Set(candidates.filter((key) => key === activeKey || key === adjacentKey));
    for (const key of candidates) {
      if (selected.size >= MAX_IN_FLIGHT) break;
      if (updated.has(key)) selected.add(key);
    }
    for (const key of candidates) {
      if (selected.size < MAX_IN_FLIGHT) selected.add(key);
      const entry = updated.get(key);
      if (entry && !selected.has(key)) {
        release(entry);
        updated.delete(key);
      }
    }
    for (const key of selected) {
      if (updated.has(key)) continue;
      const item = window.get(key)!;
      const controller = new AbortController();
      updated.set(key, { phase: "loading", controller });
      let request: Promise<PlaybackHandle>;
      try {
        request = open(item, controller.signal);
      } catch (problem) {
        request = Promise.reject(problem);
      }
      void request.then(
        (handle) => finish(key, controller.signal, handle),
        (problem) => finish(key, controller.signal, undefined, problem),
      );
    }
    entries.set(updated);
  }

  function sync(current?: VideoCard, previous?: VideoCard, next?: VideoCard, lookahead?: VideoCard, direction: -1 | 1 = 1) {
    if (disposed) return;
    window.clear();
    const adjacent = direction === 1 ? next : previous;
    for (const item of [current, adjacent, lookahead, direction === 1 ? previous : next]) {
      const key = item && playbackKey(item);
      if (key && item && !window.has(key)) window.set(key, item);
    }
    activeKey = current && playbackKey(current);
    adjacentKey = adjacent && playbackKey(adjacent);
    const updated = new Map(entries());
    for (const [key, entry] of updated) {
      if (!window.has(key)) {
        release(entry);
        updated.delete(key);
      } else if (key === activeKey && entry.phase === "error" && entry.retryPrefetch) {
        updated.delete(key);
      }
    }
    pump(updated);
  }

  function retry(item: VideoCard) {
    const key = playbackKey(item);
    const entry = key && entries().get(key);
    if (!key || !entry || entry.phase === "loading") return;
    release(entry);
    const updated = new Map(entries());
    updated.delete(key);
    pump(updated);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const entry of entries().values()) release(entry);
    entries.set(new Map());
    window.clear();
  }

  return {
    sync,
    retry,
    get: (item) => {
      const key = item && playbackKey(item);
      const entry = key ? entries().get(key) : undefined;
      if (entry?.phase === "ready") return entry.handle;
      if (entry?.phase === "error") return entry;
    },
    dispose,
  };
}
