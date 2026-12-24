import {
  cleanup,
  computed,
  effect,
  fontScale,
  Image,
  keyboardFrame,
  resource,
  safeArea,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  windowSize,
  type Accessor,
  type ListRef,
  type Resource,
} from "nsh";
import { Database, History, Settings } from "rlive-native";
import { createRoomSource, type RoomImage, type RoomSource } from "../live/roomTransition";
import type { LiveRoomPrefetch } from "../live/liveRoomPrefetch";
import type { LiveRoomTarget } from "../live/types";
import { createVideoSource, ImageTransition, type VideoImage, type VideoSource } from "../ui/imageTransition";
import { Button, collectionScrollbar, EmptyState, IconButton, PageHeader, PageTab, PageTabs, RefreshEmpty, RefreshList } from "../ui";
import { CollectionRevealItem, createCollectionMotion } from "../ui/CollectionMotion";
import { Icon } from "../ui/Icon";
import { createEntrance, createTabTransition, skeletonMotion } from "../ui/motion";
import { SiteLogo } from "../ui/SiteLogo";
import { createHorizontalSwipe } from "../ui/horizontalSwipe";
import {
  buildHistoryTimeline,
  DANMAKU_CARD_ESTIMATE,
  danmakuItemKey,
  type DanmakuSendHistoryItem,
  enabledSiteIds,
  formatDuration,
  formatRelativeTime,
  type HistoryDateFilter,
  type HistoryItem,
  type HistoryPageState,
  historyWatchScroll,
  type HistoryWatchScroll,
  type HistoryView,
  historyViewLoading,
  platformOptionsForSites,
  progressPercent,
  resolveHistoryWatchScroll,
  siteLabel,
  type TimelineRow,
  videoItemKey,
  videoSiteId,
  type VideoHistoryItem,
  VIEW_LABELS,
  watchItemKey,
} from "./historyModel";
import {
  confirmHistoryClear,
  HistoryButton,
  HistoryCardButton,
  HistoryDateControl,
  HistoryFilterSelect,
  HistoryIconButton,
  HistoryInlineButton,
  HistorySearchField,
} from "./ui";
import { isMobile } from "../shell/device";

const WATCH_CARD_ESTIMATE = 98;
const VIDEO_CARD_ESTIMATE = 98;

const CLEAR_DESCRIPTIONS: Record<HistoryView, string> = {
  watch: "将删除本机保存的全部直播观看记录，此操作无法恢复。",
  video: "将删除本机保存的全部视频观看记录，此操作无法恢复。",
  danmaku: "将删除本机保存的全部已发送弹幕记录，此操作无法恢复。",
};

export type HistoryPageProps = {
  onBack?: () => void;
  prefetch?: LiveRoomPrefetch;
  onOpenRoom?: (siteId: string, roomId: string, image?: RoomImage, summary?: LiveRoomTarget["summary"]) => void;
  canOpenRoom?: (siteId: string) => boolean;
  onOpenVideo?: (item: VideoHistoryItem, image?: VideoImage) => void;
  onOpenLive?: () => void;
  onOpenVideoLibrary?: () => void;
  initialState?: () => HistoryPageState | null;
  onRememberState?: (state: HistoryPageState) => void;
};

type Notice = {
  kind: "success" | "error";
  text: string;
};

function databaseCreateFailureText(error: unknown): string {
  const detail =
    error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const trimmed = detail.trim();
  return trimmed
    ? `创建本机数据库失败：${trimmed}`
    : "创建本机数据库失败，请稍后重试。";
}

