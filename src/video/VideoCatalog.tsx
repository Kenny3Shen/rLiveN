import { batch, computed, effect, Image, List, Text, View, resource, signal, windowSize } from "nsh";
import { Video as NativeVideo, type VideoCard } from "rlive-native";
import { Button, ChipTab, ChipTabs, EmptyState, IconButton, LoadingIndicator, PageHeader, PageTab, PageTabs } from "../ui";
import { formatMediaTime } from "../ui/MediaTimeline";
import { SearchField } from "../ui/SearchField";
import { SiteLogo } from "../ui/SiteLogo";
import { parseVideoRoute, workRoute, type VideoRoute } from "./routes";

type Site = "bilibili" | "acfun";
const SITES: readonly Site[] = ["bilibili", "acfun"];
const SECTIONS = {
  bilibili: [{ id: "recommend", label: "推荐" }, { id: "popular", label: "热门" }, { id: "bangumi", label: "番剧" }, { id: "movie", label: "影视" }],
  acfun: [{ id: "recommend", label: "视频" }, { id: "article", label: "文章" }],
};

export function videoErrorText(error: unknown, fallback: string): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return text.trim() || fallback;
}

export function videoCover(source: string): string | undefined {
  if (source.startsWith("//")) return `https:${source}`;
  return /^https?:\/\//i.test(source) ? source : undefined;
}

export function createVideoCatalog(active: () => boolean) {
  const site = signal<Site>("bilibili");
  const section = signal("recommend");
  const input = signal("");
  const query = signal("");
  const page = signal(1);
  const visited = signal(active());
  let offset = 0;
  effect(() => { if (active()) visited.set(true); });
  const request = computed(() => {
    if (!visited()) return false;
    const tab = section();
    const keyword = query();
    return { site: site(), section: keyword ? (tab === "article" ? "article-search" : "search") : tab, query: keyword || null, page: page() };
  });
  const results = resource(request, (input) => NativeVideo.browse(input.site, input.section, input.query, input.page));

  function selectSite(next: Site) {
    if (next === site()) return;
    offset = 0;
    batch(() => { site.set(next); section.set("recommend"); page.set(1); });
  }

  function selectSection(next: string) {
    if (next === section() && !query()) return;
    offset = 0;
    batch(() => { section.set(next); input.set(""); query.set(""); page.set(1); });
  }

  function search() {
    const next = input().trim();
    if (next === query() && page() === 1) return;
    offset = 0;
    batch(() => { query.set(next); page.set(1); });
  }

  function move(next: number) {
    if (results.loading() || next < 1) return;
    offset = 0;
    page.set(next);
  }

  return { site, section, input, query, page, results, selectSite, selectSection, search, move, scrollTop: () => offset, rememberScroll: (next: number) => { offset = next; } };
}

