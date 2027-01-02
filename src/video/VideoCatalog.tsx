import {
  batch,
  cleanup,
  computed,
  effect,
  Image,
  keymap,
  signal,
  Text,
  token,
  untracked,
  View,
  windowSize,
  type InputRef,
  type JSX,
  type ListRef,
  type ViewRef,
} from "nsh";
import type { ScrollbarTheme } from "nsh/base";
import { BackHandler } from "nsh/mobile";
import { Video as NativeVideo, type VideoCard, type VideoSearchFilters } from "rlive-native";
import { Button, ChipTab, ChipTabs, EmptyState, Icon, IconButton, LoadingIndicator, PageAction, PageHeader, PageTab, PageTabs, RefreshEmpty, RefreshList } from "../ui";
import { videoAuthorBlocksLoading, visibleVideoCards } from "./blockedVideoAuthors";
import { CollectionRevealItem, createCollectionMotion, type CollectionMotion } from "../ui/CollectionMotion";
import { formatMediaTime } from "../ui/MediaTimeline";
import { coverMotion, createPageTransition, createTabTransition, skeletonMotion } from "../ui/motion";
import { SiteLogo } from "../ui/SiteLogo";
import { VideoRecommendApi, videoRecommendApi } from "../settings/VideoRecommendApi";
import { CoverCardCaption, CoverCardCaptionSkeleton } from "../ui/CoverCardCaption";
import { CoverLabels } from "../ui/CoverLabels";
import { browseSearchRowClass, browseWidthClass, skeletonGridClass } from "../ui/styles";
import { formatOnline } from "../live/liveModel";
import { createVideoSource, ImageTransition, type VideoImage } from "../ui/imageTransition";
import { createVideoFeed, videoErrorText, type VideoFeedState } from "./videoFeed";
import { parseVideoRoute, videoWorkKind, workRoute, type VideoRoute, type VideoSearchRoute } from "./routes";
import { BrowseSearchField } from "../ui/BrowseSearchField";
import { videoSearchHistory } from "./videoSearchHistory";
import { VideoSearchFilterButton, VideoSearchFiltersBar, videoSearchOrders } from "./VideoSearchFiltersBar";
import { VideoCardMenu, createVideoCardActions } from "./VideoCardMenu";
import { videoCardKey as cardKey } from "./videoFavorites";
import { SwipePages } from "../ui/SwipePages";
import { compactSearchLayout } from "../ui/SearchField";
import { isMobile } from "../shell/device";

export { videoErrorText } from "./videoFeed";

type Site = VideoSearchRoute["site"];
type CatalogView = "browse" | "search";

const SITES: readonly Site[] = ["bilibili", "acfun"];
const defaultSearchFilters: VideoSearchFilters = { order: "", duration: 0, zone: 0, pubTime: "" };
const SECTIONS = {
  bilibili: [{ id: "recommend", label: "推荐" }, { id: "popular", label: "热门" }, { id: "bangumi", label: "番剧" }, { id: "movie", label: "影视" }],
  acfun: [{ id: "recommend", label: "视频" }, { id: "article", label: "文章" }],
};
const SKELETON_ITEMS = Array.from({ length: 12 }, (_, index) => index);

const catalogScrollbar: ScrollbarTheme = {
  mode: "hover",
  minThumbLength: 48,
  vertical: {
    class: "absolute inset-y-0 right-0 w-2.5 px-0.5",
    thumbClass: "rounded-full bg-muted-foreground/40",
    accessibilityLabel: "视频列表滚动条",
  },
};

function siteLabel(site: Site): string {
  return site === "bilibili" ? "Bilibili" : "AcFun";
}

function videoGridColumns(): number {
  const { width } = windowSize();
  if (isMobile) return width < 600 ? 2 : width < 900 ? 3 : 4;
  return width >= 1280 ? 6 : width >= 1024 ? 5 : 4;
}

export function videoCover(source: string): string | undefined {
  if (source.startsWith("//")) return `https:${source}`;
  return /^https?:\/\//i.test(source) ? source : undefined;
}