export function HistoryPage(props: HistoryPageProps) {
  const initialState = props.initialState?.() ?? null;
  const transition = ImageTransition();
  const initialWatchScroll = initialState?.watchScroll ?? null;
  const initialVideoScroll = initialState?.videoScroll ?? null;
  const activeView = signal<HistoryView>(initialState?.view ?? "watch");
  const videoRequested = signal(initialState?.view === "video");
  const danmakuRequested = signal(initialState?.view === "danmaku");
  const keyword = signal(initialState?.keyword ?? "");
  const compactSearch = computed(() => isMobile && keyboardFrame().height > 0 &&
    windowSize().height - safeArea().top - keyboardFrame().height < 256);
  const wideSearch = computed(() => isMobile &&
    windowSize().width - safeArea().left - safeArea().right >= 560 * fontScale());
  const dateFilter = signal<HistoryDateFilter>(initialState?.dateFilter ?? "all");
  const platformFilter = signal<HistoryPageState["platform"]>(initialState?.platform ?? "all");
  const notice = signal<Notice | null>(null);
  const removingKey = signal<string | null>(null);
  const clearing = signal(false);
  const failedWatchCovers = signal<ReadonlySet<string>>(new Set());
  const failedVideoCovers = signal<ReadonlySet<string>>(new Set());
  const creatingDatabase = signal(false);
  const databaseCreateError = signal<string | null>(null);
  let watchList: ListRef | null = null;
  let videoList: ListRef | null = null;
  let lastWatchOffset: number | undefined;
  let lastVideoOffset: number | undefined;
  let watchScrollRestored = false;
  let videoScrollRestored = false;
  let navigationPending = false;
  const watchReveal = createCollectionMotion(undefined, initialState === null);
  const videoReveal = createCollectionMotion(undefined, initialState?.view !== "video");
  const danmakuReveal = createCollectionMotion();

  const liveHistory = resource(async () => History.historyList());
  const videoHistory = resource(videoRequested, async () => History.videoHistoryList());
  const danmakuHistory = resource(danmakuRequested, async () =>
    History.danmakuSendHistoryListAll(),
  );
  const disabledSiteIdsResource = resource(async () => await Settings.getDisabledSiteIds());
  const preferencesLoading = computed(
    () =>
      disabledSiteIdsResource() === undefined &&
      (disabledSiteIdsResource.state() === "unresolved" ||
        disabledSiteIdsResource.state() === "pending" ||
        disabledSiteIdsResource.state() === "refreshing"),
  );
  const preferencesReadFailed = computed(
    () => disabledSiteIdsResource.state() === "errored",
  );

  const historyReadFailed = computed(
    () =>
      liveHistory.state() === "errored" ||
      (videoRequested() && videoHistory.state() === "errored") ||
      (danmakuRequested() && danmakuHistory.state() === "errored"),
  );
  const creationTarget = resource(
    () => (historyReadFailed() ? true : undefined),
    async () => await Database.creationTarget(),
  );
  const availableCreationTarget = computed(() => {
    if (!historyReadFailed() || creationTarget.state() !== "ready") return null;
    const target = creationTarget();
    return target && target.trim() ? target : null;
  });

  let noticeTimer: number | undefined;
  let disposed = false;
  cleanup(() => {
    disposed = true;
    if (noticeTimer !== undefined) clearTimeout(noticeTimer);
    props.prefetch?.cancel();
  });

  function showNotice(next: Notice) {
    if (noticeTimer !== undefined) clearTimeout(noticeTimer);
    notice.set(next);
    noticeTimer = setTimeout(() => {
      notice.set(null);
      noticeTimer = undefined;
    }, 4_000);
  }

  const visibleSiteIds = computed(() => enabledSiteIds(disabledSiteIdsResource()));
  const platformOptions = computed(() => platformOptionsForSites(visibleSiteIds()));
  const effectivePlatform = computed(() => {
    const current = platformFilter();
    return platformOptions().some((option) => option.value === current) ? current : "all";
  });
  const timelineFilters = computed(() => ({
    keyword: keyword(),
    dateFilter: dateFilter(),
    platform: effectivePlatform(),
    visibleSiteIds: visibleSiteIds(),
  }));

  const liveRows = computed<TimelineRow<HistoryItem>[]>((previous) => {
    if (activeView() !== "watch") return previous ?? [];
    return buildHistoryTimeline(liveHistory() ?? [], {
      ...timelineFilters(),
      getTimestamp: (item) => item.watchedAt,
      getSearchFields: (item) => [
        item.title,
        item.userName,
        item.roomId,
        siteLabel(item.siteId),
      ],
      getSiteId: (item) => item.siteId,
      itemKey: watchItemKey,
    });
  });

  effect(() => {
    if (!initialWatchScroll || watchScrollRestored || activeView() !== "watch") return;
    const node = watchList;
    const rows = liveRows();
    if (!node || rows.length === 0) return;
    watchScrollRestored = true;
    const target = resolveHistoryWatchScroll(rows, initialWatchScroll);
    if (target) {
      node.scrollToIndex({ index: target.index, viewOffset: -target.offset, animated: false });
    }
  });

  const videoRows = computed<TimelineRow<VideoHistoryItem>[]>((previous) => {
    if (activeView() !== "video") return previous ?? [];
    return buildHistoryTimeline(videoHistory() ?? [], {
      ...timelineFilters(),
      getTimestamp: (item) => item.watchedAt,
      getSearchFields: (item) => [
        item.title,
        item.author,
        item.partTitle,
        item.oid,
        item.bvid,
        item.partId,
        siteLabel(videoSiteId(item)),
      ],
      getSiteId: videoSiteId,
      itemKey: videoItemKey,
    });
  });

  effect(() => {
    if (!initialVideoScroll || videoScrollRestored || activeView() !== "video") return;
    const node = videoList;
    const rows = videoRows();
    if (!node || rows.length === 0) return;
    videoScrollRestored = true;
    const target = resolveHistoryWatchScroll(rows, initialVideoScroll);
    if (target) {
      node.scrollToIndex({ index: target.index, viewOffset: -target.offset, animated: false });
    }
  });

  const danmakuRows = computed<TimelineRow<DanmakuSendHistoryItem>[]>((previous) => {
    if (activeView() !== "danmaku") return previous ?? [];
    return buildHistoryTimeline(danmakuHistory() ?? [], {
      ...timelineFilters(),
      getTimestamp: (item) => item.sentAt,
      getSearchFields: (item) => [
        item.content,
        item.roomTitle,
        item.roomUserName,
        item.roomId,
        siteLabel(item.siteId),
      ],
      getSiteId: (item) => item.siteId,
      itemKey: danmakuItemKey,
    });
  });

  effect(() => {
    activeView();
    liveRows();
    danmakuRows();
    untracked(() => props.prefetch?.cancel());
  });

  function activeHistory() {
    if (activeView() === "video") return videoHistory;
    if (activeView() === "danmaku") return danmakuHistory;
    return liveHistory;
  }

  const activeCount = computed(() => {
    const history = activeHistory();
    return history()?.length ?? 0;
  });

  const hasFilters = computed(
    () =>
      keyword().trim().length > 0 ||
      dateFilter() !== "all" ||
      effectivePlatform() !== "all",
  );

  function viewLoading<T>(history: Resource<T>) {
    return computed(() =>
      historyViewLoading(preferencesLoading(), history.state(), history() !== undefined),
    );
  }

  const liveLoading = viewLoading(liveHistory);
  const videoLoading = viewLoading(videoHistory);
  const danmakuLoading = viewLoading(danmakuHistory);
  function selectView(next: HistoryView) {
    if (next === activeView()) return;
    if (next === "video") videoRequested.set(true);
    if (next === "danmaku") danmakuRequested.set(true);
    activeView.set(next);
  }

  function currentState(): HistoryPageState {
    return {
      view: activeView(),
      keyword: keyword(),
      dateFilter: dateFilter(),
      platform: platformFilter(),
    };
  }

  async function openHistoryRoom(siteId: string, roomId: string, image?: RoomImage, summary?: LiveRoomTarget["summary"]) {
    if (!props.onOpenRoom || navigationPending) return;
    const state = currentState();
    navigationPending = true;
    try {
      if (state.view === "watch" && watchList && props.onRememberState) {
        const rows = liveRows();
        const position = await watchList.measureScrollPosition().catch(() => null);
        if (disposed || activeView() !== state.view) return;
        state.watchScroll = historyWatchScroll(rows, position);
      }
      props.onRememberState?.(state);
      props.onOpenRoom(siteId, roomId, image, summary);
    } finally {
      navigationPending = false;
    }
  }

  async function openHistoryVideo(item: VideoHistoryItem, image?: VideoImage) {
    if (!props.onOpenVideo || navigationPending) return;
    const state = currentState();
    navigationPending = true;
    try {
      if (state.view === "video" && videoList && props.onRememberState) {
        const rows = videoRows();
        const position = await videoList.measureScrollPosition().catch(() => null);
        if (disposed || activeView() !== state.view) return;
        state.videoScroll = historyWatchScroll(rows, position);
      }
      props.onRememberState?.(state);
      props.onOpenVideo(item, image);
    } finally {
      navigationPending = false;
    }
  }

  function resetFilters() {
    keyword.set("");
    dateFilter.set("all");
    platformFilter.set("all");
  }

  function clearFailedCovers(view: HistoryView) {
    if (view === "watch" && failedWatchCovers().size > 0) {
      failedWatchCovers.set(new Set());
    } else if (view === "video" && failedVideoCovers().size > 0) {
      failedVideoCovers.set(new Set());
    }
  }

  function refreshActive() {
    clearFailedCovers(activeView());
    if (disabledSiteIdsResource.state() === "errored") {
      void disabledSiteIdsResource.refetch();
    }
    void activeHistory().refetch();
  }

  function refetchAllHistory() {
    clearFailedCovers("watch");
    liveHistory.refetch();
    if (videoRequested()) {
      clearFailedCovers("video");
      videoHistory.refetch();
    }
    if (danmakuRequested()) danmakuHistory.refetch();
    void disabledSiteIdsResource.refetch();
  }

  async function createLocalDatabase() {
    if (creatingDatabase()) return;
    const target = availableCreationTarget();
    if (target === null) return;

    creatingDatabase.set(true);
    databaseCreateError.set(null);
    try {
      await Database.create(target);
      if (disposed) return;
      refetchAllHistory();
      creationTarget.refetch();
    } catch (error) {
      if (disposed) return;
      databaseCreateError.set(databaseCreateFailureText(error));
      creationTarget.refetch();
    } finally {
      if (!disposed) creatingDatabase.set(false);
    }
  }

  async function clearActiveHistory() {
    const view = activeView();
    const label = VIEW_LABELS[view];
    const copy = {
      title: `清空${label}？`,
      description: CLEAR_DESCRIPTIONS[view],
      success: `已清空${label}`,
      failure: `清空${label}失败，请稍后重试。`,
    };
    if (activeCount() === 0) return;

    if (!(await confirmHistoryClear(copy))) return;

    clearing.set(true);
    try {
      if (view === "video") {
        await History.videoHistoryClear();
        videoHistory.mutate([]);
      } else if (view === "danmaku") {
        await History.danmakuSendHistoryClearAll();
        danmakuHistory.mutate([]);
      } else {
        await History.historyClear();
        liveHistory.mutate([]);
      }
      showNotice({ kind: "success", text: copy.success });
    } catch {
      showNotice({ kind: "error", text: copy.failure });
    } finally {
      clearing.set(false);
    }
  }

  async function removeHistoryEntry(
    key: string,
    label: string,
    execute: () => Promise<void>,
  ) {
    if (removingKey() !== null) return;
    removingKey.set(key);
    try {
      await execute();
      showNotice({ kind: "success", text: `已删除${label}` });
    } catch {
      showNotice({ kind: "error", text: `删除${label}失败，请稍后重试。` });
    } finally {
      removingKey.set(null);
    }
  }

  function removeLiveHistory(item: HistoryItem) {
    return removeHistoryEntry(watchItemKey(item), "直播观看记录", async () => {
      await History.historyRemove(item.siteId, item.roomId);
      liveHistory.mutate(
        (liveHistory() ?? []).filter(
          (entry) => entry.siteId !== item.siteId || entry.roomId !== item.roomId,
        ),
      );
    });
  }

  function removeVideoHistory(item: VideoHistoryItem) {
    return removeHistoryEntry(videoItemKey(item), "视频观看记录", async () => {
      await History.videoHistoryRemove(item.kind, item.oid);
      videoHistory.mutate(
        (videoHistory() ?? []).filter(
          (entry) => entry.kind !== item.kind || entry.oid !== item.oid,
        ),
      );
    });
  }

  const activeViewLabel = () => VIEW_LABELS[activeView()];
  const historyViews = ["watch", "video", "danmaku"] as const;
  const tabSwipe = createHorizontalSwipe({
    enabled: () => isMobile && !compactSearch(),
    count: () => historyViews.length,
    index: () => historyViews.indexOf(activeView()),
    onIndexChange: (index) => {
      const target = historyViews[index];
      if (target && target !== activeView()) selectView(target);
    },
  });
  const tabTransition = createTabTransition(activeView);

  const backButton = () => props.onBack ? (
    <IconButton icon="arrow-left" label="返回" size="touchIcon" tone="foreground" testID="history-back" onPress={props.onBack} />
  ) : undefined;

  return (
    <View testID="history-page" class="relative min-h-0 flex-1 bg-background">
      <If when={!compactSearch()}>
        <PageHeader leading={backButton()} trailing={
          <Button
            variant={isMobile ? "ghost" : "secondary"}
            size={isMobile ? "touchIcon" : "compact"}
            class={isMobile ? undefined : "size-7 rounded-[9.6px] border-input bg-background p-0"}
            loading={clearing()}
            disabled={activeCount() === 0}
            accessibilityLabel={`清空${activeViewLabel()}`}
            testID="history-clear"
            onPress={() => void clearActiveHistory()}
          >
            <Icon name="trash" size={isMobile ? 20 : 14} tone="muted" />
          </Button>
        }>
          <PageTabs label="历史记录类型" equalWidth={isMobile}>
            {(["watch", "video", "danmaku"] as const).map((view) => (
              <PageTab
                label={isMobile ? (view === "watch" ? "直播" : view === "video" ? "视频" : "弹幕") : VIEW_LABELS[view]}
                accessibilityLabel={VIEW_LABELS[view]}
                equalWidth={isMobile}
                selected={activeView() === view}
                onPress={() => selectView(view)}
                testID={`history-tab-${view}`}
                icon={isMobile ? undefined :
                  <Icon
                    name={view === "watch" ? "clock-3" : view === "video" ? "monitor-play" : "message-square-text"}
                    size={16}
                    tone={activeView() === view ? "foreground" : "muted"}
                  />
                }
              />
            ))}
          </PageTabs>
        </PageHeader>
      </If>

      <View class={`mx-auto w-full max-w-3xl shrink-0 gap-3 ${compactSearch() ? "px-2 py-1" : isMobile ? "px-4 py-3" : "pb-4 pt-5"}`}>
        <View class="flex-row flex-wrap items-center gap-2">
          <If when={compactSearch()}>{backButton}</If>
          <HistorySearchField value={keyword()} onChange={keyword.set} fullWidth={isMobile && !compactSearch() && !wideSearch()} />
          <If when={!compactSearch() && platformOptions().length > 2}>
            <HistoryFilterSelect
              label="按平台筛选"
              value={effectivePlatform()}
              items={platformOptions()}
              icon="list-filter"
              class={isMobile && !wideSearch() ? "grow" : undefined}
              testID="history-platform-filter"
              onChange={platformFilter.set}
            />
          </If>
          <If when={!compactSearch()}>
            <HistoryDateControl value={dateFilter()} onChange={dateFilter.set} />
          </If>
        </View>

        <If when={preferencesReadFailed() && !historyReadFailed()}>
          <PreferencesWarning
            onRetry={() => void disabledSiteIdsResource.refetch()}
          />
        </If>

        <If when={notice()}>{(current) => <HistoryNotice notice={current} />}</If>
      </View>

      <View {...tabSwipe} style={tabTransition} class={`min-h-0 w-full flex-1 ${isMobile ? "" : "pb-5"}`}>
        <View
          role="tabpanel"
          accessibilityLabel="观看历史"
          accessibilityElementsHidden={activeView() !== "watch"}
          style={{ display: activeView() === "watch" ? "flex" : "none", flex: 1, minHeight: 0 }}
        >
          <If when={liveLoading()}>
            <LoadingState label="正在读取直播观看记录" />
          </If>
          <If when={liveHistory.state() === "errored"}>
            <ErrorState
              title="观看历史加载失败"
              description="暂时无法读取本机保存的直播观看记录。"
              onRetry={() => void liveHistory.refetch()}
              creationTarget={availableCreationTarget()}
              creating={creatingDatabase()}
              createError={databaseCreateError()}
              onCreate={() => void createLocalDatabase()}
            />
          </If>
          <If when={!liveLoading() && liveHistory.state() !== "errored" && liveRows().length === 0}>
            <RefreshEmpty
              refreshing={liveHistory.state() === "refreshing"}
              refreshDisabled={activeView() !== "watch" || liveLoading() || liveHistory.state() === "refreshing"}
              onRefresh={refreshActive}
            >
              <If
                when={hasFilters()}
                else={
                  <EmptyState
                    collection
                    class="w-full"
                    icon="clock-3"
                    title="暂无观看记录"
                    description="观看后自动记录。"
                    action={props.onOpenLive ? (
                      <HistoryButton label="去直播看看" onPress={props.onOpenLive} />
                    ) : undefined}
                  />
                }
              >
                <FilteredEmpty onReset={resetFilters} />
              </If>
            </RefreshEmpty>
          </If>
          <If when={!liveLoading() && liveHistory.state() !== "errored" && liveRows().length > 0}>
            <RefreshList
              testID="history-list-watch"
              each={liveRows()}
              keyExtractor={(row) => row.key}
              estimatedItemSize={WATCH_CARD_ESTIMATE}
              class="min-h-0 flex-1"
              contentClass="gap-2.5 px-4 pb-4"
              scrollbar={collectionScrollbar}
              ref={(node) => { watchList = node; }}
              refreshing={liveHistory.state() === "refreshing"}
              refreshDisabled={activeView() !== "watch" || liveLoading() || liveHistory.state() === "refreshing"}
              onRefresh={refreshActive}
              onScroll={(event) => {
                const offset = event.offset.y;
                if (lastWatchOffset !== undefined && Math.abs(offset - lastWatchOffset) > 0.5) {
                  transition?.cancelOnScroll();
                }
                lastWatchOffset = offset;
                props.prefetch?.cancel();
              }}
            >
              {(row, index) => (
                <CollectionRevealItem reveal={watchReveal} index={index}>
                  <View class="mx-auto w-full max-w-3xl">
                    <WatchTimelineRow
                      row={row}
                      removingKey={removingKey}
                      prefetch={props.prefetch}
                      transitionClip={() => watchList}
                      onOpen={props.onOpenRoom ? openHistoryRoom : undefined}
                      canOpen={props.canOpenRoom}
                      failedCovers={failedWatchCovers}
                      onCoverError={(url) => {
                        if (!url || failedWatchCovers().has(url)) return;
                        failedWatchCovers.update((current) => new Set(current).add(url));
                      }}
                      onRemove={(item) => void removeLiveHistory(item)}
                    />
                  </View>
                </CollectionRevealItem>
              )}
            </RefreshList>
          </If>
        </View>

        <View
          role="tabpanel"
          accessibilityLabel="视频历史"
          accessibilityElementsHidden={activeView() !== "video"}
          style={{ display: activeView() === "video" ? "flex" : "none", flex: 1, minHeight: 0 }}
        >
          <If when={videoLoading()}>
            <LoadingState label="正在读取视频观看记录" />
          </If>
          <If when={videoHistory.state() === "errored"}>
            <ErrorState
              title="视频历史加载失败"
              description="暂时无法读取本机保存的视频观看记录。"
              onRetry={() => void videoHistory.refetch()}
              creationTarget={availableCreationTarget()}
              creating={creatingDatabase()}
              createError={databaseCreateError()}
              onCreate={() => void createLocalDatabase()}
            />
          </If>
          <If
            when={!videoLoading() && videoHistory.state() !== "errored" && videoRows().length === 0}
          >
            <RefreshEmpty
              refreshing={videoHistory.state() === "refreshing"}
              refreshDisabled={activeView() !== "video" || videoLoading() || videoHistory.state() === "refreshing"}
              onRefresh={refreshActive}
            >
              <If
                when={hasFilters()}
                else={
                  <EmptyState
                    collection
                    class="w-full"
                    icon="monitor-play"
                    title="暂无视频观看记录"
                    description="播放后自动保存进度。"
                    action={props.onOpenVideoLibrary ? (
                      <HistoryButton label="去看视频" onPress={() => {
                        props.onRememberState?.(currentState());
                        props.onOpenVideoLibrary?.();
                      }} />
                    ) : undefined}
                  />
                }
              >
                <FilteredEmpty onReset={resetFilters} />
              </If>
            </RefreshEmpty>
          </If>
          <If
            when={!videoLoading() && videoHistory.state() !== "errored" && videoRows().length > 0}
          >
            <RefreshList
              testID="history-list-video"
              each={videoRows()}
              keyExtractor={(row) => row.key}
              estimatedItemSize={VIDEO_CARD_ESTIMATE}
              class="min-h-0 flex-1"
              contentClass="gap-2.5 px-4 pb-4"
              scrollbar={collectionScrollbar}
              refreshing={videoHistory.state() === "refreshing"}
              refreshDisabled={activeView() !== "video" || videoLoading() || videoHistory.state() === "refreshing"}
              onRefresh={refreshActive}
              ref={(node) => { videoList = node; }}
              onScroll={(event) => {
                const offset = event.offset.y;
                if (lastVideoOffset !== undefined && Math.abs(offset - lastVideoOffset) > 0.5) {
                  transition?.cancelOnScroll();
                }
                lastVideoOffset = offset;
              }}
            >
              {(row, index) => (
                <CollectionRevealItem reveal={videoReveal} index={index}>
                  <View class="mx-auto w-full max-w-3xl">
                    <VideoTimelineRow
                      row={row}
                      removingKey={removingKey}
                      transitionClip={() => videoList}
                      onOpen={props.onOpenVideo ? openHistoryVideo : undefined}
                      failedCovers={failedVideoCovers}
                      onCoverError={(url) => {
                        if (!url || failedVideoCovers().has(url)) return;
                        failedVideoCovers.update((current) => new Set(current).add(url));
                      }}
                      onRemove={(item) => void removeVideoHistory(item)}
                    />
                  </View>
                </CollectionRevealItem>
              )}
            </RefreshList>
          </If>
        </View>

        <View
          role="tabpanel"
          accessibilityLabel="弹幕历史"
          accessibilityElementsHidden={activeView() !== "danmaku"}
          style={{ display: activeView() === "danmaku" ? "flex" : "none", flex: 1, minHeight: 0 }}
        >
          <If when={danmakuLoading()}>
            <LoadingState label="正在读取弹幕发送记录" />
          </If>
          <If when={danmakuHistory.state() === "errored"}>
            <ErrorState
              title="弹幕历史加载失败"
              description="暂时无法读取本机保存的已发送弹幕。"
              onRetry={() => void danmakuHistory.refetch()}
              creationTarget={availableCreationTarget()}
              creating={creatingDatabase()}
              createError={databaseCreateError()}
              onCreate={() => void createLocalDatabase()}
            />
          </If>
          <If
            when={
              !danmakuLoading() &&
              danmakuHistory.state() !== "errored" &&
              danmakuRows().length === 0
            }
          >
            <RefreshEmpty
              refreshing={danmakuHistory.state() === "refreshing"}
              refreshDisabled={activeView() !== "danmaku" || danmakuLoading() || danmakuHistory.state() === "refreshing"}
              onRefresh={refreshActive}
            >
              <If
                when={hasFilters()}
                else={
                  <EmptyState
                    collection
                    class="w-full"
                    icon="message-square-text"
                    title="暂无弹幕历史"
                    description="发送成功后自动记录。"
                  />
                }
              >
                <FilteredEmpty onReset={resetFilters} />
              </If>
            </RefreshEmpty>
          </If>
          <If
            when={
              !danmakuLoading() && danmakuHistory.state() !== "errored" && danmakuRows().length > 0
            }
          >
            <RefreshList
              testID="history-list-danmaku"
              each={danmakuRows()}
              keyExtractor={(row) => row.key}
              estimatedItemSize={DANMAKU_CARD_ESTIMATE}
              class="min-h-0 flex-1"
              contentClass="gap-2.5 px-4 pb-4"
              scrollbar={collectionScrollbar}
              refreshing={danmakuHistory.state() === "refreshing"}
              refreshDisabled={activeView() !== "danmaku" || danmakuLoading() || danmakuHistory.state() === "refreshing"}
              onRefresh={refreshActive}
              onScroll={() => props.prefetch?.cancel()}
            >
              {(row, index) => (
                <CollectionRevealItem reveal={danmakuReveal} index={index}>
                  <View class="mx-auto w-full max-w-3xl">
                    <DanmakuTimelineRow
                      row={row}
                      prefetch={props.prefetch}
                      onOpenRoom={props.onOpenRoom ? openHistoryRoom : undefined}
                      canOpenRoom={props.canOpenRoom}
                    />
                  </View>
                </CollectionRevealItem>
              )}
            </RefreshList>
          </If>
        </View>
      </View>
    </View>
  );
}

