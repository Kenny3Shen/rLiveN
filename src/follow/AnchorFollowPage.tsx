import {
  cleanup,
  computed,
  effect,
  linkedSignal,
  resource,
  signal,
  Text,
  untracked,
  View,
  type ListRef,
} from "nsh";
import { Select } from "nsh/base";
import { Menu as DesktopMenu } from "nsh/desktop";
import { Settings } from "rlive-native";
import {
  ALL_FOLLOW_GROUP_ID,
  UNGROUPED_FOLLOW_GROUP_ID,
  sortFollowGroups,
  tagIdsForFollowGroup,
  type FollowGroup,
} from "../features/follow/followGroups";
import type { LiveRoomPrefetch } from "../live/liveRoomPrefetch";
import { isHistoryDatabaseMissingError } from "../live/liveModel";
import { RoomTransition, type RoomImage, type RoomSource } from "../live/roomTransition";
import type { LiveRoomTarget } from "../live/types";
import { anchorRecordingMenu } from "../recording/anchorRecordingMenu";
import type { RecordingController } from "../recording/recordingController";
import { formatFollowLiveDuration } from "../shared/formatFollowLiveDuration";
import { Badge, Button, collectionColumns, CollectionLayout, CollectionOption, collectionScrollbar, EmptyState, Icon, IconButton, RefreshEmpty, RefreshList, Separator } from "../ui";
import { CollectionRevealItem, createCollectionMotion } from "../ui/CollectionMotion";
import { isMobile } from "../shell/device";
import {
  anchorFollowBelongsToGroup,
  anchorFollowDisplayName,
  anchorFollowGroupId,
  anchorFollowKey,
  anchorFollowLiveStatus,
  anchorFollowMatchesStatus,
  anchorFollowPlatformOptions,
  anchorFollowSiteLabel,
  isNativeAnchorSite,
  sortAnchorFollowsByStatus,
  visibleAnchorFollows,
  type AnchorFollowStatusFilter,
} from "./anchorFollowModel";
import { AnchorAvatar } from "./AnchorAvatar";
import { AnchorStatusBadge } from "./AnchorStatusBadge";
import { AnchorActions } from "./AnchorActions";
import { FollowCard, followCardGroupTrigger, followCardHeight, followCardListClass, followCardListContentStyle } from "./FollowCard";
import { FollowSkeleton } from "./FollowSkeleton";
import { FollowGroupManagerDialog } from "./IptvFollowGroupDialog";
import { UnfollowDialog } from "./UnfollowDialog";
import type {
  AnchorFollowApi,
  AnchorFollowItem,
  AnchorFollowPageState,
  AnchorFollowStatusRefresh,
} from "./types";

const EMPTY_FOLLOWS: AnchorFollowItem[] = [];
const EMPTY_GROUPS: FollowGroup[] = [];
const LOAD_FAILURE = "无法读取本机保存的主播关注，请确认 rLive 数据库可用后重试。";
const CHECK_STATUSES_FAILURE =
  "无法完成开播状态检查，请确认网络可用后重试。";
const PREFERENCES_FALLBACK = "平台偏好读取失败，已临时显示全部平台。";
const SELECT_POPUP_CLASS =
  "min-w-40 rounded-(--radius) border border-border bg-popover p-1 shadow-lg";
const SELECT_ITEM_CLASS =
  "rounded-(--radius) px-2.5 py-2 text-sm text-popover-foreground hover:bg-muted focus:bg-muted selected:bg-muted selected:font-medium";
const ALL_PLATFORMS_FILTER = "all";
const STATUS_FILTERS: { value: AnchorFollowStatusFilter; title: string }[] = [
  { value: "all", title: "全部状态" },
  { value: "live", title: "直播中" },
  { value: "offline", title: "未开播" },
];

type LoadStatus = "loading" | "ready" | "error";
type Notice = { kind: "success" | "error"; text: string };

function validScrollTop(offset: number): number {
  return Number.isFinite(offset) ? Math.max(0, offset) : 0;
}

