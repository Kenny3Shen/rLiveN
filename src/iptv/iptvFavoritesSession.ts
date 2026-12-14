import { cleanup, computed, resource, signal } from "nsh";
import type { IptvChannel, IptvPageFavorites } from "./types";

const EMPTY_CHANNELS: IptvChannel[] = [];

type FavoritesSnapshot = {
  sourceId: string;
  channels: IptvChannel[];
};

type SourceWrites = {
  count: number;
  waiters: Set<() => void>;
};

export type IptvFavoriteRowState = {
  favorite: boolean;
  pending: boolean;
  disabled: boolean;
  hint?: string;
};

function favoritesUnavailableDescription(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (/database|数据库|missing|no such table/i.test(message)) {
    return "本机关注数据库尚未就绪，仍可浏览全部频道。";
  }
  return "关注列表暂时无法读取，仍可浏览全部频道。";
}

export function createIptvFavoritesSession(options: {
  api?: IptvPageFavorites;
  sourceId: () => string;
  onNotice: (text: string) => void;
}) {
  const { api, sourceId } = options;
  const writes = new Map<string, SourceWrites>();
  let disposed = false;
  let selectionRevision = 0;

  cleanup(() => {
    disposed = true;
  });

  function waitForWrites(id: string, signal: AbortSignal): Promise<void> {
    const track = writes.get(id);
    if (!track) return Promise.resolve();
    signal.throwIfAborted();
    return new Promise<void>((resolve, reject) => {
      const onIdle = () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => {
        track.waiters.delete(onIdle);
        reject(signal.reason);
      };
      track.waiters.add(onIdle);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  function trackWrite(id: string) {
    const track = writes.get(id) ?? { count: 0, waiters: new Set<() => void>() };
    writes.set(id, track);
    track.count += 1;
    return () => {
      track.count -= 1;
      if (track.count > 0) return;
      writes.delete(id);
      if (!track.waiters.size && !disposed && sourceId() === id) loaded.refetch();
      for (const resume of track.waiters) resume();
    };
  }

  const loaded = resource(
    () => (api ? sourceId() : undefined),
    async (id, info) => {
      if (!api) return { sourceId: id, channels: EMPTY_CHANNELS };
      await waitForWrites(id, info.signal);
      info.signal.throwIfAborted();
      return { sourceId: id, channels: await api.list(id) };
    },
  );

  const snapshot = computed<FavoritesSnapshot | null>(() => {
    const value = loaded();
    return value && value.sourceId === sourceId() ? value : null;
  });
  const channels = computed(() => snapshot()?.channels ?? EMPTY_CHANNELS);
  const urls = computed(() => new Set(channels().map((channel) => channel.url)));
  const pending = signal<ReadonlySet<string>>(new Set<string>());
  const loading = computed(
    () =>
      api !== undefined &&
      snapshot() === null &&
      (loaded.state() === "unresolved" ||
        loaded.state() === "pending" ||
        loaded.state() === "refreshing"),
  );
  const refreshing = computed(() => loaded.state() === "refreshing");
  const unavailable = computed(
    () => api !== undefined && snapshot() === null && loaded.state() === "errored",
  );
  const unavailableText = computed(() =>
    unavailable() ? favoritesUnavailableDescription(loaded.error()) : null,
  );
  const ready = computed(() => api !== undefined && snapshot() !== null);
  const refreshWarning = computed(() => {
    if (api === undefined) return null;
    if (unavailable()) return unavailableText();
    if (snapshot() !== null && loaded.state() === "errored") {
      return "关注列表刷新失败，仍在显示上次保存的频道。";
    }
    return null;
  });

  function isStale(id: string, revision: number) {
    return disposed || revision !== selectionRevision || sourceId() !== id;
  }

  function updatePending(url: string, active: boolean) {
    pending.update((current) => {
      if (current.has(url) === active) return current;
      const next = new Set(current);
      if (active) next.add(url);
      else next.delete(url);
      return next;
    });
  }

  function updateSnapshot(
    id: string,
    update: (channels: IptvChannel[]) => IptvChannel[],
  ) {
    const current = snapshot();
    if (!current || current.sourceId !== id) return;
    loaded.mutate({ sourceId: id, channels: update(current.channels) });
  }

  function rowState(channel: IptvChannel): IptvFavoriteRowState | null {
    if (api === undefined) return null;
    const isPending = pending().has(channel.url);
    let hint: string | undefined;
    if (isPending) hint = "正在更新关注";
    else if (loading()) hint = "关注列表正在载入";
    else if (!ready()) hint = "关注列表暂不可用";
    return {
      favorite: urls().has(channel.url),
      pending: isPending,
      disabled: !ready() || isPending,
      hint,
    };
  }

  async function toggle(channel: IptvChannel) {
    const snapshotValue = snapshot();
    if (!api || !snapshotValue) return;
    if (pending().has(channel.url)) return;

    const source = snapshotValue.sourceId;
    const revision = selectionRevision;
    const wasFavorite = urls().has(channel.url);
    const optimisticChannels = wasFavorite
      ? snapshotValue.channels.filter((item) => item.url !== channel.url)
      : [channel, ...snapshotValue.channels];

    updatePending(channel.url, true);
    loaded.mutate({ sourceId: source, channels: optimisticChannels });

    const finishWrite = trackWrite(source);
    try {
      await Promise.resolve().then(() =>
        wasFavorite ? api.remove(source, channel.url) : api.add(source, channel),
      );
      if (isStale(source, revision)) return;
      options.onNotice(wasFavorite ? "已取消关注" : "已关注频道");
    } catch {
      if (isStale(source, revision)) return;
      updateSnapshot(source, (channels) => {
        if (!wasFavorite) return channels.filter((item) => item.url !== channel.url);
        return channels.some((item) => item.url === channel.url)
          ? channels
          : [channel, ...channels];
      });
      options.onNotice(
        wasFavorite ? "取消关注失败，请稍后重试" : "关注操作失败，请稍后重试",
      );
    } finally {
      finishWrite();
      if (!isStale(source, revision)) updatePending(channel.url, false);
    }
  }

  function refresh() {
    if (disposed || api === undefined) return;
    loaded.refetch();
  }

  function selectSource() {
    selectionRevision += 1;
    pending.set(new Set<string>());
  }

  return {
    channels,
    loading,
    refreshing,
    unavailable,
    unavailableText,
    refreshWarning,
    rowState,
    toggle,
    refresh,
    selectSource,
  };
}
