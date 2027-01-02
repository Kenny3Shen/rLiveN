import {
  batch,
  cleanup,
  computed,
  effect,
  Keyboard,
  keymap,
  signal,
  Text,
  untracked,
  View,
  type InputRef,
  type ListRef,
  type ViewRef,
} from "nsh";
import type { ScrollbarTheme } from "nsh/base";
import { BackHandler } from "nsh/mobile";
import { createSearchHistoryStore } from "../shared/searchHistoryStore";
import {
  Button, ChipTab, ChipTabs, collectionColumns, Combobox,
  EmptyState, FloatingAction, Icon, IconButton, PageAction, PageHeader, PageTab, PageTabs,
  RefreshEmpty, RefreshList, Select,
} from "../ui";
import { BrowseSearchField } from "../ui/BrowseSearchField";
import { compactSearchLayout } from "../ui/SearchField";
import { createPageTransition, createTabTransition, skeletonMotion } from "../ui/motion";
import { browseSearchRowClass, browseWidthClass, searchHitSlop, selectTriggerClass, skeletonGridClass } from "../ui/styles";
import {
  iptvCheckIdentity,
  type IptvAvailabilityFilter,
  type IptvAvailabilityState,
} from "../features/iptv/availability";
import {
  DEFAULT_PLAYLIST_SOURCE,
  iptvFavoriteSourceId,
  playlistSourcesForSettings,
  type PlaylistSource,
} from "../features/iptv/playlistSource";
import type { IptvChannel } from "../features/iptv/types";
import { IptvChannelCard } from "./IptvChannelCard";
import { IptvPlayer } from "./IptvPlayer";
import { createIptvFavoritesSession } from "./iptvFavoritesSession";
import type { IptvPageProps } from "./types";
import { isMobile } from "../shell/device";
import { SwipePages } from "../ui/SwipePages";
import { createIptvBrowseSession, type IptvBrowseSession } from "./iptvBrowseSession";

export { createIptvBrowseSession } from "./iptvBrowseSession";

const CHANNEL_SKELETONS = Array.from({ length: 12 }, (_, index) => index);
const iptvSearchHistory = createSearchHistoryStore("iptv_search_history");

const iptvChannelScrollbar: ScrollbarTheme = {
  mode: "hover",
  minThumbLength: 48,
  vertical: {
    class: "absolute inset-y-0 right-0 w-2.5 px-0.5",
    thumbClass: "rounded-full bg-muted-foreground/40",
    accessibilityLabel: "IPTV 频道列表滚动条",
  },
};

const AVAILABILITY_ITEMS = [
  { value: "all", title: "全部状态" },
  { value: "available", title: "网络可达" },
  { value: "unavailable", title: "不可用" },
  { value: "unchecked", title: "未检测" },
  { value: "stale", title: "结果已陈旧" },
];

type IptvPageIntegrationProps = IptvPageProps & {
  session?: IptvBrowseSession;
  onWindowFillChange?: (filled: boolean) => void;
  onMobilePlayerChange?: (active: boolean) => void;
};