export function AnchorFollowPage(props: {
  api: AnchorFollowApi;
  recording?: RecordingController;
  prefetch?: LiveRoomPrefetch;
  onOpenRoom: (
    target: LiveRoomTarget,
    image?: RoomImage,
    state?: AnchorFollowPageState,
  ) => void;
  initialState?: () => AnchorFollowPageState | null;
  onBrowse?: () => void;
  onOpenHistory?: () => void;
}) {
  const initialState = props.initialState?.() ?? null;
  const transition = RoomTransition();
  const initialScrollTop = initialState
    ? validScrollTop(initialState.scrollTop)
    : undefined;
  const initialStatus = initialState &&
    STATUS_FILTERS.some(({ value }) => value === initialState.status)
    ? initialState.status
    : "all";
  const pendingScrollTop = signal<number | undefined>(initialScrollTop);
  const restoredFilters = initialState
    ? [initialState.platform, initialState.status, initialState.group].join("\u0000")
    : null;
  const items = signal<AnchorFollowItem[] | null>(null);
  const groups = signal<FollowGroup[]>([]);
  const status = signal<LoadStatus>("loading");
  const refreshing = signal(false);
  const checkingStatuses = signal(false);
  const loadError = signal<unknown>(null);
  const needsDatabase = () => isHistoryDatabaseMissingError(loadError());
  const historyLabel = isMobile ? "观看记录" : "历史";
  const notice = signal<Notice | null>(null);
  const writingKey = signal<string | null>(null);
  const platformFilter = signal<string>(initialState?.platform ?? ALL_PLATFORMS_FILTER);
  const statusFilter = signal<AnchorFollowStatusFilter>(initialStatus);
  const filter = signal<string>(initialState?.group ?? ALL_FOLLOW_GROUP_ID);
  const managerOpen = signal(false);
  const unfollowTarget = signal<AnchorFollowItem | null>(null);
  const managerFeedback = signal<Notice | null>(null);
  const disabledSiteIds = resource(async () => await Settings.getDisabledSiteIds());
  const preferencesLoading = computed(
    () =>
      disabledSiteIds() === undefined &&
      (disabledSiteIds.state() === "unresolved" ||
        disabledSiteIds.state() === "pending" ||
        disabledSiteIds.state() === "refreshing"),
  );
  const preferencesReadFailed = computed(
    () => disabledSiteIds.state() === "errored",
  );
  const reveal = createCollectionMotion(collectionColumns, initialState === null);

  let disposed = false;
  let loadedOnce = false;
  let seenRevision: number | undefined;
  let loadSequence = 0;
  let listScrollTop = initialScrollTop ?? 0;
  let listRef: ListRef | null = null;

  function consumePendingScroll(resetOffset: boolean) {
    if (pendingScrollTop() === undefined) return;
    if (resetOffset) listScrollTop = 0;
    pendingScrollTop.set(undefined);
  }

  cleanup(() => {
    disposed = true;
    loadSequence++;
    props.prefetch?.cancel();
  });

  function failureText(error: unknown, fallback = LOAD_FAILURE): string {
    if (error instanceof Error && error.message.trim()) return error.message.trim();
    if (typeof error === "string" && error.trim()) return error.trim();
    return fallback;
  }

  async function load(mode: "refresh" | "local"): Promise<void> {
    if (mode === "local" && checkingStatuses()) return;
    const request = ++loadSequence;
    const isCurrent = () => !disposed && request === loadSequence;
    loadError.set(null);
    if (!loadedOnce) status.set("loading");
    else refreshing.set(true);

    let refreshResult: AnchorFollowStatusRefresh | null = null;
    let refreshError: string | null = null;
    if (mode === "refresh") {
      checkingStatuses.set(true);
      try {
        refreshResult = await props.api.refreshStatuses();
        if (isCurrent()) seenRevision = props.api.statusRevision?.() ?? 0;
      } catch (error) {
        refreshError = failureText(error, CHECK_STATUSES_FAILURE);
      } finally {
        if (isCurrent()) checkingStatuses.set(false);
      }
      if (!isCurrent()) return;
    }

    try {
      const [nextFollows, nextGroups] = await Promise.all([
        props.api.list(),
        props.api.listTags(),
      ]);
      if (!isCurrent()) return;
      loadedOnce = true;
      items.set(nextFollows);
      groups.set(sortFollowGroups(nextGroups));
      status.set("ready");
      if (refreshError) {
        notice.set({ kind: "error", text: `刷新开播状态失败：${refreshError}` });
      } else if (refreshResult && refreshResult.refreshed < refreshResult.attempted) {
        const { attempted, refreshed } = refreshResult;
        notice.set({ kind: "error", text: `${attempted - refreshed} 位主播的开播状态未能确认，请稍后刷新。` });
      }
    } catch (error) {
      if (!isCurrent()) return;
      if (!loadedOnce) {
        loadError.set(error);
        status.set("error");
      } else {
        notice.set({
          kind: "error",
          text: `刷新失败：${failureText(error)}`,
        });
      }
    } finally {
      if (isCurrent()) refreshing.set(false);
    }
  }

  effect(() => {
    const revision = props.api.statusRevision?.() ?? 0;
    if (revision === seenRevision || checkingStatuses() || writingKey() !== null) return;
    seenRevision = revision;
    untracked(() => void load("local"));
  });

  function refresh() {
    if (interactionBlocked() || refreshing()) return;
    notice.set(null);
    if (preferencesReadFailed()) void disabledSiteIds.refetch();
    void load("refresh");
  }

  function retryPreferences() {
    if (preferencesLoading()) return;
    void disabledSiteIds.refetch();
  }

  function resetFilters() {
    platformFilter.set(ALL_PLATFORMS_FILTER);
    statusFilter.set("all");
    filter.set(ALL_FOLLOW_GROUP_ID);
  }

  function open(item: AnchorFollowItem, image?: RoomImage) {
    if (!isNativeAnchorSite(item.siteId) || writingKey() !== null) return;
    props.onOpenRoom(
      { siteId: item.siteId, roomId: item.roomId, summary: { userName: item.userName, userAvatar: item.face } },
      image,
      {
        platform: effectivePlatform(),
        status: statusFilter(),
        group: effectiveFilter(),
        scrollTop: validScrollTop(listScrollTop),
      },
    );
  }

  function requestRemove(item: AnchorFollowItem) {
    if (disposed || interactionBlocked()) return;
    unfollowTarget.set(item);
  }

  const unfollowName = () => {
    const item = unfollowTarget();
    return item ? anchorFollowDisplayName(item) : "";
  };

  async function confirmRemove() {
    const item = unfollowTarget();
    if (!item || disposed || interactionBlocked()) return;
    const key = anchorFollowKey(item);
    const name = anchorFollowDisplayName(item);

    loadSequence++;
    refreshing.set(false);
    writingKey.set(key);
    notice.set(null);
    try {
      await props.api.remove(item.siteId, item.roomId);
      if (disposed) return;
      items.update((current) =>
        current === null
          ? current
          : current.filter((entry) => anchorFollowKey(entry) !== key),
      );
      loadedOnce = true;
      status.set("ready");
      notice.set({ kind: "success", text: `已取消关注 ${name}` });
      void load("local");
    } catch (error) {
      if (!disposed) {
        notice.set({
          kind: "error",
          text: `取消关注失败：${failureText(error)}`,
        });
      }
    } finally {
      if (!disposed) {
        writingKey.set(null);
        unfollowTarget.set(null);
      }
    }
  }

  async function move(item: AnchorFollowItem, groupID: string) {
    if (disposed || interactionBlocked()) return;
    const key = anchorFollowKey(item);
    const current = anchorFollowGroupId(item, groups());
    if (groupID === current) return;
    const targetName =
      groupID === UNGROUPED_FOLLOW_GROUP_ID
        ? "未分组"
        : (groups().find((group) => group.id === groupID)?.name ?? "目标分组");

    loadSequence++;
    refreshing.set(false);
    writingKey.set(`group:${key}`);
    notice.set(null);
    try {
      const tagIds = tagIdsForFollowGroup(groupID);
      await props.api.setTags(item.siteId, item.roomId, tagIds);
      if (disposed) return;
      items.update((currentItems) =>
        currentItems === null
          ? currentItems
          : currentItems.map((entry) =>
              anchorFollowKey(entry) === key ? { ...entry, tagIds } : entry,
            ),
      );
      loadedOnce = true;
      status.set("ready");
      notice.set({ kind: "success", text: `已将 ${anchorFollowDisplayName(item)} 移至${targetName}` });
      void load("local");
    } catch (error) {
      if (!disposed) {
        notice.set({
          kind: "error",
          text: `移动分组失败：${failureText(error)}`,
        });
      }
    } finally {
      if (!disposed) writingKey.set(null);
    }
  }

  function openGroupManager() {
    if (interactionBlocked()) return;
    managerFeedback.set(null);
    managerOpen.set(true);
  }

  async function saveGroup(name: string, id: string | null): Promise<boolean> {
    if (disposed || interactionBlocked()) return false;
    const key = id === null ? "group:create" : `group:rename:${id}`;
    loadSequence++;
    refreshing.set(false);
    writingKey.set(key);
    managerFeedback.set(null);
    try {
      const saved = await props.api.saveTag(name.trim(), id);
      if (disposed) return false;
      groups.update((current) =>
        sortFollowGroups([
          ...current.filter((group) => group.id !== saved.id),
          saved,
        ]),
      );
      managerFeedback.set({
        kind: "success",
        text: id === null ? `已创建分组“${saved.name}”` : `已重命名分组“${saved.name}”`,
      });
      return true;
    } catch (error) {
      if (!disposed) {
        managerFeedback.set({
          kind: "error",
          text: `保存分组失败：${failureText(error)}`,
        });
      }
      return false;
    } finally {
      if (!disposed) writingKey.set(null);
    }
  }

  async function removeGroup(group: FollowGroup): Promise<boolean> {
    if (disposed || interactionBlocked()) return false;
    loadSequence++;
    refreshing.set(false);
    writingKey.set(`group:remove:${group.id}`);
    managerFeedback.set(null);
    try {
      await props.api.removeTag(group.id);
      if (disposed) return false;
      groups.update((current) => current.filter((entry) => entry.id !== group.id));
      items.update((current) =>
        current === null
          ? current
          : current.map((entry) => ({
              ...entry,
              tagIds: entry.tagIds.filter((id) => id !== group.id),
            })),
      );
      if (filter() === group.id) filter.set(ALL_FOLLOW_GROUP_ID);
      managerFeedback.set({
        kind: "success",
        text: `已删除分组“${group.name}”，相关主播仍保持关注`,
      });
      void load("local");
      return true;
    } catch (error) {
      if (!disposed) {
        managerFeedback.set({
          kind: "error",
          text: `删除分组失败：${failureText(error)}`,
        });
      }
      return false;
    } finally {
      if (!disposed) writingKey.set(null);
    }
  }

  const follows = () => items() ?? EMPTY_FOLLOWS;
  const visibleFollows = computed(() =>
    visibleAnchorFollows(follows(), disabledSiteIds()),
  );
  const hasLiveDuration = computed(() =>
    visibleFollows().some(
      (item) =>
        item.liveStatus === true &&
        formatFollowLiveDuration(item.liveStartedAt) !== null,
    ),
  );

  const now = linkedSignal(() => hasLiveDuration() ? Date.now() : 0);
  effect(() => {
    if (!hasLiveDuration()) return;

    let interval: ReturnType<typeof setInterval> | undefined;
    const updateClock = () => now.set(Date.now());
    const untilNextMinute = 60_000 - (Date.now() % 60_000) + 50;
    const timeout = setTimeout(() => {
      updateClock();
      interval = setInterval(updateClock, 60_000);
    }, untilNextMinute);

    return () => {
      clearTimeout(timeout);
      if (interval !== undefined) clearInterval(interval);
    };
  });

  const visibleGroups = () => groups() ?? EMPTY_GROUPS;
  const busy = () => writingKey() !== null;
  const interactionBlocked = () => busy() || checkingStatuses();
  const contentLoading = computed(
    () =>
      status() === "loading" ||
      (status() === "ready" && preferencesLoading()),
  );
  const contentReady = computed(
    () => status() === "ready" && !preferencesLoading(),
  );
  const filterItems = computed(() => [
    { value: ALL_FOLLOW_GROUP_ID, title: "全部关注" },
    ...visibleGroups().map((group) => ({ value: group.id, title: group.name })),
    { value: UNGROUPED_FOLLOW_GROUP_ID, title: "未分组" },
  ]);
  const platformItems = computed(() => [
    { value: ALL_PLATFORMS_FILTER, title: "全部平台" },
    ...anchorFollowPlatformOptions(visibleFollows()),
  ]);
  const effectivePlatform = computed(() => {
    const current = platformFilter();
    return platformItems().some((item) => item.value === current)
      ? current
      : ALL_PLATFORMS_FILTER;
  });
  const platformTitle = computed(
    () =>
      platformItems().find((item) => item.value === effectivePlatform())?.title ??
      "全部平台",
  );
  const statusTitle = computed(
    () =>
      STATUS_FILTERS.find((item) => item.value === statusFilter())?.title ??
      "全部状态",
  );
  const effectiveFilter = computed(() => {
    const current = filter();
    return filterItems().some((item) => item.value === current)
      ? current
      : ALL_FOLLOW_GROUP_ID;
  });
  const matchingFollows = computed(() =>
    visibleFollows().filter(
      (item) =>
        (effectivePlatform() === ALL_PLATFORMS_FILTER ||
          item.siteId === effectivePlatform()) &&
        anchorFollowMatchesStatus(item, statusFilter()),
    ),
  );
  const filteredFollows = computed(() =>
    sortAnchorFollowsByStatus(matchingFollows().filter((item) =>
      anchorFollowBelongsToGroup(item, effectiveFilter(), visibleGroups()),
    )),
  );

  effect(() => {
    const currentFilters = [platformFilter(), statusFilter(), filter()].join("\u0000");
    if (currentFilters === restoredFilters) return;
    consumePendingScroll(true);
  });

  effect(() => {
    if (!contentReady()) return;
    const empty = filteredFollows().length === 0;
    if (empty) {
      listScrollTop = 0;
      consumePendingScroll(false);
    }
  });

  effect(() => {
    filteredFollows();
    untracked(() => props.prefetch?.cancel());
  });

  const hasActiveFilters = computed(
    () =>
      effectivePlatform() !== ALL_PLATFORMS_FILTER ||
      statusFilter() !== "all" ||
      effectiveFilter() !== ALL_FOLLOW_GROUP_ID,
  );
  function countGroups(entries: readonly AnchorFollowItem[]) {
    const counts = new Map<string, number>([[ALL_FOLLOW_GROUP_ID, entries.length]]);
    for (const item of entries) {
      const id = anchorFollowGroupId(item, visibleGroups());
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }
  const allGroupCounts = computed(() => countGroups(follows()));
  const visibleGroupCounts = computed(() => countGroups(matchingFollows()));

  return (
    <View testID="anchor-follow-page" class="relative min-h-0 flex-1 bg-background">
      <CollectionLayout
        sidebarLabel="直播分组"
        filterSummary={isMobile ? [
          effectivePlatform() !== ALL_PLATFORMS_FILTER && platformTitle(),
          statusFilter() !== "all" && statusTitle(),
          effectiveFilter() !== ALL_FOLLOW_GROUP_ID && filterItems().find((entry) => entry.value === effectiveFilter())?.title,
        ].filter(Boolean).join("、") : undefined}
        sidebarTestID="anchor-follow-group-filter"
        sidebar={<>
          <View class="gap-2">
            <Select
              items={platformItems()}
              value={effectivePlatform()}
              onChange={({ value }) => {
                if (value !== null) platformFilter.set(value);
              }}
              accessibilityLabel="按平台筛选主播关注"
              testID="anchor-follow-platform-filter"
              offset={4}
              popupClass={SELECT_POPUP_CLASS}
              backdropClass="bg-background/45"
              itemClass={SELECT_ITEM_CLASS}
              renderItem={(entry) => (
                <View
                  testID={`anchor-follow-platform-filter-option:${entry.value}`}
                >
                  <Text class="text-sm text-popover-foreground">{entry.title}</Text>
                </View>
              )}
              trigger={
                <View class={`w-full flex-row items-center gap-1.5 rounded-[9.6px] border border-input px-2.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring ${isMobile ? "h-12" : "h-7"}`}>
                  <Icon name="list-filter" size={16} tone="foreground" />
                  <Text class="min-w-0 flex-1 truncate text-sm leading-5 text-foreground">{platformTitle()}</Text>
                  <Icon name="chevron-down" size={14} />
                </View>
              }
            />
            <Select
              items={STATUS_FILTERS}
              value={statusFilter()}
              onChange={({ value }) => {
                if (value !== null) {
                  statusFilter.set(value as AnchorFollowStatusFilter);
                }
              }}
              accessibilityLabel="按直播状态筛选主播关注"
              testID="anchor-follow-status-filter"
              offset={4}
              popupClass={SELECT_POPUP_CLASS}
              backdropClass="bg-background/45"
              itemClass={SELECT_ITEM_CLASS}
              renderItem={(entry) => (
                <View
                  testID={`anchor-follow-status-filter-option:${entry.value}`}
                >
                  <Text class="text-sm text-popover-foreground">{entry.title}</Text>
                </View>
              )}
              trigger={
                <View class={`w-full flex-row items-center gap-1.5 rounded-[9.6px] border border-input px-2.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring ${isMobile ? "h-12" : "h-7"}`}>
                  <Icon name="activity" size={16} tone="foreground" />
                  <Text class="min-w-0 flex-1 truncate text-sm leading-5 text-foreground">{statusTitle()}</Text>
                  <Icon name="chevron-down" size={14} />
                </View>
              }
            />
          </View>
          <Separator class="my-1" />
          <View class="mb-1 flex-row items-center justify-between px-2">
            <Text class="text-xs font-medium text-muted-foreground">直播分组</Text>
            <IconButton icon="folder-cog" iconSize={14} label="管理主播关注分组" size="iconXs" disabled={items() === null || interactionBlocked()} testID="anchor-follow-manage-groups" onPress={openGroupManager} />
          </View>
          <Each of={filterItems()} key={(entry) => entry.value}>
            {(entry) => <CollectionOption
              label={entry().title}
              selected={effectiveFilter() === entry().value}
              icon={entry().value === ALL_FOLLOW_GROUP_ID ? "layers-3" : entry().value === UNGROUPED_FOLLOW_GROUP_ID ? "inbox" : "folder-open"}
              count={visibleGroupCounts().get(entry().value) ?? 0}
              testID={`anchor-follow-group-filter-option:${entry().value}`}
              onPress={() => filter.set(entry().value)}
            />}
          </Each>
          <If when={hasActiveFilters()}>
            <Button label="重置筛选" variant="ghost" size={isMobile ? "touch" : "compact"} testID="anchor-follow-filter-reset" onPress={resetFilters} />
          </If>
        </>}
      >
        <If when={notice()}>
          {(current) => (
            <View
              testID="anchor-follow-notice"
              accessibilityLiveRegion="polite"
              class="flex-row items-center gap-2 rounded-(--radius) border border-border bg-card px-3 py-2"
            >
              <Icon
                name="follow"
                size={16}
                tone={current().kind === "error" ? "destructive" : "primary"}
              />
              <Text
                class={
                  current().kind === "error"
                    ? "min-w-0 flex-1 text-sm text-destructive"
                    : "min-w-0 flex-1 text-sm text-muted-foreground"
                }
              >
                {current().text}
              </Text>
            </View>
          )}
        </If>

        <If when={preferencesReadFailed() && status() !== "error"}>
          <View
            testID="anchor-follow-preferences-error"
            role="alert"
            class="flex-row flex-wrap items-center gap-2 rounded-(--radius) border border-border bg-muted/45 px-3 py-2"
          >
            <Icon name="follow" size={16} tone="destructive" />
            <Text class="min-w-0 flex-1 text-sm text-foreground">
              {PREFERENCES_FALLBACK}
            </Text>
            <Button
              label="重试"
              size={isMobile ? "touch" : "sm"}
              accessibilityLabel="重试读取平台偏好"
              testID="anchor-follow-preferences-retry"
              onPress={retryPreferences}
            />
          </View>
        </If>
        <If when={contentLoading()}>
          <FollowSkeleton testID="anchor-follow-loading" label="正在读取主播关注列表" roundAvatar />
        </If>

        <If when={status() === "error"}>
          {() => (
            <RefreshEmpty
              testID="anchor-follow-error-refresh"
              refreshing={refreshing()}
              refreshDisabled={interactionBlocked() || refreshing()}
              onRefresh={refresh}
            >
              <EmptyState
                testID="anchor-follow-error"
                title={needsDatabase() ? "还没有本机数据库" : "关注列表加载失败"}
                description={needsDatabase() ? `在「${historyLabel}」中创建数据库，即可保存关注。` : failureText(loadError())}
                icon="follow"
                action={needsDatabase() && props.onOpenHistory ? (
                  <Button label={`前往${historyLabel}`} variant="primary" size={isMobile ? "touch" : "sm"} testID="anchor-follow-open-history" onPress={props.onOpenHistory} />
                ) : (
                  <Button
                    label="重试"
                    size={isMobile ? "touch" : "sm"}
                    accessibilityLabel="重试读取主播关注列表"
                    testID="anchor-follow-retry"
                    onPress={refresh}
                  />
                )}
              />
            </RefreshEmpty>
          )}
        </If>

        <If when={contentReady() && follows().length === 0}>
          <RefreshEmpty
            testID="anchor-follow-empty-refresh"
            refreshing={refreshing()}
            refreshDisabled={interactionBlocked() || refreshing()}
            onRefresh={refresh}
          >
            <EmptyState
              testID="anchor-follow-empty"
              title="还没有关注任何主播"
              description="打开直播间后即可添加关注。"
              icon="star"
              collection
              action={props.onBrowse ? <Button label="去直播看看" variant={isMobile ? "primary" : "secondary"} size={isMobile ? "touch" : "compact"} onPress={props.onBrowse} /> : undefined}
            />
          </RefreshEmpty>
        </If>

        <If
          when={
            contentReady() &&
            follows().length > 0 &&
            visibleFollows().length === 0
          }
        >
          <RefreshEmpty
            testID="anchor-follow-hidden-empty-refresh"
            refreshing={refreshing()}
            refreshDisabled={interactionBlocked() || refreshing()}
            onRefresh={refresh}
          >
            <EmptyState
              testID="anchor-follow-hidden-empty"
              title="当前没有可显示的主播"
              description="这些关注来自已停用或未知平台，可在设置中启用平台后重新查看。"
              icon="follow"
            />
          </RefreshEmpty>
        </If>

        <If
          when={
            contentReady() &&
            visibleFollows().length > 0 &&
            filteredFollows().length === 0
          }
        >
          <RefreshEmpty
            testID="anchor-follow-filter-empty-refresh"
            refreshing={refreshing()}
            refreshDisabled={interactionBlocked() || refreshing()}
            onRefresh={refresh}
          >
            <EmptyState
              testID="anchor-follow-filter-empty"
              title="当前筛选下还没有主播"
              description="调整平台、直播状态或分组筛选后再试。"
              icon="follow"
              action={
                <Button
                  label="重置筛选"
                  size={isMobile ? "touch" : "sm"}
                  accessibilityLabel="重置主播关注筛选"
                  testID="anchor-follow-filter-empty-reset"
                  onPress={resetFilters}
                />
              }
            />
          </RefreshEmpty>
        </If>

        <If when={contentReady() && filteredFollows().length > 0}>
          <RefreshList
            testID="anchor-follow-list"
            accessibilityLabel="主播关注列表"
            each={filteredFollows()}
            keyExtractor={anchorFollowKey}
            numColumns={collectionColumns()}
            estimatedItemSize={followCardHeight}
            class={followCardListClass}
            ref={(node) => { listRef = node; }}
            contentOffset={
              pendingScrollTop() === undefined ? undefined : { y: pendingScrollTop() }
            }
            contentStyle={followCardListContentStyle}
            scrollbar={collectionScrollbar}
            onScroll={(event) => {
              if (Math.abs(listScrollTop - event.offset.y) > 0.5) transition?.cancelOnScroll();
              listScrollTop = event.offset.y;
              props.prefetch?.cancel();
            }}
            refreshing={refreshing()}
            refreshDisabled={interactionBlocked() || refreshing()}
            onRefresh={refresh}
          >
            {(item, index) => (
              <CollectionRevealItem reveal={reveal} index={index}>
                <AnchorFollowRow
                  recording={props.recording}
                  prefetch={props.prefetch}
                  onRecordingChange={() => void load("local")}
                  item={item}
                  now={now}
                  groups={visibleGroups}
                  busy={busy}
                  checking={checkingStatuses}
                  writingKey={writingKey}
                  transitionClip={() => listRef}
                  onOpen={open}
                  onRemove={requestRemove}
                  onMove={(entry, groupID) => void move(entry, groupID)}
                />
              </CollectionRevealItem>
            )}
          </RefreshList>
        </If>
      </CollectionLayout>

      <If when={managerOpen()}>
        <FollowGroupManagerDialog
          scope="anchor"
          groups={visibleGroups}
          counts={() => allGroupCounts()}
          busy={busy}
          writing={writingKey}
          feedback={managerFeedback}
          onClose={() => managerOpen.set(false)}
          onSave={saveGroup}
          onRemove={removeGroup}
        />
      </If>
      <UnfollowDialog
        open={unfollowTarget() !== null}
        name={unfollowName()}
        kind="anchor"
        busy={writingKey() !== null}
        testID="anchor-follow-remove-dialog"
        onCancel={() => unfollowTarget.set(null)}
        onConfirm={() => void confirmRemove()}
      />
    </View>
  );
}

function AnchorFollowRow(props: {
  item: () => AnchorFollowItem;
  now: () => number;
  recording?: RecordingController;
  prefetch?: LiveRoomPrefetch;
  onRecordingChange: () => void;
  groups: () => readonly FollowGroup[];
  busy: () => boolean;
  checking: () => boolean;
  writingKey: () => string | null;
  transitionClip?: () => ListRef | null;
  onOpen: (item: AnchorFollowItem, image?: RoomImage) => void;
  onRemove: (item: AnchorFollowItem) => void;
  onMove: (item: AnchorFollowItem, groupID: string) => void;
}) {
  const item = () => props.item();
  const key = () => anchorFollowKey(item());
  const itemID = () => `${item().siteId}:${item().roomId}`;
  const supported = () => isNativeAnchorSite(item().siteId);
  const name = () => anchorFollowDisplayName(item());
  const site = () => anchorFollowSiteLabel(item().siteId);
  const removing = () => props.writingKey() === key();
  const liveStatus = () => anchorFollowLiveStatus(item());
  const liveDuration = () =>
    liveStatus() === true
      ? formatFollowLiveDuration(item().liveStartedAt, props.now())
      : null;
  const groupID = () => anchorFollowGroupId(item(), props.groups());
  const ungrouped = () => groupID() === UNGROUPED_FOLLOW_GROUP_ID;
  const groupName = () =>
    ungrouped()
      ? "未分组"
      : (props.groups().find((group) => group.id === groupID())?.name ?? "未分组");
  const groupItems = () => [
    ...props.groups().map((group) => ({ value: group.id, title: group.name })),
    { value: UNGROUPED_FOLLOW_GROUP_ID, title: "未分组" },
  ];
  const openLabel = () =>
    supported()
      ? `进入 ${site()} 直播间 ${name()}`
      : `${site()} 直播间 ${name()} 暂不可进入`;
  const prefetchTarget = (): LiveRoomTarget | null => {
    if (!supported() || liveStatus() !== true) return null;
    const roomId = item().roomId.trim();
    if (!roomId) return null;
    return { siteId: item().siteId as LiveRoomTarget["siteId"], roomId };
  };
  const schedulePrefetch = () => {
    const target = prefetchTarget();
    if (target) props.prefetch?.schedule(target);
  };
  const cancelPrefetch = () => {
    const target = prefetchTarget();
    if (target) props.prefetch?.cancel(target);
  };
  let roomSource: RoomSource | undefined;
  cleanup(cancelPrefetch);

  const card = (
    <View
      class="min-w-0"
      onMouseEnter={(event) => {
        if (event.pointerType === "mouse") schedulePrefetch();
      }}
      onMouseLeave={cancelPrefetch}
      onFocusIn={schedulePrefetch}
      onFocusOut={cancelPrefetch}
    >
      <FollowCard
        kind="anchor"
        itemID={itemID()}
        avatar={
          <AnchorAvatar
            testID={`anchor-follow-avatar:${itemID()}`}
            imageTestID={`anchor-follow-avatar-image:${itemID()}`}
            name={name}
            face={() => item().face ?? ""}
            class="size-10"
            roomTransition={{
              siteId: () => item().siteId,
              roomId: () => item().roomId,
              clip: props.transitionClip,
              onSource: (source) => {
                roomSource = source;
              },
            }}
          />
        }
        name={name()}
        detail={`${site()} ${item().roomId}`}
        live={liveStatus() === true}
        openDisabled={!supported() || props.busy()}
        openLabel={openLabel()}
        openHint={isMobile ? "长按打开关注操作" : supported() ? undefined : "该平台尚未迁移到原生直播，仍可取消关注"}
        removeDisabled={props.busy() || props.checking()}
        removeLabel={`取消关注 ${name()}`}
        removing={removing()}
        onOpen={() => props.onOpen(item(), roomSource?.image())}
        onRemove={() => props.onRemove(item())}
        onContextMenu={isMobile ? undefined : (event) => {
          cancelPrefetch();
          const menu = anchorRecordingMenu(props.recording, item(), props.busy(), props.onRecordingChange);
          if (menu.length) void DesktopMenu.popup(menu, event.pagePosition).catch(() => undefined);
        }}
      >
        <AnchorStatusBadge
          testID={`anchor-follow-live-status:${itemID()}`}
          status={liveStatus()}
        />
        <If when={liveDuration() !== null}>
          <View
            testID={`anchor-follow-live-duration:${itemID()}`}
            class="pointer-events-none h-5 shrink-0 flex-row items-center justify-center gap-1 overflow-hidden rounded-full border border-border px-2"
          >
            <Icon name="clock-3" size={12} tone="foreground" />
            <Text class="truncate text-xs font-medium text-foreground">开播 {liveDuration()}</Text>
          </View>
        </If>
        <Select
          items={groupItems()}
          value={groupID()}
          disabled={props.busy() || props.checking()}
          onChange={({ value }) => {
            if (value !== null) props.onMove(item(), value);
          }}
          accessibilityLabel={`移动 ${name()} 到分组`}
          testID={`anchor-follow-group-select:${itemID()}`}
          offset={4}
          popupClass={SELECT_POPUP_CLASS}
          backdropClass="bg-background/45"
          itemClass={SELECT_ITEM_CLASS}
          renderItem={(entry) => (
            <View testID={`anchor-follow-group-move-option:${itemID()}:${entry.value}`}>
              <Text class="text-sm text-popover-foreground">{entry.title}</Text>
            </View>
          )}
          trigger={
            <View class={`h-6 min-w-0 max-w-32 shrink flex-row items-center gap-1 px-1 ${followCardGroupTrigger}`}>
              <Text
                testID={`anchor-follow-group-badge:${itemID()}`}
                class="min-w-0 shrink truncate text-xs font-medium text-muted-foreground"
              >
                {groupName()}
              </Text>
              <Icon name="chevron-down" size={14} />
            </View>
          }
        />
        <If when={!supported()}><Badge label="暂不能进房" tone="muted" class="pointer-events-none shrink-0" pill /></If>
        <If when={props.recording && item().autoRecord}><Badge label="自动录制" tone="outline" class="pointer-events-none shrink-0" pill /></If>
      </FollowCard>
    </View>
  );
  if (!isMobile) return card;
  return (
    <AnchorActions
      trigger={card}
      recording={() => anchorRecordingMenu(props.recording, item(), props.busy(), props.onRecordingChange)}
      groups={props.groups}
      groupID={groupID}
      busy={() => props.busy() || props.checking()}
      onOpen={cancelPrefetch}
      onMove={(next) => props.onMove(item(), next)}
      onRemove={() => props.onRemove(item())}
    />
  );
}
