import {
  batch,
  cleanup,
  computed,
  List,
  resource,
  signal,
  Text,
  View,
  type InputRef,
  type ListRef,
} from "nsh";
import { Input, Select } from "nsh/base";
import { Button, collectionColumns, CollectionOption, EmptyState, FloatingAction, Icon, IconButton, PageHeader, PageTab, PageTabs } from "../ui";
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
import { IptvChannelLogo } from "./IptvChannelLogo";
import { IptvPlayer } from "./IptvPlayer";
import { iptvPlaybackSupport, protocolLabel } from "./playback";
import type { IptvPageProps } from "./types";

const EMPTY_CHANNELS: IptvChannel[] = [];
const EMPTY_FAVORITES: IptvChannel[] = [];
const EMPTY_AVAILABILITY = new Map<string, IptvAvailabilityState>();
const CHANNEL_SKELETONS = Array.from({ length: 12 }, (_, index) => index);

type BrowseMode = "all" | "favorites";

type FavoritesSnapshot = {
  sourceId: string;
  channels: IptvChannel[];
};

type FavoriteRowState = {
  favorite: boolean;
  pending: boolean;
  disabled: boolean;
  hint?: string;
};

type FavoriteWriteTrack = {
  writes: Set<Promise<void>>;
  waiters: Set<() => void>;
};

function favoritePendingKey(sourceId: string, channelUrl: string, revision: number): string {
  return `${revision}\0${sourceId}\0${channelUrl}`;
}

const AVAILABILITY_ITEMS = [
  { value: "all", title: "全部状态" },
  { value: "available", title: "网络可达" },
  { value: "unavailable", title: "不可用" },
  { value: "unchecked", title: "未检测" },
  { value: "stale", title: "结果已陈旧" },
];

function formatLatency(latencyMs: number | null): string {
  if (latencyMs === null || !Number.isFinite(latencyMs) || latencyMs <= 0) return "网络可达";
  if (latencyMs < 1_000) return `网络可达 ${Math.max(1, Math.round(latencyMs))} ms`;
  return `网络可达 ${(latencyMs / 1_000).toFixed(1)} s`;
}

function availabilityText(state: IptvAvailabilityState | undefined): string {
  if (!state) return "未检测";
  if (state.status === "checking") return "检测中";
  if (state.status === "available") return formatLatency(state.latencyMs);
  return state.message ? `不可用：${state.message}` : "不可用";
}

function availabilityClass(state: IptvAvailabilityState | undefined): string {
  if (!state || state.status === "checking") return "text-muted-foreground";
  return state.status === "available" ? "text-primary" : "text-destructive";
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "";
}

function favoritesUnavailableDescription(error: unknown): string {
  const message = errorMessage(error);
  if (/database|数据库|missing|no such table/i.test(message)) {
    return "本机关注数据库尚未就绪，仍可浏览全部频道。";
  }
  return "关注列表暂时无法读取，仍可浏览全部频道。";
}

type IptvPageIntegrationProps = IptvPageProps & {
  onWindowFillChange?: (filled: boolean) => void;
};

