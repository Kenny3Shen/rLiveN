import {
  cleanup,
  computed,
  LayoutAnimation,
  List,
  reduceMotion,
  resource,
  signal,
  Text,
  View,
} from "nsh";
import { Input, Select } from "nsh/base";
import { Badge, Button, EmptyState, Icon } from "../ui";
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

  let disposed = false;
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

  function animateLayout() {
    if (!reduceMotion()) LayoutAnimation.easeInEaseOut();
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
  const filteredChannels = computed(() =>
    filterIptvChannelsByAvailability(matchingChannels(), availability(), availabilityFilter()),
  );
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
    { value: "all", title: "全部频道" },
    ...groupOptions().map((option) => ({ value: option.value, title: option.value })),
  ]);
  const groupTitle = computed(
    () => groupItems().find((item) => item.value === effectiveGroup())?.title ?? "全部频道",
  );
  const availabilityTitle = computed(
    () =>
      AVAILABILITY_ITEMS.find((item) => item.value === availabilityFilter())?.title ?? "全部状态",
  );

  function cancelCheck() {
    checkRun.update((value) => value + 1);
    progress.set(null);
  }

  function selectSource(next: PlaylistSource) {
    if (next.id === source().id && next.url === source().url) return;
    animateLayout();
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
  }

  function selectBrowseMode(next: BrowseMode) {
    if (favoritesApi === undefined || next === effectiveBrowseMode()) return;
    animateLayout();
    cancelCheck();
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
    animateLayout();
    group.set(next);
  }

  function setAvailabilityFilter(next: IptvAvailabilityFilter) {
    animateLayout();
    availabilityFilter.set(next);
  }

  function openChannel(channel: IptvChannel) {
    activeChannel.set(channel);
  }

  function closeChannel() {
    activeChannel.set(null);
  }

  function clearFilters() {
    animateLayout();
    query.set("");
    group.set("all");
    availabilityFilter.set("all");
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

    animateLayout();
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
        <View class="min-h-0 flex-1 flex-col">
          <View class="mx-auto w-full max-w-6xl flex-col gap-4 px-5 pb-3 pt-4">
            <View class="flex-row items-start justify-between gap-4">
              <View class="min-w-0 flex-1 gap-1">
                <Text
                  role="header"
                  accessibilityLevel={1}
                  class="text-xl font-semibold text-foreground"
                >
                  IPTV 频道
                </Text>
                <Text class="text-sm text-muted-foreground">从公开或自定义播放列表选择频道。</Text>
              </View>
              <Button
                label="重新载入"
                size="sm"
                loading={browseRefreshing()}
                disabled={browseLoading()}
                accessibilityLabel={
                  isFavoritesMode() ? "重新载入当前来源的已关注频道" : "重新载入 IPTV 频道列表"
                }
                testID="iptv-reload"
                onPress={refreshBrowse}
              />
            </View>

            <View class="flex-row items-center gap-1 border-b border-border">
              <Each of={sources()} key={(item) => item.id}>
                {(item) => (
                  <Button
                    label={item().label}
                    variant="ghost"
                    size="sm"
                    selected={source().id === item().id}
                    accessibilityLabel={`切换到${item().label}`}
                    testID={`iptv-source-${item().id}`}
                    class="rounded-b-none"
                    onPress={() => selectSource(item())}
                  />
                )}
              </Each>
              <If when={props.getCustomM3uUrl !== undefined && props.setCustomM3uUrl !== undefined}>
                <Button
                  label="编辑自定义源"
                  variant="ghost"
                  size="sm"
                  class="ml-auto"
                  testID="iptv-edit-custom-source"
                  loading={customUrl.loading()}
                  onPress={() => customEditorOpen.set(true)}
                />
              </If>
            </View>
            <If when={favoritesApi !== undefined}>
              <View class="flex-row flex-wrap items-center gap-2">
                <View class="flex-row items-center gap-0.5 rounded-(--radius) border border-border bg-card p-0.5">
                  <Button
                    label="全部频道"
                    variant="ghost"
                    size="sm"
                    selected={effectiveBrowseMode() === "all"}
                    accessibilityLabel="浏览当前来源全部频道"
                    testID="iptv-browse-all"
                    class="rounded-(--radius)"
                    onPress={() => selectBrowseMode("all")}
                  />
                  <Button
                    label="已关注"
                    variant="ghost"
                    size="sm"
                    selected={effectiveBrowseMode() === "favorites"}
                    accessibilityLabel="浏览当前来源已关注频道"
                    testID="iptv-browse-favorites"
                    class="rounded-(--radius)"
                    onPress={() => selectBrowseMode("favorites")}
                  />
                </View>
                <Text class="text-sm text-muted-foreground">
                  当前来源已关注 {favoriteChannels().length} 个频道
                </Text>
              </View>
            </If>
            <If
              when={
                favoritesApi !== undefined &&
                !isFavoritesMode() &&
                favoritesRefreshWarning() !== null
              }
            >
              <IptvFavoritesWarning
                text={favoritesRefreshWarning() ?? ""}
                onRetry={() => loadedFavorites.refetch()}
              />
            </If>
            <If when={customEditorOpen()}>
              <CustomSourceDialog
                savedUrl={customUrl() ?? null}
                readFailed={customUrl.state() === "errored"}
                onSave={saveCustomUrl}
                onClose={() => customEditorOpen.set(false)}
              />
            </If>

            <View class="flex-row items-center gap-2">
              <View class="h-8 min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius) border border-input bg-background px-2.5 focus-within:ring-2 focus-within:ring-ring">
                <Input
                  testID="iptv-search"
                  value={query()}
                  onChange={({ value }) => query.set(value)}
                  placeholder="搜索频道或分组"
                  accessibilityLabel="搜索 IPTV 频道"
                  autoCorrect={false}
                  class="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
                />
                <If when={query().length > 0}>
                  <Button
                    label="清除"
                    variant="ghost"
                    size="sm"
                    accessibilityLabel="清除搜索"
                    onPress={() => query.set("")}
                  />
                </If>
              </View>
              <Select
                items={groupItems()}
                value={effectiveGroup()}
                onChange={({ value }) => {
                  if (value !== null) setGroup(value);
                }}
                accessibilityLabel="按分组筛选"
                testID="iptv-group-filter"
                offset={4}
                popupClass="min-w-48 rounded-(--radius) border border-border bg-popover p-1 shadow-lg"
                backdropClass="bg-background/45"
                itemClass="rounded-(--radius-sm) px-2.5 py-2 text-sm text-popover-foreground hover:bg-muted focus:bg-muted selected:bg-muted selected:font-medium"
                trigger={
                  <View class="h-8 w-40 flex-row items-center rounded-(--radius) border border-border bg-background px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring">
                    <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                      {groupTitle()}
                    </Text>
                  </View>
                }
              />
              <Select
                items={AVAILABILITY_ITEMS}
                value={availabilityFilter()}
                onChange={({ value }) => {
                  if (value !== null) setAvailabilityFilter(value as IptvAvailabilityFilter);
                }}
                accessibilityLabel="按可用状态筛选"
                testID="iptv-availability-filter"
                offset={4}
                popupClass="min-w-48 rounded-(--radius) border border-border bg-popover p-1 shadow-lg"
                backdropClass="bg-background/45"
                itemClass="rounded-(--radius-sm) px-2.5 py-2 text-sm text-popover-foreground hover:bg-muted focus:bg-muted selected:bg-muted selected:font-medium"
                trigger={
                  <View class="h-8 w-36 flex-row items-center rounded-(--radius) border border-border bg-background px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring">
                    <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                      {availabilityTitle()}
                    </Text>
                  </View>
                }
              />
              <Button
                label={progress() !== null ? "检测中" : "检测频道"}
                variant="primary"
                size="sm"
                loading={progress() !== null}
                disabled={matchingChannels().length === 0 || progress() !== null}
                accessibilityLabel={
                  progress() !== null ? "正在检测 IPTV 频道网络可达性" : "检测 IPTV 频道网络可达性"
                }
                testID="iptv-check"
                onPress={() => void checkChannels()}
              />
            </View>

            <View class="flex-row flex-wrap items-center gap-x-4 gap-y-1">
              <Text class="text-sm font-medium text-foreground">{source().label}</Text>
              <Text class="text-sm text-muted-foreground">{source().description}</Text>
              <Text class="text-sm text-muted-foreground">共 {channels().length} 个频道</Text>
              <Text class="text-sm text-muted-foreground">{playableCount()} 个可原生播放</Text>
              <If when={headerCount() > 0}>
                <Text class="text-sm text-muted-foreground">{headerCount()} 个频道需要请求头</Text>
              </If>
              <If when={progress()}>
                {(current) => (
                  <Text testID="iptv-check-progress" class="text-sm text-primary">
                    检测中 {current().completed}/{current().total}
                  </Text>
                )}
              </If>
              <If when={notice()}>
                <Text accessibilityLiveRegion="polite" class="text-sm text-muted-foreground">
                  {notice()}
                </Text>
              </If>
            </View>
          </View>

          <View class="mx-auto min-h-0 w-full max-w-6xl flex-1 flex-row gap-4 px-5 pb-5">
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
                  accessibilityLabel="IPTV 频道列表"
                  each={filteredChannels()}
                  keyExtractor={(channel) => `${channel.id}:${iptvCheckIdentity(channel)}`}
                  estimatedItemSize={76}
                  class="min-h-0 flex-1"
                  contentClass="gap-2 pb-4"
                >
                  {(channel) => (
                    <IptvChannelRow
                      channel={channel}
                      availability={availability}
                      onOpen={openChannel}
                      favoriteState={favoritesApi ? favoriteRowState : undefined}
                      onToggleFavorite={
                        favoritesApi ? (channel) => void toggleFavorite(channel) : undefined
                      }
                    />
                  )}
                </List>
              </If>
            </View>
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
      class="flex-row items-center gap-2 rounded-(--radius) border border-border bg-card px-3 py-2"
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
    <View testID={props.testID ?? "iptv-loading"} class="flex-col gap-2">
      <Each of={Array.from({ length: 7 }, (_, index) => index)}>
        {() => (
          <View class="animate-pulse flex-row items-center gap-3 rounded-(--radius) border border-border bg-card px-3 py-2.5 motion-reduce:animate-none">
            <View class="size-9 shrink-0 rounded-lg bg-muted" />
            <View class="min-w-0 flex-1 flex-col gap-2">
              <View class="h-3 w-2/5 rounded-full bg-muted" />
              <View class="h-2.5 w-3/5 rounded-full bg-muted" />
            </View>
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
  const identity = () => iptvCheckIdentity(props.channel());
  const support = () => iptvPlaybackSupport(props.channel());
  const availabilityState = () => props.availability().get(identity());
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
    <View class="flex-row items-stretch gap-2">
      <Button
        variant="ghost"
        accessibilityLabel={accessibilityLabel()}
        testID={`iptv-channel-${props.channel().id}`}
        class="min-w-0 flex-1 justify-start gap-3 rounded-(--radius) border border-border bg-card px-3 py-2.5 hover:bg-muted/40 active:bg-muted/70"
        onPress={() => props.onOpen(props.channel())}
      >
        <IptvChannelLogo
          url={() => props.channel().logo}
          class="size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted ring-1 ring-border"
          iconSize={20}
          imageClass="size-full object-contain p-1"
        />

        <View class="min-w-0 flex-1 gap-0.5">
          <View class="flex-row items-center gap-2">
            <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {name()}
            </Text>
          </View>
          <View class="flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
            <Text class="text-sm text-muted-foreground">{group()}</Text>
            <Text class="text-sm text-muted-foreground">
              {protocolLabel(props.channel().protocol)}
            </Text>
            <Text class={`max-w-72 truncate text-sm ${availabilityClass(availabilityState())}`}>
              {availabilityText(availabilityState())}
            </Text>
            <If when={!support().playable}>
              <Badge label="暂不支持" tone="muted" />
            </If>
          </View>
        </View>

        <Icon name="iptv" size={20} tone={support().playable ? "primary" : "muted"} />
      </Button>

      <If when={favorite()}>
        {(state) => (
          <Button
            label={state().favorite ? "取消关注" : "关注"}
            variant="ghost"
            size="sm"
            selected={state().favorite}
            loading={state().pending}
            disabled={state().disabled}
            accessibilityLabel={state().favorite ? `取消关注 ${name()}` : `关注 ${name()}`}
            accessibilityHint={state().hint}
            testID={`iptv-favorite-toggle-${props.channel().id}`}
            class="min-w-20 self-center rounded-(--radius) border border-border bg-card"
            onPress={() => props.onToggleFavorite?.(props.channel())}
          />
        )}
      </If>
    </View>
  );
}
