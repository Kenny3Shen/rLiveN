import { cleanup, effect, fontScale, Image, keyboardFrame, keymap, reduceMotion, safeArea, signal, Text, untracked, Video, View, windowSize } from "nsh";
import { BackHandler } from "nsh/mobile";
import type { InputRef, JSX, ViewRef } from "nsh";
import type { ScrollbarTheme } from "nsh/base";
import type { SearchScope } from "../shared/liveSearch";
import type { AnchorFollowApi } from "../follow/types";
import type { LiveApi, LiveRoomItem, LiveRoomPreviewApi, LiveRoomTarget, LiveSiteId, LiveSubCategory } from "./types";
import {
  LIVE_SITE_LABELS,
  coverKey,
  formatOnline,
  liveSiteCapabilities,
  roomKey,
  searchInputPlaceholder,
  type BrowseSnapshot,
  type CategoryDirectory,
  type LiveBrowseView,
  type LiveResultKind,
  type LiveSearchForm,
  type LiveSiteOption,
} from "./liveModel";
import { Button, ContextMenu, EmptyState, Icon, IconButton, LoadingIndicator, PageAction, PageHeader, RefreshEmpty, RefreshList, Sheet } from "../ui";
import { CollectionRevealItem, createCollectionMotion, type CollectionMotion } from "../ui/CollectionMotion";
import { coverMotion, skeletonMotion } from "../ui/motion";
import { liveContentTextStyle } from "../ui/tokens";
import { LiveSiteSwitcher, orderedLiveSites } from "./LiveSiteSwitcher";
import { isMobile } from "../shell/device";
import { createHorizontalSwipe } from "../ui/horizontalSwipe";
import { LiveCategoryBar, LiveCategoryCatalog } from "./LiveCategories";
import { LiveSearchBar } from "./LiveSearchBar";
import { createLiveCoverSource } from "./liveCoverSource";
import { RoomTransition, type RoomImage } from "./roomTransition";
import { createLiveRoomCardActions } from "./liveRoomCardActions";
import { LiveRoomCardMenu } from "./LiveRoomCardMenu";
import {
  requestLiveRoomPreview,
  type LiveRoomPreviewHandle,
} from "./liveRoomPreview";
import type { LiveRoomPrefetch } from "./liveRoomPrefetch";

const SKELETON_ITEMS = Array.from({ length: 12 }, (_, index) => index);

const liveBrowseScrollbar: ScrollbarTheme = {
  mode: "hover",
  minThumbLength: 48,
  vertical: {
    class: "absolute inset-y-0 right-0 w-2.5 px-0.5",
    thumbClass: "rounded-full bg-muted-foreground/40",
    accessibilityLabel: "直播列表滚动条",
  },
};

function LiveCoverBadge(props: { label: string; offline?: boolean; testID?: string }) {
  return (
    <View
      testID={props.testID}
      class="absolute bottom-2 right-2 flex-row items-center gap-1 rounded-md bg-media-badge px-2 py-0.5"
    >
      <If when={!props.offline}><Icon name="flame" tone="media-heat" size={12} /></If>
      <Text class="text-xs font-medium leading-4 text-media-controls-foreground tabular-nums">
        {props.label}
      </Text>
    </View>
  );
}

function roomGridColumns(): number {
  const { width } = windowSize();
  if (isMobile) {
    const available = width - safeArea().left - safeArea().right;
    return available < 600 ? 2 : available < 900 ? 3 : 4;
  }
  return width >= 1280 ? 6 : width >= 1024 ? 5 : 4;
}

function browseEmptyState(snapshot: BrowseSnapshot, category: LiveSubCategory | null): {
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
  if (category) {
    return { title: "该分类暂无直播", description: "换一个分类，或下拉刷新后再试。", action: "refresh" };
  }
  return {
    title: "暂时没有推荐直播",
    description: "下拉刷新列表，或稍后再看看。",
    action: "refresh",
  };
}

