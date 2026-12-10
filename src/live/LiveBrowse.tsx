import { cleanup, effect, Image, List, reduceMotion, signal, Text, untracked, Video, View, windowSize } from "nsh";
import type { ContextMenuEvent, InputRef, ViewRef } from "nsh";
import { Select } from "nsh/base";
import type { SearchScope } from "../shared/liveSearch";
import type { AnchorFollowApi } from "../follow/types";
import type { LiveApi, LiveRoomItem, LiveRoomPreviewApi, LiveSiteId } from "./types";
import {
  LIVE_SITE_LABELS,
  coverKey,
  formatOnline,
  liveSiteCapabilities,
  resolveCategorySelection,
  roomKey,
  searchInputPlaceholder,
  type BrowseSnapshot,
  type CategorySnapshot,
  type LiveBrowseView,
  type LiveSearchForm,
  type LiveSiteOption,
} from "./liveModel";
import { Badge, Button, EmptyState, FloatingAction, Icon, IconButton, PageHeader } from "../ui";
import { LiveSiteSwitcher } from "./LiveSiteSwitcher";
import { LiveSearchBar } from "./LiveSearchBar";
import { createLiveRoomCardActions } from "./liveRoomCardActions";
import {
  requestLiveRoomPreview,
  type LiveRoomPreviewHandle,
} from "./liveRoomPreview";

const SKELETON_ITEMS = Array.from({ length: 12 }, (_, index) => index);
const SELECT_POPUP_CLASS =
  "min-w-48 rounded-(--radius) border border-border bg-popover p-1 shadow-lg";
const SELECT_ITEM_CLASS =
  "rounded-lg px-2.5 py-2 text-sm text-popover-foreground hover:bg-muted focus:bg-muted selected:bg-muted selected:font-medium";

function roomGridColumns(): number {
  const { width } = windowSize();
  return width >= 1280 ? 6 : width >= 1024 ? 5 : 4;
}

function browseTitle(snapshot: BrowseSnapshot): string {
  return snapshot.keyword ? `搜索“${snapshot.keyword}”` : "推荐直播";
}

function browseEmptyState(snapshot: BrowseSnapshot): {
  title: string;
  description: string;
  action: "clear" | "refresh";
} {
  if (snapshot.keyword) {
    if (snapshot.hasMore || snapshot.page > 1) {
      return {
        title: "没有找到相关直播",
        description: "本页没有匹配结果，可翻页继续查看，或换一个关键词。",
        action: "clear",
      };
    }
    return {
      title: "没有找到相关直播",
      description: "试试更短的关键词或其他搜索范围。",
      action: "clear",
    };
  }
  return {
    title: "暂时没有推荐直播",
    description: "刷新列表或稍后再看看。",
    action: "refresh",
  };
}

function LiveRoomSkeleton(props: { testID: string; accessibilityLabel: string }) {
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityLiveRegion="polite"
      class="grid gap-x-3 gap-y-4 px-px"
      style={{ gridTemplateColumns: `repeat(${roomGridColumns()}, minmax(0, 1fr))` }}
    >
      <Each of={SKELETON_ITEMS}>
        {() => (
          <View class="animate-pulse flex-col overflow-hidden rounded-[16.8px] bg-card ring-1 ring-border-subtle motion-reduce:animate-none">
            <View class="w-full bg-muted" style={{ aspectRatio: "16 / 9" }} />
            <View class="gap-2 px-2 pb-2.5 pt-2">
              <View class="h-3.5 w-4/5 rounded-full bg-muted" />
              <View class="h-3 w-1/2 rounded-full bg-muted" />
            </View>
          </View>
        )}
      </Each>
    </View>
  );
}

