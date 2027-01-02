import { cleanup, signal } from "nsh";
import { Video as NativeVideo, type VideoCard, type VideoPage } from "rlive-native";
import { videoErrorText } from "./videoFeed";

export type ShortsPageFetcher = (
  seed: string | null,
  more: boolean,
) => Promise<Pick<VideoPage, "items"> & { hasMore?: boolean }>;

export interface ShortsFeedOptions {
  initial?: VideoCard;
  limit?: number;
  prefetchDistance?: number;
  fetcher?: ShortsPageFetcher;
  visibleCards?: (cards: readonly VideoCard[], current?: VideoCard) => readonly VideoCard[];
}

export interface ShortsFeed {
  current: () => VideoCard | undefined;
  previousItem: () => VideoCard | undefined;
  nextItem: () => VideoCard | undefined;
  direction: () => -1 | 1;
  lookaheadItem: () => VideoCard | undefined;
  next: () => void;
  previous: () => void;
  hasPrevious: () => boolean;
  loading: () => boolean;
  waiting: () => boolean;
  error: () => string;
  retry: () => void;
  start: () => void;
  dispose: () => void;
}

interface State {
  items: VideoCard[];
  index: number;
  direction: -1 | 1;
  initialLoading: boolean;
  waiting: boolean;
  error: string;
  showError: boolean;
  exhausted: boolean;
}

const DEFAULT_LIMIT = 24;
const DEFAULT_PREFETCH_DISTANCE = 4;
const SEEN_LIMIT = 256;

function playable(card: VideoCard): boolean {
  return card.kind === "ugc" && card.siteId === "bilibili" && card.id.length > 0;
}