const roomDetailsClass = isMobile ? "gap-1 px-2.5 py-2" : "gap-1 px-3 pb-2.5 pt-2";
const roomTitleHeight = () => isMobile ? Math.ceil(40 * fontScale()) : undefined;

function LiveRoomSkeleton(props: { testID: string; accessibilityLabel: string }) {
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityLiveRegion="polite"
      class={`grid px-px ${isMobile ? "gap-x-2 gap-y-3" : "gap-x-3 gap-y-4"}`}
      style={{ gridTemplateColumns: `repeat(${roomGridColumns()}, minmax(0, 1fr))` }}
    >
      <Each of={SKELETON_ITEMS}>
        {() => (
          <View class={`${skeletonMotion} flex-col overflow-hidden bg-card ring-1 ring-border-subtle rounded-(--radius-card)`}>
            <View class="w-full bg-muted" style={{ aspectRatio: "16 / 9" }} />
            <View class={roomDetailsClass}>
              <View class="justify-center gap-1" style={{ minHeight: roomTitleHeight() }}>
                <View class={isMobile ? "h-3.5 rounded-full bg-muted" : "h-4.5 w-4/5 rounded-full bg-muted"} />
                <If when={isMobile}><View class="h-3.5 w-3/5 rounded-full bg-muted" /></If>
              </View>
              <View class="min-h-4 flex-row items-center gap-1">
                <View class="size-3 shrink-0 rounded-full bg-muted" />
                <View class="h-3 w-1/2 rounded-full bg-muted" />
              </View>
            </View>
          </View>
        )}
      </Each>
    </View>
  );
}

