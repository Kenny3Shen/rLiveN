import {
  batch,
  cleanup,
  computed,
  effect,
  Image,
  keymap,
  List,
  resource,
  Scroll,
  signal,
  Text,
  token,
  View,
  windowSize,
  type InputRef,
  type ViewRef,
} from "nsh";
import { Input } from "nsh/base";
import { Video as NativeVideo, type VideoCard } from "rlive-native";
import { Button, ChipTab, ChipTabs, EmptyState, Icon, IconButton, PageHeader, PageTab, PageTabs } from "../ui";
import { formatMediaTime } from "../ui/MediaTimeline";
import { SiteLogo } from "../ui/SiteLogo";
import { liveContentTextStyle } from "../ui/tokens";
import { parseVideoRoute, workRoute, type VideoRoute } from "./routes";

type Site = "bilibili" | "acfun";
type CatalogView = "browse" | "search";

const SITES: readonly Site[] = ["bilibili", "acfun"];
const SECTIONS = {
  bilibili: [{ id: "recommend", label: "推荐" }, { id: "popular", label: "热门" }, { id: "bangumi", label: "番剧" }, { id: "movie", label: "影视" }],
  acfun: [{ id: "recommend", label: "视频" }, { id: "article", label: "文章" }],
};
const SKELETON_ITEMS = Array.from({ length: 12 }, (_, index) => index);

function siteLabel(site: Site): string {
  return site === "bilibili" ? "Bilibili" : "AcFun";
}

function videoGridColumns(): number {
  const { width } = windowSize();
  return width >= 1280 ? 6 : width >= 1024 ? 5 : 4;
}

export function videoErrorText(error: unknown, fallback: string): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return text.trim() || fallback;
}

export function videoCover(source: string): string | undefined {
  if (source.startsWith("//")) return `https:${source}`;
  return /^https?:\/\//i.test(source) ? source : undefined;
}

