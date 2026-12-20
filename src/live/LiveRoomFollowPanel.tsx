import {
  cleanup,
  computed,
  effect,
  Image,
  linkedSignal,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import type { ContextMenuEvent } from "nsh";
import { AlertDialog } from "nsh/base";
import { Menu as DesktopMenu, type MenuItem as DesktopMenuItem } from "nsh/desktop";
import {
  sortFollowGroups,
  tagIdsForFollowGroup,
  UNGROUPED_FOLLOW_GROUP_ID,
  type FollowGroup,
} from "../features/follow/followGroups";
import { formatFollowLiveDuration } from "../shared/formatFollowLiveDuration";
import { SITE_LABELS } from "../shared/siteId";
import { AnchorAvatar } from "../follow/AnchorAvatar";
import { AnchorActions } from "../follow/AnchorActions";
import { isMobile } from "../shell/device";
import { anchorRecordingMenu } from "../recording/anchorRecordingMenu";
import type { RecordingController } from "../recording/recordingController";
import {
  anchorFollowDisplayName,
  anchorFollowGroupId,
  anchorFollowKey,
  anchorFollowLiveStatus,
  anchorFollowShortStatusLabel,
  isNativeAnchorSite,
  sortAnchorFollowsByStatus,
  visibleAnchorFollows,
} from "../follow/anchorFollowModel";
import type { AnchorFollowApi, AnchorFollowItem } from "../follow/types";
import { Button, EmptyState, Icon, RefreshEmpty, RefreshList } from "../ui";
import { iconToneColor } from "../ui/tokens";
import banIcon from "../ui/icons/ban.svg";
import folderOpenIcon from "../ui/icons/folder-open.svg";
import followIcon from "../ui/icons/follow.svg";
import listFilterIcon from "../ui/icons/list-filter.svg";
import { targetKey } from "./liveModel";
import type { LiveRoomPrefetch } from "./liveRoomPrefetch";
import type { LiveRoomTarget } from "./types";

const EMPTY_FOLLOWS: AnchorFollowItem[] = [];
const LOAD_FAILURE = "无法读取本机保存的主播关注，请确认 rLive 数据库可用后重试。";
const CHECK_STATUSES_FAILURE = "无法完成开播状态检查，请确认网络可用后重试。";

type Notice = { text: string; failed: boolean };

function failureText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

/**
 * 直播间右栏的紧凑关注列表。
 *
 * `revision` 在本房关注增删成功后变化，用于重新读取；面板内取消关注成功后会
 * 调用 `onFollowChange`，让父级同步关注按钮并自行递增 revision。
 */
export function LiveRoomFollowPanel(props: {
  api: AnchorFollowApi;
  recording?: RecordingController;
  target: () => LiveRoomTarget;
  disabledSiteIds: () => readonly string[];
  revision: () => number;
  onOpen: (target: LiveRoomTarget) => void;
  prefetch?: LiveRoomPrefetch;
  onFollowChange?: () => void;
  onStatusCheckResult?: (feedback: { kind: "success" | "info" | "error"; text: string; icon?: "clipboard-check" | "check" }) => void;
  onBrowse?: () => void;
}) {
  const items = signal<AnchorFollowItem[] | null>(null);
  const groups = signal<FollowGroup[]>([]);
  const loadError = signal<string | null>(null);
  const notice = signal<Notice | null>(null);
  const refreshing = signal(false);
  const checking = signal(false);
  const writingKey = signal<string | null>(null);

  let disposed = false;
  let loadSequence = 0;
  let seenRevision: number | null = null;
  let seenStatusRevision: number | undefined;
  let seenTargetKey: string | null = null;

  cleanup(() => {
    disposed = true;
    loadSequence++;
    props.prefetch?.cancel();
  });

  function warmRoom(target: LiveRoomTarget) {
    if (!disposed && writingKey() === null) props.prefetch?.schedule(target);
  }

  function cancelWarmTarget(target?: LiveRoomTarget) {
    props.prefetch?.cancel(target);
  }

  async function load(mode: "initial" | "refresh"): Promise<boolean> {
    const request = ++loadSequence;
    seenStatusRevision = props.api.statusRevision?.() ?? 0;
    loadError.set(null);
    refreshing.set(true);
    if (mode === "initial") items.set(null);

    try {
      const [nextItems, nextGroups] = await Promise.all([
        props.api.list(),
        props.api.listTags(),
      ]);
      if (disposed || request !== loadSequence) return false;
      items.set(nextItems);
      groups.set(sortFollowGroups(nextGroups));
      return true;
    } catch (error) {
      if (disposed || request !== loadSequence) return false;
      if (items() === null) {
        loadError.set(failureText(error, LOAD_FAILURE));
      } else {
        notice.set({
          text: `刷新关注列表失败：${failureText(error, "请稍后重试。")}`,
          failed: true,
        });
      }
      return false;
    } finally {
      if (!disposed && request === loadSequence) refreshing.set(false);
    }
  }

  async function checkStatuses() {
    if (disposed || refreshing() || checking() || writingKey() !== null) return;
    checking.set(true);
    notice.set(null);
    try {
      const { attempted, refreshed } = await props.api.refreshStatuses();
      if (disposed) return;
      const reloaded = await load("refresh");
      if (disposed || !reloaded) return;

      if (attempted === 0) {
        props.onStatusCheckResult?.({
          kind: "info",
          text: "没有可检查的主播，请先关注主播并启用其所在平台。",
        });
      } else if (refreshed === attempted) {
        props.onStatusCheckResult?.({
          kind: "success",
          icon: "check",
          text: `已检查 ${refreshed} 位主播的开播状态`,
        });
      } else if (refreshed === 0) {
        props.onStatusCheckResult?.({
          kind: "error",
          text: `未能确认 ${attempted} 位主播的开播状态，已保留原有状态`,
        });
      } else {
        props.onStatusCheckResult?.({
          kind: "error",
          text: `已检查 ${refreshed} / ${attempted} 位主播，其余未确认，已保留原有状态`,
        });
      }
    } catch (error) {
      if (!disposed) {
        props.onStatusCheckResult?.({
          kind: "error",
          text: `检查开播失败：${failureText(error, CHECK_STATUSES_FAILURE)}`,
        });
      }
    } finally {
      if (!disposed) checking.set(false);
    }
  }

  async function remove(item: AnchorFollowItem) {
    if (disposed || writingKey() !== null) return;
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
      notice.set({ text: `已取消关注 ${name}`, failed: false });
      props.onFollowChange?.();
    } catch (error) {
      if (!disposed) {
        notice.set({
          text: `取消关注失败：${failureText(error, "请稍后重试。")}`,
          failed: true,
        });
      }
    } finally {
      if (!disposed) writingKey.set(null);
    }
  }

  async function confirmRemove(item: AnchorFollowItem) {
    if (disposed || writingKey() !== null) return;
    try {
      const { action } = await AlertDialog.show({
        title: "取消关注",
        description: `确定不再关注 ${anchorFollowDisplayName(item)} 吗？取消后将不再显示在关注列表中。`,
        actions: [
          { id: "cancel", label: "取消", role: "cancel" },
          { id: "remove", label: "取消关注", role: "destructive" },
        ],
      });
      if (!disposed && action === "remove") await remove(item);
    } catch (error) {
      if (!disposed) {
        notice.set({
          text: `取消关注失败：${failureText(error, "请稍后重试。")}`,
          failed: true,
        });
      }
    }
  }

  async function move(item: AnchorFollowItem, groupID: string) {
    if (disposed || writingKey() !== null) return;
    if (anchorFollowGroupId(item, groups()) === groupID) return;

    const key = anchorFollowKey(item);
    const tagIds = tagIdsForFollowGroup(groupID);
    const targetName =
      groupID === UNGROUPED_FOLLOW_GROUP_ID
        ? "未分组"
        : (groups().find((group) => group.id === groupID)?.name ?? "目标分组");

    loadSequence++;
    refreshing.set(false);
    writingKey.set(key);
    notice.set(null);
    try {
      await props.api.setTags(item.siteId, item.roomId, tagIds);
      if (disposed) return;
      items.update((current) =>
        current === null
          ? current
          : current.map((entry) =>
              anchorFollowKey(entry) === key ? { ...entry, tagIds } : entry,
            ),
      );
      notice.set({
        text: `已将 ${anchorFollowDisplayName(item)} 移至${targetName}`,
        failed: false,
      });
    } catch (error) {
      if (!disposed) {
        notice.set({
          text: `移动分组失败：${failureText(error, "请稍后重试。")}`,
          failed: true,
        });
      }
    } finally {
      if (!disposed) writingKey.set(null);
    }
  }

  function open(item: AnchorFollowItem) {
    const siteId = item.siteId;
    if (disposed || writingKey() !== null || !isNativeAnchorSite(siteId)) return;
    const current = props.target();
    if (current.siteId === siteId && current.roomId === item.roomId) return;
    props.onOpen({ siteId, roomId: item.roomId });
  }

  effect(() => {
    const revision = props.revision();
    const key = targetKey(props.target());
    const statusRevision = props.api.statusRevision?.() ?? 0;
    if (revision === seenRevision && key === seenTargetKey) {
      if (statusRevision === seenStatusRevision || checking() || writingKey() !== null) return;
    }
    const initial = seenRevision === null && seenTargetKey === null;
    seenRevision = revision;
    seenTargetKey = key;
    untracked(() => void load(initial ? "initial" : "refresh"));
  });

  const follows = () => items() ?? EMPTY_FOLLOWS;
  const visibleFollows = computed(() =>
    sortAnchorFollowsByStatus(
      visibleAnchorFollows(follows(), props.disabledSiteIds()),
    ),
  );
  const currentKey = computed(() => targetKey(props.target()));
  const busy = () => writingKey() !== null;
  const loading = () => items() === null && loadError() === null;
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

  return (
    <View
      testID="live-room-follow-panel"
      accessibilityLabel="关注"
      class="relative min-h-0 flex-1 flex-col"
    >
      <If when={notice()}>
        {(current) => (
          <View
            testID="live-room-follow-notice"
            accessibilityLiveRegion="polite"
            role={current().failed ? "alert" : undefined}
            class="mx-2 mt-2 rounded-lg border border-border bg-card px-2.5 py-1.5"
          >
            <Text
              class={
                current().failed
                  ? "text-xs text-destructive"
                  : "text-xs text-muted-foreground"
              }
            >
              {current().text}
            </Text>
          </View>
        )}
      </If>

      <If when={loading()}>
        <View
          testID="live-room-follow-loading"
          class="flex-1 items-center justify-center px-5 py-6"
        >
          <Text class="text-sm text-muted-foreground">正在读取关注列表</Text>
        </View>
      </If>

      <If when={loadError() !== null}>
        {() => (
          <RefreshEmpty
            testID="live-room-follow-error-refresh"
            refreshing={refreshing() || checking()}
            refreshDisabled={refreshing() || checking() || busy()}
            onRefresh={() => void checkStatuses()}
          >
            <View class="min-h-0 flex-1 flex-col p-2">
              <EmptyState
                testID="live-room-follow-error"
                title="关注列表加载失败"
                description={loadError() ?? LOAD_FAILURE}
                icon="follow"
                action={
                  <Button
                    label="重试"
                    size="sm"
                    accessibilityLabel="重试读取主播关注列表"
                    testID="live-room-follow-retry"
                    onPress={() => void load("initial")}
                  />
                }
              />
            </View>
          </RefreshEmpty>
        )}
      </If>

      <If when={!loading() && loadError() === null && follows().length === 0}>
        <RefreshEmpty
          testID="live-room-follow-empty-refresh"
          refreshing={refreshing() || checking()}
          refreshDisabled={refreshing() || checking() || busy()}
          onRefresh={() => void checkStatuses()}
        >
          <View class="min-h-0 flex-1 flex-col p-2">
            <FollowEmpty
              testID="live-room-follow-empty"
              title="还没有关注主播"
              description="在直播间点击“关注”后会显示在这里。"
              onBrowse={props.onBrowse}
            />
          </View>
        </RefreshEmpty>
      </If>

      <If
        when={
          !loading() &&
          loadError() === null &&
          follows().length > 0 &&
          visibleFollows().length === 0
        }
      >
        <RefreshEmpty
          testID="live-room-follow-hidden-empty-refresh"
          refreshing={refreshing() || checking()}
          refreshDisabled={refreshing() || checking() || busy()}
          onRefresh={() => void checkStatuses()}
        >
          <View class="min-h-0 flex-1 flex-col p-2">
            <FollowEmpty
              testID="live-room-follow-hidden-empty"
              title="当前没有可显示的主播"
              description="这些关注来自已停用平台，可在设置中启用后重新查看。"
            />
          </View>
        </RefreshEmpty>
      </If>

      <If when={visibleFollows().length > 0}>
        <RefreshList
          testID="live-room-follow-list"
          accessibilityLabel="关注直播间"
          each={visibleFollows()}
          keyExtractor={anchorFollowKey}
          estimatedItemSize={56}
          class="min-h-0 flex-1"
          contentClass="gap-1 p-2"
          onScroll={() => props.prefetch?.cancel()}
          refreshing={refreshing() || checking()}
          refreshDisabled={refreshing() || checking() || busy()}
          onRefresh={() => void checkStatuses()}
        >
          {(item) => (
            <LiveRoomFollowRow
              recording={props.recording}
              onRecordingChange={() => void load("refresh")}
              item={item}
              groups={groups}
              currentKey={currentKey}
              now={now}
              busy={busy}
              onOpen={open}
              onWarmRoom={warmRoom}
              onCancelWarmRoom={cancelWarmTarget}
              onRemove={(entry) => void confirmRemove(entry)}
              onMove={(entry, groupID) => void move(entry, groupID)}
            />
          )}
        </RefreshList>
      </If>
    </View>
  );
}

