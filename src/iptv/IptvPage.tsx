import {
  batch,
  cleanup,
  computed,
  effect,
  Keyboard,
  List,
  resource,
  signal,
  Text,
  View,
  type InputRef,
  type ListRef,
} from "nsh";
import { Input, Select, type ScrollbarTheme } from "nsh/base";
import { Button, collectionColumns, CollectionFilters, CollectionOption, EmptyState, FloatingAction, Icon, IconButton, PageHeader, PageTab, PageTabs, RefreshEmpty, RefreshList } from "../ui";
import { CollectionRevealItem, createCollectionMotion } from "../ui/CollectionMotion";
import { skeletonMotion } from "../ui/motion";
import {
  availabilityStateFromResult,
  filterIptvChannelsByAvailability,
  getIptvChannelChecks,
  IPTV_AVAILABILITY_BATCH_SIZE,
  iptvCheckIdentity,
  type IptvAvailabilityFilter,
  type IptvAvailabilityState,
} from "../features/iptv/availability";
import {
  filterIptvChannels,
  getIptvGroupOptions,
} from "../features/iptv/filterChannels";
import {
  DEFAULT_PLAYLIST_SOURCE,
  iptvFavoriteSourceId,
  playlistSourcesForSettings,
  type PlaylistSource,
} from "../features/iptv/playlistSource";
import type { IptvChannel } from "../features/iptv/types";
import { CustomSourceDialog } from "./CustomSourceDialog";
import { IptvChannelCard } from "./IptvChannelCard";
import { IptvPlayer } from "./IptvPlayer";
import { createIptvFavoritesSession } from "./iptvFavoritesSession";
import { iptvPlaybackSupport } from "./playback";
import type { IptvPageProps } from "./types";
import { isMobile } from "../shell/device";
import { createHorizontalSwipe } from "../ui/horizontalSwipe";

const EMPTY_CHANNELS: IptvChannel[] = [];
const EMPTY_AVAILABILITY = new Map<string, IptvAvailabilityState>();
const CHANNEL_SKELETONS = Array.from({ length: 12 }, (_, index) => index);

const iptvChannelScrollbar: ScrollbarTheme = {
  mode: "hover",
  minThumbLength: 48,
  vertical: {
    class: "absolute inset-y-0 right-0 w-2.5 px-0.5",
    thumbClass: "rounded-full bg-muted-foreground/40",
    accessibilityLabel: "IPTV 频道列表滚动条",
  },
};

type BrowseMode = "all" | "favorites";

const AVAILABILITY_ITEMS = [
  { value: "all", title: "全部状态" },
  { value: "available", title: "网络可达" },
  { value: "unavailable", title: "不可用" },
  { value: "unchecked", title: "未检测" },
  { value: "stale", title: "结果已陈旧" },
];

type IptvPageIntegrationProps = IptvPageProps & {
  session?: ReturnType<typeof createIptvBrowseSession>;
  onWindowFillChange?: (filled: boolean) => void;
  onMobilePlayerChange?: (active: boolean) => void;
};

export function createIptvBrowseSession(loadPlaylist: IptvPageProps["loadPlaylist"], startImmediately = false) {
  const started = signal(startImmediately);
  const source = signal<PlaylistSource>(DEFAULT_PLAYLIST_SOURCE);
  const playlist = resource(
    () => started() ? source().url : undefined,
    async (sourceUrl) => ({ sourceUrl, channels: await loadPlaylist(sourceUrl) }),
  );
  return {
    start: () => started.set(true),
    source, playlist,
    query: signal(""),
    group: signal("all"),
    browseMode: signal<BrowseMode>("all"),
    availabilityFilter: signal<IptvAvailabilityFilter>("all"),
    availability: signal<ReadonlyMap<string, IptvAvailabilityState>>(EMPTY_AVAILABILITY),
    channelOffset: 0,
    groupOffset: 0,
  };
}

