import { batch, cleanup, computed, effect, platform, resource, signal, Text, untracked, View } from "nsh";
import { createNavStack, NavPage, NavStack } from "nsh/base";
import { BackHandler } from "nsh/mobile";
import { Settings } from "rlive-native";
import type { StartupRead } from "../settings/startupPreferences";
import {
  isDirectRoomInput,
  prepareSearchResults,
  type SearchScope,
} from "../shared/liveSearch";
import { DEFAULT_SITE_ID } from "../shared/siteId";
import type { AnchorFollowApi } from "../follow/types";
import type { RecordingController } from "../recording/recordingController";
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
  liveCategoryKey,
  liveSiteCapabilities,
  parseDirectTarget,
  resolveInitialLiveSiteId,
  type BrowseSnapshot,
  type CategoryDirectory,
  type LiveBrowseView,
  type LiveResultKind,
  type LiveSearchForm,
} from "./liveModel";
import { LiveBrowse } from "./LiveBrowse";
import { dismissLiveRoomPreview } from "./liveRoomPreview";
import type { LiveRoomPrefetch } from "./liveRoomPrefetch";
import { LiveRoomView } from "./LiveRoomView";
import type { RoomImage } from "./roomTransition";
import { rememberLiveSearch } from "./liveSearchHistory";

export type LivePageProps = {
  api: LiveApi;
  session?: ReturnType<typeof createLiveBrowseSession>;
  follows?: AnchorFollowApi;
  recording?: RecordingController;
  prefetch?: LiveRoomPrefetch;
  target: LiveRoomTarget | null;
  onOpen: (target: LiveRoomTarget, image?: RoomImage) => void;
  onBack: () => void;
  onBrowse?: () => void;
  onWindowFillChange?: (filled: boolean) => void;
};

type LoadMode = "clear" | "keep" | "append";
type BrowseKey = `${LiveResultKind}:${LiveSiteId}`;

const EMPTY_SEARCH: LiveSearchForm = { draft: "", keyword: null, scope: "all", directError: null };

let pendingDefaultWrite: Promise<void> | undefined;