export function createVideoCatalog(initialSearch?: VideoSearchRoute) {
  const view = signal<CatalogView>(initialSearch ? "search" : "browse");
  const site = signal<Site>(initialSearch?.site ?? "bilibili");
  const section = signal("recommend");
  const input = signal(initialSearch?.keyword ?? "");
  const query = signal(initialSearch?.keyword ?? "");
  const filters = signal(defaultSearchFilters);
  const scrollPositions: Partial<Record<CatalogView, { generation: number; offset: number }>> = {};

  const createDiscovery = (target: Site) => createVideoFeed(
    (page, cursor) => NativeVideo.browse(target, section(), null, page, cursor),
    "请检查网络后重试。",
    cardKey,
  );
  const discoveries = { bilibili: createDiscovery("bilibili"), acfun: createDiscovery("acfun") };
  let lastApi = videoRecommendApi();
  effect(() => {
    const api = videoRecommendApi();
    const changed = lastApi !== null && api !== lastApi;
    lastApi = api;
    if (changed && (site() !== "bilibili" || section() === "recommend")) untracked(discoveries.bilibili.invalidate);
  });
  const search = createVideoFeed(
    (page) => {
      if (site() === "bilibili") return NativeVideo.browse("bilibili", "search", query(), page, null, filters());
      const target = section() === "article" ? "article-search" : "search";
      return NativeVideo.browse("acfun", target, query(), page);
    },
    "请检查网络后重试。",
    cardKey,
  );

  function selectSite(next: Site) {
    if (next === site()) return;
    batch(() => {
      const current = discoveries[site()];
      if (!isMobile || section() !== "recommend" || current.state().status !== "ready") current.invalidate();
      site.set(next);
      section.set("recommend");
      delete scrollPositions.browse;
      search.invalidate();
    });
  }

  function selectSection(next: string) {
    if (next === section()) return;
    batch(() => {
      section.set(next);
      discoveries[site()].invalidate();
      search.invalidate();
    });
  }

  function openSearch() {
    view.set("search");
  }

  function closeSearch() {
    view.set("browse");
  }

  function runSearch() {
    const next = input().trim();
    if (next === query().trim()) {
      if (next) search.refresh();
      else search.invalidate();
      return;
    }
    batch(() => {
      query.set(next);
      filters.set(defaultSearchFilters);
      search.invalidate();
    });
  }

  function clearSearch() {
    batch(() => {
      input.set("");
      query.set("");
      filters.set(defaultSearchFilters);
      search.invalidate();
    });
  }

  function changeFilters(next: VideoSearchFilters) {
    const current = filters();
    if (current.order === next.order && current.duration === next.duration &&
        current.zone === next.zone && current.pubTime === next.pubTime) return;
    batch(() => {
      filters.set(next);
      search.invalidate();
    });
  }

  function currentFeed() {
    return view() === "search" ? search : discoveries[site()];
  }

  function refresh() {
    currentFeed().refresh();
  }

  function retry() {
    currentFeed().retry();
  }

  function scrollTop() {
    const position = scrollPositions[view()];
    return position?.generation === currentFeed().state().generation ? position.offset : 0;
  }

  function rememberScroll(next: number) {
    scrollPositions[view()] = { generation: currentFeed().state().generation, offset: Math.max(0, next) };
  }

  return {
    invalidateBilibili() {
      if (site() !== "bilibili" || section() === "recommend") discoveries.bilibili.invalidate();
    },
    recommendation: (target: Site) => discoveries[target].state(),
    view,
    site,
    section,
    input,
    query,
    filters: () => filters(),
    changeFilters,
    feed: currentFeed,
    selectSite,
    selectSection,
    openSearch,
    closeSearch,
    runSearch,
    clearSearch,
    refresh,
    retry,
    scrollTop,
    rememberScroll,
  };
}