function HistoryNotice(props: { notice: () => Notice }) {
  const entrance = createEntrance("up");
  return (
    <View
      accessibilityLiveRegion="polite"
      style={entrance}
      class={`rounded-(--radius) border px-3 py-2 ${
        props.notice().kind === "error"
          ? "border-destructive/35 bg-destructive/10"
          : "border-border bg-muted/45"
      }`}
    >
      <Text
        class={`text-sm ${
          props.notice().kind === "error" ? "text-destructive" : "text-foreground"
        }`}
      >
        {props.notice().text}
      </Text>
    </View>
  );
}

function PreferencesWarning(props: { onRetry: () => void }) {
  return (
    <View
      role="alert"
      testID="history-preferences-error"
      class="flex-row flex-wrap items-center gap-2 rounded-(--radius) border border-border bg-muted/45 px-3 py-2"
    >
      <Text class="min-w-0 flex-1 text-sm text-foreground">
        平台偏好读取失败，已临时显示全部平台。
      </Text>
      <HistoryButton
        label="重试"
        accessibilityLabel="重试读取平台偏好"
        testID="history-preferences-retry"
        onPress={props.onRetry}
      />
    </View>
  );
}

function LoadingState(props: { label: string }) {
  return (
    <View accessibilityLabel={props.label} accessibilityLiveRegion="polite" class="gap-2.5 px-px">
      <Each of={[0, 1, 2, 3, 4]}>
        {() => (
          <View class={`${skeletonMotion} h-20 flex-row items-center gap-3 rounded-[21.6px] bg-card/80 p-3 ring-1 ring-border-subtle`}>
            <View class="h-[54px] w-24 shrink-0 rounded-[16.8px] bg-muted" />
            <View class="min-w-0 flex-1 gap-2">
              <View class="h-3.5 w-2/5 rounded-full bg-muted" />
              <View class="h-3 w-1/4 rounded-full bg-muted" />
              <View class="h-3 w-3/5 rounded-full bg-muted" />
            </View>
          </View>
        )}
      </Each>
    </View>
  );
}