function FollowEmpty(props: {
  testID?: string;
  title: string;
  description: string;
  onBrowse?: () => void;
}) {
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.title}
      class="flex-1 items-center justify-center gap-4 px-5 py-6"
    >
      <Image
        src={followIcon}
        accessible={false}
        accessibilityElementsHidden
        style={{
          width: 32,
          height: 32,
          flexShrink: 0,
          objectFit: "contain",
          tintColor: iconToneColor("muted"),
        }}
      />
      <View class="items-center gap-2">
        <Text class="text-sm font-medium leading-5 text-foreground">
          {props.title}
        </Text>
        <Text class="max-w-[283px] text-center text-sm leading-[22.75px] text-muted-foreground">
          {props.description}
        </Text>
      </View>
      <If when={props.onBrowse !== undefined}>
        <Button
          variant="ghost"
          size="compact"
          class="gap-1 rounded-[9.6px] border border-border bg-transparent pl-1.5 pr-2.5"
          accessibilityLabel="去直播看看"
          testID="live-room-follow-browse"
          onPress={() => props.onBrowse?.()}
        >
          <Icon name="radio" size={16} tone="muted" />
          <Text class="text-[12.8px] font-medium leading-[18.2857px] text-foreground">
            去直播看看
          </Text>
        </Button>
      </If>
    </View>
  );
}