export function VideoCatalog(props: {
  catalog: ReturnType<typeof createVideoCatalog>;
  onOpen: (route: VideoRoute, image?: VideoImage) => void;
  onBack?: () => void;
  onSearchBack?: () => void;
}) {
  const catalog = props.catalog;
  const view = () => catalog.view();
  const compactSearch = () => view() === "search" && compactSearchLayout();
  const navigation = isMobile ? createPageTransition() : undefined;
  const siteIndex = () => SITES.indexOf(catalog.site());
  const results = createTabTransition(
    () => `${catalog.site()}:${catalog.section()}:${catalog.query()}:${catalog.filters().order}`,
    () => [
      siteIndex(),
      SECTIONS[catalog.site()].findIndex((entry) => entry.id === catalog.section()),
      videoSearchOrders.findIndex((entry) => entry.value === catalog.filters().order),
    ],
  );
  const feed = () => catalog.feed();
  const state = () => feed().state();
  const items = () => state().items;
  const loading = () => state().status === "loading" || state().status === "refreshing";
  const hasItems = () => items().length > 0;
  const searchHint = () => view() === "search" && catalog.query().trim().length === 0;
  effect(() => {
    if (searchHint() || state().status !== "idle") return;
    untracked(() => feed().loadFirst());
  });
  const searchEmpty = () =>
    view() === "search" &&
    catalog.query().trim().length > 0 &&
    state().status === "ready" &&
    !hasItems();
  const browseEmpty = () => view() === "browse" && state().status === "ready" && !hasItems();
  const showSkeleton = () => !searchHint() && state().status === "loading" && !hasItems();
  const showError = () => !searchHint() && state().status === "error" && !hasItems();
  const showList = () => !searchHint() && hasItems();
  const searchArticle = () => catalog.site() === "acfun" && catalog.section() === "article";
  const searchNoun = () => searchArticle() ? "文章" : "视频";
  const searchTarget = () => searchArticle() ? "AcFun 文章" : `${siteLabel(catalog.site())}视频`;
  const direct = computed(() => parseVideoRoute(catalog.input()));
  const showFilters = () => view() === "search" && catalog.site() === "bilibili" && !!catalog.query();
  const resultIdentity = () =>
    `${view()}:${catalog.site()}:${catalog.section()}:${catalog.query()}:${state().generation}`;
  const feedLabel = () => view() === "search" ? "搜索结果" : "视频";
  const reveal = createCollectionMotion(videoGridColumns, !hasItems());

  let searchInput: InputRef | null = null;
  let restoreSearchFocus = false;
  cleanup(() => { restoreSearchFocus = false; });

  function openSearch() {
    navigation?.play("forward");
    catalog.openSearch();
  }

  function closeSearch() {
    if (props.onSearchBack) return props.onSearchBack();
    restoreSearchFocus = true;
    navigation?.play("back");
    catalog.closeSearch();
  }

  function clearSearch() {
    catalog.clearSearch();
    searchInput?.focus();
  }

  function attachSearchEntry(node: ViewRef | null) {
    if (!node || !restoreSearchFocus) return;
    void node.measure().then((layout) => {
      if (!layout || !restoreSearchFocus || view() !== "browse") return;
      restoreSearchFocus = false;
      node.focus();
    });
  }

  effect(() => {
    if (view() === "search") {
      return keymap.bind("escape", closeSearch, { scope: isMobile ? "app" : "window", when: "always" });
    }
    if (!props.onBack) return;
    return keymap.bind("escape", props.onBack, { scope: "app" });
  });

  effect(() => {
    if (!isMobile) return;
    const handleBack = view() === "search" ? closeSearch : props.onBack;
    if (!handleBack) return;
    return BackHandler.on("press", () => {
      handleBack();
      return true;
    });
  });

  function previewSite(index: number) {
    const target = SITES[index];
    if (searchHint()) return <EmptyState title="搜索视频" description={`输入关键词搜索${siteLabel(target)}视频，或粘贴作品链接。`} icon="search" />;
    const cached = () => catalog.recommendation(target);
    return (
      <If when={view() === "browse" && cached().items.length > 0} else={<VideoCardSkeletonGrid />}>
        <VideoCardGrid state={cached} showPortraitTag onOpen={props.onOpen} reveal={{ claim: () => undefined }} />
      </If>
    );
  }

  return (
    <View testID="video-catalog" style={navigation?.style} class="relative min-h-0 flex-1">
      <PageHeader
        trailingPair={view() === "browse" && catalog.site() === "bilibili"}
        leading={view() === "search" ? (
          <IconButton
            icon="arrow-left"
            label={props.onSearchBack ? "返回视频播放" : "返回视频发现"}
            size={isMobile ? "touchIcon" : "iconSm"}
            tone="foreground"
            testID="video-search-back"
            onPress={closeSearch}
          />
        ) : props.onBack ? (
          <IconButton
            icon="arrow-left"
            label="返回"
            size="iconSm"
            tone="foreground"
            testID="video-catalog-back"
            onPress={props.onBack}
          />
        ) : undefined}
        trailing={view() === "browse" ? (
          <View class="flex-row items-center gap-1">
            <If when={catalog.site() === "bilibili"}>
              <IconButton
                icon="smartphone"
                label="短视频"
                size={isMobile ? "touchIcon" : "iconSm"}
                tone="foreground"
                testID="video-shorts-open"
                onPress={() => props.onOpen({ kind: "shorts", id: "" })}
              />
            </If>
            <PageAction
              icon="search"
              label="搜索视频"
              accessibilityLabel="搜索视频"
              testID="video-search-open"
              viewRef={attachSearchEntry}
              onPress={openSearch}
            />
          </View>
        ) : undefined}
      >
        <PageTabs label="视频平台" indicatorColor={token(`site-accent-${catalog.site()}`)}>
          <Each of={SITES} key={(site) => site}>
            {(site) => (
              <PageTab
                label={siteLabel(site())}
                icon={<SiteLogo siteId={site()} className="size-5" />}
                selected={catalog.site() === site()}
                testID={`video-site-${site()}`}
                onPress={() => catalog.selectSite(site())}
              />
            )}
          </Each>
        </PageTabs>
      </PageHeader>

      <If when={view() === "browse"}>
        <View
          testID="video-category-bar"
          class={`${browseWidthClass} shrink-0 flex-row items-center gap-2 border-b border-border-subtle ${isMobile ? "h-10 px-4" : "h-10 px-5"}`}
        >
          <If when={!isMobile && catalog.site() === "bilibili" && catalog.section() === "recommend"}><View class="w-40 shrink-0" /></If>
          <ChipTabs label="视频分类" align={isMobile ? "start" : "center"} compact>
            <Each of={SECTIONS[catalog.site()]} key={(entry) => entry.id}>
              {(entry) => (
                <ChipTab
                  label={entry().label}
                  fitLabel={isMobile}
                  selected={catalog.section() === entry().id}
                  testID={`video-section-${catalog.site()}-${entry().id}`}
                  onPress={() => catalog.selectSection(entry().id)}
                />
              )}
            </Each>
          </ChipTabs>
          <If when={!isMobile && catalog.site() === "bilibili" && catalog.section() === "recommend"}>
            <View class="w-40 shrink-0 items-end"><VideoRecommendApi /></View>
          </If>
        </View>
      </If>

      <View class={`${browseWidthClass} min-h-0 flex-1 flex-col overflow-hidden ${isMobile ? "gap-2 px-4 pb-4" : "gap-3 pb-5 pl-5 pr-[30px]"} ${view() === "browse" ? (isMobile ? "pt-2" : "pt-3") : isMobile ? "" : "pt-4"}`}>
        <If when={view() === "search"}>
          <View
            testID="video-search-bar"
            role="search"
            accessibilityLabel="视频搜索"
            class={`${browseSearchRowClass} mx-auto w-full max-w-3xl shrink-0`}
          >
            <BrowseSearchField
              testID="video-search"
              source={catalog.site()}
              history={videoSearchHistory}
              historyType="视频"
              suggest={searchArticle() ? undefined : NativeVideo.searchSuggestions}
              placeholder={searchArticle() ? "搜索 AcFun 文章" : "搜索视频或输入链接"}
              label={"搜索" + searchTarget()}
              submitLabel={searchArticle() ? "搜索文章" : "搜索视频"}
              direct={Boolean(direct())}
              value={catalog.input()}
              query={catalog.query()}
              inputRef={(node) => { searchInput = node; }}
              onChange={catalog.input.set}
              onSearch={() => {
                const route = direct();
                if (isMobile && route) props.onOpen(route);
                else catalog.runSearch();
              }}
              onClear={clearSearch}
            />
            <If when={isMobile && showFilters()}>
              <VideoSearchFilterButton filters={catalog.filters()} onChange={catalog.changeFilters} />
            </If>
            <If when={isMobile ? null : direct()}>
              {(route) => (
                <Button
                  label="打开"
                  size="sm"
                  accessibilityLabel="打开识别到的内容"
                  testID="video-search-direct-open"
                  onPress={() => props.onOpen(route())}
                />
              )}
            </If>
          </View>
        </If>

        <If when={!isMobile && showFilters()}>
          <VideoSearchFiltersBar filters={catalog.filters()} onChange={catalog.changeFilters} />
        </If>

        <SwipePages index={siteIndex()} count={SITES.length} transition={results} preview={previewSite}
          hidden={compactSearch()}
          onIndexChange={(index) => catalog.selectSite(SITES[index])} class={isMobile ? "-mx-4" : "-mr-[30px] overflow-hidden"}
          contentClass={isMobile ? "gap-3 pl-4" : "gap-3"}>
          <If when={searchHint()}>
            <EmptyState
              testID="video-search-hint"
              title={`搜索${searchNoun()}`}
              description={
                searchArticle()
                  ? "输入关键词搜索 AcFun 文章，或粘贴文章链接。"
                  : `输入关键词搜索${searchTarget()}，或粘贴作品链接。`
              }
              icon="search"
              class="min-h-0"
            />
          </If>

          <If when={showSkeleton()}>
            <VideoCardSkeletonGrid />
          </If>

          <If when={showError()}>
            <EmptyState
              testID="video-results-error"
              title={view() === "search" ? "无法加载搜索结果" : "无法加载视频"}
              description={videoErrorText(state().error, "请检查网络后重试。")}
              icon="circle-alert"
              class="min-h-0"
              action={
                <Button
                  label="重试"
                  size="sm"
                  onPress={() => catalog.retry()}
                />
              }
            />
          </If>

          <If when={searchEmpty() || browseEmpty()}>
            <RefreshEmpty refreshing={loading()} onRefresh={catalog.refresh}>
              <If when={searchEmpty()} else={
                <EmptyState
                  testID="video-browse-empty"
                  title="这里暂时没有视频"
                  description="换个分类或稍后下拉刷新。"
                  icon="video"
                  class="min-h-0"
                />
              }>
                <EmptyState
                  testID="video-search-empty"
                  title={`没有找到相关${searchNoun()}`}
                  description={catalog.site() === "bilibili"
                    ? "试试其他关键词，或调整筛选条件。"
                    : `试试更短的关键词，或换一个${searchArticle() ? "频道" : "平台"}。`}
                  icon="search-x"
                  class="min-h-0"
                  action={<Button label="清除搜索" size="sm" onPress={clearSearch} />}
                />
              </If>
            </RefreshEmpty>
          </If>

          <If when={state().status === "refresh-error" && hasItems() ? state().error : false}>
            {(message) => (
              <View
                testID="video-refresh-warning"
                class={`flex-row items-center gap-2 rounded-(--radius) border border-border bg-card px-3 py-2 ${isMobile ? "" : "mr-[30px]"}`}
              >
                <Icon name="circle-alert" size={16} tone="muted" />
                <Text accessibilityLiveRegion="polite" class="min-w-0 flex-1 text-sm text-muted-foreground">
                  刷新失败：{message()} 仍在显示上次结果。
                </Text>
                <Button
                  label="重试"
                  variant="ghost"
                  size="sm"
                  accessibilityLabel="重试刷新视频列表"
                  onPress={() => catalog.refresh()}
                />
              </View>
            )}
          </If>

          <If when={showList()}>
            <Each of={[resultIdentity()]} key={(identity) => identity}>
              {(identity) => (
                <VideoCardGrid
                  state={state}
                  showPortraitTag={view() === "browse"}
                  onOpen={props.onOpen}
                  reveal={reveal}
                  label={view() === "search" ? "搜索结果" : "视频列表"}
                  scrollTop={catalog.scrollTop()}
                  onScroll={(offset) => { if (identity() === resultIdentity()) catalog.rememberScroll(offset); }}
                  onLoadMore={() => { if (identity() === resultIdentity()) feed().loadMore(); }}
                  refreshing={state().status === "refreshing"}
                  onRefresh={catalog.refresh}
                  refreshDisabled={state().status === "more-loading" || state().status === "loading"}
                  footer={
                    <VideoFeedFooter
                      state={state}
                      label={feedLabel()}
                      onRetry={catalog.retry}
                    />
                  }
                />
              )}
            </Each>
          </If>
        </SwipePages>

      </View>
    </View>
  );
}