export function IptvPage(props: IptvPageIntegrationProps) {
  const session = props.session ?? createIptvBrowseSession(props.loadPlaylist, true);
  const {
    source,
    playlistChannels: channels,
    playlistLoading: browseLoading,
    playlistRefreshing: browseRefreshing,
    playlistFailed: browseHasError,
    searching,
    draft,
    query,
    availabilityFilter,
    availability,
    progress,
  } = session;
  const notice = signal<string | null>(null);
  const activeChannel = signal<IptvChannel | null>(null);
  const sources = computed(() =>
    playlistSourcesForSettings(props.customSourceLoading ? undefined : props.customSourceUrl),
  );
  const favoritesApi = props.favorites;
  const favoriteSourceId = computed(() => iptvFavoriteSourceId(source()));
  const sourceIndex = () => sources().findIndex((item) => item.id === source().id);
  const sourceTransition = createTabTransition(() => `${source().id}:${query()}`, sourceIndex);
  const navigation = isMobile ? createPageTransition() : undefined;
  const searchHint = () => searching() && !query();
  const compactSearch = () => searching() && compactSearchLayout();

  let disposed = false;
  let restoreSearchFocus = false;
  let searchInput: InputRef | null = null;
  let channelList: ListRef | null = null;
  let noticeTimer: number | undefined;
  cleanup(() => {
    disposed = true;
    if (isMobile) props.onMobilePlayerChange?.(false);
    session.cancelCheck();
    if (noticeTimer !== undefined) clearTimeout(noticeTimer);
  });

  if (isMobile) {
    const nested = computed(() => searching() || !!activeChannel());
    effect(() => {
      const hidden = nested();
      untracked(() => props.onMobilePlayerChange?.(hidden));
    });
  }

  function openSearch() {
    navigation?.play("forward");
    session.openSearch();
  }

  function closeSearch() {
    if (isMobile) Keyboard.dismiss();
    restoreSearchFocus = true;
    navigation?.play("back");
    session.closeSearch();
  }

  function attachSearchEntry(node: ViewRef | null) {
    if (!node || !restoreSearchFocus) return;
    void node.measure().then((layout) => {
      if (!layout || disposed || searching() || !restoreSearchFocus) return;
      restoreSearchFocus = false;
      node.focus();
    });
  }

  effect(() => {
    if (props.customSourceLoading || source().id !== "custom") return;
    const current = source();
    if (!sources().some((item) => item.id === current.id && item.url === current.url)) {
      untracked(() => selectSource(DEFAULT_PLAYLIST_SOURCE));
    }
  });

  effect(() => {
    if (!searching() || activeChannel()) return;
    const stopEscape = keymap.bind("escape", closeSearch, { when: "always" });
    const stopBack = isMobile ? BackHandler.on("press", () => { closeSearch(); return true; }) : undefined;
    return () => { stopEscape(); stopBack?.(); };
  });

  function showNotice(text: string) {
    if (noticeTimer !== undefined) clearTimeout(noticeTimer);
    notice.set(text);
    noticeTimer = setTimeout(() => {
      notice.set(null);
      noticeTimer = undefined;
    }, 4_000);
  }

  const favorites = createIptvFavoritesSession({
    api: favoritesApi,
    sourceId: favoriteSourceId,
    onNotice: showNotice,
  });

  const { groupOptions, effectiveGroup, matchingChannels, channels: filteredChannels } =
    session.createChannelFilters(channels);
  const groupItems = computed(() => [{ value: "all" }, ...groupOptions()]);
  const availabilityTitle = computed(
    () =>
      AVAILABILITY_ITEMS.find((item) => item.value === availabilityFilter())?.title ?? "全部状态",
  );
  const hasFilters = () => availabilityFilter() !== "all";
  const showResults = () => !searchHint() && !browseLoading() && !browseHasError();

  function resetBrowseScroll() {
    channelList?.scrollToOffset({ offset: 0 });
  }

  const previews = new Map<string, readonly IptvChannel[]>();

  function selectSource(next: PlaylistSource) {
    batch(() => {
      if (isMobile && source().id !== "custom" && channels().length) {
        previews.set(source().id, channels().slice(0, CHANNEL_SKELETONS.length));
      }
      if (!session.selectSource(next)) return;
      favorites.selectSource();
      closeChannel();
      notice.set(null);
      resetBrowseScroll();
    });
  }

  function previewSource(index: number) {
    const target = sources()[index];
    if (!target) return null;
    if (searchHint()) return <SearchHint source={target.label} />;
    if (searching()) return <IptvLoading testID={`iptv-swipe-preview-${target.id}`} />;
    const items = previews.get(target.id);
    if (!items) return <IptvLoading testID={`iptv-swipe-preview-${target.id}`} />;
    const unchecked = new Map<string, IptvAvailabilityState>();
    return (
      <View class="grid gap-2.5 pl-px pt-px" style={{ gridTemplateColumns: `repeat(${collectionColumns(272, false)}, minmax(0, 1fr))` }}>
        <Each of={items}>
          {(channel) => <IptvChannelCard channel={channel} availability={() => unchecked} onOpen={openChannel} />}
        </Each>
      </View>
    );
  }

  function setGroup(next: string) {
    if (next === effectiveGroup()) return;
    session.setGroup(next);
    resetBrowseScroll();
  }

  function submitSearch() {
    session.submitSearch(draft());
    resetBrowseScroll();
  }

  function clearSearch() {
    session.submitSearch("");
    searchInput?.focus();
  }

  function setAvailabilityFilter(next: IptvAvailabilityFilter) {
    session.setAvailabilityFilter(next);
    resetBrowseScroll();
  }

  function openChannel(channel: IptvChannel) {
    if (isMobile && searching()) Keyboard.dismiss();
    activeChannel.set(channel);
  }

  function closeChannel() {
    if (!activeChannel()) return;
    activeChannel.set(null);
  }

  function clearFilters() {
    session.clearFilters();
    resetBrowseScroll();
  }

  function refreshBrowse() {
    session.resetAvailability();
    closeChannel();
    notice.set(null);
    session.refreshPlaylist();
    favorites.refresh();
  }

  function playerFavorite(channel: IptvChannel) {
    const state = favorites.rowState(channel);
    if (!state) return undefined;
    return {
      selected: state.favorite,
      disabled: state.disabled,
      pending: state.pending,
      onPress: () => void favorites.toggle(channel),
    };
  }

  async function checkChannels() {
    if (progress() !== null || matchingChannels().length === 0) return;
    notice.set(null);
    const result = await session.checkChannels(matchingChannels(), props.checkChannels);
    if (disposed) return;
    if (result.status === "complete") showNotice(`已检测 ${result.count} 个频道`);
    else if (result.status === "failed") showNotice("频道检测失败，请稍后重试");
  }

  type ChannelListProps = { position: ReturnType<IptvBrowseSession["position"]> };

  function AvailabilityFilter(props: { compact?: boolean }) {
    if (!isMobile) return (
      <Combobox
        class="w-36"
        items={AVAILABILITY_ITEMS}
        value={[availabilityFilter()]}
        offset={4}
        onChange={({ value }) => {
          const next = value[0];
          if (next !== undefined) setAvailabilityFilter(next as IptvAvailabilityFilter);
        }}
        accessibilityLabel="按可用状态筛选"
        testID="iptv-availability-filter"
        inputTestID="iptv-availability-filter-input"
        prefix={<Icon name="activity" size={14} tone="foreground" />}
        triggerButton={
          <View testID="iptv-availability-trigger" class="size-6 shrink-0 items-center justify-center rounded-md active:opacity-70">
            <Icon name="chevron-down" size={14} tone="muted" />
          </View>
        }
        itemClass="rounded-lg px-2.5 py-2"
        empty={<Text class="px-3 py-2 text-sm text-muted-foreground">没有匹配状态</Text>}
      />
    );
    return (
      <Select
        class="shrink-0"
        items={AVAILABILITY_ITEMS}
        value={availabilityFilter()}
        onOpenChange={({ open }) => { if (open) Keyboard.dismiss(); }}
        onChange={({ value }) => {
          if (value !== null) setAvailabilityFilter(value as IptvAvailabilityFilter);
        }}
        accessibilityLabel={`IPTV 筛选，当前 ${availabilityTitle()}`}
        testID="iptv-availability-filter"
        offset={4}
        itemClass="text-base"
        trigger={
          <View
            testID="iptv-availability-trigger"
            hitSlop={props.compact ? searchHitSlop : undefined}
            class={`${selectTriggerClass} flex-row items-center justify-center rounded-(--radius) ${props.compact ? "h-8 w-14 gap-1 px-1" : "size-12"}`}
            classList={{ "border-primary": hasFilters() }}
          >
            <Icon name="list-filter" size={props.compact ? 18 : 20} tone="foreground" />
            <If when={props.compact && hasFilters()}>
              <Text class="text-sm font-medium text-primary" maxFontSizeMultiplier={1.25}>1</Text>
            </If>
          </View>
        }
      />
    );
  }
  function ChannelStatus() {
    return (
      <>
        <If when={favorites.refreshWarning() !== null}>
          <IptvFavoritesWarning text={favorites.refreshWarning() ?? ""} onRetry={favorites.refresh} />
        </If>
        <If when={progress() || notice()}>
          <View testID="iptv-browse-status" class="shrink-0 flex-row flex-wrap items-center gap-x-3 gap-y-1">
            <If when={progress()}>
              {(current) => (
                <Text testID="iptv-check-progress" class="text-sm text-primary">
                  检测中 {current().completed}/{current().total}
                </Text>
              )}
            </If>
            <If when={notice()}>
              <Text accessibilityLiveRegion="polite" class="text-sm text-muted-foreground">{notice()}</Text>
            </If>
          </View>
        </If>
      </>
    );
  }

  function ChannelResults(view: ChannelListProps) {
    return (
      <SwipePages testID="iptv-channel-results" index={sourceIndex()} count={sources().length} enabled={!activeChannel()}
        onIndexChange={(index) => selectSource(sources()[index])} transition={sourceTransition} preview={previewSource}
        class={isMobile ? "-mx-3" : undefined} contentClass={isMobile ? "gap-2 px-3" : "gap-2"}>
        <If when={searchHint()}>
          <SearchHint source={source().label} />
        </If>
        <If when={!searchHint() && browseLoading()}>
          <IptvLoading />
        </If>
        <If when={!searchHint() && !browseLoading() && browseHasError()}>
          <RefreshEmpty
            refreshing={browseRefreshing()}
            refreshDisabled={browseLoading() || browseRefreshing()}
            onRefresh={refreshBrowse}
          >
            <EmptyState
              testID="iptv-load-error"
              title="频道列表加载失败"
              description="请检查网络或播放列表地址，然后重试。"
              icon="iptv"
              action={
                <Button
                  label="重试"
                  size="sm"
                  accessibilityLabel="重试载入 IPTV 频道列表"
                  onPress={refreshBrowse}
                />
              }
            />
          </RefreshEmpty>
        </If>
        <If when={showResults() && filteredChannels().length === 0}>
          <RefreshEmpty
            refreshing={browseRefreshing()}
            refreshDisabled={browseLoading() || browseRefreshing()}
            onRefresh={refreshBrowse}
          >
            <EmptyState
              testID="iptv-empty"
              title={
                channels().length === 0
                  ? "频道列表为空"
                  : searching() ? "没有找到相关频道" : "没有符合条件的频道"
              }
              description={
                channels().length === 0
                  ? "当前来源没有返回可浏览的 HTTP(S) 频道。"
                  : searching() ? "试试其他关键词，或调整筛选条件。" : "调整分组或可用状态后再试。"
              }
              icon={searching() ? "search-x" : "iptv"}
              action={
                hasFilters() ? (
                  <Button label="清除筛选" size="sm" accessibilityLabel="清除 IPTV 频道筛选" onPress={clearFilters} />
                ) : searching() ? (
                  <Button label="清除搜索" size="sm" onPress={clearSearch} />
                ) : undefined
              }
            />
          </RefreshEmpty>
        </If>
        <If when={showResults() && filteredChannels().length > 0}>
          <RefreshList
            testID="iptv-channel-list"
            ref={(node) => { channelList = node; }}
            accessibilityLabel="IPTV 频道列表"
            each={filteredChannels()}
            keyExtractor={(channel) => `${channel.id}:${iptvCheckIdentity(channel)}`}
            numColumns={collectionColumns(272, false)}
            estimatedItemSize={68}
            class={`min-h-0 flex-1 ${isMobile ? "-mr-3" : "-mr-5"}`}
            contentStyle={{ gap: 10, paddingLeft: 1, paddingRight: isMobile ? 12 : 20, paddingTop: 1, paddingBottom: 56 }}
            contentOffset={{ y: view.position.channels }}
            scrollbar={iptvChannelScrollbar}
            refreshing={browseRefreshing()}
            refreshDisabled={browseLoading() || browseRefreshing()}
            onRefresh={refreshBrowse}
            onScroll={({ offset }) => { view.position.channels = Math.max(0, offset.y); }}
          >
            {(channel) => (
              <IptvChannelCard
                channel={channel}
                availability={availability}
                onOpen={openChannel}
                favoriteState={favorites.rowState}
                onToggleFavorite={(channel) => void favorites.toggle(channel)}
              />
            )}
          </RefreshList>
        </If>
      </SwipePages>
    );
  }

  return (
    <View testID="iptv-page" class="min-h-0 flex-1">
      <If when={activeChannel()}>
        {(channel) => (
          <IptvPlayer
            recording={props.recording}
            mediaPreview={props.mediaPreview}
            channel={channel()}
            channels={channels()}
            sourceLabel={source().label}
            onSelect={openChannel}
            onBack={closeChannel}
            onWindowFillChange={props.onWindowFillChange}
            favorite={playerFavorite(channel())}
            onMediaProgress={props.onMediaProgress}
          />
        )}
      </If>

      <If when={!activeChannel()}>
        <View class="relative min-h-0 flex-1 flex-col overflow-hidden" style={navigation?.style}>
          <If when={!compactSearch()}>
            <PageHeader
              trailingPair={isMobile && !searching()}
              fitDesktopActions
              leading={searching() ? (
                <IconButton icon="arrow-left" label="返回频道列表" size={isMobile ? "touchIcon" : "iconSm"}
                  tone="foreground" testID="iptv-search-back" onPress={closeSearch} />
              ) : undefined}
              trailing={!searching() ? (
                <View class="flex-row items-center gap-1">
                  <AvailabilityFilter />
                  <PageAction icon="search" label="搜索频道" accessibilityLabel="搜索 IPTV 频道"
                    testID="iptv-search-open" viewRef={attachSearchEntry} onPress={openSearch} />
                </View>
              ) : !isMobile && !searchHint() ? (
                <AvailabilityFilter />
              ) : undefined}
            >
              <PageTabs label="IPTV 频道源" compact>
                <Each of={sources()} key={(item) => item.id}>
                  {(item) => (
                    <PageTab
                      label={item().label}
                      compact
                      selected={source().id === item().id}
                      accessibilityLabel={`切换到${item().label}`}
                      testID={`iptv-source-${item().id}`}
                      onPress={() => selectSource(item())}
                    />
                  )}
                </Each>
              </PageTabs>
            </PageHeader>
          </If>

          <If when={!compactSearch()}>
            <View
              testID="iptv-group-tabs"
              class={`${browseWidthClass} h-10 shrink-0 flex-row items-center gap-2 border-b border-border-subtle ${isMobile ? "px-4" : "px-5"}`}
            >
              <ChipTabs label="IPTV 频道分组" align={isMobile ? "start" : "center"} compact>
                <Each of={groupItems()} key={(item) => item.value}>
                  {(item) => (
                    <ChipTab
                      label={item().value === "all" ? "全部频道" : item().value}
                      fitLabel={isMobile}
                      selected={effectiveGroup() === item().value}
                      testID={`iptv-group-${item().value}`}
                      onPress={() => setGroup(item().value)}
                    />
                  )}
                </Each>
              </ChipTabs>
            </View>
          </If>

          <If when={searching()}>
            <View class={`${browseWidthClass} shrink-0 ${compactSearch() ? "pl-1 pr-3" : isMobile ? "px-4" : "pl-5 pr-[30px] pt-4"}`}>
              <View testID="iptv-search-bar" role="search" accessibilityLabel="IPTV 搜索"
                class={`${browseSearchRowClass} mx-auto w-full max-w-3xl shrink-0`}>
                <If when={compactSearch()}>
                  <IconButton icon="arrow-left" label="返回频道列表" size="searchIcon" tone="foreground"
                    testID="iptv-search-back" onPress={closeSearch} />
                </If>
                <BrowseSearchField
                  testID="iptv-search"
                  source={source().id}
                  history={iptvSearchHistory}
                  historyType="IPTV"
                  label="搜索 IPTV 频道"
                  placeholder="搜索频道或分组"
                  submitLabel="搜索频道"
                  value={draft()}
                  query={query()}
                  autoFocus={!query()}
                  inputRef={(node) => { searchInput = node; }}
                  onChange={draft.set}
                  onSearch={submitSearch}
                  onClear={clearSearch}
                />
                <If when={isMobile && query() && !compactSearch()}>
                  <AvailabilityFilter compact />
                </If>
              </View>
            </View>
          </If>

          <Each of={[session.position()]} key={(position) => position}>
            {(position) => (
              <View class={`${browseWidthClass} min-h-0 flex-1 flex-col gap-2 ${isMobile ? "px-3 pb-4 pt-2" : "px-5 pb-5 pt-3"}`}
                classList={{ hidden: compactSearch() }}>
                <If when={!searchHint()}>
                  <ChannelStatus />
                </If>
                <ChannelResults position={position()} />
              </View>
            )}
          </Each>
          <If when={!searchHint() && !compactSearch()}>
            <View class="absolute bottom-5 right-5 z-10 gap-1">
              <FloatingAction
                icon="activity"
                label={progress() ? "正在检测 IPTV 频道网络可达性" : "检测 IPTV 频道网络可达性"}
                testID="iptv-check"
                loading={progress() !== null}
                disabled={matchingChannels().length === 0}
                onPress={() => void checkChannels()}
              />
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}

function SearchHint(props: { source: string }) {
  return <EmptyState testID="iptv-search-hint" title="搜索频道" description={`输入频道名或分组，在${props.source}中搜索。`} icon="search" class="min-h-0" />;
}

function IptvFavoritesWarning(props: { text: string; onRetry: () => void }) {
  return (
    <View
      testID="iptv-favorites-warning"
      class="flex-row flex-wrap items-center gap-2 rounded-(--radius) border border-border bg-card px-3 py-2"
    >
      <Icon name="follow" size={16} tone="muted" />
      <Text accessibilityLiveRegion="polite" class="min-w-0 flex-1 text-sm text-muted-foreground">
        {props.text}
      </Text>
      <Button
        label="重试"
        variant="ghost"
        size="sm"
        accessibilityLabel="重试读取已关注频道"
        testID="iptv-favorites-retry"
        onPress={props.onRetry}
      />
    </View>
  );
}

function IptvLoading(props: { testID?: string }) {
  return (
    <View
      testID={props.testID ?? "iptv-loading"}
      accessibilityLabel="正在载入 IPTV 频道"
      accessibilityLiveRegion="polite"
      class={`${skeletonGridClass} gap-2.5`}
      style={{ gridTemplateColumns: `repeat(${collectionColumns(272, false)}, minmax(0, 1fr))` }}
    >
      <Each of={CHANNEL_SKELETONS}>
        {() => (
          <View class={`${skeletonMotion} h-[68px] flex-row items-center gap-2.5 rounded-[16.8px] bg-card px-3 ring-1 ring-border-subtle`}>
            <View class="size-10 shrink-0 rounded-(--radius) bg-muted" />
            <View class="min-w-0 flex-1 flex-col gap-1.5">
              <View class="h-3.5 w-3/5 rounded-full bg-muted" />
              <View class="h-3 w-4/5 rounded-full bg-muted" />
            </View>
            <View class="h-4 w-12 shrink-0 rounded-full bg-muted" />
          </View>
        )}
      </Each>
    </View>
  );
}
