import { batch, cleanup, computed, resource, signal, untracked } from "nsh";
import { Settings } from "rlive-native";
import { readCachedRecommendations, type StartupRead, type StartupRecommendations } from "../settings/startupPreferences";
import {
  isDirectRoomInput,
  prepareSearchResults,
  type SearchScope,
  type SearchStatusFilter,
} from "../shared/liveSearch";
import { DEFAULT_SITE_ID } from "../shared/siteId";
import type { LiveApi, LiveRoomItem, LiveRoomTarget, LiveSiteId, LiveSubCategory } from "./types";
import {
  appendLiveRooms,
  coverKey,
  DEFAULT_LIVE_SITE_PREFERENCES,
  EMPTY_CATEGORY_DIRECTORY,
  enabledLiveSiteOptions,
  errorMessage,
  firstEnabledLiveSiteId,
  initialBrowseBySite,
  isHistoryDatabaseMissingError,
  isLiveSiteEnabled,
  LIVE_SITE_LABELS,
  liveCategoryKey,
  liveSiteCapabilities,
  looksLikeRoomLink,
  parseDirectTarget,
  parseRoomLink,
  resolveInitialLiveSiteId,
  searchInputPlaceholder,
  type BrowseSnapshot,
  type CategoryDirectory,
  type LiveBrowseView,
  type LiveResultKind,
  type LiveSearchForm,
} from "./liveModel";
import { dismissLiveRoomPreview } from "./liveRoomPreview";
import { rememberLiveSearch } from "./liveSearchHistory";

type LoadMode = "clear" | "keep" | "append";
type BrowseKey = `${LiveResultKind}:${LiveSiteId}`;

const EMPTY_SEARCH: LiveSearchForm = { draft: "", keyword: null, scope: "all", statusFilter: "all", directError: null };
const STARTUP_CATEGORY_SETTLE_DELAY_MS = 50;
const STARTUP_CATEGORY_FALLBACK_MS = 500;
const CATEGORY_RECHECK_INTERVAL_MS = 60 * 60 * 1000;

let pendingDefaultWrite: Promise<void> | undefined;