export function VideoFeedFooter(props: {
  state: () => VideoFeedState;
  label: string;
  onRetry: () => void;
}) {
  const status = () => props.state().status;
  return (
    <If when={
      status() === "more-loading" ||
      status() === "more-error" ||
      (status() === "ready" && !props.state().hasMore)
    }>
      <View class="min-h-10 flex-row items-center justify-center gap-2">
        <If when={status() === "more-loading"} else={
          <Text
            testID="video-feed-status"
            accessibilityLiveRegion="polite"
            class="text-sm text-muted-foreground"
          >
            {status() === "more-error" ? `加载更多${props.label}失败` : `没有更多${props.label}`}
          </Text>
        }>
          <LoadingIndicator label={`正在加载更多${props.label}`} testID="video-feed-loading" />
        </If>
        <If when={status() === "more-error"}>
          <Button
            label="重试"
            accessibilityLabel={`重试加载更多${props.label}`}
            size="sm"
            variant="ghost"
            testID="video-feed-retry"
            onPress={props.onRetry}
          />
        </If>
      </View>
    </If>
  );
}

type VideoCardGridProps = {
  state: () => VideoFeedState<VideoCard>;
  authorPage?: boolean;
  showPortraitTag?: boolean;
  onOpen: (route: VideoRoute, image?: VideoImage) => void;
  reveal?: CollectionMotion;
  label?: string;
  scrollTop?: number;
  onScroll?: (offset: number) => void;
  onLoadMore?: () => void;
  refreshing?: boolean;
  onRefresh?: () => void;
  refreshDisabled?: boolean;
  footer?: JSX.Element;
};

