import { cleanup, signal } from "nsh";

export type VideoFeedStatus =
  | "idle"
  | "loading"
  | "ready"
  | "refreshing"
  | "refresh-error"
  | "more-loading"
  | "more-error"
  | "error";

export interface VideoFeedState<Item = unknown> {
  items: Item[];
  page: number;
  cursor: string | null;
  hasMore: boolean;
  status: VideoFeedStatus;
  error: string;
  generation: number;
}

export interface VideoFeed<Item> {
  state: () => VideoFeedState<Item>;
  invalidate: () => void;
  loadFirst: () => void;
  refresh: () => void;
  loadMore: () => void;
  retry: () => void;
}

export function videoErrorText(error: unknown, fallback: string): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return text.trim() || fallback;
}

function uniqueItems<Item>(items: readonly Item[], keyOf: (item: Item) => string): Item[] {
  const seen = new Set<string>();
  const unique: Item[] = [];
  for (const item of items) {
    const key = keyOf(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

function emptyFeed<Item>(generation: number): VideoFeedState<Item> {
  return {
    items: [],
    page: 0,
    cursor: null,
    hasMore: false,
    status: "idle",
    error: "",
    generation,
  };
}

export function createVideoFeed<Item>(
  fetchPage: (page: number, cursor: string | null) => Promise<{ items: Item[]; hasMore: boolean; nextCursor?: string | null }>,
  fallbackError: string,
  keyOf: (item: Item) => string,
): VideoFeed<Item> {
  const state = signal<VideoFeedState<Item>>(emptyFeed(0));
  let requestRevision = 0;
  let disposed = false;

  cleanup(() => {
    disposed = true;
    requestRevision += 1;
  });

  function requestFirst(clear: boolean) {
    const current = state();
    if (disposed) return;
    const generation = clear ? current.generation + 1 : current.generation;
    const revision = ++requestRevision;
    state.set(clear ? {
      ...emptyFeed(generation),
      status: "loading",
    } : {
      ...current,
      status: "refreshing",
      error: "",
    });

    void (async () => fetchPage(1, null))().then((response) => {
      if (disposed || revision !== requestRevision) return;
      const items = uniqueItems(response.items, keyOf);
      state.set({
        items,
        page: 1,
        cursor: response.nextCursor ?? null,
        hasMore: response.hasMore && items.length > 0,
        status: "ready",
        error: "",
        generation: clear ? generation : current.generation + 1,
      });
    }).catch((error: unknown) => {
      if (disposed || revision !== requestRevision) return;
      const latest = state();
      const message = videoErrorText(error, fallbackError);
      if (!clear && latest.items.length > 0) {
        state.set({
          ...latest,
          status: "refresh-error",
          error: message,
        });
      } else {
        state.set({
          ...latest,
          items: clear ? [] : latest.items,
          page: clear ? 0 : latest.page,
          hasMore: clear ? false : latest.hasMore,
          status: "error",
          error: message,
        });
      }
    });
  }

  function requestMore(retry = false) {
    const current = state();
    if (disposed || current.status !== (retry ? "more-error" : "ready") || !current.hasMore || current.page < 1) return;
    const revision = ++requestRevision;
    const nextPage = current.page + 1;
    const generation = current.generation;
    state.set({
      ...current,
      status: "more-loading",
      error: "",
    });

    void (async () => {
      try {
        let cursor = current.cursor;
        for (let page = nextPage; page < nextPage + 3; page += 1) {
          const response = await fetchPage(page, cursor);
          if (disposed || revision !== requestRevision || state().generation !== generation) return;
          const items = uniqueItems([...current.items, ...response.items], keyOf);
          const nextCursor = response.nextCursor ?? null;
          const hasMore = response.hasMore && (nextCursor === null || nextCursor !== cursor);
          const added = items.length > current.items.length;
          if (added || !hasMore || page === nextPage + 2) {
            state.set({ items, page, cursor: nextCursor, hasMore: hasMore && added, status: "ready", error: "", generation });
            return;
          }
          cursor = nextCursor;
        }
      } catch (error: unknown) {
        if (disposed || revision !== requestRevision || state().generation !== generation) return;
        state.set({
          ...state(),
          status: "more-error",
          error: videoErrorText(error, fallbackError),
        });
      }
    })();
  }

  function invalidate() {
    if (disposed) return;
    requestRevision += 1;
    state.set(emptyFeed(state().generation + 1));
  }

  function loadFirst() {
    if (state().status === "idle") requestFirst(true);
  }

  function refresh() {
    const current = state();
    if (
      current.status === "loading" ||
      current.status === "refreshing" ||
      current.status === "more-loading"
    ) return;
    requestFirst(current.items.length === 0);
  }

  function loadMore() {
    requestMore();
  }

  function retry() {
    const current = state();
    if (current.status === "more-error") return requestMore(true);
    if (current.status === "refresh-error") {
      requestFirst(false);
      return;
    }
    if (current.status === "error" || current.status === "idle") {
      requestFirst(true);
    }
  }

  return {
    state,
    invalidate,
    loadFirst,
    refresh,
    loadMore,
    retry,
  };
}