export function IptvPage(props: IptvPageIntegrationProps) {
  const source = signal<PlaylistSource>(DEFAULT_PLAYLIST_SOURCE);
  const query = signal("");
  const group = signal("all");
  const availabilityFilter = signal<IptvAvailabilityFilter>("all");
  const availability = signal<ReadonlyMap<string, IptvAvailabilityState>>(EMPTY_AVAILABILITY);
  const progress = signal<{ completed: number; total: number } | null>(null);
  const notice = signal<string | null>(null);
  const activeChannel = signal<IptvChannel | null>(null);
  const checkRun = signal(0);
  const customEditorOpen = signal(false);
  const sourceRevision = signal(0);
  const customUrl = resource(
    () => props.getCustomM3uUrl,
    (load) => load(),
  );
  const sources = computed(() => playlistSourcesForSettings(customUrl()));
  const favoritesApi = props.favorites;
  const browseMode = signal<BrowseMode>("all");
  const favoriteSourceId = computed(() => iptvFavoriteSourceId(source()));
  const favoriteWrites = new Map<string, FavoriteWriteTrack>();
  const loadedFavorites = resource(
    () => (favoritesApi ? favoriteSourceId() : undefined),
    async (sourceId, info) => {
      if (!favoritesApi) return { sourceId, channels: EMPTY_FAVORITES };
      await waitForFavoriteWrites(sourceId, info.signal);
      return {
        sourceId,
        channels: await favoritesApi.list(sourceId),
      };
    },
  );
  const favoriteSnapshot = computed<FavoritesSnapshot | null>(() => {
    const loaded = loadedFavorites();
    return loaded && loaded.sourceId === favoriteSourceId() ? loaded : null;
  });
  const favoriteChannels = computed(() => favoriteSnapshot()?.channels ?? EMPTY_FAVORITES);
  const favoriteUrls = computed(() => new Set(favoriteChannels().map((channel) => channel.url)));
  const favoritePending = signal<ReadonlySet<string>>(new Set());
  const favoritesLoading = computed(
    () =>
      favoritesApi !== undefined &&
      favoriteSnapshot() === null &&
      (loadedFavorites.state() === "unresolved" ||
        loadedFavorites.state() === "pending" ||
        loadedFavorites.state() === "refreshing"),
  );
  const favoritesErrorText = computed(() => {
    if (favoritesApi === undefined || loadedFavorites.state() !== "errored") return null;
    return favoritesUnavailableDescription(loadedFavorites.error());
  });
  const favoritesUnavailable = computed(
    () =>
      favoritesApi !== undefined &&
      favoriteSnapshot() === null &&
      loadedFavorites.state() === "errored",
  );
  const favoritesUnavailableText = computed(() =>
    favoritesUnavailable() ? favoritesErrorText() : null,
  );
  const favoritesReady = computed(() => favoritesApi !== undefined && favoriteSnapshot() !== null);
  const favoritesRefreshWarning = computed(() => {
    if (favoritesApi === undefined) return null;
    if (favoritesUnavailable()) return favoritesUnavailableText();
    if (favoriteSnapshot() !== null && loadedFavorites.state() === "errored") {
      return "关注列表刷新失败，仍在显示上次保存的频道。";
    }
    return null;
  });
  const favoriteActionHint = computed(() => {
    if (favoritesApi === undefined) return undefined;
    if (favoritesLoading()) return "关注列表正在载入";
    if (!favoritesReady()) return "关注列表暂不可用";
    return undefined;
  });
  const effectiveBrowseMode = computed<BrowseMode>(() =>
    favoritesApi !== undefined && browseMode() === "favorites" ? "favorites" : "all",
  );
  const channelReveal = createCollectionMotion(collectionColumns);
  const groupReveal = createCollectionMotion();

  let disposed = false;
  let searchInput: InputRef | null = null;
  let channelList: ListRef | null = null;
  let groupList: ListRef | null = null;
  let channelOffset = 0;
  let groupOffset = 0;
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

  function waitForFavoriteWrites(sourceId: string, signal: AbortSignal): Promise<void> {
    const track = favoriteWrites.get(sourceId);
    if (!track || track.writes.size === 0) return Promise.resolve();
    if (signal.aborted) return Promise.reject(signal.reason);

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        track.waiters.delete(onIdle);
        signal.removeEventListener("abort", onAbort);
      };
      const onIdle = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(signal.reason);
      };

      track.waiters.add(onIdle);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  function trackFavoriteWrite(sourceId: string, write: Promise<void>) {
    const current = favoriteWrites.get(sourceId);
    const track = current ?? { writes: new Set<Promise<void>>(), waiters: new Set<() => void>() };
    if (!current) favoriteWrites.set(sourceId, track);
    track.writes.add(write);
  }

  function untrackFavoriteWrite(sourceId: string, write: Promise<void>) {
    const track = favoriteWrites.get(sourceId);
    if (!track || !track.writes.delete(write)) return;
    if (track.writes.size > 0) return;

    const waiters = [...track.waiters];
    track.waiters.clear();
    favoriteWrites.delete(sourceId);
    for (const resolve of waiters) resolve();
    if (waiters.length === 0) requestFavoriteReload(sourceId);
  }

  function requestFavoriteReload(sourceId: string) {
    if (disposed || favoriteSourceId() !== sourceId) return;
    loadedFavorites.refetch();
  }

  const playlist = resource(
    () => source(),
    async (current) => ({
      sourceUrl: current.url,
      channels: await props.loadPlaylist(current.url),
    }),
  );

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
  const channels = computed(() => (isFavoritesMode() ? favoriteChannels() : playlistChannels()));
  const browseLoading = computed(() => (isFavoritesMode() ? favoritesLoading() : loading()));
  const browseRefreshing = computed(() =>
    isFavoritesMode()
      ? loadedFavorites.state() === "refreshing"
      : playlist.state() === "refreshing",
  );
  const browseHasError = computed(() =>
    isFavoritesMode() ? favoritesUnavailable() : loadError() !== null,
  );
  const browseErrorTitle = computed(() =>
    isFavoritesMode() ? "关注列表读取失败" : "频道列表加载失败",
  );
  const browseErrorDescription = computed(() =>
    isFavoritesMode()
      ? (favoritesUnavailableText() ?? "关注列表暂时无法读取，请稍后重试。")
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

  function cancelCheck() {
    checkRun.update((value) => value + 1);
    progress.set(null);
  }

  function resetBrowseScroll(resetGroups = false) {
    channelOffset = 0;
    channelList?.scrollToOffset({ offset: 0 });
    if (resetGroups) {
      groupOffset = 0;
      groupList?.scrollToOffset({ offset: 0 });
    }
  }

  function selectSource(next: PlaylistSource) {
    if (next.id === source().id && next.url === source().url) return;
    resetBrowseScroll(true);
    batch(() => {
      cancelCheck();
      sourceRevision.update((value) => value + 1);
      browseMode.set("all");
      favoritePending.set(new Set());
      source.set(next);
      query.set("");
      group.set("all");
      availabilityFilter.set("all");
      availability.set(EMPTY_AVAILABILITY);
      activeChannel.set(null);
      notice.set(null);
    });
  }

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
    searchInput?.focus();
  }

  function refreshBrowse() {
    cancelCheck();
    activeChannel.set(null);
    availability.set(EMPTY_AVAILABILITY);
    notice.set(null);
    if (isFavoritesMode()) loadedFavorites.refetch();
    else playlist.refetch();
  }

  function updateFavoritePending(key: string, pending: boolean) {
    favoritePending.update((current) => {
      const next = new Set(current);
      if (pending) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  function favoriteRowState(channel: IptvChannel): FavoriteRowState | null {
    if (favoritesApi === undefined) return null;
    const key = favoritePendingKey(favoriteSourceId(), channel.url, sourceRevision());
    const pending = favoritePending().has(key);
    return {
      favorite: favoriteUrls().has(channel.url),
      pending,
      disabled: !favoritesReady() || pending,
      hint: pending ? "正在更新关注" : favoriteActionHint(),
    };
  }

  function playerFavorite(channel: IptvChannel) {
    const state = favoriteRowState(channel);
    if (!state) return undefined;
    return {
      selected: state.favorite,
      disabled: state.disabled,
      pending: state.pending,
      onPress: () => void toggleFavorite(channel),
    };
  }

  async function toggleFavorite(channel: IptvChannel) {
    const api = favoritesApi;
    const snapshot = favoriteSnapshot();
    if (!api || !snapshot) return;

    const sourceId = snapshot.sourceId;
    const revision = sourceRevision();
    const key = favoritePendingKey(sourceId, channel.url, revision);
    if (favoritePending().has(key)) return;

    const wasFavorite = snapshot.channels.some((item) => item.url === channel.url);
    const optimisticChannels = wasFavorite
      ? snapshot.channels.filter((item) => item.url !== channel.url)
      : [channel, ...snapshot.channels.filter((item) => item.url !== channel.url)];

    updateFavoritePending(key, true);
    loadedFavorites.mutate({ sourceId, channels: optimisticChannels });

    const write = Promise.resolve().then(() =>
      wasFavorite ? api.remove(sourceId, channel.url) : api.add(sourceId, channel),
    );
    trackFavoriteWrite(sourceId, write);

    try {
      await write;
      if (disposed || sourceRevision() !== revision || favoriteSourceId() !== sourceId) {
        return;
      }
      showNotice(wasFavorite ? "已取消关注" : "已关注频道");
    } catch {
      if (disposed || sourceRevision() !== revision || favoriteSourceId() !== sourceId) {
        return;
      }

      const current = favoriteSnapshot();
      if (current && current.sourceId === sourceId) {
        const rolledBack = wasFavorite
          ? current.channels.some((item) => item.url === channel.url)
            ? current.channels
            : [channel, ...current.channels]
          : current.channels.filter((item) => item.url !== channel.url);
        loadedFavorites.mutate({ sourceId, channels: rolledBack });
      }
      showNotice(wasFavorite ? "取消关注失败，请稍后重试" : "关注操作失败，请稍后重试");
    } finally {
      untrackFavoriteWrite(sourceId, write);
      if (!disposed) updateFavoritePending(key, false);
    }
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

          <View class="mx-auto min-h-0 w-full max-w-[1600px] flex-1 flex-row gap-4 px-5 pb-5 pt-5">
            <View class="mt-3 min-h-0 w-52 shrink-0 flex-col gap-2 border-r border-border-subtle pr-3">
              <View class="h-8 min-w-0 flex-row items-center gap-1 rounded-(--radius) border border-input bg-background px-2 focus-within:ring-2 focus-within:ring-ring">
                <Icon name="search" size={16} />
                <Input
                  testID="iptv-search"
                  ref={(node) => { searchInput = node; }}
                  value={query()}
                  onChange={({ value }) => setQuery(value)}
                  onKeyPress={({ key }) => { if (key === "Escape" && query()) setQuery(""); }}
                  placeholder="搜索频道或分组"
                  accessibilityLabel="搜索 IPTV 频道"
                  autoCorrect={false}
                  class="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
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
                  <View class="h-7 w-full flex-row items-center gap-1.5 rounded-[9.6px] border border-input bg-background px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring">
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
                testID="iptv-group-list"
                ref={(node) => { groupList = node; }}
                accessibilityLabel="IPTV 频道分组"
                each={groupItems()}
                keyExtractor={(item) => item.value}
                estimatedItemSize={34}
                contentClass="gap-1 px-0.5 py-0.5"
                class="min-h-0 flex-1"
                contentOffset={{ y: groupOffset }}
                onScroll={({ offset }) => { groupOffset = offset.y; }}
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
              <If when={!isFavoritesMode() && favoritesRefreshWarning() !== null}>
                <IptvFavoritesWarning text={favoritesRefreshWarning() ?? ""} onRetry={() => loadedFavorites.refetch()} />
              </If>
            </View>

            <View class="min-w-0 flex-1 flex-col gap-2">
              <If when={browseLoading()}>
                <IptvLoading
                  testID={isFavoritesMode() ? "iptv-favorites-loading" : "iptv-loading"}
                />
              </If>
              <If when={!browseLoading() && browseHasError()}>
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
              </If>
              <If
                when={
                  !browseLoading() &&
                  !browseHasError() &&
                  isFavoritesMode() &&
                  favoritesRefreshWarning() !== null
                }
              >
                <IptvFavoritesWarning
                  text={favoritesRefreshWarning() ?? ""}
                  onRetry={() => loadedFavorites.refetch()}
                />
              </If>
              <If when={!browseLoading() && !browseHasError() && filteredChannels().length === 0}>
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
              </If>
              <If when={!browseLoading() && !browseHasError() && filteredChannels().length > 0}>
                <List
                  testID="iptv-channel-list"
                  ref={(node) => { channelList = node; }}
                  accessibilityLabel="IPTV 频道列表"
                  each={filteredChannels()}
                  keyExtractor={(channel) => `${channel.id}:${iptvCheckIdentity(channel)}`}
                  numColumns={collectionColumns()}
                  estimatedItemSize={68}
                  class="min-h-0 flex-1"
                  contentStyle={{ gap: 10, padding: 1, paddingBottom: 56 }}
                  contentOffset={{ y: channelOffset }}
                  onScroll={({ offset }) => { channelOffset = offset.y; }}
                >
                  {(channel, index) => (
                    <CollectionRevealItem reveal={channelReveal} index={index}>
                      <IptvChannelRow
                        channel={channel}
                        availability={availability}
                        onOpen={openChannel}
                        favoriteState={favoritesApi ? favoriteRowState : undefined}
                        onToggleFavorite={
                          favoritesApi ? (channel) => void toggleFavorite(channel) : undefined
                        }
                      />
                    </CollectionRevealItem>
                  )}
                </List>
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
            <FloatingAction
              icon="refresh-cw"
              label={isFavoritesMode() ? "重新载入当前来源的已关注频道" : "重新载入 IPTV 频道列表"}
              testID="iptv-reload"
              loading={browseLoading() || browseRefreshing()}
              onPress={refreshBrowse}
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

function IptvChannelRow(props: {
  channel: () => IptvChannel;
  availability: () => ReadonlyMap<string, IptvAvailabilityState>;
  onOpen: (channel: IptvChannel) => void;
  favoriteState?: (channel: IptvChannel) => FavoriteRowState | null;
  onToggleFavorite?: (channel: IptvChannel) => void;
}) {
  const identity = computed(() => iptvCheckIdentity(props.channel()));
  const support = computed(() => iptvPlaybackSupport(props.channel()));
  const availabilityState = computed(() => props.availability().get(identity()));
  const name = () => props.channel().name || "未命名频道";
  const group = () => props.channel().group || "未分组";
  const favorite = () => props.favoriteState?.(props.channel()) ?? null;
  const accessibilityLabel = () => {
    const state = availabilityState();
    return [
      "打开频道",
      name(),
      group(),
      protocolLabel(props.channel().protocol),
      support().playable ? "可原生播放" : "暂不支持",
      availabilityText(state),
    ].join("，");
  };

  return (
    <View class="h-[68px] min-w-0 flex-row items-center overflow-hidden rounded-[16.8px] bg-card ring-1 ring-border-subtle">
      <Button
        variant="ghost"
        accessibilityLabel={accessibilityLabel()}
        testID={`iptv-channel-${props.channel().id}`}
        class="h-full min-w-0 flex-1 justify-start gap-2.5 rounded-none px-3 hover:bg-card-elevated active:bg-muted focus-visible:ring-inset"
        onPress={() => props.onOpen(props.channel())}
      >
        <IptvChannelLogo
          url={() => props.channel().logo}
          class="size-10 shrink-0 items-center justify-center overflow-hidden rounded-(--radius) bg-muted"
          iconSize={20}
          imageClass="size-full object-contain p-1"
        />

        <View class="min-w-0 flex-1 gap-0.5">
          <View class="flex-row items-center gap-2">
            <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {name()}
            </Text>
          </View>
          <View class="min-w-0 flex-row items-center gap-2">
            <Text class="min-w-0 shrink truncate text-xs text-muted-foreground">{group()}</Text>
            <Text class={`min-w-0 shrink truncate text-xs ${availabilityClass(availabilityState())}`}>
              {availabilityText(availabilityState())}
            </Text>
            <If when={!support().playable}>
              <Text class="shrink-0 text-xs text-muted-foreground">暂不支持</Text>
            </If>
          </View>
        </View>
        <Text class="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
          {protocolLabel(props.channel().protocol)}
        </Text>
      </Button>

      <If when={favorite()}>
        {(state) => (
          <Button
            variant="ghost"
            size="iconSm"
            selected={state().favorite}
            loading={state().pending}
            disabled={state().disabled}
            accessibilityLabel={state().favorite ? `取消关注 ${name()}` : `关注 ${name()}`}
            accessibilityHint={state().hint}
            testID={`iptv-favorite-toggle-${props.channel().id}`}
            class="mr-2"
            onPress={() => props.onToggleFavorite?.(props.channel())}
          >
            <Icon name={state().favorite ? "heart-filled" : "follow"} size={16} tone={state().favorite ? "primary" : "muted"} />
          </Button>
        )}
      </If>
    </View>
  );
}