export function VideoCardGrid(props: VideoCardGridProps) {
  const actions = createVideoCardActions();
  const visible = computed(() => visibleVideoCards(props.state().items));
  const manualLoad = () => !props.authorPage && props.state().status === "ready" && props.state().hasMore
    && visible().length < props.state().items.length;
  const loadMore = () => (
    <If when={manualLoad()}>
      <Button label="加载更多" variant="ghost" size="sm" onPress={props.onLoadMore} />
    </If>
  );
  return (
    <If when={visible().length > 0} else={
      <If when={videoAuthorBlocksLoading()} else={
        <RefreshEmpty refreshing={props.refreshing} onRefresh={props.onRefresh} refreshDisabled={props.refreshDisabled}>
          <EmptyState
            title={props.authorPage ? "已屏蔽这位 UP 主" : "当前结果已全部屏蔽"}
            description="可在设置的「播放与弹幕」中解除屏蔽。"
            icon="ban"
            action={loadMore()}
          />
          <If when={props.state().status === "more-loading" || props.state().status === "more-error"}>{props.footer}</If>
        </RefreshEmpty>
      }><VideoCardSkeletonGrid /></If>
    }>
      <VideoCardList {...props} items={visible()} actions={actions} footer={<>{props.footer}{loadMore()}</>} />
    </If>
  );
}