export function createLiveBrowseSession(api: LiveApi, startup?: StartupRead) {
  const siteId = signal<LiveSiteId>(DEFAULT_SITE_ID);
  const view = signal<LiveBrowseView>("browse");
  const search = signal(EMPTY_SEARCH);
  const results = {
    browse: signal(initialBrowseBySite()),
    search: signal(initialBrowseBySite()),
    category: signal(initialBrowseBySite()),
  };
  const directories = signal<Partial<Record<LiveSiteId, CategoryDirectory>>>({});
  const selections = signal<Partial<Record<LiveSiteId, LiveSubCategory | null>>>({});
  const selectedCategory = () => selections()[siteId()] ?? null;
  const resultKind = (site = siteId()): LiveResultKind => view() === "search" ? "search" : selections()[site] ? "category" : "browse";
  const currentResults = (site = siteId()) => results[resultKind(site)]()[site];
  const failedCovers = signal<ReadonlySet<string>>(new Set());
  const defaultSaveFailed = signal(false);
  let canSaveDefault = false;
  let latestSelection = 0;
  let initialRecommendations: StartupRecommendations | undefined;
  let startupBrowseSite: LiveSiteId | undefined;
  const activeInitialBrowses = new Set<BrowseKey>();
  let categoryTimer: { handle: ReturnType<typeof setTimeout>; waiting: boolean } | undefined;
  const sitePreferences = resource(async () => {
    const first = startup;
    startup = undefined;
    if (pendingDefaultWrite) await pendingDefaultWrite;
    try {
      const saved = first && !pendingDefaultWrite ? await first : null;
      const preferences = saved?.liveSites ?? await Settings.getLiveSitePreferences();
      initialRecommendations = saved?.recommendations;
      canSaveDefault = true;
      return preferences;
    } catch (error) {
      canSaveDefault = false;
      if (isHistoryDatabaseMissingError(error)) {
        return DEFAULT_LIVE_SITE_PREFERENCES;
      }
      throw error;
    }
  });
  const disabledSiteIds = computed(
    () => sitePreferences()?.disabledSiteIds ?? [],
  );
  const settingsLoaded = computed(() => sitePreferences() !== undefined);
  const settingsLoading = computed(() => {
    if (settingsLoaded()) return false;
    const state = sitePreferences.state();
    return state === "unresolved" || state === "pending" || state === "refreshing";
  });
  const settingsFailed = computed(
    () => sitePreferences.state() === "errored",
  );
  const settingsErrorText = computed(() =>
    settingsFailed()
      ? errorMessage(sitePreferences.error(), "直播平台设置读取失败。")
      : null,
  );
  const enabledSites = computed(() =>
    settingsLoaded() ? enabledLiveSiteOptions(disabledSiteIds()) : [],
  );
  const requestIds = new Map<BrowseKey, number>();
  const categoryCheckedAt = new Map<LiveSiteId, number>();
  const scrollOffsets = new Map<BrowseKey, number>();
  let disposed = false;
  let initialSiteApplied = false;

  cleanup(() => {
    disposed = true;
    clearCategoryTimer();
  });

  function clearCategoryTimer() {
    if (categoryTimer !== undefined) clearTimeout(categoryTimer.handle);
    categoryTimer = undefined;
  }

  async function loadBrowse(
    targetSite: LiveSiteId,
    kind: LiveResultKind,
    page: number,
    mode: LoadMode,
  ) {
    if (
      settingsFailed() ||
      !settingsLoaded() ||
      !isLiveSiteEnabled(targetSite, disabledSiteIds())
    ) {
      return;
    }
    const keyword = kind === "search" ? search().keyword : null;
    const scope = kind === "search" ? search().scope : "all";
    const statusFilter = kind === "search" ? search().statusFilter : "all";
    if (kind === "search" && (!keyword || !liveSiteCapabilities(targetSite).keywordSearch)) return;
    const category = kind === "category" ? selections()[targetSite] : null;
    if (kind === "category" && !category) return;

    dismissLiveRoomPreview();
    const key: BrowseKey = `${kind}:${targetSite}`;
    const request = (requestIds.get(key) ?? 0) + 1;
    requestIds.set(key, request);
    if (mode === "clear") scrollOffsets.delete(key);

    const collection = results[kind];
    const update = (next: (current: BrowseSnapshot) => BrowseSnapshot) => {
      collection.update((current) => ({ ...current, [targetSite]: next(current[targetSite]) }));
    };
    const previous = collection()[targetSite];
    const previousRooms = mode === "append" ? previous.rooms : [];
    const startupCache = targetSite === sitePreferences()?.defaultSite ? initialRecommendations : undefined;
    initialRecommendations = undefined;
    const cachedRecommendations = kind === "browse" && request === 1 && page === 1
      ? startupCache ?? readCachedRecommendations(targetSite) : undefined;
    if (cachedRecommendations) activeInitialBrowses.add(key);
    let cachedShown = false;
    const expired = () => disposed || request !== requestIds.get(key);
    update((current) => ({
      ...current,
      keyword,
      scope,
      statusFilter,
      page: mode === "clear" ? page : current.page,
      status: mode === "append" ? "loading-more" : "loading",
      error: null,
      rooms: mode === "clear" ? [] : current.rooms,
      hasMore: mode === "clear" ? false : current.hasMore,
    }));
    if (cachedRecommendations) {
      void cachedRecommendations.then((cached) => {
        if (expired() || !cached?.items.length || !isLiveSiteEnabled(targetSite, disabledSiteIds())) return;
        const status = collection()[targetSite].status;
        if (status !== "loading" && status !== "error") return;
        cachedShown = true;
        update((current) => ({
          ...current,
          status: "ready",
          rooms: cached.items.map((item) => ({ ...item, liveStatus: item.liveStatus ?? null })),
          hasMore: cached.hasMore,
        }));
      });
    }

    try {
      const target =
        keyword && scope === "room" && page === 1 && isDirectRoomInput(targetSite, keyword)
          ? parseDirectTarget(targetSite, keyword).target
          : null;
      const room = target ? await api.lookupRoom?.(target).catch(() => null) : null;
      if (expired()) return;
      const readPage = (next: number) => category
        ? api.categoryRooms(targetSite, category, next)
        : api.browse(targetSite, keyword, next);
      let result = room ? { items: [room], hasMore: false } : await readPage(page);
      if (expired()) return;
      let rooms = keyword
        ? prepareSearchResults([...previousRooms, ...result.items], keyword, scope, (item) => ({ ...item, siteId: targetSite }), statusFilter)
        : appendLiveRooms(previousRooms, result.items);
      if (mode === "append" && result.hasMore && rooms === previousRooms) {
        page += 1;
        result = await readPage(page);
        if (expired()) return;
        rooms = keyword
          ? prepareSearchResults([...previousRooms, ...result.items], keyword, scope, (item) => ({ ...item, siteId: targetSite }), statusFilter)
          : appendLiveRooms(previousRooms, result.items);
      }
      if (mode !== "append" && kind === "search" && keyword && !room) {
        while (result.hasMore && rooms.length === 0) {
          page += 1;
          result = await readPage(page);
          if (expired()) return;
          rooms = prepareSearchResults(result.items, keyword, scope, (item) => ({ ...item, siteId: targetSite }), statusFilter);
        }
      }
      const resetScroll = !cachedShown && kind !== "search" && mode !== "append";
      if (resetScroll) scrollOffsets.delete(key);
      update((current) => ({
        ...current, page, rooms,
        revision: current.revision + (resetScroll ? 1 : 0),
        hasMore: result.hasMore && (kind === "search" || rooms.length > previousRooms.length),
        status: "ready", error: null,
      }));
    } catch (error) {
      if (expired()) return;
      const message = errorMessage(error, "直播列表加载失败。");
      update((current) => {
        if (mode === "append") return { ...current, status: "more-error", error: message };
        if ((cachedShown || mode === "keep") && (current.rooms.length > 0 || current.hasMore)) {
          return {
            ...current,
            status: previous.status === "more-error" ? "more-error" : "ready",
            error: message,
          };
        }
        return {
          ...current,
          status: "error",
          error: message,
          rooms: [],
          hasMore: false,
        };
      });
    } finally {
      if (!expired()) activeInitialBrowses.delete(key);
    }
  }

  async function loadCategories(targetSite: LiveSiteId) {
    clearCategoryTimer();
    const current = directories()[targetSite];
    if (current?.status === "loading" || !liveSiteCapabilities(targetSite).categories) return;
    const retained = current?.items ?? [];
    const update = (next: CategoryDirectory) => {
      if (!disposed) directories.update((previous) => ({ ...previous, [targetSite]: next }));
    };
    update({ items: retained, status: "loading", error: null });
    try {
      const items = await api.categories(targetSite);
      categoryCheckedAt.set(targetSite, Date.now());
      update({ items, status: "ready", error: null });
    } catch (error) {
      update({ items: retained, status: "error", error: errorMessage(error, "分类加载失败。") });
    }
  }

  function ensureCategories(targetSite: LiveSiteId) {
    const current = directories()[targetSite];
    if (!liveSiteCapabilities(targetSite).categories || (current && current.status !== "ready")) return;
    const checkedAt = categoryCheckedAt.get(targetSite);
    if (checkedAt !== undefined) {
      const age = Date.now() - checkedAt;
      if (age >= 0 && age < CATEGORY_RECHECK_INTERVAL_MS) return;
    }
    if (current || targetSite !== startupBrowseSite || view() === "catalog") {
      untracked(() => { void loadCategories(targetSite); });
      return;
    }
    const status = results.browse()[targetSite].status;
    const waiting = status === "idle" || status === "loading";
    if (categoryTimer && (waiting || !categoryTimer.waiting)) return;
    clearCategoryTimer();
    categoryTimer = {
      waiting,
      handle: setTimeout(() => {
        categoryTimer = undefined;
        if (!disposed && siteId() === targetSite && view() !== "search") void loadCategories(targetSite);
      }, waiting ? STARTUP_CATEGORY_FALLBACK_MS : STARTUP_CATEGORY_SETTLE_DELAY_MS),
    };
  }

  function ensureLoaded(inRoom: boolean) {
    const currentSite = siteId();
    const preferences = sitePreferences();
    if (preferences === undefined || settingsFailed()) return;
    const sites = enabledSites();
    if (sites.length === 0) return;

    if (!initialSiteApplied) {
      initialSiteApplied = true;
      if (!inRoom) {
        const initialSite = resolveInitialLiveSiteId(preferences);
        if (initialSite !== null && initialSite !== currentSite) {
          untracked(() => siteId.set(initialSite));
          return;
        }
      }
    }

    if (!sites.some((option) => option.id === currentSite)) {
      const fallback = firstEnabledLiveSiteId(preferences.disabledSiteIds);
      if (fallback !== null && fallback !== currentSite) {
        untracked(() => siteId.set(fallback));
        return;
      }
    }
    if (inRoom) {
      clearCategoryTimer();
      return;
    }
    const activeView = view();
    if (activeView === "browse") startupBrowseSite ??= currentSite;
    if (activeView !== "search") ensureCategories(currentSite);
    if (activeView === "catalog") return;
    const kind = resultKind();
    if (kind === "search") {
      const query = search();
      if (!query.keyword || !liveSiteCapabilities(currentSite).keywordSearch) return;
      const current = results.search()[currentSite];
      if (current.keyword !== query.keyword || current.scope !== query.scope || current.statusFilter !== query.statusFilter) {
        untracked(() => { void loadBrowse(currentSite, "search", 1, "clear"); });
      }
      return;
    }
    if (results[kind]()[currentSite].status === "idle") {
      untracked(() => { void loadBrowse(currentSite, kind, 1, "clear"); });
    }
  }

  function selectSite(next: LiveSiteId) {
    if (next === siteId()) return;
    if (!enabledSites().some((option) => option.id === next)) return;
    dismissLiveRoomPreview();
    if (search().directError !== null) search.update((current) => ({ ...current, directError: null }));
    batch(() => {
      clearCategoryTimer();
      siteId.set(next);
      if (view() === "catalog" && !liveSiteCapabilities(next).categories) view.set("browse");
    });
    defaultSaveFailed.set(false);
    if (canSaveDefault) {
      const selection = ++latestSelection;
      pendingDefaultWrite = (pendingDefaultWrite ?? Promise.resolve())
        .then(() => Settings.setDefaultLiveSite(next))
        .catch(() => {
          if (!disposed && selection === latestSelection) defaultSaveFailed.set(true);
        });
    }
  }

  function updateDraft(value: string) {
    search.update((current) => ({ ...current, draft: value, directError: null }));
  }

  function changeScope(scope: SearchScope) {
    const current = search();
    if (scope !== current.scope) {
      search.set({ ...current, scope, draft: current.keyword ?? current.draft, directError: null });
    }
  }

  function changeStatusFilter(statusFilter: SearchStatusFilter) {
    const current = search();
    if (statusFilter !== current.statusFilter) {
      search.set({ ...current, statusFilter, draft: current.keyword ?? current.draft, directError: null });
    }
  }

  function submitSearch(reusedKeyword?: string): LiveRoomTarget | null {
    const site = siteId();
    if (!settingsLoaded() || !isLiveSiteEnabled(site, disabledSiteIds())) return null;
    const current = search();
    const keyword = (reusedKeyword ?? current.draft).trim();
    const isLink = looksLikeRoomLink(keyword);
    if (isLink || !liveSiteCapabilities(site).keywordSearch) {
      const target = isLink ? parseRoomLink(keyword) : parseDirectTarget(site, keyword).target;
      if (!target || !isLiveSiteEnabled(target.siteId, disabledSiteIds())) {
        const directError = target
          ? LIVE_SITE_LABELS[target.siteId] + "直播平台已停用。"
          : isLink ? "请输入受支持的直播间链接。" : searchInputPlaceholder(site);
        search.set({ ...current, draft: keyword, directError });
        return null;
      }
      dismissLiveRoomPreview();
      search.set({ ...current, draft: keyword, directError: null });
      return target;
    }
    if (!keyword) return null;
    if (reusedKeyword === undefined) rememberLiveSearch(keyword);
    search.set({ ...current, draft: keyword, keyword, directError: null });
    return null;
  }

  function clearSearch() {
    search.set(EMPTY_SEARCH);
  }

  function openSearch() {
    dismissLiveRoomPreview();
    clearCategoryTimer();
    clearSearch();
    view.set("search");
  }

  function refresh() {
    const kind = resultKind();
    const key: BrowseKey = `${kind}:${siteId()}`;
    if (
      currentResults().status === "loading" ||
      currentResults().status === "loading-more" ||
      activeInitialBrowses.has(key)
    ) return;
    if (kind !== "search") {
      const current = directories()[siteId()];
      if (current?.status === "error") void loadCategories(siteId());
      else if (current) ensureCategories(siteId());
    }
    void loadBrowse(siteId(), kind, kind === "search" ? currentResults().page : 1, "keep");
  }

  function previousPage() {
    const current = currentResults();
    if (current.page <= 1) return;
    void loadBrowse(siteId(), "search", current.page - 1, "clear");
  }

  function nextPage() {
    const current = currentResults();
    if (!current.hasMore) return;
    void loadBrowse(siteId(), "search", current.page + 1, "clear");
  }

  function loadMore(site: LiveSiteId, kind: LiveResultKind, revision: number, retry: boolean) {
    if (site !== siteId() || kind !== resultKind()) return;
    if (activeInitialBrowses.has(`${kind}:${site}`)) return;
    const current = currentResults();
    if (current.revision !== revision || !current.hasMore || current.status !== (retry ? "more-error" : "ready")) return;
    void loadBrowse(site, kind, current.page + 1, "append");
  }

  function openCategoryCatalog() {
    dismissLiveRoomPreview();
    view.set("catalog");
  }

  function closeBrowseOverlay() {
    dismissLiveRoomPreview();
    view.set("browse");
  }

  function selectCategory(next: LiveSubCategory | null) {
    const currentSite = siteId();
    const current = selectedCategory();
    batch(() => {
      if ((next ? liveCategoryKey(next) : null) !== (current ? liveCategoryKey(current) : null)) {
        selections.update((previous) => ({ ...previous, [currentSite]: next }));
        if (next) void loadBrowse(currentSite, "category", 1, "clear");
      }
      closeBrowseOverlay();
    });
  }

  function markCoverFailed(room: LiveRoomItem) {
    const key = coverKey(siteId(), room);
    failedCovers.update((current) => {
      if (current.has(key)) return current;
      const next = new Set(current);
      next.add(key);
      return next;
    });
  }

  function saveScroll(site: LiveSiteId, kind: LiveResultKind, revision: number, offset: number) {
    if (results[kind]()[site].revision === revision) scrollOffsets.set(`${kind}:${site}`, Math.max(0, offset));
  }

  return {
    siteId: (): LiveSiteId => siteId(),
    view: (): LiveBrowseView => view(),
    search: (): LiveSearchForm => search(),
    currentResults,
    selectedCategory,
    resultKind,
    failedCovers: (): ReadonlySet<string> => failedCovers(),
    defaultSaveFailed: (): boolean => defaultSaveFailed(),
    disabledSiteIds,
    settingsLoading,
    settingsErrorText,
    enabledSites,
    directory: () => directories()[siteId()] ?? EMPTY_CATEGORY_DIRECTORY,
    scrollTop: (site: LiveSiteId, kind: LiveResultKind) => scrollOffsets.get(`${kind}:${site}`) ?? 0,
    ensureLoaded,
    selectSite,
    reloadSites: sitePreferences.refetch,
    invalidateBilibili() {
      if (sitePreferences()?.defaultSite === "bilibili") initialRecommendations = undefined;
      const key = "browse:bilibili";
      activeInitialBrowses.delete(key);
      requestIds.set(key, (requestIds.get(key) ?? 0) + 1);
      scrollOffsets.delete(key);
      results.browse.update((current) => ({ ...current, bilibili: initialBrowseBySite().bilibili }));
    },
    updateDraft,
    changeScope,
    changeStatusFilter,
    submitSearch,
    clearSearch,
    openSearch,
    retryCategories: () => { void loadCategories(siteId()); },
    refresh,
    previousPage,
    nextPage,
    loadMore,
    openCategoryCatalog,
    closeBrowseOverlay,
    selectCategory,
    markCoverFailed,
    saveScroll,
  };
}

export type LiveBrowseSession = ReturnType<typeof createLiveBrowseSession>;