export function VideoCatalog(props: {
  catalog: ReturnType<typeof createVideoCatalog>;
  onOpen: (route: VideoRoute) => void;
  onBack?: () => void;
}) {
  const catalog = props.catalog;
  const results = catalog.results;
  const direct = () => parseVideoRoute(catalog.input());
  const hasResults = () => results.state() === "ready" || results.state() === "refreshing";
  return (
    <View class="min-h-0 flex-1" testID="video-catalog">
      <PageHeader leading={props.onBack ? <IconButton icon="arrow-left" label="返回" onPress={props.onBack} /> : undefined}>
        <PageTabs label="视频平台">
          <Each of={SITES} key={(site) => site}>
            {(site) => <PageTab label={site() === "bilibili" ? "Bilibili" : "AcFun"} icon={<SiteLogo siteId={site()} className="size-5" />} selected={catalog.site() === site()} onPress={() => catalog.selectSite(site())} />}
          </Each>
        </PageTabs>
      </PageHeader>
      <View class="h-12 shrink-0 flex-row items-center justify-center border-b border-border-subtle">
        <ChipTabs label="视频分类">
          <Each of={SECTIONS[catalog.site()]} key={(section) => section.id}>
            {(section) => <ChipTab label={section().label} selected={catalog.section() === section().id} onPress={() => catalog.selectSection(section().id)} />}
          </Each>
        </ChipTabs>
        <If when={catalog.site() === "bilibili"}>
          <Button label="短视频" size="compact" variant="ghost" onPress={() => props.onOpen({ kind: "shorts", id: "" })} />
        </If>
      </View>
      <View class="mx-auto w-full max-w-3xl shrink-0 flex-row items-center gap-2 px-5 py-3">
        <SearchField label="搜索视频或输入链接" testID="video-search" value={catalog.input()} onChange={catalog.input.set} onSubmit={catalog.search} />
        <Button label="搜索" size="sm" onPress={catalog.search} />
        <If when={direct()}>{(route) => <Button label="打开" size="sm" onPress={() => props.onOpen(route())} />}</If>
        <If when={catalog.query()}>
          <IconButton icon="x" label="清除搜索" size="iconSm" onPress={() => catalog.selectSection(catalog.section())} />
        </If>
      </View>
      <If when={hasResults()}>
        <VideoCardGrid items={results()?.items ?? []} onOpen={props.onOpen} scrollTop={catalog.scrollTop()} onScroll={catalog.rememberScroll} />
      </If>
      <If when={results.loading() && !hasResults()}>
        <View class="flex-1 items-center justify-center"><LoadingIndicator label="正在加载视频" size={24} /></View>
      </If>
      <If when={results.state() === "errored"}>
        <EmptyState title="无法加载视频" description={videoErrorText(results.error(), "请检查网络后重试。")} icon="circle-alert" action={<Button label="重试" size="sm" onPress={() => void results.refetch()} />} />
      </If>
      <View class="shrink-0 flex-row items-center justify-between border-t border-border-subtle px-5 py-2">
        <Button label="刷新" size="compact" variant="ghost" disabled={results.loading()} onPress={() => void results.refetch()} />
        <VideoPagination page={catalog.page()} loading={results.loading()} hasMore={Boolean(results()?.hasMore)} onPage={catalog.move} />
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
  scrollTop?: number;
  onScroll?: (offset: number) => void;
}) {
  return (
    <List
      testID="video-cards"
      class="min-h-0 flex-1"
      each={props.items}
      keyExtractor={(item) => `${item.kind}:${item.id}`}
      numColumns={Math.max(2, Math.min(6, Math.floor((windowSize().width - 108) / 210)))}
      estimatedItemSize={184}
      contentClass="gap-3 px-5 pb-4"
      contentOffset={props.scrollTop === undefined ? undefined : { y: props.scrollTop }}
      onScroll={(event) => props.onScroll?.(event.offset.y)}
      empty={() => <EmptyState title="没有找到内容" icon="search-x" collection />}
    >
      {(item) => <CatalogCard item={item()} onOpen={props.onOpen} />}
    </List>
  );
}

function CatalogCard(props: { item: VideoCard; onOpen: (route: VideoRoute) => void }) {
  return (
    <Button
      variant="row"
      class="min-w-0 flex-1 flex-col items-stretch justify-start gap-1 p-2"
      accessibilityLabel={`打开 ${props.item.title}`}
      onPress={() => {
        const route = workRoute(props.item.kind, props.item.id);
        if (route) props.onOpen(route);
      }}
    >
      <View class="relative aspect-video w-full overflow-hidden rounded-lg bg-muted">
        <Image src={videoCover(props.item.cover)} class="size-full object-cover" accessible={false} />
        <If when={props.item.duration > 0}>
          <Text class="absolute bottom-1 right-1 rounded-sm bg-media-stage/75 px-1 py-0.5 font-mono text-xs text-media-controls-foreground">{formatMediaTime(props.item.duration)}</Text>
        </If>
      </View>
      <Text class="truncate text-sm font-medium text-foreground">{props.item.title}</Text>
      <Text class="truncate text-xs text-muted-foreground">{props.item.author || props.item.badge || props.item.channelName || " "}</Text>
    </Button>
  );
}

export function VideoAuthorPage(props: { mid: string; title: string; onBack: () => void; onOpen: (route: VideoRoute) => void }) {
  const page = signal(1);
  const results = resource(page, (value) => NativeVideo.browse("bilibili", "author", props.mid, value));
  return (
    <View class="min-h-0 flex-1 gap-3">
      <View class="shrink-0 flex-row items-center gap-3 border-b border-border-subtle px-5 py-2">
        <IconButton icon="arrow-left" label="返回" onPress={props.onBack} />
        <Text class="min-w-0 flex-1 truncate text-base font-semibold text-foreground" role="header">{props.title} 的投稿</Text>
        <VideoPagination page={page()} hasMore={Boolean(results()?.hasMore)} loading={results.loading()} onPage={page.set} />
      </View>
      <If when={results.state() === "ready"}><VideoCardGrid items={results()?.items ?? []} onOpen={props.onOpen} /></If>
      <If when={results.loading()}><View class="flex-1 items-center justify-center"><LoadingIndicator label="正在加载投稿" /></View></If>
      <If when={results.state() === "errored"}>
        <EmptyState title="无法加载投稿" description={videoErrorText(results.error(), "请稍后重试。")} action={<Button label="重试" size="sm" onPress={() => void results.refetch()} />} />
      </If>
    </View>
  );
}
