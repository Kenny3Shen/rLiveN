import { cleanup, computed, context, effect, signal } from "nsh";
import { downloadsApi } from "./api";
import { isDownloadActive } from "./format";
import type { DownloadItem, DownloadStartInput } from "./types";

export type DownloadsSession = ReturnType<typeof createDownloadsSession>;

export function createDownloadsSession() {
  const items = signal<DownloadItem[] | undefined>(undefined);
  const loading = signal(true);
  const error = signal<unknown>(undefined);
  const activeCount = computed(() =>
    (items() ?? []).filter((item) => isDownloadActive(item.status)).length,
  );
  let disposed = false;
  let requestToken = 0;

  cleanup(() => {
    disposed = true;
    requestToken += 1;
  });

  async function refresh(): Promise<void> {
    const token = ++requestToken;
    loading.set(true);
    try {
      const next = await downloadsApi.list();
      if (disposed || token !== requestToken) return;
      items.set(next);
      error.set(undefined);
    } catch (reason) {
      if (disposed || token !== requestToken) return;
      error.set(reason);
    } finally {
      if (!disposed && token === requestToken) loading.set(false);
    }
  }

  effect(() => {
    if (disposed || loading() || error() !== undefined) return;
    if (!(items() ?? []).some((item) => isDownloadActive(item.status))) return;
    const timer = setTimeout(() => { void refresh(); }, 1000);
    return () => clearTimeout(timer);
  });

  queueMicrotask(() => {
    if (!disposed) void refresh();
  });

  async function start(request: DownloadStartInput): Promise<DownloadItem> {
    const item = await downloadsApi.start(request);
    await refresh();
    return item;
  }

  async function pause(id: string): Promise<DownloadItem> {
    const item = await downloadsApi.pause(id);
    await refresh();
    return item;
  }

  async function resume(id: string): Promise<DownloadItem> {
    const item = await downloadsApi.resume(id);
    await refresh();
    return item;
  }

  async function remove(id: string): Promise<void> {
    await downloadsApi.remove(id);
    await refresh();
  }

  return {
    items,
    loading,
    error,
    activeCount,
    refresh,
    start,
    pause,
    resume,
    remove,
  };
}

export const Downloads = context<DownloadsSession | null>(null);