function LiveRoomResults(props: {
  active: () => boolean;
  siteId: LiveSiteId;
  label: string;
  rooms: LiveRoomItem[];
  reveal: CollectionMotion;
  failedCovers: () => ReadonlySet<string>;
  onCoverError: (room: LiveRoomItem) => void;
  onOpenRoom: (room: LiveRoomItem, image?: RoomImage) => void;
  lookupRoom?: LiveApi["lookupRoom"];
  follows?: AnchorFollowApi;
  preview?: LiveRoomPreviewApi;
  prefetch?: LiveRoomPrefetch;
  scrollTop?: number;
  onScroll?: (offset: number) => void;
  onLoadMore?: () => void;
  refreshing: boolean;
  onRefresh: () => void;
  refreshDisabled: boolean;
  footer?: JSX.Element;
}) {
  let lastScrollOffset = props.scrollTop ?? 0;
  const transition = RoomTransition();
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
      !props.active() ||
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

  cleanup(() => {
    stopPreview();
    props.prefetch?.cancel();
  });
  effect(() => {
    if (reduceMotion()) untracked(stopPreview);
  });
  effect(() => {
    if (props.active()) return;
    untracked(() => {
      stopPreview();
      cardActions.reset();
      props.prefetch?.cancel();
    });
  });
  effect(() => {
    props.siteId;
    props.rooms;
    untracked(cardActions.reset);
  });

  return (
    <View
      ref={(node) => { viewportRef = node; }}
      class={`relative min-h-0 flex-1 overflow-hidden ${isMobile ? "-mr-4" : "-mr-[30px]"}`}
      onLayout={() => { if (previewHandle) stopPreview(); }}
    >
      <RefreshList
        testID="live-room-list"
        accessibilityLabel={props.label}
        each={props.rooms}
        keyExtractor={roomKey}
        numColumns={roomGridColumns()}
        estimatedItemSize={isMobile ? 182 : 164}
        class="min-h-0 flex-1"
        contentStyle={{
          columnGap: isMobile ? 8 : 12,
          rowGap: isMobile ? 12 : 16,
          paddingLeft: 1,
          paddingRight: isMobile ? 16 : 30,
          paddingTop: 1,
          paddingBottom: 16,
        }}
        contentOffset={props.scrollTop === undefined ? undefined : { y: props.scrollTop }}
        loadMoreThreshold={0.25}
        onLoadMore={props.onLoadMore}
        refreshing={props.refreshing}
        onRefresh={props.onRefresh}
        refreshDisabled={props.refreshDisabled}
        footer={props.footer}
        scrollbar={liveBrowseScrollbar}
        onScroll={(event) => {
          if (!props.active()) return;
          const offset = event.offset.y;
          if (Math.abs(offset - lastScrollOffset) > 0.5) {
            lastScrollOffset = offset;
            transition?.cancelOnScroll();
            stopPreview();
            cardActions.reset();
            props.prefetch?.cancel();
          }
          props.onScroll?.(offset);
        }}
      >
        {(room, index) => (
          <CollectionRevealItem reveal={props.reveal} index={index}>
            <LiveRoomCard
              active={props.active}
              clip={() => viewportRef}
              siteId={props.siteId}
              room={room}
              prefetch={props.prefetch}
              failed={() => props.failedCovers().has(coverKey(props.siteId, room()))}
              onPreviewEnter={startPreview}
              onPreviewLeave={stopPreview}
              onCoverError={() => props.onCoverError(room())}
              onOpen={(image) => props.onOpenRoom(room(), image)}
              actions={cardActions}
            />
          </CollectionRevealItem>
        )}
      </RefreshList>
      <If when={previewLayer()}>
        {(layer) => (
          <View
            accessible={false}
            accessibilityElementsHidden
            class="absolute z-10 overflow-hidden rounded-t-(--radius-card)"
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
              {(label) => <LiveCoverBadge label={label()} />}
            </If>
          </View>
        )}
      </If>
      <If when={cardActions.notice()}>
        {(notice) => (
          <View
            class={`absolute bottom-4 right-[46px] z-20 max-w-[28rem] rounded-(--radius) border bg-popover px-3 py-2 shadow-md ${notice().failed ? "border-destructive/45" : "border-border"}`}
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

function LiveSearchPager(props: {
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
        size={isMobile ? "touch" : "sm"}
        disabled={props.loading || props.page <= 1}
        accessibilityLabel="上一页直播结果"
        testID="live-search-page-prev"
        onPress={props.onPrevious}
      />
      <Text class="text-sm font-medium text-foreground">第 {props.page} 页</Text>
      <Button
        label="下一页"
        size={isMobile ? "touch" : "sm"}
        disabled={props.loading || !props.hasMore}
        accessibilityLabel="下一页直播结果"
        testID="live-search-page-next"
        onPress={props.onNext}
      />
    </View>
  );
}

function LiveFeedFooter(props: { snapshot: BrowseSnapshot; onRetry: () => void }) {
  return (
    <If when={props.snapshot.status === "loading-more" || props.snapshot.status === "more-error" || !props.snapshot.hasMore}>
      <View class="min-h-10 flex-row items-center justify-center gap-2">
        <If when={props.snapshot.status === "loading-more"} else={
          <Text testID="live-feed-status" accessibilityLiveRegion="polite" class="text-sm text-muted-foreground">
            {props.snapshot.status === "more-error" ? "加载更多直播失败" : "没有更多直播"}
          </Text>
        }>
          <LoadingIndicator label="正在加载更多直播" testID="live-feed-loading" />
        </If>
        <If when={props.snapshot.status === "more-error"}>
          <Button label="重试" accessibilityLabel="重试加载更多直播" size={isMobile ? "touch" : "sm"} variant="ghost" testID="live-feed-retry" onPress={props.onRetry} />
        </If>
      </View>
    </If>
  );
}

export function LiveBrowse(props: {
  active: () => boolean;
  siteId: () => LiveSiteId;
  view: () => LiveBrowseView;
  search: () => LiveSearchForm;
  onOpenSearch: () => void;
  state: () => BrowseSnapshot;
  kind: () => LiveResultKind;
  directory: () => CategoryDirectory;
  selectedCategory: () => LiveSubCategory | null;
  scrollTop: (site: LiveSiteId, kind: LiveResultKind) => number;
  failedCovers: () => ReadonlySet<string>;
  lookupRoom?: LiveApi["lookupRoom"];
  follows?: AnchorFollowApi;
  preview?: LiveRoomPreviewApi;
  prefetch?: LiveRoomPrefetch;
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
  onLoadMore: (site: LiveSiteId, kind: LiveResultKind, revision: number, retry: boolean) => void;
  onOpenCategoryCatalog: () => void;
  onCloseOverlay: () => void;
  onCategorySelect: (category: LiveSubCategory | null) => void;
  onCategoryRetry: () => void;
  onOpenRoom: (room: LiveRoomItem, image?: RoomImage) => void;
  onCoverError: (room: LiveRoomItem) => void;
  onScroll: (site: LiveSiteId, kind: LiveResultKind, revision: number, offset: number) => void;
}) {
  const siteLabel = () => LIVE_SITE_LABELS[props.siteId()];
  const capabilities = () => liveSiteCapabilities(props.siteId());
  const hasBrowsableSites = () =>
    !props.sitesLoading() &&
    props.sitesError() === null &&
    props.sites().length > 0;
  const snapshot = () => props.state();
  const searchOpen = () => props.view() === "search";
  const catalogOpen = () => props.view() === "catalog";
  const compactSearch = () => isMobile && searchOpen() && keyboardFrame().height > 0 &&
    windowSize().height - safeArea().top - keyboardFrame().height < 180;
  const hasQuery = () => capabilities().keywordSearch && props.search().keyword !== null;
  const loading = () => snapshot().status === "loading";
  const showingResults = () => (!catalogOpen() || isMobile) && (!searchOpen() || (
    hasQuery() && snapshot().keyword === props.search().keyword && snapshot().scope === props.search().scope
  ));
  const resultIdentity = () => ({ site: props.siteId(), kind: props.kind(), revision: snapshot().revision });
  const resultTitle = () => searchOpen() && snapshot().keyword
    ? `搜索“${snapshot().keyword}”`
    : props.selectedCategory()?.name ?? "推荐直播";
  const showList = () => snapshot().rooms.length > 0;
  const paginateEmptyPage = () =>
    snapshot().status === "ready" &&
    !showList() &&
    (snapshot().hasMore || snapshot().page > 1);
  const pagerInList = () => isMobile && windowSize().height < 500 && showList();
  const searchPager = () => (
    <LiveSearchPager
      page={snapshot().page}
      hasMore={snapshot().hasMore}
      loading={loading()}
      onPrevious={() => { if (props.active()) props.onPreviousPage(); }}
      onNext={() => { if (props.active()) props.onNextPage(); }}
    />
  );
  const reveal = createCollectionMotion(roomGridColumns, !showList());
  let searchInput: InputRef | null = null;
  let restoreFocus: "search" | "catalog" | null = null;
  cleanup(() => { restoreFocus = null; });

  function closeOverlay() {
    restoreFocus = searchOpen() ? "search" : "catalog";
    props.onCloseOverlay();
  }

  effect(() => {
    if (!props.active() || (isMobile && catalogOpen())) return;
    if (props.view() === "browse" && !props.selectedCategory()) return;
    const back = props.view() === "browse" ? () => props.onCategorySelect(null) : closeOverlay;
    const stopEscape = keymap.bind("escape", back, { when: "always" });
    const stopBack = isMobile ? BackHandler.on("press", () => { back(); return true; }) : undefined;
    return () => { stopEscape(); stopBack?.(); };
  });

  function clearResults() {
    props.onClearSearch();
    if (props.active()) searchInput?.focus();
  }

  function refresh() {
    if (props.active()) props.onRefresh();
  }

  function attachEntry(node: ViewRef | null, entry: "search" | "catalog") {
    if (!node || restoreFocus !== entry) return;
    void node.measure().then((layout) => {
      if (!layout || restoreFocus !== entry || props.view() !== "browse" || !props.active()) return;
      restoreFocus = null;
      node.focus();
    });
  }

  const siteSwipe = createHorizontalSwipe({
    enabled: () => isMobile && props.active() && hasBrowsableSites() && props.view() !== "catalog",
    count: () => orderedLiveSites(props.sites()).length,
    index: () => orderedLiveSites(props.sites()).findIndex((site) => site.id === props.siteId()),
    onIndexChange: (index) => {
      const target = orderedLiveSites(props.sites())[index];
      if (target && target.id !== props.siteId()) props.onSiteChange(target.id);
    },
  });

  return (
    <View testID="live-browse" class="relative min-h-0 flex-1 bg-background">
      <If when={!compactSearch()}>
        <PageHeader
          leading={props.view() !== "browse" && !(isMobile && catalogOpen()) ? (
            <IconButton
              icon="arrow-left"
              label="返回直播列表"
              size={isMobile ? "touchIcon" : "iconSm"}
              tone="foreground"
              class="rounded-(--radius)"
              testID={searchOpen() ? "live-search-back" : "live-category-back"}
              onPress={closeOverlay}
            />
          ) : undefined}
          trailing={hasBrowsableSites() && (props.view() === "browse" || (isMobile && catalogOpen())) ? (
            <PageAction
              icon="search"
              label="搜索"
              accessibilityLabel={capabilities().keywordSearch ? "搜索主播、房间号、标题" : "搜索房间号或链接"}
              testID="live-search-open"
              viewRef={(node) => attachEntry(node, "search")}
              onPress={props.onOpenSearch}
            />
          ) : undefined}
        >
          <If when={hasBrowsableSites()}>
            <LiveSiteSwitcher sites={props.sites} selected={props.siteId} onSelect={props.onSiteChange} />
          </If>
        </PageHeader>
      </If>

      <If when={(props.view() === "browse" || (isMobile && catalogOpen())) && hasBrowsableSites() && capabilities().categories}>
        <Each of={[props.siteId()]} key={(site) => site}>
          {() => (
            <LiveCategoryBar
              directory={props.directory()}
              selected={props.selectedCategory()}
              onSelect={props.onCategorySelect}
              onRetry={props.onCategoryRetry}
              onOpenCatalog={props.onOpenCategoryCatalog}
              catalogRef={(node) => attachEntry(node, "catalog")}
            />
          )}
        </Each>
      </If>

      <If when={isMobile}>
        <Sheet
          side="bottom"
          open={catalogOpen() && hasBrowsableSites()}
          accessibilityLabel="全部分类"
          popupClass="h-[85%] flex-col overflow-hidden bg-popover pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
          closeOnSwipe
          grabber
          grabberAccessibilityLabel="下滑关闭全部分类"
          onOpenChange={({ open }) => { if (!open) closeOverlay(); }}
        >
          <LiveCategoryCatalog
            directory={props.directory()}
            selected={props.selectedCategory()}
            inSheet
            onRetry={props.onCategoryRetry}
            onClose={closeOverlay}
            onSelect={(category) => {
              restoreFocus = "catalog";
              props.onCategorySelect(category);
            }}
          />
        </Sheet>
      </If>

      <If when={!isMobile && catalogOpen() && hasBrowsableSites()}>
        <LiveCategoryCatalog
          directory={props.directory()}
          selected={props.selectedCategory()}
          onRetry={props.onCategoryRetry}
          onSelect={(category) => {
            restoreFocus = "catalog";
            props.onCategorySelect(category);
          }}
        />
      </If>

      <View
        class={`mx-auto w-full max-w-[1600px] flex-col gap-4 ${compactSearch() ? "pl-1 pr-3" : isMobile ? "px-4 pt-3" : "pl-5 pr-[30px] pt-4"}`}
        classList={{ hidden: !isMobile && catalogOpen() }}
      >
        <If when={searchOpen() && hasBrowsableSites()}>
          <View class="mx-auto w-full max-w-3xl flex-row items-start gap-1 pt-1">
            <If when={compactSearch()}>
              <IconButton icon="arrow-left" label="返回直播列表" size="touchIcon" tone="foreground" testID="live-search-back" onPress={closeOverlay} />
            </If>
            <LiveSearchBar
              compact={compactSearch()}
              active={props.active}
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

        <If when={hasBrowsableSites()}>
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
                  size={isMobile ? "touch" : "sm"}
                  accessibilityLabel="重试刷新直播列表"
                  testID="live-browse-warning-retry"
                  onPress={refresh}
                />
              </View>
            )}
          </If>
        </If>

      </View>

      <View
        {...siteSwipe}
        testID="live-swipe-area"
        class={`mx-auto min-h-0 w-full max-w-[1600px] flex-1 flex-col gap-3 ${isMobile ? "px-4 pb-4" : "pt-3 pb-5 pl-5 pr-[30px]"}`}
        classList={{ hidden: compactSearch() || (!isMobile && catalogOpen() && hasBrowsableSites()) }}
      >
        <If when={!isMobile && hasBrowsableSites() && searchOpen() && !hasQuery()}>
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
        <If when={hasBrowsableSites() && showingResults()}>
          <If when={loading() && !showList()}>
            <LiveRoomSkeleton testID="live-browse-loading" accessibilityLabel="正在加载直播列表" />
          </If>

          <If when={snapshot().status === "error" && !showList() && snapshot().error}>
            {(message) => (
              <RefreshEmpty refreshing={loading()} onRefresh={refresh} refreshDisabled={!props.active()}>
                <EmptyState
                  testID="live-browse-error"
                  title="无法加载直播列表"
                  description={`${message()} 请检查网络或平台状态后重试。`}
                  icon="live"
                  class={isMobile ? "flex-none grow px-3 py-3" : undefined}
                  action={
                    <Button
                      label="重试"
                      size={isMobile ? "touch" : "sm"}
                      accessibilityLabel="重试加载直播列表"
                      testID="live-browse-retry"
                      onPress={refresh}
                    />
                  }
                />
              </RefreshEmpty>
            )}
          </If>

          <If when={snapshot().status === "ready" && !showList()}>
            {() => {
              const empty = () => browseEmptyState(snapshot(), props.selectedCategory());
              return (
                <RefreshEmpty
                  refreshing={loading()}
                  onRefresh={refresh}
                  refreshDisabled={snapshot().status === "loading-more" || !props.active()}
                >
                  <EmptyState
                    testID="live-browse-empty"
                    class={isMobile ? "flex-none grow px-3 py-3" : undefined}
                    title={empty().title}
                    description={empty().description}
                    icon="live"
                    action={empty().action === "clear" ? (
                      <Button
                        label="清除搜索"
                        size={isMobile ? "touch" : "sm"}
                        accessibilityLabel="清除搜索结果"
                        testID="live-browse-empty-clear"
                        onPress={clearResults}
                      />
                    ) : undefined}
                  />
                </RefreshEmpty>
              );
            }}
          </If>

          <If when={showList()}>
            <Each of={[resultIdentity()]} key={({ site, kind, revision }) => `${kind}:${site}:${revision}`}>
              {(identity) => {
                const { site, kind, revision } = identity();
                return (
                  <LiveRoomResults
                    active={props.active}
                    siteId={site}
                    label={kind === "search" ? `${resultTitle()}，第 ${snapshot().page} 页` : resultTitle()}
                    rooms={snapshot().rooms}
                    reveal={reveal}
                    failedCovers={props.failedCovers}
                    lookupRoom={props.lookupRoom}
                    follows={props.follows}
                    preview={props.preview}
                    prefetch={props.prefetch}
                    onCoverError={props.onCoverError}
                    onOpenRoom={(room, image) => {
                      if (props.active()) props.onOpenRoom(room, image);
                    }}
                    scrollTop={props.scrollTop(site, kind)}
                    onScroll={(offset) => props.onScroll(site, kind, revision, offset)}
                    onLoadMore={kind === "search" ? undefined : () => props.onLoadMore(site, kind, revision, false)}
                    refreshing={loading()}
                    onRefresh={refresh}
                    refreshDisabled={snapshot().status === "loading-more" || !props.active()}
                    footer={kind === "search" ? (
                      <If when={pagerInList() && capabilities().pagination}>{searchPager()}</If>
                    ) : (
                      <LiveFeedFooter snapshot={snapshot()} onRetry={() => props.onLoadMore(site, kind, revision, true)} />
                    )}
                  />
                );
              }}
            </Each>
          </If>

          <If
            when={
              searchOpen() && capabilities().pagination && !pagerInList() &&
              (showList() ||
                (snapshot().status === "loading" && snapshot().page > 1) ||
                paginateEmptyPage())
            }
          >
            {searchPager()}
          </If>

        </If>

        <If when={props.sitesLoading()}>
          <LoadingIndicator label="正在读取直播平台设置" testID="live-sites-loading" class="flex-1 p-8" />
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
                  size={isMobile ? "touch" : "sm"}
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
                size={isMobile ? "touch" : "sm"}
                accessibilityLabel="重新读取直播平台设置"
                testID="live-sites-empty-retry"
                onPress={props.onRetrySites}
              />
            }
          />
        </If>
      </View>
    </View>
  );
}

function LiveRoomCard(props: {
  active: () => boolean;
  clip?: () => ViewRef | null;
  siteId: LiveSiteId;
  room: () => LiveRoomItem;
  prefetch?: LiveRoomPrefetch;
  onPreviewEnter: (cover: ViewRef, room: LiveRoomItem, audience: string | null) => void;
  onPreviewLeave: (cover: ViewRef) => void;
  failed: () => boolean;
  onCoverError: () => void;
  onOpen: (image?: RoomImage) => void;
  actions: ReturnType<typeof createLiveRoomCardActions>;
}) {
  let coverRef: ViewRef | null = null;
  const leave = () => { if (coverRef) props.onPreviewLeave(coverRef); };
  const target = (): LiveRoomTarget => ({
    siteId: props.siteId,
    roomId: props.room().roomId,
  });
  const schedulePrefetch = () => {
    if (props.active() && props.room().liveStatus !== false) props.prefetch?.schedule(target());
  };
  const cancelPrefetch = () => {
    props.prefetch?.cancel(target());
  };
  cleanup(() => {
    leave();
    coverRef = null;
    cancelPrefetch();
  });

  const coverSource = createLiveCoverSource(() => props.siteId, () => props.room().cover);
  const coverKey = () => `room:live:${props.siteId}:${props.room().roomId}`;
  const transition = RoomTransition();
  const offline = () => props.room().liveStatus === false;
  const title = () => {
    const room = props.room();
    return room.title.trim() || room.userName.trim() || "未命名直播间";
  };
  const owner = () => {
    const room = props.room();
    return room.title.trim() ? room.userName.trim() || "未知主播" : "";
  };
  const online = () => {
    const room = props.room();
    return !offline() && room.online > 0 ? formatOnline(room.online) : null;
  };
  const coverLabel = () => offline() ? "未开播" : online();
  const accessibilityLabel = () => {
    const parts = [
      `打开 ${LIVE_SITE_LABELS[props.siteId]} 直播间`,
      title(),
      `主播 ${props.room().userName.trim() || "未知"}`,
    ];
    const count = online();
    if (offline()) parts.push("未开播");
    else if (count) parts.push(`热度 ${count}`);
    return parts.join("，");
  };

  const card = (
    <Button
      variant="card"
      size="md"
      accessibilityLabel={accessibilityLabel()}
      accessibilityHint={isMobile ? "长按查看复制、关注或浏览器打开等操作" : "右键或按 Shift+F10 查看房间操作"}
      testID={`live-room-card-${props.siteId}-${props.room().roomId}`}
      class="group w-full min-w-0 flex-col items-stretch justify-start gap-0 bg-card p-0 text-left ring-1 ring-border-subtle hover:bg-card-elevated rounded-(--radius-card) active:bg-interactive-pressed"
      onPress={() => {
        leave();
        const src = !props.failed() && !reduceMotion() && coverSource()?.trim();
        const key = coverKey();
        props.onOpen(src ? {
          key, src, avatar: false,
          room: target(),
          source: () => coverRef && key === coverKey() && !props.failed() && src === coverSource()?.trim() ? coverRef : null,
          sourceClip: () => props.clip?.() ?? null,
        } : undefined);
      }}
      onContextMenu={isMobile ? undefined : (event) => {
        leave();
        cancelPrefetch();
        props.actions.open(target(), props.room(), event.pagePosition);
      }}
    >
      <View
        ref={(node) => { coverRef = node; }}
        testID={`live-room-cover-${props.siteId}-${props.room().roomId}`}
        sharedElement={reduceMotion() || props.failed() || !coverSource() ? undefined : coverKey()}
        class="relative w-full overflow-hidden bg-muted rounded-t-(--radius-card)"
        style={{ aspectRatio: "16 / 9", opacity: transition?.returningKey() === coverKey() ? 0 : 1 }}
        onMouseEnter={(event) => {
          if (event.pointerType === "mouse" && coverRef) {
            props.onPreviewEnter(coverRef, props.room(), online());
          }
        }}
        onMouseLeave={leave}
      >
        <If
          when={props.failed() ? null : coverSource()}
          else={
            <View class="size-full items-center justify-center gap-1">
              <Icon name="live" size={20} />
              <Text class="text-sm text-muted-foreground">暂无封面</Text>
            </View>
          }
        >
          {(src) => (
            <Image
              src={src()}
              accessible={false}
              accessibilityElementsHidden
              class={`size-full object-cover ${coverMotion} rounded-t-(--radius-card)`}
              onError={props.onCoverError}
            />
          )}
        </If>
        <If when={coverLabel()}>
          {(label) => (
            <LiveCoverBadge
              label={label()}
              offline={offline()}
              testID={`live-room-audience-${props.siteId}-${props.room().roomId}`}
            />
          )}
        </If>
      </View>
      <View class={`min-w-0 w-full flex-col ${roomDetailsClass}`}>
        <Text
          class={`font-medium text-foreground ${isMobile ? "line-clamp-2 text-sm leading-5" : "truncate text-(length:--text-cover-title) leading-snug"}`}
          style={{ ...liveContentTextStyle, minHeight: roomTitleHeight() }}
        >
          {title()}
        </Text>
        <View class="min-h-4 min-w-0 flex-row items-center gap-1">
          <If when={owner()}>
            {(name) => (
              <>
                <Icon name="user-round" size={12} tone="muted" />
                <Text class={`min-w-0 flex-1 truncate leading-4 text-muted-foreground ${isMobile ? "text-(length:--text-cover-title)" : "text-xs"}`}>{name()}</Text>
              </>
            )}
          </If>
        </View>
      </View>
    </Button>
  );

  return (
    <View
      class="min-w-0 w-full"
      onMouseEnter={(event) => {
        if (event.pointerType === "mouse") schedulePrefetch();
      }}
      onMouseLeave={cancelPrefetch}
      onFocusIn={schedulePrefetch}
      onFocusOut={cancelPrefetch}
    >
      {isMobile ? (
        <ContextMenu
          presentation="sheet"
          trigger={card}
          grabber
          grabberAccessibilityLabel="房间操作"
          popupClass="rounded-b-none pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
          onOpenChange={({ open }) => {
            if (open) {
              leave();
              cancelPrefetch();
              props.actions.openMenu();
            } else {
              props.actions.closeMenu();
            }
          }}
        >
          <LiveRoomCardMenu entries={() => props.actions.entries(target(), props.room())} />
        </ContextMenu>
      ) : card}
    </View>
  );
}