export function IptvPage(props: IptvPageIntegrationProps) {
  const session = props.session ?? createIptvBrowseSession(props.loadPlaylist, true);
  const { source, playlist, query, group, browseMode, availabilityFilter, availability } = session;
  const progress = signal<{ completed: number; total: number } | null>(null);
  const notice = signal<string | null>(null);
  const activeChannel = signal<IptvChannel | null>(null);
  const checkRun = signal(0);
  const customEditorOpen = signal(false);
  const customUrl = resource(
    () => props.getCustomM3uUrl,
    (load) => load(),
  );
  const sources = computed(() => playlistSourcesForSettings(customUrl()));
  const favoritesApi = props.favorites;
  const favoriteSourceId = computed(() => iptvFavoriteSourceId(source()));
  const effectiveBrowseMode = computed<BrowseMode>(() =>
    favoritesApi !== undefined && browseMode() === "favorites" ? "favorites" : "all",
  );
  const channelReveal = createCollectionMotion(collectionColumns, !playlist());
  const groupReveal = createCollectionMotion(undefined, !playlist());

  effect(() => {
    const active = activeChannel() !== null;
    props.onMobilePlayerChange?.(active);
    return () => props.onMobilePlayerChange?.(false);
  });

  let disposed = false;
  let searchInput: InputRef | null = null;
  let channelList: ListRef | null = null;
  let groupList: ListRef | null = null;
  let noticeTimer: number | undefined;
  cleanup(() => {
    disposed = true;
    cancelCheck();
    if (noticeTimer !== undefined) clearTimeout(noticeTimer);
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

  const loadedPlaylist = () => {
    const loaded = playlist();
    return loaded && loaded.sourceUrl === source().url ? loaded : null;
  };

  const playlistChannels = computed(() => loadedPlaylist()?.channels ?? EMPTY_CHANNELS);
  const loading = computed(() => {
    if (loadedPlaylist()) return false;
    const state = playlist.state();
    return state === "unresolved" || state === "pending";
  });
  const loadError = computed(() => {
    if (loadedPlaylist()) return null;
    return playlist.state() === "errored" ? (playlist.error() ?? new Error("load failed")) : null;
  });
  const isFavoritesMode = computed(() => effectiveBrowseMode() === "favorites");
  const channels = computed(() => (isFavoritesMode() ? favorites.channels() : playlistChannels()));
  const browseLoading = computed(() => (isFavoritesMode() ? favorites.loading() : loading()));
  const browseRefreshing = computed(() =>
    isFavoritesMode()
      ? favorites.refreshing()
      : playlist.state() === "refreshing",
  );
  const browseHasError = computed(() =>
    isFavoritesMode() ? favorites.unavailable() : loadError() !== null,
  );
  const browseErrorTitle = computed(() =>
    isFavoritesMode() ? "关注列表读取失败" : "频道列表加载失败",
  );
  const browseErrorDescription = computed(() =>
    isFavoritesMode()
      ? (favorites.unavailableText() ?? "关注列表暂时无法读取，请稍后重试。")
      : "请检查网络或播放列表地址，然后重试。",
  );
  const groupOptions = computed(() => getIptvGroupOptions(channels()));
  const effectiveGroup = computed(() =>
    group() === "all" || groupOptions().some((option) => option.value === group())
      ? group()
      : "all",
  );
  const matchingChannels = computed(() =>
    filterIptvChannels(channels(), { group: effectiveGroup(), query: query() }),
  );
  const filteredChannels = computed(() => {
    const filter = availabilityFilter();
    const matches = matchingChannels();
    return filter === "all" ? matches : filterIptvChannelsByAvailability(matches, availability(), filter);
  });
  const hasFilters = computed(
    () => query().trim().length > 0 || effectiveGroup() !== "all" || availabilityFilter() !== "all",
  );
  const playableCount = computed(
    () => channels().filter((channel) => iptvPlaybackSupport(channel).playable).length,
  );
  const headerCount = computed(
    () =>
      channels().filter((channel) =>
        Object.values(channel.headers ?? {}).some((value) => value.trim().length > 0),
      ).length,
  );
  const groupItems = computed(() => [
    { value: "all", count: channels().length },
    ...groupOptions(),
  ]);
  const availabilityTitle = computed(
    () =>
      AVAILABILITY_ITEMS.find((item) => item.value === availabilityFilter())?.title ?? "全部状态",
  );
  const filterSummary = computed(() => [
    isFavoritesMode() && "已关注",
    availabilityFilter() !== "all" && availabilityTitle(),
    effectiveGroup() !== "all" && effectiveGroup(),
  ].filter(Boolean).join("、"));

  function cancelCheck() {
    checkRun.update((value) => value + 1);
    if (progress()) {
      availability.update((states) => new Map([...states].filter(([, state]) => state.status !== "checking")));
    }
    progress.set(null);
  }

  function resetBrowseScroll(resetGroups = false) {
    session.channelOffset = 0;
    channelList?.scrollToOffset({ offset: 0 });
    if (resetGroups) {
      session.groupOffset = 0;
      groupList?.scrollToOffset({ offset: 0 });
    }
  }

  function selectSource(next: PlaylistSource) {
    if (next.id === source().id && next.url === source().url) return;
    resetBrowseScroll(true);
    batch(() => {
      cancelCheck();
      favorites.selectSource();
      browseMode.set("all");
      source.set(next);
      query.set("");
      group.set("all");
      availabilityFilter.set("all");
      availability.set(EMPTY_AVAILABILITY);
      activeChannel.set(null);
      notice.set(null);
    });
  }

  const channelSourceSwipe = createHorizontalSwipe({
    enabled: () => isMobile && activeChannel() === null && sources().length > 1,
    count: () => sources().length,
    index: () => {
      const current = source();
      return sources().findIndex((item) => item.id === current.id && item.url === current.url);
    },
    onIndexChange: (index) => {
      const next = sources()[index];
      if (next !== undefined) selectSource(next);
    },
  });

  function selectBrowseMode(next: BrowseMode) {
    if (favoritesApi === undefined || next === effectiveBrowseMode()) return;
    cancelCheck();
    resetBrowseScroll(true);
    activeChannel.set(null);
    notice.set(null);
    browseMode.set(next);
  }

  async function saveCustomUrl(url: string | null) {
    const save = props.setCustomM3uUrl;
    if (!save) return;
    await save(url);
    if (disposed) return;
    customUrl.mutate(url);
    if (source().id === "custom" && source().url !== url) selectSource(DEFAULT_PLAYLIST_SOURCE);
    showNotice(url ? "自定义地址已保存" : "自定义地址已清除");
  }

  function setGroup(next: string) {
    if (next === effectiveGroup()) return;
    group.set(next);
    resetBrowseScroll();
  }

  function setQuery(value: string) {
    query.set(value);
    resetBrowseScroll();
  }

  function setAvailabilityFilter(next: IptvAvailabilityFilter) {
    availabilityFilter.set(next);
    resetBrowseScroll();
  }

  function openChannel(channel: IptvChannel) {
    activeChannel.set(channel);
  }

  function closeChannel() {
    activeChannel.set(null);
  }

  function clearFilters() {
    batch(() => {
      query.set("");
      group.set("all");
      availabilityFilter.set("all");
    });
    resetBrowseScroll(true);
    if (!isMobile) searchInput?.focus();
  }

  function refreshBrowse() {
    cancelCheck();
    activeChannel.set(null);
    availability.set(EMPTY_AVAILABILITY);
    notice.set(null);
    if (isFavoritesMode()) favorites.refresh();
    else playlist.refetch();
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
    if (progress() !== null) return;
    const checks = getIptvChannelChecks(matchingChannels());
    if (checks.length === 0) return;

    const identities = checks.map(iptvCheckIdentity);
    const previous = availability();
    const run = checkRun() + 1;
    checkRun.set(run);
    notice.set(null);

    const checking = new Map(previous);
    for (const identity of identities) checking.set(identity, { status: "checking" });
    availability.set(checking);
    progress.set({ completed: 0, total: checks.length });

    try {
      let completed = 0;
      for (let offset = 0; offset < checks.length; offset += IPTV_AVAILABILITY_BATCH_SIZE) {
        if (checkRun() !== run) return;
        const batch = checks.slice(offset, offset + IPTV_AVAILABILITY_BATCH_SIZE);
        const batchIdentities = identities.slice(offset, offset + IPTV_AVAILABILITY_BATCH_SIZE);
        const results = await props.checkChannels(batch);
        if (checkRun() !== run) return;

        const updated = new Map(availability());
        for (const identity of batchIdentities) {
          if (updated.get(identity)?.status === "checking") updated.delete(identity);
        }
        results.forEach((result, index) => {
          const identity = batchIdentities[index];
          if (!identity || !result) return;
          updated.set(identity, availabilityStateFromResult(result));
        });
        availability.set(updated);
        completed += batch.length;
        progress.set({ completed, total: checks.length });
      }

      if (checkRun() !== run) return;
      showNotice(`已检测 ${checks.length} 个频道`);
    } catch {
      if (checkRun() !== run) return;
      availability.set(previous);
      showNotice("频道检测失败，请稍后重试");
    } finally {
      if (checkRun() === run) progress.set(null);
    }
  }

  return (
    <View testID="iptv-page" class="min-h-0 flex-1 bg-background">
      <If when={activeChannel()}>
        {(channel) => (
          <IptvPlayer
            recording={props.recording}
            mediaPreview={props.mediaPreview}
            channel={channel()}
            channels={channels()}
            sourceLabel={source().label}
            onSelect={(next) => activeChannel.set(next)}
            onBack={closeChannel}
            onWindowFillChange={props.onWindowFillChange}
            favorite={playerFavorite(channel())}
            onMediaProgress={props.onMediaProgress}
          />
        )}
      </If>

      <If when={!activeChannel()}>
        <View class="relative min-h-0 flex-1 flex-col">
          <PageHeader trailing={props.getCustomM3uUrl && props.setCustomM3uUrl ? (
            <IconButton
              icon="pencil"
              label="编辑自定义源"
              size="iconSm"
              testID="iptv-edit-custom-source"
              disabled={customUrl.loading()}
              onPress={() => customEditorOpen.set(true)}
            />
          ) : undefined}>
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

          <If when={customEditorOpen()}>
            <CustomSourceDialog
              savedUrl={customUrl() ?? null}
              readFailed={customUrl.state() === "errored"}
              onSave={saveCustomUrl}
              onClose={() => customEditorOpen.set(false)}
            />
          </If>

          <View class={`mx-auto min-h-0 w-full max-w-[1600px] flex-1 gap-3 ${isMobile ? "flex-col px-3 pb-4 pt-2" : "flex-row gap-4 px-5 pb-5 pt-5"}`}>
            <CollectionFilters
              label="IPTV 筛选与分组"
              triggerTestID="iptv-filters-toggle"
              summary={filterSummary()}
              search={
                <View class={`min-w-0 flex-row items-center gap-1 rounded-(--radius) border border-input bg-background px-2 focus-within:ring-2 focus-within:ring-ring ${isMobile ? "min-h-12 flex-1" : "h-8"}`}>
                  <Icon name="search" size={16} />
                  <Input
                    testID="iptv-search"
                    ref={(node) => { searchInput = node; }}
                    value={query()}
                    onChange={({ value }) => setQuery(value)}
                    onKeyPress={({ key }) => { if (key === "Escape" && query()) setQuery(""); }}
                    placeholder="搜索频道或分组"
                    accessibilityLabel="搜索 IPTV 频道"
                    returnKeyType="search"
                    onSubmit={() => { if (isMobile) Keyboard.dismiss(); }}
                    autoCorrect={false}
                    class={`min-w-0 flex-1 bg-transparent text-foreground placeholder:text-muted-foreground focus-visible:outline-none ${isMobile ? "text-base" : "text-sm"}`}
                  />
                  <If when={query().length > 0}>
                    <IconButton
                      icon="x"
                      size="iconXs"
                      iconSize={14}
                      label="清除搜索"
                      onPress={() => { setQuery(""); searchInput?.focus(); }}
                    />
                  </If>
                </View>
              }
            >
              <Select
                items={AVAILABILITY_ITEMS}
                value={availabilityFilter()}
                onChange={({ value }) => {
                  if (value !== null) setAvailabilityFilter(value as IptvAvailabilityFilter);
                }}
                accessibilityLabel="按可用状态筛选"
                testID="iptv-availability-filter"
                offset={4}
                popupClass="rounded-(--radius) border border-border bg-popover p-1 shadow-lg"
                backdropClass="bg-background/45"
                itemClass="rounded-lg px-2.5 py-2 text-sm text-popover-foreground hover:bg-muted focus:bg-muted selected:bg-muted selected:font-medium"
                trigger={
                  <View class={`w-full flex-row items-center gap-1.5 rounded-[9.6px] border border-input bg-background px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring ${isMobile ? "h-12" : "h-7"}`}>
                    <Icon name="activity" size={14} tone="foreground" />
                    <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{availabilityTitle()}</Text>
                    <Icon name="chevron-down" size={14} />
                  </View>
                }
              />
              <If when={hasFilters()}>
                <Button
                  accessibilityLabel="清除筛选"
                  variant="ghost"
                  size="compact"
                  class="justify-start"
                  testID="iptv-clear-filters"
                  onPress={clearFilters}
                >
                  <Icon name="x" size={14} />
                  <Text class="text-sm font-medium text-foreground">清除筛选</Text>
                </Button>
              </If>
              <If when={favoritesApi !== undefined}>
                <View class="mt-1 flex-row items-center gap-1">
                  <Button
                    label="全部频道"
                    variant="ghost"
                    size="compact"
                    selected={effectiveBrowseMode() === "all"}
                    accessibilityLabel="浏览当前来源全部频道"
                    testID="iptv-browse-all"
                    onPress={() => selectBrowseMode("all")}
                  />
                  <Button
                    label="已关注"
                    variant="ghost"
                    size="compact"
                    selected={effectiveBrowseMode() === "favorites"}
                    accessibilityLabel="浏览当前来源已关注频道"
                    testID="iptv-browse-favorites"
                    onPress={() => selectBrowseMode("favorites")}
                  />
                </View>
              </If>
              <View class="my-1 h-px shrink-0 bg-border-subtle" />
              <Text role="header" accessibilityLevel={2} class="shrink-0 px-2 text-xs font-medium text-muted-foreground">频道分组</Text>
              <List
                smoothWheel={isMobile ? undefined : true}
                testID="iptv-group-list"
                ref={(node) => { groupList = node; }}
                accessibilityLabel="IPTV 频道分组"
                each={groupItems()}
                keyExtractor={(item) => item.value}
                estimatedItemSize={isMobile ? 52 : 34}
                viewport={isMobile ? "parent" : "own"}
                contentClass="gap-1 px-0.5 py-0.5"
                class={isMobile ? "shrink-0" : "min-h-0 flex-1"}
                contentOffset={isMobile ? undefined : { y: session.groupOffset }}
                onScroll={isMobile ? undefined : ({ offset }) => { session.groupOffset = offset.y; }}
              >
                {(item, index) => (
                  <CollectionRevealItem reveal={groupReveal} index={index}>
                    <CollectionOption
                      label={item().value === "all" ? "全部频道" : item().value}
                      count={item().count}
                      selected={effectiveGroup() === item().value}
                      icon={item().value === "all" ? "layers-3" : item().value === "未分组" ? "inbox" : "folder-open"}
                      onPress={() => setGroup(item().value)}
                    />
                  </CollectionRevealItem>
                )}
              </List>
              <Text class="px-2 text-xs text-muted-foreground">{playableCount()} 个可原生播放</Text>
              <If when={headerCount() > 0}>
                <Text class="px-2 text-xs text-muted-foreground">{headerCount()} 个频道需要请求头</Text>
              </If>
              <If when={progress()}>
                {(current) => (
                  <Text testID="iptv-check-progress" class="px-2 text-sm text-primary">
                    检测中 {current().completed}/{current().total}
                  </Text>
                )}
              </If>
              <If when={notice()}>
                <Text accessibilityLiveRegion="polite" class="px-2 text-sm text-muted-foreground">{notice()}</Text>
              </If>
              <If when={!isFavoritesMode() && favorites.refreshWarning() !== null}>
                <IptvFavoritesWarning text={favorites.refreshWarning() ?? ""} onRetry={favorites.refresh} />
              </If>
            </CollectionFilters>

            <View {...channelSourceSwipe} testID="iptv-channel-results" class="min-w-0 flex-1 flex-col gap-2">
              <If when={isMobile && !!filterSummary()}>
                <Text class="truncate text-sm font-medium text-primary">{filterSummary()}</Text>
              </If>
              <If when={browseLoading()}>
                <IptvLoading
                  testID={isFavoritesMode() ? "iptv-favorites-loading" : "iptv-loading"}
                />
              </If>
              <If when={!browseLoading() && browseHasError()}>
                <RefreshEmpty
                  refreshing={browseRefreshing()}
                  refreshDisabled={browseLoading() || browseRefreshing()}
                  onRefresh={refreshBrowse}
                >
                  <EmptyState
                    testID={isFavoritesMode() ? "iptv-favorites-error" : "iptv-load-error"}
                    title={browseErrorTitle()}
                    description={browseErrorDescription()}
                    icon="iptv"
                    action={
                      <Button
                        label="重试"
                        size="sm"
                        accessibilityLabel={
                          isFavoritesMode()
                            ? "重试读取当前来源的已关注频道"
                            : "重试载入 IPTV 频道列表"
                        }
                        testID={isFavoritesMode() ? "iptv-favorites-retry" : undefined}
                        onPress={refreshBrowse}
                      />
                    }
                  />
                </RefreshEmpty>
              </If>
              <If
                when={
                  !browseLoading() &&
                  !browseHasError() &&
                  isFavoritesMode() &&
                  favorites.refreshWarning() !== null
                }
              >
                <IptvFavoritesWarning
                  text={favorites.refreshWarning() ?? ""}
                  onRetry={favorites.refresh}
                />
              </If>
              <If when={!browseLoading() && !browseHasError() && filteredChannels().length === 0}>
                <RefreshEmpty
                  refreshing={browseRefreshing()}
                  refreshDisabled={browseLoading() || browseRefreshing()}
                  onRefresh={refreshBrowse}
                >
                  <EmptyState
                    testID={isFavoritesMode() ? "iptv-favorites-empty" : "iptv-empty"}
                    title={
                      isFavoritesMode()
                        ? channels().length === 0
                          ? "还没有关注频道"
                          : "没有符合条件的关注频道"
                        : channels().length === 0
                          ? "频道列表为空"
                          : "没有符合条件的频道"
                    }
                    description={
                      isFavoritesMode()
                        ? channels().length === 0
                          ? "在全部频道中关注频道后，会保存在当前频道源下。"
                          : "调整搜索、分组或可用状态后再试。"
                        : channels().length === 0
                          ? "当前来源没有返回可浏览的 HTTP(S) 频道。"
                          : "调整搜索、分组或可用状态后再试。"
                    }
                    icon="iptv"
                    action={
                      hasFilters() ? (
                        <Button
                          label="清除筛选"
                          size="sm"
                          accessibilityLabel="清除 IPTV 频道筛选"
                          onPress={clearFilters}
                        />
                      ) : isFavoritesMode() ? (
                        <Button
                          label="浏览全部频道"
                          size="sm"
                          accessibilityLabel="浏览当前来源全部频道"
                          testID="iptv-favorites-browse-all"
                          onPress={() => selectBrowseMode("all")}
                        />
                      ) : undefined
                    }
                  />
                </RefreshEmpty>
              </If>
              <If when={!browseLoading() && !browseHasError() && filteredChannels().length > 0}>
                <RefreshList
                  testID="iptv-channel-list"
                  ref={(node) => { channelList = node; }}
                  accessibilityLabel="IPTV 频道列表"
                  each={filteredChannels()}
                  keyExtractor={(channel) => `${channel.id}:${iptvCheckIdentity(channel)}`}
                  numColumns={collectionColumns()}
                  estimatedItemSize={68}
                  class={`min-h-0 flex-1 ${isMobile ? "-mr-3" : "-mr-5"}`}
                  contentStyle={{ gap: 10, paddingLeft: 1, paddingRight: isMobile ? 12 : 20, paddingTop: 1, paddingBottom: 56 }}
                  contentOffset={{ y: session.channelOffset }}
                  scrollbar={iptvChannelScrollbar}
                  refreshing={browseRefreshing()}
                  refreshDisabled={browseLoading() || browseRefreshing()}
                  onRefresh={refreshBrowse}
                  onScroll={({ offset }) => { session.channelOffset = Math.max(0, offset.y); }}
                >
                  {(channel, index) => (
                    <CollectionRevealItem reveal={channelReveal} index={index}>
                      <IptvChannelCard
                        channel={channel}
                        availability={availability}
                        onOpen={openChannel}
                        favoriteState={favorites.rowState}
                        onToggleFavorite={(channel) => void favorites.toggle(channel)}
                      />
                    </CollectionRevealItem>
                  )}
                </RefreshList>
              </If>
            </View>
          </View>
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
        </View>
      </If>
    </View>
  );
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
      class="grid gap-2.5"
      style={{ gridTemplateColumns: `repeat(${collectionColumns()}, minmax(0, 1fr))` }}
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