function ErrorState(props: {
  title: string;
  description: string;
  onRetry: () => void;
  creationTarget: string | null;
  creating: boolean;
  createError: string | null;
  onCreate: () => void;
}) {
  const content = (
    <View class={isMobile ? "grow items-center justify-center gap-2 py-4" : "min-h-60 flex-1 items-center justify-center gap-2 rounded-(--radius) border border-border bg-card px-6 py-10"}>
      <Text role="alert" class="text-base font-medium text-foreground">
        {props.title}
      </Text>
      <Text class="max-w-md text-center text-sm text-muted-foreground">{props.description}</Text>
      <HistoryButton
        label="重试"
        disabled={props.creating}
        onPress={props.onRetry}
        class="mt-2"
      />
      <If when={props.creationTarget !== null}>
        <View class="mt-3 w-full max-w-md items-center gap-2 rounded-(--radius) border border-border bg-background px-4 py-3">
          <Text class="text-sm font-medium text-foreground">将使用的位置</Text>
          <Text class="max-w-full text-center text-sm text-muted-foreground">
            {props.creationTarget ?? ""}
          </Text>
          <HistoryButton
            label={props.creating ? "正在创建…" : "创建本机数据库"}
            variant="primary"
            busy={props.creating}
            disabled={props.creating}
            testID="create-local-database"
            onPress={props.onCreate}
          />
        </View>
      </If>
      <If when={props.createError !== null}>
        <Text
          role="alert"
          accessibilityLiveRegion="assertive"
          testID="database-create-error"
          class="max-w-md text-center text-sm text-destructive"
        >
          {props.createError ?? ""}
        </Text>
      </If>
    </View>
  );
  return isMobile ? <Scroll class="min-h-0 flex-1" contentClass="grow">{content}</Scroll> : content;
}