export function createShortsFeed(
  seed: string,
  active: () => boolean,
  options: ShortsFeedOptions = {},
): ShortsFeed {
  const limit = Math.max(2, Math.floor(options.limit ?? DEFAULT_LIMIT));
  const prefetchDistance = Math.max(0, Math.floor(options.prefetchDistance ?? DEFAULT_PREFETCH_DISTANCE));
  const fetchPage: ShortsPageFetcher =
    options.fetcher ?? ((cursor, more) => NativeVideo.shorts("bilibili", cursor, more));
  const initialSeed = seed.trim() || null;
  const initial = options.initial && playable(options.initial) ? options.initial : undefined;
  const state = signal<State>({
    items: initial ? [initial] : [],
    index: 0,
    direction: 1,
    initialLoading: false,
    waiting: false,
    error: "",
    showError: false,
    exhausted: false,
  });
  const known = new Set<string>(initial ? [initial.id] : []);
  let inFlight = false;
  let disposed = false;
  let firstRequested = false;

  function remember(id: string) {
    if (known.has(id)) return;
    known.add(id);
    if (known.size > SEEN_LIMIT) known.delete(known.values().next().value!);
  }

  function merge(old: State, incoming: VideoCard[]) {
    const merged = [...old.items];
    const buffered = new Set(old.items.map((item) => item.id));
    for (const card of options.visibleCards?.(incoming) ?? incoming) {
      if (!playable(card) || buffered.has(card.id) || known.has(card.id)) continue;
      buffered.add(card.id);
      remember(card.id);
      merged.push(card);
    }
    return { items: merged, added: merged.length - old.items.length };
  }

  function trimHistory(items: VideoCard[], index: number) {
    const keepBehind = Math.floor((limit - 1) / 2);
    const removed = Math.min(items.length - limit, index - keepBehind);
    if (removed <= 0) return { items, index };
    return { items: items.slice(removed), index: index - removed };
  }

  function visibleFailure(current: State, waiting: boolean): boolean {
    return active() && (waiting || (current.initialLoading && current.items.length === 0));
  }

  async function request(more: boolean, userTail = false) {
    if (disposed || inFlight || !active()) return;
    const before = state();
    const initialLoad = !before.items.length;
    inFlight = true;
    if (initialLoad || userTail) {
      state.set({
        ...before,
        initialLoading: initialLoad,
        waiting: userTail,
        error: "",
        showError: false,
      });
    }
    try {
      const response = await fetchPage(more ? before.items.at(-1)!.id : initialSeed, more);
      if (disposed) return;
      const old = state();
      const page = merge(old, response.items);
      const exhausted = response.hasMore === false;
      const advance = old.waiting && active() && page.added > 0;
      state.set({
        ...trimHistory(page.items, old.index + (advance ? 1 : 0)),
        direction: advance ? 1 : old.direction,
        initialLoading: false,
        waiting: false,
        error: page.added ? "" : !page.items.length ? "没有可播放的短视频"
          : exhausted ? "没有更多短视频了。" : "暂时没有更多新内容，可重试。",
        showError: !page.added && visibleFailure(old, old.waiting),
        exhausted,
      });
    } catch (problem) {
      if (disposed) return;
      const old = state();
      state.set({
        ...old,
        initialLoading: false,
        waiting: false,
        error: videoErrorText(problem, more ? "无法加载下一条短视频" : "无法加载短视频推荐"),
        showError: visibleFailure(old, old.waiting),
      });
    } finally {
      inFlight = false;
    }
    if (!more) ensurePrefetch();
  }

  function ensurePrefetch() {
    const current = state();
    if (
      disposed ||
      inFlight ||
      !active() ||
      current.exhausted ||
      current.error ||
      current.items.length === 0 ||
      current.items.length - current.index - 1 > prefetchDistance
    ) return;
    void request(true);
  }

  function cancelWhenInactive(): boolean {
    if (active()) return false;
    const current = state();
    if (current.waiting || (current.showError && current.items.length)) {
      state.set({ ...current, waiting: false, showError: false });
    }
    return true;
  }

  function start() {
    if (disposed || cancelWhenInactive()) return;
    const current = state();
    const playing = current.items[current.index];
    if (playing && options.visibleCards) {
      const visible = options.visibleCards(current.items, playing);
      if (visible.length !== current.items.length) {
        state.set({ ...current, items: [...visible], index: visible.indexOf(playing) });
      }
    }
    if (inFlight) return;
    if (!firstRequested) {
      firstRequested = true;
      void request(false);
    } else if (!current.items.length && current.error) {
      state.set({ ...current, showError: true });
    } else if (current.items.length > 0) {
      ensurePrefetch();
    }
  }

  function next() {
    if (disposed || cancelWhenInactive()) return;
    const current = state();
    if (current.index + 1 < current.items.length) {
      state.set({ ...current, ...trimHistory(current.items, current.index + 1), direction: 1, error: "", showError: false });
      ensurePrefetch();
      return;
    }
    if (current.exhausted) {
      state.set({ ...current, error: "没有更多短视频了。", showError: true });
      return;
    }
    if (inFlight) {
      if (current.items.length > 0) state.set({ ...current, waiting: true, showError: false });
      return;
    }
    if (current.items.length > 0) void request(true, true);
  }

  function previous() {
    if (disposed || cancelWhenInactive()) return;
    const current = state();
    if (current.index <= 0) return;
    state.set({ ...current, index: current.index - 1, direction: -1, waiting: false, showError: false });
  }

  function retry() {
    if (disposed || cancelWhenInactive() || inFlight) return;
    const current = state();
    if (!firstRequested || current.items.length === 0) {
      firstRequested = true;
      void request(false);
      return;
    }
    if (current.index + 1 < current.items.length) {
      state.set({ ...current, error: "", showError: false });
      ensurePrefetch();
      return;
    }
    state.set({ ...current, error: "", showError: false, exhausted: false });
    void request(true, true);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
  }

  cleanup(dispose);

  return {
    current: () => {
      const current = state();
      return current.items[current.index];
    },
    previousItem: () => {
      const current = state();
      return current.index > 0 ? current.items[current.index - 1] : undefined;
    },
    nextItem: () => {
      const current = state();
      return current.items[current.index + 1];
    },
    direction: () => state().direction,
    lookaheadItem: () => {
      const current = state();
      return current.items[current.index + 2 * current.direction];
    },
    next,
    previous,
    hasPrevious: () => state().index > 0,
    loading: () => {
      const current = state();
      return current.initialLoading || current.waiting;
    },
    waiting: () => state().waiting,
    error: () => {
      const current = state();
      return current.showError ? current.error : "";
    },
    retry,
    start,
    dispose,
  };
}