export function VideoCardList(props: Omit<VideoCardGridProps, "state"> & {
  columns?: number;
  listRef?: (ref: ListRef | null) => void;
  items: readonly VideoCard[];
  actions: ReturnType<typeof createVideoCardActions>;
}) {
  const reveal = props.reveal ?? createCollectionMotion(videoGridColumns);
  const transition = ImageTransition();
  let viewportRef: ViewRef | null = null;
  let lastScrollOffset = props.scrollTop ?? 0;
  return (
    <RefreshList
      ref={(node) => { viewportRef = node; props.listRef?.(node); }}
      testID="video-cards"
      accessibilityLabel={props.label ?? "视频列表"}
      class="min-h-0 flex-1"
      each={props.items}
      keyExtractor={cardKey}
      numColumns={props.columns ?? videoGridColumns()}
      estimatedItemSize={164}
      contentStyle={{ columnGap: isMobile ? 8 : 12, rowGap: isMobile ? 12 : 16, paddingLeft: 1, paddingRight: isMobile ? 16 : 30, paddingTop: 1, paddingBottom: 16 }}
      contentOffset={props.scrollTop === undefined ? undefined : { y: props.scrollTop }}
      loadMoreThreshold={0.25}
      onLoadMore={props.onLoadMore}
      refreshing={props.refreshing}
      onRefresh={props.onRefresh}
      refreshDisabled={props.refreshDisabled ?? props.onRefresh === undefined}
      footer={props.footer}
      onScroll={(event) => {
        const offset = event.offset.y;
        if (Math.abs(offset - lastScrollOffset) > 0.5) {
          lastScrollOffset = offset;
          transition?.cancelOnScroll();
        }
        props.onScroll?.(offset);
      }}
      scrollbar={catalogScrollbar}
    >
      {(item, index) => (
        <CollectionRevealItem reveal={reveal} index={index}>
          <VideoCardMenu
            item={item}
            actions={props.actions}
            onAuthor={props.onOpen}
            allowAuthor={() => !props.authorPage}
            trigger={<CatalogCard item={item} clip={() => viewportRef} showPortraitTag={props.showPortraitTag} onOpen={props.onOpen} />}
          />
        </CollectionRevealItem>
      )}
    </RefreshList>
  );
}