function FilteredEmpty(props: { onReset: () => void }) {
  return (
    <EmptyState
      collection
      class="w-full"
      icon="search-x"
      title="没有匹配的记录"
      description="试试其他关键词或筛选条件。"
      action={<HistoryButton label="清除筛选条件" onPress={props.onReset} />}
    />
  );
}

function DateHeading(props: { label: () => string }) {
  return (
    <View class="flex-row items-center gap-2 pb-2">
      <Text role="header" accessibilityLevel={2} class="text-xs font-medium text-muted-foreground">
        {props.label()}
      </Text>
      <View class="h-px flex-1 bg-border" />
    </View>
  );
}

function itemOf<T>(row: () => TimelineRow<T>): T | null {
  const current = row();
  return current.kind === "item" ? current.item : null;
}

function headingOf<T>(row: () => TimelineRow<T>): string {
  const current = row();
  return current.kind === "heading" ? current.label : "";
}

function Cover(props: {
  cover: () => string;
  fallback: "clock-3" | "monitor-play";
  site: () => string;
  transition?: RoomSource | VideoSource;
  testID?: string;
  duration?: () => number;
  progress?: () => number;
  onError?: () => void;
  playIndicator?: boolean;
  siteBadge?: boolean;
}) {
  return (
    <View
      ref={props.transition?.ref}
      onLayout={props.transition?.onLayout}
      sharedElement={props.transition?.key()}
      style={{ opacity: props.transition?.returning() ? 0 : 1 }}
      testID={props.testID}
      class="relative aspect-video w-24 shrink-0 overflow-hidden rounded-[1.05rem] bg-muted ring-1 ring-border"
    >
      <View class="absolute inset-0 items-center justify-center">
        <Icon name={props.fallback} size={24} />
      </View>
      <If when={props.cover()}>
        <Image
          src={props.cover()}
          onError={props.onError}
          accessibilityElementsHidden
          class="absolute inset-0 h-full w-full object-cover"
        />
      </If>
      <If when={props.siteBadge !== false}>
        <View class="absolute bottom-1 left-1 size-5 items-center justify-center rounded-md bg-black/60 backdrop-blur-sm">
          <SiteLogo siteId={props.site()} className="size-3.5" />
        </View>
      </If>
      <If when={props.playIndicator !== false}>
        <View class="absolute bottom-1 right-1 size-5 items-center justify-center rounded-full bg-background/85 backdrop-blur-sm">
          <Icon name="circle-play" size={16} tone="foreground" />
        </View>
      </If>
      <If when={props.duration !== undefined}>
        {() => (
          <View class="absolute bottom-1 right-1 rounded-sm bg-background/85 px-1.5 py-0.5 backdrop-blur-sm">
            <Text class="text-[10px] font-medium text-foreground">
              {formatDuration(props.duration?.() ?? 0)}
            </Text>
          </View>
        )}
      </If>
      <If when={props.progress !== undefined}>
        {() => (
          <View class="absolute inset-x-0 bottom-0 h-1 bg-background/55">
            <View
              class="h-full bg-primary"
              style={{
                width: `${progressPercent(props.progress?.() ?? 0, props.duration?.() ?? 0)}%`,
              }}
            />
          </View>
        )}
      </If>
    </View>
  );
}