export function createLiveBrowseSession(api: LiveApi, startup?: StartupRead) {
  const siteId = signal<LiveSiteId>(DEFAULT_SITE_ID as LiveSiteId);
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
  const resultKind = (): LiveResultKind => view() === "search" ? "search" : selectedCategory() ? "category" : "browse";
  const currentResults = () => results[resultKind()]()[siteId()];
  const failedCovers = signal<ReadonlySet<string>>(new Set());
  const defaultSaveFailed = signal(false);
  let canSaveDefault = false;
  let latestSelection = 0;
  let initialRooms: { site: string; rooms: LiveRoomItem[]; hasMore: boolean } | undefined;
  const sitePreferences = resource(async () => {
    const first = startup;
    startup = undefined;
    initialRooms = undefined;
    if (pendingDefaultWrite) await pendingDefaultWrite;
    try {
      const saved = first && !pendingDefaultWrite ? await first : null;
      const preferences = saved?.liveSites ?? await Settings.getLiveSitePreferences();
      if (saved?.recommendations?.items.length) {
        initialRooms = {
          site: preferences.defaultSite,
          rooms: saved.recommendations.items.map((item) => ({ ...item, liveStatus: item.liveStatus ?? null })),
          hasMore: saved.recommendations.hasMore,
        };
      }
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
  const scrollOffsets = new Map<BrowseKey, number>();
  let disposed = false;
  let initialSiteApplied = false;

  cleanup(() => {
    disposed = true;
  });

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
    const cached = kind === "browse" && previous.status === "idle" && initialRooms?.site === targetSite
      ? initialRooms : undefined;
    initialRooms = undefined;
    const previousRooms = mode === "append" ? previous.rooms : [];
    const expired = () => disposed || request !== requestIds.get(key);
    update((current) => ({
      ...current,
      keyword,
      scope,
      page: mode === "clear" ? page : current.page,
      status: mode === "append" ? "loading-more" : "loading",
      error: null,
      rooms: cached?.rooms ?? (mode === "clear" ? [] : current.rooms),
      hasMore: cached?.hasMore ?? (mode === "clear" ? false : current.hasMore),
    }));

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
      let rooms = appendLiveRooms(previousRooms, keyword && !room
        ? prepareSearchResults(result.items, keyword, scope, (item) => ({ ...item, siteId: targetSite }))
        : result.items);
      if (mode === "append" && result.hasMore && rooms === previousRooms) {
        page += 1;
        result = await readPage(page);
        if (expired()) return;
        rooms = appendLiveRooms(previousRooms, result.items);
      }
      const resetScroll = !cached && kind !== "search" && mode !== "append";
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
        if (mode === "keep" && (current.rooms.length > 0 || current.hasMore)) {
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
    }
  }

  async function loadCategories(targetSite: LiveSiteId) {
    const current = directories()[targetSite];
    if (current?.status === "loading" || !liveSiteCapabilities(targetSite).categories) return;
    const update = (next: CategoryDirectory) => {
      if (!disposed) directories.update((previous) => ({ ...previous, [targetSite]: next }));
    };
    update({ items: [], status: "loading", error: null });
    try {
      update({ items: await api.categories(targetSite), status: "ready", error: null });
    } catch (error) {
      update({ items: [], status: "error", error: errorMessage(error, "分类加载失败。") });
    }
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
    if (inRoom) return;
    const activeView = view();
    if (activeView !== "search" && !(currentSite in directories())) {
      untracked(() => { void loadCategories(currentSite); });
    }
    if (activeView === "catalog") return;
    const kind = resultKind();
    if (kind === "search") {
      const query = search();
      if (!query.keyword || !liveSiteCapabilities(currentSite).keywordSearch) return;
      const current = results.search()[currentSite];
      if (current.keyword !== query.keyword || current.scope !== query.scope) {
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

  return {
    invalidateBilibili() {
      if (initialRooms?.site === "bilibili") initialRooms = undefined;
      const key = "browse:bilibili";
      requestIds.set(key, (requestIds.get(key) ?? 0) + 1);
      scrollOffsets.delete(key);
      results.browse.update((current) => ({ ...current, bilibili: initialBrowseBySite().bilibili }));
    },
    siteId, view, search, results, directories, selections, selectedCategory, resultKind, currentResults,
    failedCovers, defaultSaveFailed, disabledSiteIds, settingsLoaded, settingsLoading, settingsErrorText,
    enabledSites, scrollOffsets, ensureLoaded, selectSite, loadBrowse, loadCategories, reloadSites: sitePreferences.refetch,
  };
}

export function LivePage(props: LivePageProps) {
  const {
    siteId, view, search, results, directories, selections, selectedCategory, resultKind, currentResults,
    failedCovers, defaultSaveFailed, disabledSiteIds, settingsLoaded, settingsLoading, settingsErrorText,
    enabledSites, scrollOffsets, ensureLoaded, selectSite, loadBrowse, loadCategories, reloadSites,
  } = props.session ?? createLiveBrowseSession(props.api);

  effect(() => ensureLoaded(props.target !== null));
  effect(() => {
    if (platform.os !== "android" || props.target !== null) return;
    return BackHandler.on("press", () => {
      if (view() !== "browse") {
        closeBrowseOverlay();
        return true;
      }
      if (selectedCategory() !== null) {
        selectCategory(null);
        return true;
      }
      return false;
    });
  });
  cleanup(dismissLiveRoomPreview);

  function updateDraft(value: string) {
    search.update((current) => ({ ...current, draft: value, directError: null }));
  }

  function changeScope(scope: SearchScope) {
    const current = search();
    if (scope !== current.scope) {
      search.set({ ...current, scope, draft: current.keyword ?? current.draft, directError: null });
    }
  }

  function submitSearch(reusedKeyword?: string) {
    if (!liveSiteCapabilities(siteId()).keywordSearch) return;
    const current = search();
    const keyword = (reusedKeyword ?? current.draft).trim();
    if (!keyword) return;
    if (reusedKeyword === undefined) rememberLiveSearch(keyword);
    search.set({ ...current, draft: keyword, keyword, directError: null });
  }

  function clearSearch() {
    search.set(EMPTY_SEARCH);
  }

  function openSearch() {
    dismissLiveRoomPreview();
    clearSearch();
    view.set("search");
  }

  function openDirect() {
    const currentSite = siteId();
    if (!settingsLoaded() || !isLiveSiteEnabled(currentSite, disabledSiteIds())) {
      return;
    }
    dismissLiveRoomPreview();
    const parsed = parseDirectTarget(currentSite, search().draft);
    if (!parsed.target) {
      search.update((current) => ({ ...current, directError: parsed.error }));
      return;
    }
    search.update((current) => ({ ...current, directError: null }));
    props.onOpen(parsed.target);
  }

  function refreshBrowse() {
    const kind = resultKind();
    if (currentResults().status === "loading" || currentResults().status === "loading-more") return;
    if (kind !== "search" && directories()[siteId()]?.status === "error") void loadCategories(siteId());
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
    if (props.target !== null || view() !== "browse" || site !== siteId() || kind !== resultKind()) return;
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

  function openRoom(room: LiveRoomItem, image?: RoomImage) {
    dismissLiveRoomPreview();
    props.onOpen({ siteId: siteId(), roomId: room.roomId }, image);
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

  function browsePage() {
    return (
      <NavPage headerVisible={false} testID="live-browse-page" class="flex-1 bg-background">
        <If when={defaultSaveFailed()}>
          <Text accessibilityLiveRegion="polite" class="px-5 py-2 text-sm text-muted-foreground">
            默认平台未保存，本次切换仍然有效。
          </Text>
        </If>
        <LiveBrowse
          active={() => props.target === null}
          siteId={siteId}
          view={view}
          search={search}
          onOpenSearch={openSearch}
          state={currentResults}
          kind={resultKind}
          directory={() => directories()[siteId()] ?? EMPTY_CATEGORY_DIRECTORY}
          selectedCategory={selectedCategory}
          scrollTop={(site, kind) => scrollOffsets.get(`${kind}:${site}`) ?? 0}
          failedCovers={failedCovers}
          lookupRoom={props.api.lookupRoom}
          follows={props.follows}
          preview={props.api.roomPreview}
          prefetch={props.prefetch}
          sites={enabledSites}
          sitesLoading={settingsLoading}
          sitesError={settingsErrorText}
          onRetrySites={reloadSites}
          onSiteChange={selectSite}
          onDraftChange={updateDraft}
          onScopeChange={changeScope}
          onSearch={() => submitSearch()}
          onReuseSearch={submitSearch}
          onClearSearch={clearSearch}
          onDirectOpen={openDirect}
          onRefresh={refreshBrowse}
          onPreviousPage={previousPage}
          onNextPage={nextPage}
          onLoadMore={loadMore}
          onOpenCategoryCatalog={openCategoryCatalog}
          onCloseOverlay={closeBrowseOverlay}
          onCategorySelect={selectCategory}
          onCategoryRetry={() => void loadCategories(siteId())}
          onOpenRoom={openRoom}
          onCoverError={markCoverFailed}
          onScroll={saveScroll}
        />
      </NavPage>
    );
  }

  function roomPage(inStack: boolean) {
    const initial = props.target;
    if (!initial) return null;
    const target = computed((last: LiveRoomTarget | undefined): LiveRoomTarget => props.target ?? last ?? initial);
    return (
      <LiveRoomView
        inStack={inStack}
        recording={props.recording}
        api={props.api}
        follows={props.follows}
        prefetch={props.prefetch}
        target={target}
        disabledSiteIds={disabledSiteIds}
        onOpenRoom={props.onOpen}
        onBack={props.onBack}
        onBrowse={props.onBrowse}
        onWindowFillChange={props.onWindowFillChange}
      />
    );
  }

  function browseStack() {
    const stack = createNavStack<"browse" | "room">(["browse"]);
    const inRoom = computed(() => props.target !== null);
    effect(() => {
      if (inRoom()) stack.push("room");
      else if (untracked(stack.routes).length > 1) stack.pop();
    });
    return (
      <NavStack state={stack} testID="live-stack" class="min-h-0 flex-1">
        {(route) => route === "browse" ? browsePage() : roomPage(true)}
      </NavStack>
    );
  }

  const hasBrowsed = computed((previous: boolean | undefined): boolean => !!previous || props.target === null);
  return (
    <View testID="live-page" class="min-h-0 flex-1 bg-background">
      <If when={hasBrowsed()} else={roomPage(false)}>
        {browseStack()}
      </If>
    </View>
  );
}