export function createVideoCatalog(active: () => boolean) {
  const view = signal<CatalogView>("browse");
  const site = signal<Site>("bilibili");
  const section = signal("recommend");
  const input = signal("");
  const query = signal("");
  const browsePage = signal(1);
  const searchPage = signal(1);
  const visited = signal(active());
  let browseOffset = 0;
  let searchOffset = 0;

  effect(() => { if (active()) visited.set(true); });

  const discoveryRequest = computed(() => {
    if (!visited()) return false;
    return { site: site(), section: section(), page: browsePage() };
  });
  const discovery = resource(discoveryRequest, (request) =>
    NativeVideo.browse(request.site, request.section, null, request.page),
  );

  const searchRequest = computed(() => {
    if (!visited() || view() !== "search") return false;
    const keyword = query().trim();
    if (!keyword) return false;
    const target = site() === "acfun" && section() === "article" ? "article-search" : "search";
    return { site: site(), section: target, query: keyword, page: searchPage() };
  });
  const search = resource(searchRequest, (request) =>
    NativeVideo.browse(request.site, request.section, request.query, request.page),
  );

  function selectSite(next: Site) {
    if (next === site()) return;
    browseOffset = 0;
    searchOffset = 0;
    batch(() => {
      site.set(next);
      section.set("recommend");
      browsePage.set(1);
      searchPage.set(1);
    });
  }

  function selectSection(next: string) {
    if (next === section()) return;
    browseOffset = 0;
    batch(() => {
      section.set(next);
      browsePage.set(1);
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
    searchOffset = 0;
    batch(() => {
      query.set(next);
      searchPage.set(1);
    });
  }

  function clearSearch() {
    searchOffset = 0;
    batch(() => {
      input.set("");
      query.set("");
      searchPage.set(1);
    });
  }

  function results() {
    return view() === "search" ? search : discovery;
  }

  function move(next: number) {
    if (results().loading() || next < 1) return;
    if (view() === "search") {
      searchOffset = 0;
      searchPage.set(next);
    } else {
      browseOffset = 0;
      browsePage.set(next);
    }
  }

  function scrollTop() {
    return view() === "search" ? searchOffset : browseOffset;
  }

  function rememberScroll(next: number) {
    if (view() === "search") searchOffset = next;
    else browseOffset = next;
  }

  return {
    view,
    site,
    section,
    input,
    query,
    browsePage,
    searchPage,
    discovery,
    search,
    results,
    selectSite,
    selectSection,
    openSearch,
    closeSearch,
    runSearch,
    clearSearch,
    move,
    scrollTop,
    rememberScroll,
  };
}

export function VideoCatalog(props: {
  catalog: ReturnType<typeof createVideoCatalog>;
  onOpen: (route: VideoRoute) => void;
  onBack?: () => void;
}) {
  const catalog = props.catalog;
  const view = () => catalog.view();
  const results = () => catalog.results();
  const items = () => results()()?.items ?? [];
  const loading = () => results().loading();
  const state = () => results().state();
  const currentPage = () => view() === "search" ? catalog.searchPage() : catalog.browsePage();
  const hasItems = () => items().length > 0;
  const searchHint = () => view() === "search" && catalog.query().trim().length === 0;
  const searchEmpty = () =>
    view() === "search" &&
    catalog.query().trim().length > 0 &&
    state() === "ready" &&
    !hasItems();
  const browseEmpty = () => view() === "browse" && state() === "ready" && !hasItems();
  const showSkeleton = () => !searchHint() && loading() && !hasItems();
  const showError = () => !searchHint() && state() === "errored" && !hasItems();
  const showList = () => !searchHint() && hasItems();
  const searchArticle = () => catalog.site() === "acfun" && catalog.section() === "article";
  const searchNoun = () => searchArticle() ? "文章" : "视频";
  const searchTarget = () => searchArticle() ? "AcFun 文章" : `${siteLabel(catalog.site())}视频`;
  const direct = () => parseVideoRoute(catalog.input());
  const resultIdentity = () => view() === "search"
    ? `search:${catalog.site()}:${catalog.section()}:${catalog.query()}:${catalog.searchPage()}`
    : `browse:${catalog.site()}:${catalog.section()}:${catalog.browsePage()}`;

  let searchInput: InputRef | null = null;
  let restoreFocus: "search" | null = null;
  cleanup(() => { restoreFocus = null; });

  function openSearch() {
    catalog.openSearch();
  }

  function closeSearch() {
    restoreFocus = "search";
    catalog.closeSearch();
  }

  function clearSearch() {
    catalog.clearSearch();
    searchInput?.focus();
  }

  function attachEntry(node: ViewRef | null) {
    if (!node || restoreFocus !== "search") return;
    void node.measure().then((layout) => {
      if (!layout || restoreFocus !== "search" || view() !== "browse") return;
      restoreFocus = null;
      node.focus();
    });
  }

  effect(() => {
    if (view() === "search") {
      return keymap.bind("escape", closeSearch, { scope: "window" });
    }
    if (!props.onBack) return;
    return keymap.bind("escape", props.onBack, { scope: "window" });
  });

  return (
    <View testID="video-catalog" class="min-h-0 flex-1 bg-background">
      <PageHeader
        leading={view() === "search" ? (
          <IconButton
            icon="arrow-left"
            label="返回视频发现"
            size="iconSm"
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
                icon="video"
                label="短视频"
                size="iconSm"
                tone="foreground"
                testID="video-shorts-open"
                onPress={() => props.onOpen({ kind: "shorts", id: "" })}
              />
            </If>
            <IconButton
              icon="search"
              label="搜索视频"
              size="iconSm"
              tone="foreground"
              testID="video-search-open"
              viewRef={attachEntry}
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
          class="mx-auto h-12 w-full max-w-[1600px] shrink-0 flex-row items-center gap-2 border-b border-border-subtle px-5"
        >
          <Scroll horizontal class="h-full min-w-0 flex-1">
            <ChipTabs label="视频分类">
              <Each of={SECTIONS[catalog.site()]} key={(entry) => entry.id}>
                {(entry) => (
                  <ChipTab
                    label={entry().label}
                    selected={catalog.section() === entry().id}
                    testID={`video-section-${catalog.site()}-${entry().id}`}
                    onPress={() => catalog.selectSection(entry().id)}
                  />
                )}
              </Each>
            </ChipTabs>
          </Scroll>
        </View>
      </If>

      <View class="mx-auto min-h-0 w-full max-w-[1600px] flex-1 flex-col gap-3 overflow-hidden pb-5 pl-5 pr-[30px] pt-4">
        <If when={view() === "search"}>
          <View
            testID="video-search-bar"
            role="search"
            accessibilityLabel="视频搜索"
            class="mx-auto w-full max-w-3xl shrink-0 flex-row items-center gap-2"
          >
            <View class="h-8 min-w-0 flex-1 flex-row items-center gap-1 rounded-(--radius) border border-input bg-background pl-2.5 pr-1 focus-within:ring-2 focus-within:ring-ring">
              <Input
                testID="video-search-input"
                ref={(node) => { searchInput = node; }}
                value={catalog.input()}
                onChange={({ value }) => catalog.input.set(value)}
                onSubmit={() => catalog.runSearch()}
                submitBehavior="submit"
                autoFocus
                autoCorrect={false}
                maxLength={300}
                placeholder={
                  searchArticle() ? "搜索 AcFun 文章" : "搜索视频或输入链接"
                }
                accessibilityLabel={`搜索${searchTarget()}`}
                class="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
              />
              <If when={catalog.input().length > 0}>
                <IconButton
                  icon="x"
                  size="iconXs"
                  iconSize={14}
                  label="清除视频搜索输入"
                  testID="video-search-clear"
                  onPress={clearSearch}
                />
              </If>
              <IconButton
                icon="search"
                size="iconXs"
                iconSize={16}
                label={`搜索${searchNoun()}`}
                testID="video-search-submit"
                onPress={() => catalog.runSearch()}
              />
            </View>
            <If when={direct()}>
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

        <View class="min-h-0 flex-1 flex-col gap-3 overflow-hidden">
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
              description={videoErrorText(results().error(), "请检查网络后重试。")}
              icon="circle-alert"
              class="min-h-0"
              action={
                <Button
                  label="重试"
                  size="sm"
                  onPress={() => void results().refetch()}
                />
              }
            />
          </If>

          <If when={searchEmpty()}>
            <EmptyState
              testID="video-search-empty"
              title={`没有找到相关${searchNoun()}`}
              description={`试试更短的关键词，或换一个${searchArticle() ? "频道" : "平台"}。`}
              icon="search-x"
              class="min-h-0"
              action={<Button label="清除搜索" size="sm" onPress={clearSearch} />}
            />
          </If>

          <If when={browseEmpty()}>
            <EmptyState
              testID="video-browse-empty"
              title="这里暂时没有视频"
              description="换个分类或稍后刷新。"
              icon="video"
              class="min-h-0"
              action={
                <Button
                  label="刷新"
                  size="sm"
                  onPress={() => void results().refetch()}
                />
              }
            />
          </If>

          <If when={showList()}>
            <Each of={[resultIdentity()]} key={(identity) => identity}>
              {() => (
                <VideoCardGrid
                  items={items()}
                  onOpen={props.onOpen}
                  label={view() === "search" ? "搜索结果" : "视频列表"}
                  scrollTop={catalog.scrollTop()}
                  onScroll={catalog.rememberScroll}
                />
              )}
            </Each>
          </If>
        </View>

        <View
          testID="video-catalog-footer"
          class="shrink-0 flex-row items-center justify-between gap-3 border-t border-border-subtle pt-3"
        >
          <Button
            label="刷新"
            size="compact"
            variant="ghost"
            disabled={searchHint() || loading()}
            accessibilityLabel={view() === "search" ? "刷新搜索结果" : "刷新视频列表"}
            onPress={() => void results().refetch()}
          />
          <VideoPagination
            page={currentPage()}
            loading={loading()}
            hasMore={Boolean(results()()?.hasMore)}
            onPage={catalog.move}
          />
        </View>
      </View>
    </View>
  );
}

export function VideoPagination(props: { page: number; loading: boolean; hasMore: boolean; onPage: (page: number) => void }) {
  return (
    <View class="shrink-0 flex-row items-center justify-end gap-2">
      <IconButton icon="chevron-left" label="上一页" size="iconSm" disabled={props.loading || props.page <= 1} onPress={() => props.onPage(props.page - 1)} />
      <Text class="text-xs tabular-nums text-muted-foreground">第 {props.page} 页</Text>
      <IconButton icon="chevron-right" label="下一页" size="iconSm" disabled={props.loading || !props.hasMore} onPress={() => props.onPage(props.page + 1)} />
    </View>
  );
}

export function VideoCardGrid(props: {
  items: readonly VideoCard[];
  onOpen: (route: VideoRoute) => void;
  label?: string;
  scrollTop?: number;
  onScroll?: (offset: number) => void;
}) {
  return (
    <List
      testID="video-cards"
      accessibilityLabel={props.label ?? "视频列表"}
      class="min-h-0 flex-1"
      each={props.items}
      keyExtractor={(item) => `${item.kind}:${item.id}`}
      numColumns={videoGridColumns()}
      estimatedItemSize={164}
      contentStyle={{ columnGap: 12, rowGap: 16, paddingHorizontal: 1, paddingTop: 1, paddingBottom: 16 }}
      contentOffset={props.scrollTop === undefined ? undefined : { y: props.scrollTop }}
      onScroll={(event) => props.onScroll?.(event.offset.y)}
    >
      {(item) => <CatalogCard item={item()} onOpen={props.onOpen} />}
    </List>
  );
}

function VideoCardSkeletonGrid() {
  return (
    <View
      testID="video-cards-loading"
      accessibilityLabel="正在加载视频"
      accessibilityLiveRegion="polite"
      class="grid gap-x-3 gap-y-4 px-px"
      style={{ gridTemplateColumns: `repeat(${videoGridColumns()}, minmax(0, 1fr))` }}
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

function CatalogCard(props: { item: VideoCard; onOpen: (route: VideoRoute) => void }) {
  const cover = () => videoCover(props.item.cover);
  const title = () => props.item.title.trim() || "未命名视频";
  const owner = () => props.item.author || props.item.badge || props.item.channelName || " ";
  return (
    <Button
      variant="ghost"
      size="md"
      class="w-full min-w-0 flex-col items-stretch justify-start gap-0 overflow-hidden rounded-[16.8px] bg-card p-0 text-left ring-1 ring-border-subtle hover:bg-card-elevated active:bg-muted"
      accessibilityLabel={`打开 ${title()}`}
      onPress={() => {
        const route = workRoute(props.item.kind, props.item.id);
        if (route) props.onOpen(route);
      }}
    >
      <View class="relative w-full overflow-hidden bg-muted" style={{ aspectRatio: "16 / 9" }}>
        <If
          when={cover()}
          else={
            <View class="size-full items-center justify-center">
              <Icon name="video" size={20} tone="muted" />
            </View>
          }
        >
          {(src) => <Image src={src()} accessible={false} accessibilityElementsHidden class="size-full object-cover" />}
        </If>
        <If when={props.item.duration > 0}>
          <Text class="absolute bottom-2 right-2 rounded-md bg-media-stage/65 px-1.5 py-0.5 font-mono text-[11px] font-medium leading-4 text-media-controls-foreground">
            {formatMediaTime(props.item.duration)}
          </Text>
        </If>
      </View>
      <View class="min-w-0 w-full flex-col gap-1 px-2 pb-2.5 pt-2">
        <Text class="truncate text-(length:--text-cover-title) font-medium leading-snug text-foreground" style={liveContentTextStyle}>
          {title()}
        </Text>
        <Text class="truncate text-xs text-muted-foreground">{owner()}</Text>
      </View>
    </Button>
  );
}

export function VideoAuthorPage(props: { mid: string; title: string; onBack: () => void; onOpen: (route: VideoRoute) => void }) {
  const page = signal(1);
  const results = resource(page, (value) => NativeVideo.browse("bilibili", "author", props.mid, value));
  const items = () => results()?.items ?? [];
  const loading = () => results.loading();
  const showSkeleton = () => loading() && items().length === 0;
  const showError = () => results.state() === "errored" && items().length === 0;
  const showEmpty = () => results.state() === "ready" && items().length === 0;
  return (
    <View class="min-h-0 flex-1" testID="video-author">
      <View class="shrink-0 flex-row items-center gap-3 border-b border-border-subtle px-5 py-2">
        <IconButton icon="arrow-left" label="返回" onPress={props.onBack} />
        <Text class="min-w-0 flex-1 truncate text-base font-semibold text-foreground" role="header">{props.title} 的投稿</Text>
        <VideoPagination page={page()} hasMore={Boolean(results()?.hasMore)} loading={loading()} onPage={page.set} />
      </View>
      <View class="mx-auto min-h-0 w-full max-w-[1600px] flex-1 flex-col gap-3 pb-5 pl-5 pr-[30px] pt-4">
        <If when={showSkeleton()}>
          <VideoCardSkeletonGrid />
        </If>
        <If when={showError()}>
          <EmptyState
            title="无法加载投稿"
            description={videoErrorText(results.error(), "请稍后重试。")}
            icon="circle-alert"
            class="min-h-0"
            action={<Button label="重试" size="sm" onPress={() => void results.refetch()} />}
          />
        </If>
        <If when={showEmpty()}>
          <EmptyState title="暂无投稿" description="这位作者暂时没有可显示的投稿。" icon="video" class="min-h-0" />
        </If>
        <If when={items().length > 0}>
          <Each of={[page()]} key={(value) => String(value)}>
            {() => <VideoCardGrid items={items()} onOpen={props.onOpen} label="作者投稿" />}
          </Each>
        </If>
      </View>
    </View>
  );
}