function WatchTimelineRow(props: {
  row: () => TimelineRow<HistoryItem>;
  removingKey: () => string | null;
  prefetch?: LiveRoomPrefetch;
  transitionClip?: () => ListRef | null;
  onOpen?: HistoryPageProps["onOpenRoom"];
  canOpen?: (siteId: string) => boolean;
  failedCovers: Accessor<ReadonlySet<string>>;
  onCoverError: (url: string) => void;
  onRemove: (item: HistoryItem) => void;
}) {
  return (
    <If
      when={itemOf(props.row)}
      else={<DateHeading label={() => headingOf(props.row)} />}
    >
      {(item) => (
        <WatchCard
          item={item}
          removingKey={props.removingKey}
          prefetch={props.prefetch}
          transitionClip={props.transitionClip}
          onOpen={props.onOpen}
          canOpen={props.canOpen}
          failedCovers={props.failedCovers}
          onCoverError={props.onCoverError}
          onRemove={props.onRemove}
        />
      )}
    </If>
  );
}

function WatchCard(props: {
  item: () => HistoryItem;
  removingKey: () => string | null;
  prefetch?: LiveRoomPrefetch;
  transitionClip?: () => ListRef | null;
  onOpen?: HistoryPageProps["onOpenRoom"];
  canOpen?: (siteId: string) => boolean;
  failedCovers: Accessor<ReadonlySet<string>>;
  onCoverError: (url: string) => void;
  onRemove: (item: HistoryItem) => void;
}) {
  const title = () => props.item().title || "未命名直播间";
  const key = () => watchItemKey(props.item());
  const testKey = () => `${props.item().siteId}:${props.item().roomId}`;
  const openable = () =>
    props.onOpen !== undefined &&
    props.item().roomId.trim().length > 0 &&
    props.canOpen?.(props.item().siteId) !== false;
  const removing = () => props.removingKey() === key();
  const busy = () => props.removingKey() !== null;
  const cover = () => {
    const url = props.item().cover;
    return props.failedCovers().has(url) ? "" : url;
  };
  const prefetchTarget = (): LiveRoomTarget | null => {
    if (!openable()) return null;
    const item = props.item();
    const roomId = item.roomId.trim();
    if (!roomId) return null;
    return { siteId: item.siteId as LiveRoomTarget["siteId"], roomId };
  };
  const transition = createRoomSource(
    "history",
    () => props.item().siteId,
    () => props.item().roomId,
    cover,
    props.transitionClip,
  );
  const schedulePrefetch = () => {
    const target = prefetchTarget();
    if (target) props.prefetch?.schedule(target);
  };
  const cancelPrefetch = () => {
    const target = prefetchTarget();
    if (target) props.prefetch?.cancel(target);
  };
  cleanup(cancelPrefetch);

  const content = () => (
    <View class="min-w-0 flex-1 flex-row items-center gap-3">
      <Cover
        cover={cover}
        onError={() => props.onCoverError(props.item().cover)}
        fallback="clock-3"
        site={() => props.item().siteId}
        transition={transition}
        testID={`watch-cover:${testKey()}`}
        playIndicator={openable()}
      />
      <View class="min-w-0 flex-1 gap-0.5">
        <Text class="truncate text-sm font-medium text-foreground">{title()}</Text>
        <Text class="truncate text-xs text-muted-foreground">
          {props.item().userName || "未知主播"}
        </Text>
        <View class="mt-2 flex-row flex-wrap items-center gap-x-2 gap-y-1">
          <View class="flex-row items-center gap-1">
            <Icon name="clock-3" size={14} />
            <Text class="text-xs text-muted-foreground">
              {formatRelativeTime(props.item().watchedAt)}
            </Text>
          </View>
          <View class="flex-row items-center gap-1">
            <Icon name="hash" size={14} />
            <Text class="text-xs text-muted-foreground">{props.item().roomId}</Text>
          </View>
        </View>
      </View>
    </View>
  );

  return (
    <View class="flex-row items-center gap-1">
      <If
        when={openable()}
        else={
          <View class="min-w-0 flex-1 flex-row items-center rounded-[1.35rem] border border-border bg-card/80 p-3">
            {content()}
          </View>
        }
      >
        <View
          class="min-w-0 flex-1 flex-row items-center"
          onMouseEnter={(event) => {
            if (event.pointerType === "mouse") schedulePrefetch();
          }}
          onMouseLeave={cancelPrefetch}
          onFocusIn={schedulePrefetch}
          onFocusOut={cancelPrefetch}
        >
          <HistoryCardButton
            testID={`open-watch:${testKey()}`}
            accessibilityLabel={`打开 ${title()}`}
            onPress={() =>
              props.onOpen?.(props.item().siteId, props.item().roomId, transition.image(), {
                title: props.item().title,
                userName: props.item().userName,
              })
            }
          >
            {content()}
          </HistoryCardButton>
        </View>
      </If>
      <HistoryIconButton
        icon="trash"
        label={`删除 ${title()} 的观看记录`}
        destructive
        busy={removing()}
        disabled={busy()}
        testID={`delete-watch:${testKey()}`}
        onPress={() => props.onRemove(props.item())}
      />
    </View>
  );
}