export function VideoCardSkeletonGrid(props: { columns?: number }) {
  return (
    <View
      testID="video-cards-loading"
      accessibilityLabel="正在加载视频"
      accessibilityLiveRegion="polite"
      class={`${skeletonGridClass} ${isMobile ? "gap-x-2 gap-y-3 pr-4" : "gap-x-3 gap-y-4 pr-[30px]"}`}
      style={{ gridTemplateColumns: `repeat(${props.columns ?? videoGridColumns()}, minmax(0, 1fr))` }}
    >
      <Each of={SKELETON_ITEMS}>
        {(index) => (
          <View
            testID={`video-cards-loading-card-${index()}`}
            class={`${skeletonMotion} flex-col overflow-hidden rounded-[16.8px] bg-card ring-1 ring-border-subtle`}
          >
            <View class="w-full bg-muted" style={{ aspectRatio: "16 / 9" }} />
            {isMobile ? <CoverCardCaptionSkeleton /> : (
              <View class="gap-2 px-2 pb-2.5 pt-2">
                <View class="h-3.5 w-4/5 rounded-full bg-muted" />
                <View class="h-3 w-1/2 rounded-full bg-muted" />
              </View>
            )}
          </View>
        )}
      </Each>
    </View>
  );
}

function CatalogCard(props: {
  item: () => VideoCard;
  clip: () => ViewRef | null;
  showPortraitTag?: boolean;
  onOpen: (route: VideoRoute, image?: VideoImage) => void;
}) {
  const failedCover = signal("");
  const itemRoute = () => workRoute(props.item().kind, props.item().id);
  const cover = () => {
    const url = videoCover(props.item().cover);
    return url && failedCover() !== url ? url : undefined;
  };
  const source = createVideoSource(
    "catalog",
    () => cardKey(props.item()),
    () => videoWorkKind(props.item().kind) && props.item().id ? cover() : undefined,
    props.clip,
  );
  const portrait = () => props.showPortraitTag && props.item().orientation === "portrait";
  const views = () => videoWorkKind(props.item().kind) && props.item().playCount > 0 ? formatOnline(props.item().playCount) : undefined;
  const duration = () => props.item().duration > 0 ? formatMediaTime(props.item().duration) : undefined;
  const title = () => props.item().title.trim() || "未命名视频";
  const owner = () => props.item().author || props.item().badge || props.item().channelName || " ";
  return (
    <Button
      variant="card"
      size="md"
      class="group w-full min-w-0 flex-col items-stretch justify-start gap-0 overflow-hidden rounded-[16.8px] bg-card p-0 text-left ring-1 ring-border-subtle hover:bg-card-elevated active:bg-muted"
      accessibilityHint={isMobile ? "长按查看卡片操作" : "右键或按 Shift+F10 查看卡片操作"}
      accessibilityLabel={`打开 ${title()}${portrait() ? "，竖屏" : ""}`}
      accessibilityDescription={[views() ? `${props.item().playCount} 次播放` : "", duration() ? `时长 ${duration()}` : ""].filter(Boolean).join("，")}
      onPress={() => {
        const route = itemRoute();
        if (route) props.onOpen(route, source.image());
      }}
    >
      <View
        ref={source.ref}
        testID={`video-catalog-cover:${cardKey(props.item())}`}
        onLayout={source.onLayout}
        sharedElement={source.key()}
        class="relative w-full overflow-hidden bg-muted"
        style={{ aspectRatio: "16 / 9", opacity: source.returning() ? 0 : 1 }}
      >
        <If
          when={cover()}
          else={
            <View class="size-full items-center justify-center">
              <Icon name="video" size={20} tone="muted" />
            </View>
          }
        >
          {(src) => (
            <Image
              src={src()}
              onError={() => failedCover.set(src())}
              accessible={false}
              accessibilityElementsHidden
              class={`size-full object-cover ${coverMotion}`}
            />
          )}
        </If>
        <CoverLabels portrait={portrait()} views={views()} duration={duration()} />
      </View>
      <CoverCardCaption title={title()} owner={owner()} />
    </Button>
  );
}