function LiveRoomResults(props: {
  siteId: LiveSiteId;
  label: string;
  rooms: LiveRoomItem[];
  failedCovers: () => ReadonlySet<string>;
  onCoverError: (room: LiveRoomItem) => void;
  onOpenRoom: (room: LiveRoomItem) => void;
  lookupRoom?: LiveApi["lookupRoom"];
  follows?: AnchorFollowApi;
  preview?: LiveRoomPreviewApi;
  scrollTop?: number;
  onScroll?: (offset: number) => void;
}) {
  let lastScrollOffset = props.scrollTop ?? 0;
  let viewportRef: ViewRef | null = null;
  let hoveredCover: ViewRef | null = null;
  let previewHandle: LiveRoomPreviewHandle | null = null;
  let previewVersion = 0;
  const cardActions = createLiveRoomCardActions(props);
  const mediaLoaded = signal(false);
  const previewLayer = signal<{
    url: string;
    left: number;
    top: number;
    width: number;
    height: number;
    audience: string | null;
  } | null>(null);

  function stopPreview(cover?: ViewRef) {
    if (cover && cover !== hoveredCover) return;
    previewVersion += 1;
    hoveredCover = null;
    previewHandle?.stop();
    previewHandle = null;
    previewLayer.set(null);
    mediaLoaded.set(false);
  }

  function startPreview(cover: ViewRef, room: LiveRoomItem, audience: string | null) {
    const api = props.preview;
    const viewport = viewportRef;
    if (
      !api || !viewport || room.liveStatus === false || reduceMotion() ||
      hoveredCover === cover || cardActions.menuOpen()
    ) return;
    stopPreview();
    hoveredCover = cover;
    const version = previewVersion;
    previewHandle = requestLiveRoomPreview({
      api,
      siteId: props.siteId,
      roomId: room.roomId,
      onSnapshot: (url) => {
        if (version !== previewVersion) return;
        if (!url) {
          hoveredCover = null;
          previewHandle = null;
          previewLayer.set(null);
          mediaLoaded.set(false);
          return;
        }
        void Promise.all([viewport.measure(), cover.measure()]).then(([area, target]) => {
          if (version !== previewVersion || hoveredCover !== cover) return;
          if (!area || !target || target.bounds.size.width <= 0 || target.bounds.size.height <= 0) {
            stopPreview(cover);
            return;
          }
          previewLayer.set({
            url,
            left: target.pagePosition.x - area.pagePosition.x,
            top: target.pagePosition.y - area.pagePosition.y,
            width: target.bounds.size.width,
            height: target.bounds.size.height,
            audience,
          });
        }).catch(() => {
          if (version === previewVersion) stopPreview(cover);
        });
      },
    });
  }

  function stopPreviewForUrl(url: string) {
    if (previewLayer()?.url === url) stopPreview();
  }

  cleanup(() => stopPreview());
  effect(() => {
    if (reduceMotion()) stopPreview();
  });
  effect(() => {
    props.siteId;
    props.rooms;
    untracked(cardActions.reset);
  });

  return (
    <View
      ref={(node) => { viewportRef = node; }}
      class="relative min-h-0 flex-1 overflow-hidden"
      onLayout={() => { if (previewHandle) stopPreview(); }}
    >
      <List
        testID="live-room-list"
        accessibilityLabel={props.label}
        each={props.rooms}
        keyExtractor={roomKey}
        numColumns={roomGridColumns()}
        estimatedItemSize={164}
        class="min-h-0 flex-1"
        contentStyle={{ columnGap: 12, rowGap: 16, paddingHorizontal: 1, paddingTop: 1, paddingBottom: 16 }}
        contentOffset={props.scrollTop === undefined ? undefined : { y: props.scrollTop }}
        onScroll={(event) => {
          const offset = event.offset.y;
          if (Math.abs(offset - lastScrollOffset) > 0.5) {
            lastScrollOffset = offset;
            stopPreview();
            cardActions.reset();
          }
          props.onScroll?.(offset);
        }}
      >
        {(room) => (
          <LiveRoomCard
            siteId={props.siteId}
            room={room}
            failed={() => props.failedCovers().has(coverKey(props.siteId, room()))}
            onPreviewEnter={startPreview}
            onPreviewLeave={stopPreview}
            onCoverError={() => props.onCoverError(room())}
            onOpen={() => props.onOpenRoom(room())}
            onContextMenu={(event) => {
              const selected = room();
              stopPreview();
              cardActions.open({ siteId: props.siteId, roomId: selected.roomId }, selected, event.pagePosition);
            }}
          />
        )}
      </List>
      <If when={previewLayer()}>
        {(layer) => (
          <View
            accessible={false}
            accessibilityElementsHidden
            class="absolute z-10 overflow-hidden rounded-t-[16.8px]"
            style={{
              left: layer().left,
              top: layer().top,
              width: layer().width,
              height: layer().height,
              pointerEvents: "none",
            }}
          >
            <Video
              src={layer().url}
              paused={false}
              muted
              volume={0}
              controls={false}
              focusable={false}
              testID="live-room-preview-video"
              class="size-full object-cover"
              style={{ pointerEvents: "none" }}
              onLoad={() => {
                if (previewLayer()?.url === layer().url) mediaLoaded.set(true);
              }}
              onProgress={(event) => {
                if (previewLayer()?.url === layer().url) {
                  previewHandle?.updateMediaTime(event.currentTime);
                }
              }}
              onError={() => stopPreviewForUrl(layer().url)}
              onEnd={() => stopPreviewForUrl(layer().url)}
            />
            <If when={mediaLoaded() ? layer().audience : null}>
              {(label) => (
                <View class="absolute bottom-2 right-2">
                  <Badge label={label()} />
                </View>
              )}
            </If>
          </View>
        )}
      </If>
      <If when={cardActions.notice()}>
        {(notice) => (
          <View
            class={`absolute bottom-4 right-4 z-20 max-w-[28rem] rounded-(--radius) border bg-popover px-3 py-2 shadow-md ${notice().failed ? "border-destructive/45" : "border-border"}`}
            style={{ pointerEvents: "none" }}
          >
            <Text
              testID="live-card-action-result"
              role={notice().failed ? "alert" : undefined}
              accessibilityLiveRegion={notice().failed ? "assertive" : "polite"}
              class={`text-sm ${notice().failed ? "text-destructive" : "text-popover-foreground"}`}
            >
              {notice().text}
            </Text>
          </View>
        )}
      </If>
    </View>
  );
}