function VideoTimelineRow(props: {
  row: () => TimelineRow<VideoHistoryItem>;
  removingKey: () => string | null;
  transitionClip?: () => ListRef | null;
  onOpen?: (item: VideoHistoryItem, image?: VideoImage) => void;
  failedCovers: Accessor<ReadonlySet<string>>;
  onCoverError: (url: string) => void;
  onRemove: (item: VideoHistoryItem) => void;
}) {
  return (
    <If
      when={itemOf(props.row)}
      else={<DateHeading label={() => headingOf(props.row)} />}
    >
      {(item) => (
        <VideoCard
          item={item}
          removingKey={props.removingKey}
          transitionClip={props.transitionClip}
          onOpen={props.onOpen}
          failedCovers={props.failedCovers}
          onCoverError={props.onCoverError}
          onRemove={props.onRemove}
        />
      )}
    </If>
  );
}

function VideoCard(props: {
  item: () => VideoHistoryItem;
  removingKey: () => string | null;
  transitionClip?: () => ListRef | null;
  onOpen?: (item: VideoHistoryItem, image?: VideoImage) => void;
  failedCovers: Accessor<ReadonlySet<string>>;
  onCoverError: (url: string) => void;
  onRemove: (item: VideoHistoryItem) => void;
}) {
  const title = () => props.item().title || "未命名视频";
  const subtitle = () => props.item().partTitle || props.item().author || "未知作者";
  const key = () => videoItemKey(props.item());
  const openable = () => props.onOpen !== undefined;
  const removing = () => props.removingKey() === key();
  const busy = () => props.removingKey() !== null;
  const cover = () => {
    const url = props.item().cover;
    return props.failedCovers().has(url) ? "" : url;
  };
  const transition = createVideoSource("history", key, cover, props.transitionClip);
  const hasDuration = () => props.item().duration > 0;
  const progressLabel = () =>
    hasDuration()
      ? `已看到 ${formatDuration(props.item().progress)} / ${formatDuration(props.item().duration)}`
      : `已看到 ${formatDuration(props.item().progress)}`;

  const content = () => (
    <View class="min-w-0 flex-1 flex-row items-center gap-3">
      <Cover
        cover={cover}
        onError={() => props.onCoverError(props.item().cover)}
        fallback="monitor-play"
        site={() => videoSiteId(props.item())}
        transition={transition}
        testID={`video-cover:${key()}`}
        duration={hasDuration() ? () => props.item().duration : undefined}
        progress={hasDuration() ? () => props.item().progress : undefined}
        playIndicator={false}
        siteBadge={false}
      />
      <View class="min-w-0 flex-1 gap-0.5">
        <View class="min-w-0 flex-row items-center gap-1.5">
          <Text class="min-w-0 truncate text-sm font-medium text-foreground">{title()}</Text>
          <If when={props.item().kind === "acfun"}>
            <View class="rounded-sm border border-border px-1.5 py-0.5">
              <Text class="text-xs font-medium text-muted-foreground">AcFun</Text>
            </View>
          </If>
        </View>
        <Text class="truncate text-xs text-muted-foreground">{subtitle()}</Text>
        <View class="mt-2 flex-row flex-wrap items-center gap-x-2 gap-y-1">
          <View class="flex-row items-center gap-1">
            <Icon name="clock-3" size={14} />
            <Text class="text-xs text-muted-foreground">
              {formatRelativeTime(props.item().watchedAt)}
            </Text>
          </View>
          <Text class="text-xs text-muted-foreground">{progressLabel()}</Text>
        </View>
      </View>
    </View>
  );

  return (
    <View class="flex-row items-center gap-1">
      <If
        when={openable()}
        else={
          <View class="min-w-0 flex-1 flex-row items-center rounded-[1.35rem] border border-border bg-card/80 p-3">
            {content()}
          </View>
        }
      >
        <HistoryCardButton
          testID={`open-video:${key()}`}
          accessibilityLabel={`继续观看 ${title()}`}
          onPress={() => props.onOpen?.(props.item(), transition.image())}
        >
          {content()}
        </HistoryCardButton>
      </If>
      <HistoryIconButton
        icon="trash"
        label={`删除 ${title()} 的观看记录`}
        destructive
        busy={removing()}
        disabled={busy()}
        testID={`delete-video:${key()}`}
        onPress={() => props.onRemove(props.item())}
      />
    </View>
  );
}

