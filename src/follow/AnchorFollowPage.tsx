import {
  cleanup,
  computed,
  effect,
  List,
  resource,
  signal,
  Text,
  untracked,
  View,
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
import type { LiveRoomTarget } from "../live/types";
import { anchorRecordingMenu } from "../recording/anchorRecordingMenu";
import type { RecordingController } from "../recording/recordingController";
import { Badge, Button, EmptyState, Icon } from "../ui";
import {
  anchorDisplayName,
  anchorFollowBelongsToGroup,
  anchorFollowDisplayName,
  anchorFollowGroupId,
  anchorFollowKey,
  anchorFollowLiveStatus,
  anchorFollowMatchesStatus,
  anchorFollowPlatformOptions,
  anchorFollowSiteLabel,
  anchorFollowStatusLabel,
  isNativeAnchorSite,
  visibleAnchorFollows,
  type AnchorFollowStatusFilter,
} from "./anchorFollowModel";
import { AnchorAvatar } from "./AnchorAvatar";
import { FollowGroupManagerDialog } from "./IptvFollowGroupDialog";
import type { AnchorFollowApi, AnchorFollowItem } from "./types";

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
  { value: "live", title: "上次记录：在播" },
  { value: "offline", title: "上次记录：未在播" },
  { value: "unknown", title: "上次记录：未知" },
];

type LoadStatus = "loading" | "ready" | "error";
type Notice = { kind: "success" | "error"; text: string };