function LivePager(props: {
  page: number;
  hasMore: boolean;
  loading: boolean;
  onPrevious: () => void;
  onNext: () => void;
}) {
  return (
    <View class="flex-row items-center justify-center gap-3 border-t border-border-subtle pt-3">
      <Button
        label="上一页"
        size="sm"
        disabled={props.loading || props.page <= 1}
        accessibilityLabel="上一页直播结果"
        testID="live-page-prev"
        onPress={props.onPrevious}
      />
      <Text class="text-sm font-medium text-foreground">第 {props.page} 页</Text>
      <Button
        label="下一页"
        size="sm"
        disabled={props.loading || !props.hasMore}
        accessibilityLabel="下一页直播结果"
        testID="live-page-next"
        onPress={props.onNext}
      />
    </View>
  );
}

export function LiveBrowse(props: {
  siteId: () => LiveSiteId;
  view: () => LiveBrowseView;
  search: () => LiveSearchForm;
  onOpenSearch: () => void;
  state: () => BrowseSnapshot;
  category: () => CategorySnapshot;
  scrollTop: (site: LiveSiteId, kind: "browse" | "search") => number;
  failedCovers: () => ReadonlySet<string>;
  lookupRoom?: LiveApi["lookupRoom"];
  follows?: AnchorFollowApi;
  preview?: LiveRoomPreviewApi;
  sites: () => ReadonlyArray<LiveSiteOption>;
  sitesLoading: () => boolean;
  sitesError: () => string | null;
  onRetrySites: () => void;
  onSiteChange: (siteId: LiveSiteId) => void;
  onDraftChange: (value: string) => void;
  onScopeChange: (scope: SearchScope) => void;
  onSearch: () => void;
  onReuseSearch: (keyword: string) => void;
  onClearSearch: () => void;
  onDirectOpen: () => void;
  onRefresh: () => void;
  onPreviousPage: () => void;
  onNextPage: () => void;
  onOpenCategory: () => void;
  onShowRecommend: () => void;
  onCategoryParentChange: (parentId: string) => void;
  onCategoryChildChange: (childId: string) => void;
  onCategoryRefresh: () => void;
  onCategoryPreviousPage: () => void;
  onCategoryNextPage: () => void;
  onOpenRoom: (room: LiveRoomItem) => void;
  onCoverError: (room: LiveRoomItem) => void;
  onScroll: (site: LiveSiteId, kind: "browse" | "search", offset: number) => void;
}) {
  const siteLabel = () => LIVE_SITE_LABELS[props.siteId()];
  const capabilities = () => liveSiteCapabilities(props.siteId());
  const hasBrowsableSites = () =>
    !props.sitesLoading() &&
    props.sitesError() === null &&
    props.sites().length > 0;
  const snapshot = () => props.state();
  const searchOpen = () => props.view() === "search";
  const hasQuery = () => capabilities().keywordSearch && props.search().keyword !== null;
  const loading = () => snapshot().status === "loading";
  const showingResults = () => !searchOpen() || (
    hasQuery() && snapshot().keyword === props.search().keyword && snapshot().scope === props.search().scope
  );
  const resultIdentity = () => ({ site: props.siteId(), kind: searchOpen() ? "search" as const : "browse" as const });
  const showList = () => snapshot().rooms.length > 0;
  const paginateEmptyPage = () =>
    snapshot().status === "ready" &&
    !showList() &&
    (snapshot().hasMore || snapshot().page > 1);
  const categorySnapshot = () => props.category();
  const categoryLoading = () => categorySnapshot().status === "loading";
  const categoriesLoading = () => categorySnapshot().categoriesStatus === "loading";
  const categorySelection = () =>
    resolveCategorySelection(
      categorySnapshot().categories,
      categorySnapshot().parentId,
      categorySnapshot().childId,
    );
  const selectedChild = () => categorySelection().child;
  const parentItems = () =>
    categorySnapshot().categories.map((category) => ({
      value: category.id,
      title: category.name,
    }));
  const childItems = () =>
    (categorySelection().parent?.children ?? []).map((child) => ({
      value: child.id,
      title: child.name,
    }));
  const parentTitle = () =>
    categorySelection().parent?.name ?? (categoriesLoading() ? "正在加载分类" : "选择大类");
  const childTitle = () =>
    selectedChild()?.name ?? (categoriesLoading() ? "正在加载分类" : "选择子分类");
  const categoryTitle = () =>
    categorySnapshot().categoriesLoaded ? (selectedChild()?.name ?? "分类直播") : "分类直播";
  let searchInput: InputRef | null = null;
  let restoreSearchFocus = false;
  cleanup(() => { restoreSearchFocus = false; });

  function closeSearch() {
    restoreSearchFocus = true;
    props.onShowRecommend();
  }

  function clearResults() {
    props.onClearSearch();
    searchInput?.focus();
  }

  function attachSearchButton(node: ViewRef | null) {
    if (!node || !restoreSearchFocus) return;
    void node.measure().then((layout) => {
      if (!layout || !restoreSearchFocus || props.view() !== "browse") return;
      restoreSearchFocus = false;
      node.focus();
    });
  }

  return (
    <View testID="live-browse" class="relative min-h-0 flex-1 bg-background">
      <PageHeader
        leading={props.view() !== "browse" ? (
          <IconButton
            icon="arrow-left"
            label="返回推荐直播"
            size="iconSm"
            tone="foreground"
            class="rounded-(--radius)"
            testID={searchOpen() ? "live-search-back" : "live-category-recommend"}
            onPress={searchOpen() ? closeSearch : props.onShowRecommend}
          />
        ) : undefined}
        trailing={hasBrowsableSites() && props.view() === "browse" ? (
          <IconButton
            icon="search"
            label="搜索主播、房间号、标题"
            size="iconSm"
            tone="foreground"
            class="rounded-(--radius)"
            testID="live-search-open"
            viewRef={attachSearchButton}
            onPress={props.onOpenSearch}
          />
        ) : undefined}
      >
        <If when={hasBrowsableSites()}>
          <LiveSiteSwitcher sites={props.sites} selected={props.siteId} onSelect={props.onSiteChange} />
        </If>
      </PageHeader>

      <If when={props.view() === "browse" && hasBrowsableSites() && capabilities().categories}>
        <View class="mx-auto h-[49px] w-full max-w-[1600px] shrink-0 flex-row items-center justify-between border-b border-border-subtle px-5">
          <View class="h-7 shrink-0 justify-center rounded-[9.6px] bg-primary px-2.5">
            <Text class="text-[12.8px] font-medium leading-[19.2px] text-primary-foreground">推荐</Text>
          </View>
          <IconButton
            icon="panels"
            label="全部分类"
            size="iconSm"
            testID="live-category-open"
            onPress={props.onOpenCategory}
          />
        </View>
      </If>

      <View class="mx-auto w-full max-w-[1600px] flex-col gap-4 pl-5 pr-[30px] pt-4">
        <If when={searchOpen() && hasBrowsableSites()}>
          <View class="mx-auto w-full max-w-3xl pt-1">
            <LiveSearchBar
              siteId={props.siteId}
              draft={() => props.search().draft}
              scope={() => props.search().scope}
              hasQuery={hasQuery}
              siteLabel={siteLabel}
              placeholder={() => searchInputPlaceholder(props.siteId())}
              keywordSearch={() => capabilities().keywordSearch}
              onDraftChange={props.onDraftChange}
              onScopeChange={props.onScopeChange}
              onSearch={props.onSearch}
              onDirectOpen={props.onDirectOpen}
              onReuseSearch={props.onReuseSearch}
              inputRef={(node) => { searchInput = node; }}
            />
          </View>
        </If>

        <If
          when={
            searchOpen() &&
            hasBrowsableSites() &&
            props.search().directError
          }
        >
          {(message) => (
            <Text
              testID="live-direct-error"
              accessibilityLiveRegion="polite"
              class="mx-auto w-full max-w-3xl text-sm text-destructive"
            >
              {message()}
            </Text>
          )}
        </If>

        <If when={props.view() !== "category" && hasBrowsableSites()}>
          <If when={showingResults() && snapshot().status === "ready" && snapshot().error}>
            {(message) => (
              <View
                testID="live-browse-warning"
                class="flex-row items-center gap-2 rounded-(--radius) border border-border bg-card px-3 py-2"
              >
                <Icon name="live" size={16} tone="muted" />
                <Text
                  accessibilityLiveRegion="polite"
                  class="min-w-0 flex-1 text-sm text-muted-foreground"
                >
                  刷新失败：{message()} 仍在显示上次结果。
                </Text>
                <Button
                  label="重试"
                  variant="ghost"
                  size="sm"
                  accessibilityLabel="重试刷新直播列表"
                  testID="live-browse-warning-retry"
                  onPress={props.onRefresh}
                />
              </View>
            )}
          </If>
        </If>

        <If
          when={
            props.view() === "category" &&
            capabilities().categories &&
            hasBrowsableSites()
          }
        >
          <View
            testID="live-category-toolbar"
            class="flex-row flex-wrap items-end gap-3"
          >
            <View class="w-48 flex-col gap-1">
              <Text class="text-sm font-medium text-foreground">直播大类</Text>
              <Select
                items={parentItems()}
                value={categorySnapshot().parentId}
                onChange={({ value }) => {
                  if (value !== null) props.onCategoryParentChange(value);
                }}
                disabled={
                  categoriesLoading() ||
                  categorySnapshot().categoriesStatus === "error" ||
                  categorySnapshot().categories.length === 0
                }
                accessibilityLabel="直播大类"
                testID="live-category-parent"
                offset={4}
                popupClass={SELECT_POPUP_CLASS}
                backdropClass="bg-background/45"
                itemClass={SELECT_ITEM_CLASS}
                trigger={
                  <View class="h-9 w-full flex-row items-center gap-2 rounded-(--radius) border border-border bg-background px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring">
                    <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                      {parentTitle()}
                    </Text>
                    <Icon name="chevron-down" size={14} />
                  </View>
                }
              />
            </View>
            <View class="w-48 flex-col gap-1">
              <Text class="text-sm font-medium text-foreground">直播子分类</Text>
              <Select
                items={childItems()}
                value={categorySnapshot().childId}
                onChange={({ value }) => {
                  if (value !== null) props.onCategoryChildChange(value);
                }}
                disabled={
                  categoriesLoading() ||
                  categorySelection().parent === null ||
                  childItems().length === 0
                }
                accessibilityLabel="直播子分类"
                testID="live-category-child"
                offset={4}
                popupClass={SELECT_POPUP_CLASS}
                backdropClass="bg-background/45"
                itemClass={SELECT_ITEM_CLASS}
                trigger={
                  <View class="h-9 w-full flex-row items-center gap-2 rounded-(--radius) border border-border bg-background px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring">
                    <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                      {childTitle()}
                    </Text>
                    <Icon name="chevron-down" size={14} />
                  </View>
                }
              />
            </View>
            <Button
              label="刷新分类"
              variant="ghost"
              size="sm"
              loading={
                categoriesLoading() || (categoryLoading() && !categorySnapshot().rooms.length)
              }
              disabled={categoriesLoading() || categoryLoading()}
              accessibilityLabel="刷新分类直播"
              testID="live-category-refresh"
              onPress={props.onCategoryRefresh}
            />
          </View>

          <View class="flex-row flex-wrap items-center gap-x-3 gap-y-1">
            <Text class="text-base font-semibold text-foreground">{categoryTitle()}</Text>
            <Text testID="live-page-status" class="text-sm text-muted-foreground">
              第 {categorySnapshot().page} 页
            </Text>
            <If when={categorySnapshot().categoriesLoaded && categorySnapshot().rooms.length > 0}>
              <Text class="text-sm text-muted-foreground">
                本页 {categorySnapshot().rooms.length} 场直播
              </Text>
            </If>
            <If
              when={
                categorySnapshot().categoriesLoaded &&
                categoryLoading() &&
                categorySnapshot().rooms.length > 0
              }
            >
              <Text accessibilityLiveRegion="polite" class="text-sm text-primary">
                正在更新
              </Text>
            </If>
          </View>
        </If>
      </View>

      <View class="mx-auto min-h-0 w-full max-w-[1600px] flex-1 flex-col gap-3 pb-5 pl-5 pr-[30px]">
        <If when={hasBrowsableSites() && searchOpen() && !hasQuery()}>
          <View class="mt-5 min-h-56 items-center justify-center gap-2" accessibilityLiveRegion="polite">
            <View class="mb-2 size-8 items-center justify-center rounded-(--radius) bg-muted">
              <Icon name="search" size={16} tone="foreground" />
            </View>
            <Text class="text-sm font-medium text-foreground">
              {capabilities().keywordSearch ? "输入关键词开始搜索" : "输入房间号或直播间链接"}
            </Text>
            <If when={capabilities().keywordSearch}>
              <Text class="text-sm text-muted-foreground">可按主播、房间号或标题查找直播间。</Text>
            </If>
          </View>
        </If>
        <If when={hasBrowsableSites() && props.view() !== "category" && showingResults()}>
          <If when={loading() && !showList()}>
            <LiveRoomSkeleton testID="live-browse-loading" accessibilityLabel="正在加载直播列表" />
          </If>

          <If when={snapshot().status === "error" && !showList() && snapshot().error}>
            {(message) => (
              <EmptyState
                testID="live-browse-error"
                title="无法加载直播列表"
                description={`${message()} 请检查网络或平台状态后重试。`}
                icon="live"
                action={
                  <Button
                    label="重试"
                    size="sm"
                    accessibilityLabel="重试加载直播列表"
                    testID="live-browse-retry"
                    onPress={props.onRefresh}
                  />
                }
              />
            )}
          </If>

          <If when={snapshot().status === "ready" && !showList()}>
            {() => {
              const empty = () => browseEmptyState(snapshot());
              return (
                <EmptyState
                  testID="live-browse-empty"
                  title={empty().title}
                  description={empty().description}
                  icon="live"
                  action={
                    <Button
                      label={empty().action === "clear" ? "清除搜索" : "刷新"}
                      size="sm"
                      accessibilityLabel={
                        empty().action === "clear" ? "清除搜索结果" : "刷新推荐直播"
                      }
                      testID={
                        empty().action === "clear"
                          ? "live-browse-empty-clear"
                          : "live-browse-empty-refresh"
                      }
                      onPress={empty().action === "clear" ? clearResults : props.onRefresh}
                    />
                  }
                />
              );
            }}
          </If>

          <If when={showList()}>
            <Each of={[resultIdentity()]} key={({ site, kind }) => `${kind}:${site}`}>
              {(identity) => {
                const { site, kind } = identity();
                return (
                  <LiveRoomResults
                    siteId={site}
                    label={`${browseTitle(snapshot())}，第 ${snapshot().page} 页`}
                    rooms={snapshot().rooms}
                    failedCovers={props.failedCovers}
                    lookupRoom={props.lookupRoom}
                    follows={props.follows}
                    preview={props.preview}
                    onCoverError={props.onCoverError}
                    onOpenRoom={props.onOpenRoom}
                    scrollTop={props.scrollTop(site, kind)}
                    onScroll={(offset) => props.onScroll(site, kind, offset)}
                  />
                );
              }}
            </Each>
          </If>

          <If
            when={
              capabilities().pagination &&
              (showList() ||
                (snapshot().status === "loading" && snapshot().page > 1) ||
                paginateEmptyPage())
            }
          >
            <LivePager
              page={snapshot().page}
              hasMore={snapshot().hasMore}
              loading={loading()}
              onPrevious={props.onPreviousPage}
              onNext={props.onNextPage}
            />
          </If>

          <If when={snapshot().status === "error" && showList()}>
            {(message) => (
              <View testID="live-browse-warning" class="flex-row items-center gap-2">
                <Text class="min-w-0 flex-1 text-sm text-destructive">{message()}</Text>
                <Button
                  label="重试"
                  size="sm"
                  accessibilityLabel="重试加载直播列表"
                  onPress={props.onRefresh}
                />
              </View>
            )}
          </If>
        </If>

        <If
          when={
            hasBrowsableSites() &&
            capabilities().categories &&
            props.view() === "category"
          }
        >
          <If when={!categorySnapshot().categoriesLoaded && categoriesLoading()}>
            <View
              testID="live-category-loading"
              accessibilityLabel="正在加载直播分类"
              accessibilityLiveRegion="polite"
              class="flex-row items-center gap-2 rounded-(--radius) border border-border bg-card px-3 py-3"
            >
              <Icon name="live" size={16} tone="muted" />
              <Text class="text-sm text-muted-foreground">正在加载分类。</Text>
            </View>
          </If>

          <If when={!categorySnapshot().categoriesLoaded && categorySnapshot().categoriesError}>
            {(message) => (
              <EmptyState
                testID="live-category-error"
                title="无法加载直播分类"
                description={`${message()} 请检查网络或平台状态后重试。`}
                icon="live"
                action={
                  <Button
                    label="重试"
                    size="sm"
                    accessibilityLabel="重试加载直播分类"
                    testID="live-category-retry"
                    onPress={props.onCategoryRefresh}
                  />
                }
              />
            )}
          </If>

          <If when={categorySnapshot().categoriesLoaded && selectedChild() === null}>
            {() => {
              const noCategories = () => categorySnapshot().categories.length === 0;
              const parentWithoutChildren = () => categorySelection().parent !== null;
              return (
                <EmptyState
                  testID="live-category-empty"
                  title={
                    noCategories()
                      ? "暂无可用分类"
                      : parentWithoutChildren()
                        ? "该分类暂无子分类"
                        : "选择直播分类"
                  }
                  description={
                    noCategories()
                      ? "当前平台没有返回可浏览的分类。"
                      : parentWithoutChildren()
                        ? "换一个直播大类，查看它提供的子分类。"
                        : "选择直播大类和子分类后查看直播。"
                  }
                  icon="live"
                  action={
                    <Button
                      label="刷新分类"
                      size="sm"
                      accessibilityLabel="刷新直播分类"
                      testID="live-category-empty-refresh"
                      onPress={props.onCategoryRefresh}
                    />
                  }
                />
              );
            }}
          </If>

          <If
            when={
              categorySnapshot().categoriesLoaded &&
              selectedChild() !== null &&
              categoryLoading() &&
              categorySnapshot().rooms.length === 0
            }
          >
            <LiveRoomSkeleton
              testID="live-category-rooms-loading"
              accessibilityLabel="正在加载分类直播"
            />
          </If>

          <If
            when={
              categorySnapshot().categoriesLoaded &&
              selectedChild() !== null &&
              categorySnapshot().rooms.length === 0 &&
              categorySnapshot().error
            }
          >
            {(message) => (
              <EmptyState
                testID="live-category-rooms-error"
                title="无法加载分类直播"
                description={`${message()} 请重试。`}
                icon="live"
                action={
                  <Button
                    label="重试"
                    size="sm"
                    accessibilityLabel="重试加载分类直播"
                    testID="live-category-rooms-retry"
                    onPress={props.onCategoryRefresh}
                  />
                }
              />
            )}
          </If>

          <If
            when={
              categorySnapshot().categoriesLoaded &&
              selectedChild() !== null &&
              categorySnapshot().status === "ready" &&
              categorySnapshot().rooms.length === 0
            }
          >
            <EmptyState
              testID="live-category-rooms-empty"
              title="该分类暂无直播"
              description="换一个子分类，或稍后再刷新。"
              icon="live"
              action={
                <Button
                  label="刷新"
                  size="sm"
                  accessibilityLabel="刷新分类直播"
                  testID="live-category-rooms-refresh"
                  onPress={props.onCategoryRefresh}
                />
              }
            />
          </If>

          <If when={categorySnapshot().categoriesLoaded && categorySnapshot().rooms.length > 0}>
            <LiveRoomResults
              siteId={props.siteId()}
              label={`${selectedChild()?.name ?? "分类直播"}，第 ${categorySnapshot().page} 页`}
              rooms={categorySnapshot().rooms}
              failedCovers={props.failedCovers}
              lookupRoom={props.lookupRoom}
              follows={props.follows}
              preview={props.preview}
              onCoverError={props.onCoverError}
              onOpenRoom={props.onOpenRoom}
            />
          </If>

          <If
            when={
              categorySnapshot().categoriesLoaded &&
              (categorySnapshot().rooms.length > 0 ||
                (categoryLoading() && categorySnapshot().page > 1))
            }
          >
            <LivePager
              page={categorySnapshot().page}
              hasMore={categorySnapshot().hasMore}
              loading={categoryLoading()}
              onPrevious={props.onCategoryPreviousPage}
              onNext={props.onCategoryNextPage}
            />
          </If>
        </If>

        <If when={props.sitesLoading()}>
          <EmptyState
            testID="live-sites-loading"
            title="正在读取直播平台设置"
            description="请稍候。"
            icon="live"
          />
        </If>

        <If when={props.sitesError()}>
          {(message) => (
            <EmptyState
              testID="live-sites-error"
              title="无法读取直播平台设置"
              description={`${message()} 请检查后重试。`}
              icon="live"
              action={
                <Button
                  label="重试"
                  size="sm"
                  accessibilityLabel="重试读取直播平台设置"
                  testID="live-sites-retry"
                  onPress={props.onRetrySites}
                />
              }
            />
          )}
        </If>

        <If
          when={
            !props.sitesLoading() &&
            props.sitesError() === null &&
            props.sites().length === 0
          }
        >
          <EmptyState
            testID="live-sites-empty"
            title="没有可浏览的直播平台"
            description="所有已接入的直播平台都已在设置 → 直播平台中停用。请启用至少一个平台后重新读取。"
            icon="live"
            action={
              <Button
                label="重新读取"
                size="sm"
                accessibilityLabel="重新读取直播平台设置"
                testID="live-sites-empty-retry"
                onPress={props.onRetrySites}
              />
            }
          />
        </If>
      </View>
      <If when={hasBrowsableSites() && props.view() !== "category" && showingResults()}>
        <View class="absolute bottom-5 right-5 z-10">
          <FloatingAction
            icon="refresh-cw"
            label={`刷新${browseTitle(snapshot())}`}
            testID="live-refresh"
            loading={loading()}
            onPress={props.onRefresh}
          />
        </View>
      </If>
    </View>
  );
}