function DanmakuTimelineRow(props: {
  row: () => TimelineRow<DanmakuSendHistoryItem>;
  prefetch?: LiveRoomPrefetch;
  onOpenRoom?: (siteId: string, roomId: string) => void;
  canOpenRoom?: (siteId: string) => boolean;
}) {
  return (
    <If
      when={itemOf(props.row)}
      else={<DateHeading label={() => headingOf(props.row)} />}
    >
      {(item) => (
        <DanmakuCard
          item={item}
          prefetch={props.prefetch}
          onOpenRoom={props.onOpenRoom}
          canOpenRoom={props.canOpenRoom}
        />
      )}
    </If>
  );
}

function DanmakuCard(props: {
  item: () => DanmakuSendHistoryItem;
  prefetch?: LiveRoomPrefetch;
  onOpenRoom?: (siteId: string, roomId: string) => void;
  canOpenRoom?: (siteId: string) => boolean;
}) {
  const roomLabel = () =>
    props.item().roomTitle.trim() ||
    (props.item().roomId.trim() ? `房间 ${props.item().roomId}` : siteLabel(props.item().siteId));
  const roomId = () => props.item().roomId.trim();
  const roomUserName = () => props.item().roomUserName.trim();
  const openable = () =>
    props.onOpenRoom !== undefined &&
    roomId().length > 0 &&
    props.canOpenRoom?.(props.item().siteId) !== false;
  const prefetchTarget = (): LiveRoomTarget | null =>
    openable()
      ? { siteId: props.item().siteId as LiveRoomTarget["siteId"], roomId: roomId() }
      : null;
  const schedulePrefetch = () => {
    const target = prefetchTarget();
    if (target) props.prefetch?.schedule(target);
  };
  const cancelPrefetch = () => {
    const target = prefetchTarget();
    if (target) props.prefetch?.cancel(target);
  };
  cleanup(cancelPrefetch);

  return (
    <View class="rounded-[1.05rem] border border-border bg-card p-3">
      <View class="flex-row items-center justify-between gap-3">
        <View class="min-w-0 flex-1 flex-row items-center gap-2">
          <View class="size-7 shrink-0 items-center justify-center rounded-lg bg-muted">
            <Icon name="message-square-text" size={16} />
          </View>
          <If
            when={openable()}
            else={
              <View class="min-w-0 flex-row items-center gap-1">
                <Icon name="radio" size={14} />
                <Text class="min-w-0 truncate text-sm font-medium text-foreground">
                  {roomLabel()}
                </Text>
              </View>
            }
          >
            <View
              class="min-w-0 flex-row items-center"
              onMouseEnter={(event) => {
                if (event.pointerType === "mouse") schedulePrefetch();
              }}
              onMouseLeave={cancelPrefetch}
              onFocusIn={schedulePrefetch}
              onFocusOut={cancelPrefetch}
            >
              <HistoryInlineButton
                testID={`open-danmaku-room:${danmakuItemKey(props.item())}`}
                accessibilityLabel={`打开 ${roomLabel()}`}
                onPress={() => props.onOpenRoom?.(props.item().siteId, roomId())}
              >
                <Icon name="radio" size={14} />
                <Text class="min-w-0 truncate text-sm font-medium text-foreground">
                  {roomLabel()}
                </Text>
              </HistoryInlineButton>
            </View>
          </If>
        </View>
        <View class="flex-row items-center gap-1">
          <Icon name="clock-3" size={14} />
          <Text class="text-xs text-muted-foreground">
            {formatRelativeTime(props.item().sentAt)}
          </Text>
        </View>
      </View>

      <Text class="mt-2 text-sm leading-relaxed text-foreground">
        {props.item().content}
      </Text>

      <If when={roomUserName() || roomId()}>
        <View class="mt-2 flex-row flex-wrap items-center gap-x-3 gap-y-1">
          <If when={roomUserName()}>
            <View class="flex-row items-center gap-1">
              <Icon name="user-round" size={14} />
              <Text class="text-xs text-muted-foreground">{roomUserName()}</Text>
            </View>
          </If>
          <If when={roomId()}>
            <View class="flex-row items-center gap-1">
              <Icon name="hash" size={14} />
              <Text class="text-xs text-muted-foreground">{roomId()}</Text>
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}