export function AnchorFollowPage(props: {
  api: AnchorFollowApi;
  recording?: RecordingController;
  onOpenRoom: (target: LiveRoomTarget) => void;
}) {
  const items = signal<AnchorFollowItem[] | null>(null);
  const groups = signal<FollowGroup[]>([]);
  const status = signal<LoadStatus>("loading");
  const refreshing = signal(false);
  const checkingStatuses = signal(false);
  const loadError = signal<string | null>(null);
  const notice = signal<Notice | null>(null);
  const writingKey = signal<string | null>(null);
  const platformFilter = signal<string>(ALL_PLATFORMS_FILTER);
  const statusFilter = signal<AnchorFollowStatusFilter>("all");
  const filter = signal<string>(ALL_FOLLOW_GROUP_ID);
  const managerOpen = signal(false);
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

  let disposed = false;
  let loadedOnce = false;
  let seenRevision: number | undefined;
  let loadSequence = 0;

  cleanup(() => {
    disposed = true;
    loadSequence++;
  });

  function failureText(error: unknown, fallback = LOAD_FAILURE): string {
    if (error instanceof Error && error.message.trim()) return error.message.trim();
    if (typeof error === "string" && error.trim()) return error.trim();
    return fallback;
  }

  async function load(
    mode: "initial" | "refresh",
    refreshFailureLabel = "刷新失败",
  ): Promise<boolean> {
    const request = ++loadSequence;
    loadError.set(null);
    if (mode === "initial" || !loadedOnce) status.set("loading");
    else refreshing.set(true);

    try {
      const [nextFollows, nextGroups] = await Promise.all([
        props.api.list(),
        props.api.listTags(),
      ]);
      if (disposed || request !== loadSequence) return false;
      loadedOnce = true;
      items.set(nextFollows);
      groups.set(sortFollowGroups(nextGroups));
      status.set("ready");
      return true;
    } catch (error) {
      if (disposed || request !== loadSequence) return false;
      const message = failureText(error);
      if (!loadedOnce) {
        status.set("error");
        loadError.set(message);
      } else {
        notice.set({
          kind: "error",
          text: `${refreshFailureLabel}：${message}`,
        });
      }
      return false;
    } finally {
      if (!disposed && request === loadSequence) refreshing.set(false);
    }
  }

  effect(() => {
    const revision = props.api.statusRevision?.() ?? 0;
    if (revision === seenRevision) return;
    const mode = seenRevision === undefined ? "initial" : "refresh";
    seenRevision = revision;
    untracked(() => void load(mode));
  });

  function refresh() {
    if (interactionBlocked() || refreshing()) return;
    notice.set(null);
    if (preferencesReadFailed()) void disabledSiteIds.refetch();
    void load("refresh");
  }

  async function checkStatuses() {
    if (disposed || !canCheckStatuses()) return;
    notice.set(null);
    checkingStatuses.set(true);
    try {
      const { attempted, refreshed } = await props.api.refreshStatuses();
      if (disposed) return;
      const reloaded = await load(
        "refresh",
        "开播状态检查完成，但重新读取关注列表失败",
      );
      if (disposed || !reloaded) return;

      if (attempted === 0) {
        notice.set({
          kind: "success",
          text: "没有可检查的主播，请先关注主播并启用其所在平台。",
        });
      } else if (refreshed === attempted) {
        notice.set({
          kind: "success",
          text: `已检查 ${refreshed} 位主播的开播状态`,
        });
      } else if (refreshed === 0) {
        notice.set({
          kind: "error",
          text: `未能确认 ${attempted} 位主播的开播状态，已保留原有状态`,
        });
      } else {
        notice.set({
          kind: "error",
          text: `已检查 ${refreshed} / ${attempted} 位主播，其余未确认，已保留原有状态`,
        });
      }
    } catch (error) {
      if (!disposed) {
        notice.set({
          kind: "error",
          text: `检查开播失败：${failureText(error, CHECK_STATUSES_FAILURE)}`,
        });
      }
    } finally {
      if (!disposed) checkingStatuses.set(false);
    }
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

  function open(item: AnchorFollowItem) {
    if (!isNativeAnchorSite(item.siteId) || writingKey() !== null) return;
    props.onOpenRoom({ siteId: item.siteId, roomId: item.roomId });
  }

  async function remove(item: AnchorFollowItem) {
    if (disposed || interactionBlocked()) return;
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
      void load("refresh");
    } catch (error) {
      if (!disposed) {
        notice.set({
          kind: "error",
          text: `取消关注失败：${failureText(error)}`,
        });
      }
    } finally {
      if (!disposed) writingKey.set(null);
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
      void load("refresh");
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
      void load("refresh");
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
  const canCheckStatuses = () =>
    contentReady() && !interactionBlocked() && !refreshing() && !managerOpen();
  const filterItems = computed(() => [
    { value: ALL_FOLLOW_GROUP_ID, title: "全部分组" },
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
  const filterTitle = computed(
    () => filterItems().find((item) => item.value === effectiveFilter())?.title ?? "全部分组",
  );
  const filteredFollows = computed(() =>
    visibleFollows().filter(
      (item) =>
        (effectivePlatform() === ALL_PLATFORMS_FILTER ||
          item.siteId === effectivePlatform()) &&
        anchorFollowMatchesStatus(item, statusFilter()) &&
        anchorFollowBelongsToGroup(item, effectiveFilter(), visibleGroups()),
    ),
  );
  const hasActiveFilters = computed(
    () =>
      effectivePlatform() !== ALL_PLATFORMS_FILTER ||
      statusFilter() !== "all" ||
      effectiveFilter() !== ALL_FOLLOW_GROUP_ID,
  );
  const allGroupCounts = computed(() => {
    const counts = new Map<string, number>([[ALL_FOLLOW_GROUP_ID, follows().length]]);
    for (const group of visibleGroups()) counts.set(group.id, 0);
    counts.set(UNGROUPED_FOLLOW_GROUP_ID, 0);
    for (const item of follows()) {
      const id = anchorFollowGroupId(item, visibleGroups());
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  });

  return (
    <View testID="anchor-follow-page" class="min-h-0 flex-1 bg-background">
      <View class="mx-auto w-full max-w-6xl flex-col gap-3 px-5 pb-3 pt-4">
        <View class="flex-row items-start justify-between gap-4">
          <View class="min-w-0 flex-1 flex-row items-baseline gap-2">
            <Text
              role="header"
              accessibilityLevel={1}
              class="text-xl font-semibold text-foreground"
            >
              主播关注
            </Text>
            <If when={contentReady()}>
              <Text class="text-sm text-muted-foreground">共 {visibleFollows().length} 位主播</Text>
            </If>
          </View>
          <View class="flex-row items-center gap-2">
            <Button
              label="管理分组"
              size="sm"
              disabled={items() === null || interactionBlocked()}
              accessibilityLabel="管理主播关注分组"
              testID="anchor-follow-manage-groups"
              onPress={openGroupManager}
            />
            <Button
              label="检查开播"
              size="sm"
              loading={checkingStatuses()}
              disabled={!canCheckStatuses()}
              accessibilityLabel="联网检查全部启用平台主播的开播状态"
              testID="anchor-follow-refresh-statuses"
              onPress={() => void checkStatuses()}
            />
            <Button
              label="刷新"
              size="sm"
              loading={refreshing()}
              disabled={interactionBlocked()}
              accessibilityLabel="刷新主播关注列表"
              testID="anchor-follow-reload"
              onPress={refresh}
            />
          </View>
        </View>

        <View class="flex-col gap-1">
          <View class="flex-row flex-wrap items-center gap-2">
            <Text class="text-sm text-muted-foreground">筛选</Text>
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
                <View class="h-8 w-36 flex-row items-center rounded-(--radius) border border-border bg-background px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring">
                  <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                    {platformTitle()}
                  </Text>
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
              accessibilityLabel="按上次记录状态筛选主播关注"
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
                <View class="h-8 w-44 flex-row items-center rounded-(--radius) border border-border bg-background px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring">
                  <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                    {statusTitle()}
                  </Text>
                </View>
              }
            />
            <Select
              items={filterItems()}
              value={effectiveFilter()}
              onChange={({ value }) => {
                if (value !== null) filter.set(value);
              }}
              accessibilityLabel="按分组筛选主播关注"
              testID="anchor-follow-group-filter"
              offset={4}
              popupClass={SELECT_POPUP_CLASS}
              backdropClass="bg-background/45"
              itemClass={SELECT_ITEM_CLASS}
              renderItem={(entry) => (
                <View testID={`anchor-follow-group-filter-option:${entry.value}`}>
                  <Text class="text-sm text-popover-foreground">{entry.title}</Text>
                </View>
              )}
              trigger={
                <View class="h-8 w-48 flex-row items-center rounded-(--radius) border border-border bg-background px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring">
                  <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                    {filterTitle()}
                  </Text>
                </View>
              }
            />
            <Text class="text-sm text-muted-foreground">
              显示 {filteredFollows().length} / {visibleFollows().length} 位主播
            </Text>
            <If when={hasActiveFilters()}>
              <Button
                label="重置筛选"
                size="sm"
                accessibilityLabel="重置主播关注筛选"
                testID="anchor-follow-filter-reset"
                onPress={resetFilters}
              />
            </If>
          </View>
          <Text class="text-sm text-muted-foreground">
            状态来自上次检查或共享记录；检查开播会联网确认全部启用平台的主播，不受筛选影响。
          </Text>
        </View>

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
              size="sm"
              accessibilityLabel="重试读取平台偏好"
              testID="anchor-follow-preferences-retry"
              onPress={retryPreferences}
            />
          </View>
        </If>
      </View>

      <View class="mx-auto min-h-0 w-full max-w-6xl flex-1 px-5 pb-5">
        <If when={contentLoading()}>
          <View
            testID="anchor-follow-loading"
            accessibilityLabel="正在读取主播关注列表"
            class="items-center justify-center p-8"
          >
            <Text class="text-sm text-muted-foreground">正在读取主播关注列表</Text>
          </View>
        </If>

        <If when={status() === "error"}>
          {() => (
            <EmptyState
              testID="anchor-follow-error"
              title="关注列表加载失败"
              description={loadError() ?? LOAD_FAILURE}
              icon="follow"
              action={
                <Button
                  label="重试"
                  size="sm"
                  accessibilityLabel="重试读取主播关注列表"
                  testID="anchor-follow-retry"
                  onPress={refresh}
                />
              }
            />
          )}
        </If>

        <If when={contentReady() && follows().length === 0}>
          <EmptyState
            testID="anchor-follow-empty"
            title="还没有关注主播"
            description="在旧版或原生直播间关注主播后，会汇总到这里。"
            icon="follow"
          />
        </If>

        <If
          when={
            contentReady() &&
            follows().length > 0 &&
            visibleFollows().length === 0
          }
        >
          <EmptyState
            testID="anchor-follow-hidden-empty"
            title="当前没有可显示的主播"
            description="这些关注来自已停用或未知平台，可在设置中启用平台后重新查看。"
            icon="follow"
          />
        </If>

        <If
          when={
            contentReady() &&
            visibleFollows().length > 0 &&
            filteredFollows().length === 0
          }
        >
          <EmptyState
            testID="anchor-follow-filter-empty"
            title="当前筛选下还没有主播"
            description="调整平台、上次记录状态或分组筛选后再试。"
            icon="follow"
            action={
              <Button
                label="重置筛选"
                size="sm"
                accessibilityLabel="重置主播关注筛选"
                testID="anchor-follow-filter-empty-reset"
                onPress={resetFilters}
              />
            }
          />
        </If>

        <If when={contentReady() && filteredFollows().length > 0}>
          <List
            testID="anchor-follow-list"
            accessibilityLabel="主播关注列表"
            each={filteredFollows()}
            keyExtractor={anchorFollowKey}
            estimatedItemSize={96}
            class="min-h-0 flex-1"
            contentClass="gap-2 pb-4"
          >
            {(item) => (
              <AnchorFollowRow
                recording={props.recording}
                onRecordingChange={refresh}
                item={item}
                groups={visibleGroups}
                busy={busy}
                checking={checkingStatuses}
                writingKey={writingKey}
                onOpen={open}
                onRemove={(entry) => void remove(entry)}
                onMove={(entry, groupID) => void move(entry, groupID)}
              />
            )}
          </List>
        </If>
      </View>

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
    </View>
  );
}

function AnchorFollowRow(props: {
  item: () => AnchorFollowItem;
  recording?: RecordingController;
  onRecordingChange: () => void;
  groups: () => readonly FollowGroup[];
  busy: () => boolean;
  checking: () => boolean;
  writingKey: () => string | null;
  onOpen: (item: AnchorFollowItem) => void;
  onRemove: (item: AnchorFollowItem) => void;
  onMove: (item: AnchorFollowItem, groupID: string) => void;
}) {
  const item = () => props.item();
  const key = () => anchorFollowKey(item());
  const supported = () => isNativeAnchorSite(item().siteId);
  const name = () => anchorFollowDisplayName(item());
  const site = () => anchorFollowSiteLabel(item().siteId);
  const removing = () => props.writingKey() === key();
  const liveStatus = () => anchorFollowLiveStatus(item());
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

  return (
    <View class="flex-row items-stretch gap-2">
      <Button
        variant="ghost"
        disabled={!supported() || props.busy()}
        accessibilityLabel={openLabel()}
        accessibilityHint={
          supported() ? undefined : "该平台尚未迁移到原生直播，仍可取消关注"
        }
        testID={`anchor-follow-open:${item().siteId}:${item().roomId}`}
        class="min-w-0 flex-1 justify-start gap-2.5 rounded-(--radius) border border-border bg-card px-3 py-2.5 hover:bg-muted/40 active:bg-muted/70"
        onPress={() => props.onOpen(item())}
        onContextMenu={(event) => {
          const menu = anchorRecordingMenu(props.recording, item(), props.busy(), props.onRecordingChange);
          if (menu.length) void DesktopMenu.popup(menu, event.pagePosition).catch(() => undefined);
        }}
      >
        <AnchorAvatar
          testID={`anchor-follow-avatar:${item().siteId}:${item().roomId}`}
          imageTestID={`anchor-follow-avatar-image:${item().siteId}:${item().roomId}`}
          name={() => name()}
          face={() => item().face ?? ""}
          class="size-10"
        />

        <View class="min-w-0 flex-1 gap-0.5">
          <Text class="min-w-0 truncate text-sm font-medium text-foreground">
            {name()}
          </Text>
          <View class="flex-row flex-wrap items-center gap-2">
            <Badge label={site()} tone="default" />
            <Text class="text-sm text-muted-foreground">房间 {item().roomId}</Text>
            <Badge
              testID={`anchor-follow-live-status:${item().siteId}:${item().roomId}`}
              label={anchorFollowStatusLabel(liveStatus())}
              tone={liveStatus() === true ? "primary" : "muted"}
            />
            <If when={!supported()}>
              <Badge label="暂不能进房" tone="muted" />
            </If>
            <If when={props.recording && item().autoRecord}>
              <Badge label="自动录制已开启" tone="muted" />
            </If>
          </View>
          <Badge
            testID={`anchor-follow-group-badge:${item().siteId}:${item().roomId}`}
            label={groupName()}
            tone={ungrouped() ? "muted" : "primary"}
          />
        </View>
      </Button>

      <View class="w-32 shrink-0 flex-col gap-1.5 self-center">
        <Select
          items={groupItems()}
          value={groupID()}
          disabled={props.busy() || props.checking()}
          onChange={({ value }) => {
            if (value !== null) props.onMove(item(), value);
          }}
          accessibilityLabel={`移动 ${name()} 到分组`}
          testID={`anchor-follow-group-select:${item().siteId}:${item().roomId}`}
          offset={4}
          popupClass={SELECT_POPUP_CLASS}
          backdropClass="bg-background/45"
          itemClass={SELECT_ITEM_CLASS}
          renderItem={(entry) => (
            <View
              testID={`anchor-follow-group-move-option:${item().siteId}:${item().roomId}:${entry.value}`}
            >
              <Text class="text-sm text-popover-foreground">{entry.title}</Text>
            </View>
          )}
          trigger={
            <View class="h-8 w-full flex-row items-center gap-1 rounded-(--radius) border border-border bg-background px-2 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring">
              <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                {groupName()}
              </Text>
              <Text class="text-sm text-muted-foreground">▾</Text>
            </View>
          }
        />
        <Button
          label="取消关注"
          variant="danger"
          size="sm"
          loading={removing()}
          disabled={(props.busy() || props.checking()) && !removing()}
          accessibilityLabel={`取消关注 ${anchorDisplayName(item().userName, item().roomId)}`}
          testID={`anchor-follow-remove:${item().siteId}:${item().roomId}`}
          onPress={() => props.onRemove(item())}
        />
      </View>
    </View>
  );
}
