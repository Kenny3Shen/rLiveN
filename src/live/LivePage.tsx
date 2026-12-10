import { cleanup, computed, effect, resource, signal, Text, untracked, View } from "nsh";
import { Settings, type LiveSitePreferences } from "rlive-native";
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
  coverKey,
  DEFAULT_LIVE_SITE_PREFERENCES,
  enabledLiveSiteOptions,
  errorMessage,
  firstEnabledLiveSiteId,
  initialBrowseBySite,
  initialCategoryBySite,
  isHistoryDatabaseMissingError,
  isLiveSiteEnabled,
  liveSiteCapabilities,
  parseDirectTarget,
  resolveCategorySelection,
  resolveInitialLiveSiteId,
  type BrowseBySite,
  type BrowseSnapshot,
  type CategoryBySite,
  type CategorySnapshot,
  type LiveBrowseView,
  type LiveSearchForm,
} from "./liveModel";
import { LiveBrowse } from "./LiveBrowse";
import { dismissLiveRoomPreview } from "./liveRoomPreview";
import { LiveRoomView } from "./LiveRoomView";
import { rememberLiveSearch } from "./liveSearchHistory";

export type LivePageProps = {
  api: LiveApi;
  follows?: AnchorFollowApi;
  recording?: RecordingController;
  target: LiveRoomTarget | null;
  onOpen: (target: LiveRoomTarget) => void;
  onBack: () => void;
  onBrowse?: () => void;
};

type LoadMode = "clear" | "keep";
type BrowseMode = Exclude<LiveBrowseView, "category">;
type BrowseKey = `${BrowseMode}:${LiveSiteId}`;

const EMPTY_SEARCH: LiveSearchForm = { draft: "", keyword: null, scope: "all", directError: null };

let pendingDefaultWrite = Promise.resolve();