function LiveRoomCard(props: {
  siteId: LiveSiteId;
  room: () => LiveRoomItem;
  onPreviewEnter: (cover: ViewRef, room: LiveRoomItem, audience: string | null) => void;
  onPreviewLeave: (cover: ViewRef) => void;
  failed: () => boolean;
  onCoverError: () => void;
  onOpen: () => void;
  onContextMenu: (event: ContextMenuEvent) => void;
}) {
  let coverRef: ViewRef | null = null;
  const leave = () => { if (coverRef) props.onPreviewLeave(coverRef); };
  cleanup(leave);

  const offline = () => props.room().liveStatus === false;
  const title = () => {
    const room = props.room();
    return room.title.trim() || room.userName.trim() || "未命名直播间";
  };
  const owner = () => {
    const room = props.room();
    return room.title.trim() ? room.userName.trim() || "未知主播" : "未开播";
  };
  const audience = () => {
    const room = props.room();
    if (offline()) return "未开播";
    if (room.online > 0) return `${formatOnline(room.online)} 人观看`;
    if (room.liveStatus === true) return "直播中";
    return null;
  };
  const accessibilityLabel = () => {
    const parts = [
      `打开 ${LIVE_SITE_LABELS[props.siteId]} 直播间`,
      title(),
      `主播 ${props.room().userName.trim() || "未知"}`,
    ];
    const count = audience();
    if (count) parts.push(count);
    return parts.join("，");
  };

  return (
    <Button
      variant="ghost"
      size="md"
      accessibilityLabel={accessibilityLabel()}
      accessibilityHint="右键或按 Shift+F10 查看房间操作"
      testID={`live-room-card-${props.siteId}-${props.room().roomId}`}
      class="min-w-0 flex-col items-stretch justify-start gap-0 overflow-hidden rounded-[16.8px] bg-card p-0 text-left ring-1 ring-border-subtle hover:bg-card-elevated active:bg-muted"
      onPress={() => {
        leave();
        props.onOpen();
      }}
      onContextMenu={props.onContextMenu}
    >
      <View
        ref={(node) => { coverRef = node; }}
        class="relative w-full overflow-hidden bg-muted"
        style={{ aspectRatio: "16 / 9" }}
        onMouseEnter={(event) => {
          if (event.pointerType === "mouse" && coverRef) {
            props.onPreviewEnter(coverRef, props.room(), audience());
          }
        }}
        onMouseLeave={leave}
      >
        <If
          when={!!props.room().cover && !props.failed()}
          else={
            <View class="size-full items-center justify-center gap-1">
              <Icon name="live" size={20} />
              <Text class="text-sm text-muted-foreground">暂无封面</Text>
            </View>
          }
        >
          <Image
            src={props.room().cover}
            accessible={false}
            accessibilityElementsHidden
            class="size-full object-cover"
            onError={props.onCoverError}
          />
        </If>
        <If when={audience()}>
          {(label) => (
            <View class="absolute bottom-2 right-2">
              <Badge
                label={label()}
                tone={offline() ? "muted" : "default"}
                testID={`live-room-audience-${props.siteId}-${props.room().roomId}`}
              />
            </View>
          )}
        </If>
      </View>
      <View class="min-w-0 w-full flex-col gap-1 px-2 pb-2.5 pt-2">
        <Text class="truncate text-sm font-medium text-foreground">{title()}</Text>
        <Text class="truncate text-xs text-muted-foreground">{owner()}</Text>
      </View>
    </Button>
  );
}