export function VideoAuthorRoute(props: { active: boolean; mid: string; title: string; onBack: () => void; onOpen: (route: VideoRoute, image?: VideoImage) => void }) {
  const feed = createVideoFeed(
    (page) => NativeVideo.browse("bilibili", "author", props.mid, page),
    "请稍后重试。",
    cardKey,
  );
  let scrollTop = 0;
  effect(() => { if (props.active) untracked(feed.loadFirst); });
  return (
    <If when={props.active}>
      <VideoAuthorPage feed={feed} title={props.title} scrollTop={scrollTop} onScroll={(offset) => { if (props.active) scrollTop = Math.max(0, offset); }} onBack={props.onBack} onOpen={props.onOpen} />
    </If>
  );
}

function VideoAuthorPage(props: {
  feed: ReturnType<typeof createVideoFeed<VideoCard>>;
  title: string;
  scrollTop: number;
  onScroll: (offset: number) => void;
  onBack: () => void;
  onOpen: (route: VideoRoute, image?: VideoImage) => void;
}) {
  const feed = props.feed;
  const state = () => feed.state();
  const items = () => state().items;
  const headerTitle = () => state().status === "idle" || state().status === "loading" ? "" : `${props.title} 的投稿`;
  const showSkeleton = () => state().status === "loading" && items().length === 0;
  const showError = () => state().status === "error" && items().length === 0;
  const showEmpty = () => state().status === "ready" && items().length === 0;
  const reveal = createCollectionMotion(videoGridColumns, items().length === 0);
  return (
    <View class="min-h-0 flex-1" testID="video-author">
      <View class="shrink-0 flex-row items-center gap-3 border-b border-border-subtle px-5 py-2">
        <IconButton icon="arrow-left" label="返回" onPress={props.onBack} />
        <Text class="min-w-0 flex-1 truncate text-base font-semibold text-foreground" role="header">{headerTitle()}</Text>
      </View>
      <View class={`${browseWidthClass} min-h-0 flex-1 flex-col gap-3 pt-4 ${isMobile ? "pb-4 pl-4" : "pb-5 pl-5"}`}>
        <If when={showSkeleton()}>
          <VideoCardSkeletonGrid />
        </If>
        <If when={showError()}>
          <EmptyState
            title="无法加载投稿"
            description={videoErrorText(state().error, "请稍后重试。")}
            icon="circle-alert"
            class="min-h-0"
            action={<Button label="重试" size="sm" onPress={() => feed.retry()} />}
          />
        </If>
        <If when={showEmpty()}>
          <EmptyState title="暂无投稿" description="这位作者暂时没有可显示的投稿。" icon="video" class="min-h-0" />
        </If>
        <If when={items().length > 0}>
          <VideoCardGrid
            state={state}
            authorPage
            onOpen={props.onOpen}
            reveal={reveal}
            label="作者投稿"
            scrollTop={props.scrollTop}
            onScroll={props.onScroll}
            onLoadMore={() => feed.loadMore()}
            refreshing={state().status === "refreshing"}
            onRefresh={() => feed.refresh()}
            refreshDisabled={state().status === "more-loading" || state().status === "loading"}
            footer={<VideoFeedFooter state={state} label="投稿" onRetry={() => feed.retry()} />}
          />
        </If>
      </View>
    </View>
  );
}