export function LivePage(props: LivePageProps) {
  const siteId = signal<LiveSiteId>(DEFAULT_SITE_ID as LiveSiteId);
  const view = signal<LiveBrowseView>("browse");
  const search = signal(EMPTY_SEARCH);
  const recommendations = signal<BrowseBySite>(initialBrowseBySite());
  const searchResults = signal<BrowseBySite>(initialBrowseBySite());
  const browseMode = () => view() === "search" ? "search" : "browse";
  const currentResults = () => (browseMode() === "search" ? searchResults() : recommendations())[siteId()];
  const category = signal<CategoryBySite>(initialCategoryBySite());
  const failedCovers = signal<ReadonlySet<string>>(new Set());
  const defaultSaveFailed = signal(false);
  let canSaveDefault = false;
  let latestSelection = 0;
  const sitePreferences = resource(async () => {
    await pendingDefaultWrite;
    try {
      const preferences = await Settings.getLiveSitePreferences();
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
  const categoryRequestIds: Record<LiveSiteId, number> = {
    twitch: 0,
    youtube: 0,
    douyu: 0,
    huya: 0,
    douyin: 0,
    acfun: 0,
    bilibili: 0,
  };
  const categoryRoomRequestIds: Record<LiveSiteId, number> = {
    twitch: 0,
    youtube: 0,
    douyu: 0,
    huya: 0,
    douyin: 0,
    acfun: 0,
    bilibili: 0,
  };
  const scrollOffsets = new Map<BrowseKey, number>();
  let disposed = false;
  let initialSiteApplied = false;

  cleanup(() => {
    disposed = true;
    dismissLiveRoomPreview();
  });

  function updateCategory(
    targetSite: LiveSiteId,
    update: (current: CategorySnapshot) => CategorySnapshot,
  ) {
    category.update((current) => ({
      ...current,
      [targetSite]: update(current[targetSite]),
    }));
  }

  async function loadBrowse(
    targetSite: LiveSiteId,
    kind: BrowseMode,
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

    dismissLiveRoomPreview();
    const key: BrowseKey = `${kind}:${targetSite}`;
    const request = (requestIds.get(key) ?? 0) + 1;
    requestIds.set(key, request);
    if (mode === "clear") scrollOffsets.delete(key);

    const collection = kind === "search" ? searchResults : recommendations;
    const update = (next: (current: BrowseSnapshot) => BrowseSnapshot) => {
      collection.update((current) => ({ ...current, [targetSite]: next(current[targetSite]) }));
    };
    update((current) => ({
      ...current,
      keyword,
      scope,
      page,
      status: "loading",
      error: null,
      rooms: mode === "keep" ? current.rooms : [],
      hasMore: mode === "keep" ? current.hasMore : false,
    }));

    try {
      const target =
        keyword && scope === "room" && page === 1 && isDirectRoomInput(targetSite, keyword)
          ? parseDirectTarget(targetSite, keyword).target
          : null;
      const room = target ? await props.api.lookupRoom?.(target).catch(() => null) : null;
      if (disposed || request !== requestIds.get(key)) return;
      const result = room
        ? { items: [room], hasMore: false }
        : await props.api.browse(targetSite, keyword, page);
      if (disposed || request !== requestIds.get(key)) return;
      update((current) => ({
        ...current,
        keyword,
        scope,
        page,
        rooms:
          keyword && !room
            ? prepareSearchResults(result.items, keyword, scope, (item) => ({ ...item, siteId: targetSite }))
            : result.items,
        hasMore: result.hasMore,
        status: "ready",
        error: null,
      }));
    } catch (error) {
      if (disposed || request !== requestIds.get(key)) return;
      const message = errorMessage(error, "直播列表加载失败。");
      update((current) => {
        if (mode === "keep" && (current.rooms.length > 0 || current.hasMore)) {
          return {
            ...current,
            status: "ready",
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
    if (
      settingsFailed() ||
      !settingsLoaded() ||
      !isLiveSiteEnabled(targetSite, disabledSiteIds())
    ) {
      return;
    }
    const request = ++categoryRequestIds[targetSite];
    categoryRoomRequestIds[targetSite] += 1;
    updateCategory(targetSite, (current) => ({
      ...current,
      categoriesStatus: "loading",
      categoriesError: null,
      rooms: [],
      hasMore: false,
      status: "idle",
      error: null,
      loaded: false,
    }));

    try {
      const result = await props.api.categories(targetSite);
      if (disposed || request !== categoryRequestIds[targetSite]) return;
      const current = category()[targetSite];
      const parentId =
        current.parentId !== null && result.some((item) => item.id === current.parentId)
          ? current.parentId
          : (result[0]?.id ?? null);
      const parent = parentId ? (result.find((item) => item.id === parentId) ?? null) : null;
      const childId =
        parent &&
        current.childId !== null &&
        parent.children.some((item) => item.id === current.childId)
          ? current.childId
          : (parent?.children[0]?.id ?? null);
      const selectionChanged = parentId !== current.parentId || childId !== current.childId;
      if (selectionChanged) categoryRoomRequestIds[targetSite] += 1;

      updateCategory(targetSite, (snapshot) => ({
        ...snapshot,
        categories: result,
        categoriesStatus: "ready",
        categoriesError: null,
        categoriesLoaded: true,
        parentId,
        childId,
        ...(selectionChanged
          ? {
              page: 1,
              rooms: [],
              hasMore: false,
              status: "idle" as const,
              error: null,
              loaded: false,
            }
          : {}),
      }));

      const child = parent?.children.find((item) => item.id === childId) ?? null;
      if (child && (selectionChanged || (!current.loaded && current.status !== "loading"))) {
        void loadCategoryRooms(targetSite, child, 1, "clear");
      }
    } catch (error) {
      if (disposed || request !== categoryRequestIds[targetSite]) return;
      const message = errorMessage(error, "分类加载失败。");
      updateCategory(targetSite, (current) => ({
        ...current,
        categoriesStatus: "error",
        categoriesError: message,
        categoriesLoaded: false,
      }));
    }
  }

  async function loadCategoryRooms(
    targetSite: LiveSiteId,
    child: LiveSubCategory,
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
    dismissLiveRoomPreview();
    const request = ++categoryRoomRequestIds[targetSite];
    updateCategory(targetSite, (current) => ({
      ...current,
      childId: child.id,
      page,
      status: "loading",
      error: null,
      rooms: mode === "keep" ? current.rooms : [],
      hasMore: mode === "keep" ? current.hasMore : false,
    }));

    try {
      const result = await props.api.categoryRooms(targetSite, child, page);
      if (disposed || request !== categoryRoomRequestIds[targetSite]) return;
      updateCategory(targetSite, (current) => ({
        ...current,
        childId: child.id,
        page,
        rooms: result.items,
        hasMore: result.hasMore,
        status: "ready",
        error: null,
        loaded: true,
      }));
    } catch (error) {
      if (disposed || request !== categoryRoomRequestIds[targetSite]) return;
      const message = errorMessage(error, "分类直播加载失败。");
      updateCategory(targetSite, (current) => ({
        ...current,
        status: "error",
        error: message,
        rooms: mode === "keep" ? current.rooms : [],
        hasMore: mode === "keep" ? current.hasMore : false,
      }));
    }
  }

  function ensureCategory(targetSite: LiveSiteId) {
    const current = category()[targetSite];
    if (!current.categoriesLoaded) {
      if (current.categoriesStatus !== "loading") void loadCategories(targetSite);
      return;
    }
    if (current.status === "idle" && current.childId) {
      const selection = resolveCategorySelection(
        current.categories,
        current.parentId,
        current.childId,
      );
      if (selection.child) {
        void loadCategoryRooms(targetSite, selection.child, current.page, "clear");
      }
    }
  }

  effect(() => {
    const currentSite = siteId();
    const preferences = sitePreferences();
    if (preferences === undefined || settingsFailed()) return;
    const sites = enabledSites();
    if (sites.length === 0) return;

    if (!initialSiteApplied) {
      initialSiteApplied = true;
      if (props.target === null) {
        const initialSite = resolveInitialLiveSiteId(preferences);
        if (initialSite !== null && initialSite !== currentSite) {
          siteId.set(initialSite);
          return;
        }
      }
    }

    if (!sites.some((option) => option.id === currentSite)) {
      const fallback = firstEnabledLiveSiteId(preferences.disabledSiteIds);
      if (fallback !== null && fallback !== currentSite) {
        siteId.set(fallback);
        return;
      }
    }
    if (props.target !== null || view() === "category") return;
    if (view() === "search") {
      const query = search();
      if (!query.keyword || !liveSiteCapabilities(currentSite).keywordSearch) return;
      const current = searchResults()[currentSite];
      if (current.keyword !== query.keyword || current.scope !== query.scope) {
        untracked(() => { void loadBrowse(currentSite, "search", 1, "clear"); });
      }
      return;
    }
    if (recommendations()[currentSite].status === "idle") {
      untracked(() => { void loadBrowse(currentSite, "browse", 1, "clear"); });
    }
  });

  function selectSite(next: LiveSiteId) {
    if (next === siteId()) return;
    if (!enabledSites().some((option) => option.id === next)) return;
    dismissLiveRoomPreview();
    if (search().directError !== null) search.update((current) => ({ ...current, directError: null }));
    siteId.set(next);
    defaultSaveFailed.set(false);
    if (canSaveDefault) {
      const selection = ++latestSelection;
      pendingDefaultWrite = pendingDefaultWrite
        .then(() => Settings.setDefaultLiveSite(next))
        .catch(() => {
          if (!disposed && selection === latestSelection) defaultSaveFailed.set(true);
        });
    }
    if (view() === "category") {
      if (liveSiteCapabilities(next).categories) ensureCategory(next);
      else view.set("browse");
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
    void loadBrowse(siteId(), browseMode(), currentResults().page, "keep");
  }

  function previousPage() {
    const current = currentResults();
    if (current.page <= 1) return;
    void loadBrowse(siteId(), browseMode(), current.page - 1, "clear");
  }

  function nextPage() {
    const current = currentResults();
    if (!current.hasMore) return;
    void loadBrowse(siteId(), browseMode(), current.page + 1, "clear");
  }

  function openCategory() {
    const currentSite = siteId();
    dismissLiveRoomPreview();
    view.set("category");
    ensureCategory(currentSite);
  }

  function showRecommend() {
    dismissLiveRoomPreview();
    view.set("browse");
  }

  function selectCategoryParent(parentId: string) {
    const currentSite = siteId();
    const current = category()[currentSite];
    const parent = current.categories.find((item) => item.id === parentId) ?? null;
    if (!parent) return;
    dismissLiveRoomPreview();
    const child = parent.children[0] ?? null;
    categoryRoomRequestIds[currentSite] += 1;
    updateCategory(currentSite, (snapshot) => ({
      ...snapshot,
      parentId: parent.id,
      childId: child?.id ?? null,
      page: 1,
      rooms: [],
      hasMore: false,
      status: "idle",
      error: null,
      loaded: false,
    }));
    if (child) void loadCategoryRooms(currentSite, child, 1, "clear");
  }

  function selectCategoryChild(childId: string) {
    const currentSite = siteId();
    const current = category()[currentSite];
    const selection = resolveCategorySelection(current.categories, current.parentId, childId);
    if (!selection.child) return;
    dismissLiveRoomPreview();
    void loadCategoryRooms(currentSite, selection.child, 1, "clear");
  }

  function refreshCategory() {
    const currentSite = siteId();
    const current = category()[currentSite];
    if (!current.categoriesLoaded || current.categories.length === 0 || current.childId === null) {
      if (current.categoriesStatus !== "loading") void loadCategories(currentSite);
      return;
    }
    const selection = resolveCategorySelection(
      current.categories,
      current.parentId,
      current.childId,
    );
    if (!selection.child) {
      if (current.categoriesStatus !== "loading") void loadCategories(currentSite);
      return;
    }
    if (current.status !== "loading") {
      void loadCategoryRooms(currentSite, selection.child, current.page, "clear");
    }
  }

  function previousCategoryPage() {
    const currentSite = siteId();
    const current = category()[currentSite];
    if (current.page <= 1 || current.status === "loading") return;
    const selection = resolveCategorySelection(
      current.categories,
      current.parentId,
      current.childId,
    );
    if (selection.child) {
      void loadCategoryRooms(currentSite, selection.child, current.page - 1, "clear");
    }
  }

  function nextCategoryPage() {
    const currentSite = siteId();
    const current = category()[currentSite];
    if (!current.hasMore || current.status === "loading") return;
    const selection = resolveCategorySelection(
      current.categories,
      current.parentId,
      current.childId,
    );
    if (selection.child) {
      void loadCategoryRooms(currentSite, selection.child, current.page + 1, "clear");
    }
  }

  function openRoom(room: LiveRoomItem) {
    dismissLiveRoomPreview();
    props.onOpen({ siteId: siteId(), roomId: room.roomId });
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

  function saveScroll(site: LiveSiteId, kind: BrowseMode, offset: number) {
    scrollOffsets.set(`${kind}:${site}`, Math.max(0, offset));
  }

  function reloadSites() {
    void sitePreferences.refetch();
  }

  return (
    <View testID="live-page" class="min-h-0 flex-1 bg-background">
      <If when={props.target === null && defaultSaveFailed()}>
        <Text accessibilityLiveRegion="polite" class="px-5 py-2 text-sm text-muted-foreground">
          默认平台未保存，本次切换仍然有效。
        </Text>
      </If>
      <If when={props.target === null}>
        <LiveBrowse
          siteId={siteId}
          view={view}
          search={search}
          onOpenSearch={openSearch}
          state={currentResults}
          category={() => category()[siteId()]}
          scrollTop={(site, kind) => scrollOffsets.get(`${kind}:${site}`) ?? 0}
          failedCovers={failedCovers}
          lookupRoom={props.api.lookupRoom}
          follows={props.follows}
          preview={props.api.roomPreview}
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
          onOpenCategory={openCategory}
          onShowRecommend={showRecommend}
          onCategoryParentChange={selectCategoryParent}
          onCategoryChildChange={selectCategoryChild}
          onCategoryRefresh={refreshCategory}
          onCategoryPreviousPage={previousCategoryPage}
          onCategoryNextPage={nextCategoryPage}
          onOpenRoom={openRoom}
          onCoverError={markCoverFailed}
          onScroll={saveScroll}
        />
      </If>
      <If when={props.target !== null}>
        <LiveRoomView
          recording={props.recording}
          api={props.api}
          follows={props.follows}
          target={() => props.target as LiveRoomTarget}
          disabledSiteIds={disabledSiteIds}
          onOpenRoom={props.onOpen}
          onBack={props.onBack}
          onBrowse={props.onBrowse}
        />
      </If>
    </View>
  );
}