function LiveRoomFollowRow(props: {
  item: () => AnchorFollowItem;
  recording?: RecordingController;
  onRecordingChange: () => void;
  groups: () => readonly FollowGroup[];
  currentKey: () => string;
  now: () => number;
  busy: () => boolean;
  onOpen: (item: AnchorFollowItem) => void;
  onWarmRoom?: (target: LiveRoomTarget) => void;
  onCancelWarmRoom?: (target: LiveRoomTarget) => void;
  onRemove: (item: AnchorFollowItem) => void;
  onMove: (item: AnchorFollowItem, groupID: string) => void;
}) {
  const item = () => props.item();
  const name = () => anchorFollowDisplayName(item());
  const site = () => SITE_LABELS[item().siteId] ?? item().siteId;
  const supported = () => isNativeAnchorSite(item().siteId);
  const current = () => props.currentKey() === anchorFollowKey(item());
  const liveStatus = () => anchorFollowLiveStatus(item());
  const liveDuration = () =>
    liveStatus() === true
      ? formatFollowLiveDuration(item().liveStartedAt, props.now())
      : null;

  function startWarmup() {
    const { siteId, roomId } = item();
    if (isNativeAnchorSite(siteId) && liveStatus() === true && !current()) {
      props.onWarmRoom?.({ siteId, roomId });
    }
  }

  function cancelWarmup() {
    const { siteId, roomId } = item();
    if (isNativeAnchorSite(siteId)) props.onCancelWarmRoom?.({ siteId, roomId });
  }

  function showMenu(event: ContextMenuEvent) {
    cancelWarmup();
    const currentGroupID = anchorFollowGroupId(item(), props.groups());
    const busy = props.busy();
    const groupItems: DesktopMenuItem[] = props.groups().map((group) => ({
      label: group.name,
      icon: folderOpenIcon,
      checked: currentGroupID === group.id,
      disabled: busy || currentGroupID === group.id,
      onSelect: () => props.onMove(item(), group.id),
    }));
    groupItems.push({
      label: "未分组",
      icon: listFilterIcon,
      checked: currentGroupID === UNGROUPED_FOLLOW_GROUP_ID,
      disabled: busy || currentGroupID === UNGROUPED_FOLLOW_GROUP_ID,
      onSelect: () => props.onMove(item(), UNGROUPED_FOLLOW_GROUP_ID),
    });

    const recording = anchorRecordingMenu(props.recording, item(), busy, props.onRecordingChange);
    const menuItems: DesktopMenuItem[] = [
      ...recording,
      ...(recording.length ? [{ type: "separator" as const }] : []),
      { label: "移至分组", icon: folderOpenIcon, submenu: groupItems },
      { type: "separator" },
      {
        label: "取消关注",
        icon: banIcon,
        destructive: true,
        disabled: busy,
        onSelect: () => props.onRemove(item()),
      },
    ];
    void DesktopMenu.popup(menuItems, event.pagePosition).catch(() => undefined);
  }

  const openLabel = () =>
    supported()
      ? `进入 ${site()} 直播间 ${name()}`
      : `${site()} 直播间 ${name()} 暂不可进入`;

  const row = (
    <View
      testID={`live-room-follow-open:${item().siteId}:${item().roomId}`}
      role="button"
      focusable
      accessibilityLabel={openLabel()}
      accessibilityHint={
        isMobile ? "长按可移动分组或取消关注" : supported()
          ? "右键可移动分组或取消关注"
          : "该平台尚未迁移到原生直播，仍可右键取消关注或移动分组"
      }
      accessibilityState={{
        disabled: props.busy(),
        current: current() ? "page" : undefined,
      }}
      onPress={() => props.onOpen(item())}
      onMouseEnter={startWarmup}
      onMouseLeave={cancelWarmup}
      onFocus={startWarmup}
      onBlur={cancelWarmup}
      onContextMenu={isMobile ? undefined : showMenu}
      class={`flex-row items-center gap-2 rounded-lg border px-2 py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        current()
          ? "border-primary/25 bg-primary/15 shadow-sm shadow-primary/10"
          : "border-transparent hover:bg-muted/70 active:bg-muted"
      }`}
    >
      <AnchorAvatar
        testID={`live-room-follow-avatar:${item().siteId}:${item().roomId}`}
        name={() => name()}
        face={() => item().face ?? ""}
        class="size-8"
      />

      <View class="min-w-0 flex-1 gap-0.5">
        <View class="min-w-0 flex-row items-center gap-1.5">
          <Text
            class={
              current()
                ? "min-w-0 truncate text-sm font-medium text-primary"
                : "min-w-0 truncate text-sm font-medium text-foreground"
            }
          >
            {name()}
          </Text>
          <If when={liveStatus() === true}>
            <Icon name="radio" size={16} tone="primary" />
          </If>
        </View>
        <View class="min-w-0 flex-row items-center gap-1">
          <Text class="shrink-0 text-xs font-medium text-muted-foreground">{site()}</Text>
          <If when={liveDuration() !== null}>
            <Icon name="clock-3" size={16} tone="muted" />
            <Text class="min-w-0 truncate text-[12px] font-medium leading-4 text-muted-foreground">
              {liveDuration()}
            </Text>
          </If>
          <If when={!supported()}>
            <Text class="min-w-0 truncate text-xs font-medium text-muted-foreground">
              暂不能进房
            </Text>
          </If>
        </View>
      </View>

      <FollowStatusBadge
        testID={`live-room-follow-status:${item().siteId}:${item().roomId}`}
        status={liveStatus()}
      />
    </View>
  );
  if (!isMobile) return row;
  return (
    <AnchorActions
      trigger={row}
      recording={() => anchorRecordingMenu(props.recording, item(), props.busy(), props.onRecordingChange)}
      groups={props.groups}
      groupID={() => anchorFollowGroupId(item(), props.groups())}
      busy={props.busy}
      onOpen={cancelWarmup}
      onMove={(groupID) => props.onMove(item(), groupID)}
      onRemove={() => props.onRemove(item())}
    />
  );
}

function FollowStatusBadge(props: { status: boolean | null; testID?: string }) {
  const surface = () =>
    props.status === true
      ? "border-transparent bg-primary"
      : props.status === false
        ? "border-transparent bg-secondary"
        : "border-border";
  const text = () =>
    props.status === true
      ? "text-primary-foreground"
      : props.status === false
        ? "text-secondary-foreground"
        : "text-foreground";

  return (
    <View
      testID={props.testID}
      class={`h-5 shrink-0 items-center justify-center rounded-full border px-2 ${surface()}`}
    >
      <Text class={`text-xs font-medium ${text()}`}>
        {anchorFollowShortStatusLabel(props.status)}
      </Text>
    </View>
  );
}
