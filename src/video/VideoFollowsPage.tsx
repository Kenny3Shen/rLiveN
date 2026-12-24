import {
  cleanup,
  computed,
  reduceMotion,
  resource,
  Scroll,
  signal,
  Text,
  View,
} from "nsh";
import { AlertDialog, Dialog, Input, Select } from "nsh/base";
import { AnchorAvatar } from "../follow/AnchorAvatar";
import {
  followCardFooter,
  followCardFrame,
  followCardGroupTrigger,
  followCardHeader,
  followCardHeight,
  followCardListClass,
  followCardListContentStyle,
} from "../follow/FollowCard";
import { FollowSkeleton } from "../follow/FollowSkeleton";
import {
  IptvFollowFeedback,
  type IptvFollowFeedbackState,
} from "../follow/IptvFollowFeedback";
import {
  Badge,
  Button,
  collectionColumns,
  CollectionLayout,
  CollectionOption,
  collectionScrollbar,
  EmptyState,
  Icon,
  IconButton,
  RefreshEmpty,
  RefreshList,
  Separator,
} from "../ui";
import { CollectionRevealItem, createCollectionMotion } from "../ui/CollectionMotion";
import { colorMotion, spinMotion } from "../ui/motion";
import { isMobile } from "../shell/device";
import {
  VIDEO_FOLLOW_UNGROUPED_ID,
  VIDEO_FOLLOW_UNGROUPED_NAME,
  videoFollowBelongsToGroup,
  videoFollowGroupId,
  videoFollowGroupName,
  videoFollowGroups,
  videoFollowIdentity,
  videoLibrary,
  type VideoFollowGroupItem,
  type VideoFollowItem,
  type VideoFollowLibraryApi,
  type VideoFollowSnapshot,
} from "./videoLibrary";

const EMPTY_FOLLOWS: VideoFollowItem[] = [];
const EMPTY_GROUPS: VideoFollowGroupItem[] = [];
const CARD_RADIUS = "rounded-[16.8px]";
const GROUP_NAME_MAX = 32;
const LOAD_FAILURE =
  "无法读取本机保存的视频关注，请确认 rLive 数据库可用后重试。";
const SELECT_POPUP_CLASS =
  "min-w-48 rounded-(--radius) border border-border bg-popover p-1 shadow-lg";
const SELECT_ITEM_CLASS =
  "rounded-md px-2.5 py-2 text-sm text-popover-foreground hover:bg-muted focus:bg-muted selected:bg-muted selected:font-medium";

export type VideoFollowsPageProps = {
  onOpenAuthor: (mid: string, name: string) => void;
  onBrowseVideos: () => void;
  /** 测试或宿主注入用；默认使用 `rlive-native` 的 `VideoLibrary`。 */
  api?: VideoFollowLibraryApi;
  initialState?: string | null;
  onGroupChange?: (groupId: string | null) => void;
};

type Notice = IptvFollowFeedbackState;

function failureText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

export function VideoFollowsPage(props: VideoFollowsPageProps) {
  const api = () => props.api ?? videoLibrary;
  const loaded = resource(async () => await api().load());
  const selectedGroup = signal<string | null>(props.initialState ?? null);
  const writing = signal<string | null>(null);
  const feedback = signal<Notice | null>(null);
  const managerOpen = signal(false);
  const managerFeedback = signal<Notice | null>(null);
  const reveal = createCollectionMotion(collectionColumns);

  let disposed = false;
  cleanup(() => {
    disposed = true;
  });

  const follows = computed(() => loaded()?.follows ?? EMPTY_FOLLOWS);
  const groups = computed(() => loaded()?.groups ?? EMPTY_GROUPS);
  const groupRows = computed(() => videoFollowGroups(follows(), groups()));
  const groupCounts = computed(
    () => new Map(groupRows().map((group) => [group.id, group.count])),
  );
  const loading = computed(
    () => loaded() === undefined && loaded.loading(),
  );
  const loadError = computed(() =>
    loaded.state() === "errored" ? loaded.error() : null,
  );
  const effectiveGroup = computed(() => {
    const current = selectedGroup();
    if (current === null) return null;
    if (current === VIDEO_FOLLOW_UNGROUPED_ID) return current;
    return groups().some((group) => group.id === current) ? current : null;
  });
  const filteredFollows = computed(() =>
    follows().filter((follow) =>
      videoFollowBelongsToGroup(follow, effectiveGroup(), groups()),
    ),
  );

  const busy = () => writing() !== null;
  const interactionBlocked = () => busy() || managerOpen();

  function updateSnapshot(next: Partial<VideoFollowSnapshot>) {
    const current = loaded();
    if (!current) return;
    loaded.mutate({
      follows: next.follows ?? current.follows,
      groups: next.groups ?? current.groups,
    });
  }

  function refresh() {
    if (interactionBlocked() || loaded.loading()) return;
    feedback.set(null);
    loaded.refetch();
  }

  function selectGroup(groupId: string | null) {
    if (effectiveGroup() === groupId) return;
    feedback.set(null);
    selectedGroup.set(groupId);
    props.onGroupChange?.(groupId);
  }

  async function moveFollow(
    follow: VideoFollowItem,
    groupId: string | null,
  ) {
    if (disposed || interactionBlocked()) return;
    const currentGroupId = videoFollowGroupId(follow, groups());
    const currentResolved =
      currentGroupId === VIDEO_FOLLOW_UNGROUPED_ID ? null : currentGroupId;
    if (currentResolved === groupId) return;

    const targetName =
      groupId === null
        ? VIDEO_FOLLOW_UNGROUPED_NAME
        : (groups().find((group) => group.id === groupId)?.name ??
          "目标分组");
    const key = `move:${follow.mid}`;
    writing.set(key);
    feedback.set(null);
    try {
      await api().setGroup(follow.mid, groupId);
      if (disposed) return;
      updateSnapshot({
        follows: follows().map((item) =>
          item.mid === follow.mid ? { ...item, groupId } : item,
        ),
      });
      feedback.set({
        kind: "success",
        text: `已将 ${follow.name} 移至${targetName}`,
      });
      loaded.refetch();
    } catch (error) {
      if (!disposed) {
        feedback.set({
          kind: "error",
          text: `移动分组失败：${failureText(error, "请稍后重试。")}`,
        });
      }
    } finally {
      if (!disposed) writing.set(null);
    }
  }

  async function removeFollow(follow: VideoFollowItem) {
    if (disposed || interactionBlocked()) return;
    const key = `remove:${follow.mid}`;
    writing.set(key);
    feedback.set(null);
    try {
      await api().remove(follow.mid);
      if (disposed) return;
      updateSnapshot({
        follows: follows().filter((item) => item.mid !== follow.mid),
      });
      feedback.set({
        kind: "success",
        text: `已取消关注 ${follow.name || "该 UP 主"}`,
      });
      loaded.refetch();
    } catch (error) {
      if (!disposed) {
        feedback.set({
          kind: "error",
          text: `取消关注失败：${failureText(error, "请稍后重试。")}`,
        });
      }
    } finally {
      if (!disposed) writing.set(null);
    }
  }

  async function requestRemove(follow: VideoFollowItem) {
    if (disposed || interactionBlocked()) return;
    try {
      const { action } = await AlertDialog.show({
        title: "取消关注 UP 主",
        description: `确定不再关注 ${follow.name || "该 UP 主"} 吗？取消后将不再显示在视频关注列表中。`,
        actions: [
          { id: "cancel", label: "取消", role: "cancel" },
          { id: "remove", label: "取消关注", role: "destructive" },
        ],
      });
      if (!disposed && action === "remove") await removeFollow(follow);
    } catch (error) {
      if (!disposed) {
        feedback.set({
          kind: "error",
          text: `取消关注失败：${failureText(error, "请稍后重试。")}`,
        });
      }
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
    writing.set(key);
    managerFeedback.set(null);
    try {
      const saved = await api().saveGroup(name.trim(), id);
      if (disposed) return false;
      updateSnapshot({
        groups: [...groups().filter((group) => group.id !== saved.id), saved].sort(
          (left, right) =>
            left.name.localeCompare(right.name, "zh-CN", { numeric: true }),
        ),
      });
      managerFeedback.set({
        kind: "success",
        text:
          id === null
            ? `已创建分组“${saved.name}”`
            : `已重命名分组“${saved.name}”`,
      });
      loaded.refetch();
      return true;
    } catch (error) {
      if (!disposed) {
        managerFeedback.set({
          kind: "error",
          text: `保存分组失败：${failureText(error, "请检查名称是否重复。")}`,
        });
      }
      return false;
    } finally {
      if (!disposed) writing.set(null);
    }
  }

  async function removeGroup(group: VideoFollowGroupItem): Promise<boolean> {
    if (disposed || interactionBlocked()) return false;
    writing.set(`group:remove:${group.id}`);
    managerFeedback.set(null);
    try {
      await api().removeGroup(group.id);
      if (disposed) return false;
      updateSnapshot({
        groups: groups().filter((item) => item.id !== group.id),
        follows: follows().map((follow) =>
          follow.groupId === group.id ? { ...follow, groupId: null } : follow,
        ),
      });
      if (effectiveGroup() === group.id) {
        selectedGroup.set(null);
        props.onGroupChange?.(null);
      }
      managerFeedback.set({
        kind: "success",
        text: `已删除分组“${group.name}”，其中的 UP 主已移至未分组`,
      });
      loaded.refetch();
      return true;
    } catch (error) {
      if (!disposed) {
        managerFeedback.set({
          kind: "error",
          text: `删除分组失败：${failureText(error, "请稍后重试。")}`,
        });
      }
      return false;
    } finally {
      if (!disposed) writing.set(null);
    }
  }

  return (
    <View
      testID="video-follows-page"
      class="relative min-h-0 flex-1 bg-background"
    >
      <CollectionLayout
        sidebarLabel="视频关注分组"
        filterSummary={isMobile ? groupRows().find((group) => group.id === effectiveGroup())?.name : undefined}
        sidebarTestID="video-follow-group-filter"
        sidebar={
          <>
            <View class="mb-1 flex-row items-center justify-between px-2">
              <Text class="text-xs font-medium text-muted-foreground">
                视频关注分组
              </Text>
              <IconButton
                icon="folder-cog"
                iconSize={14}
                label="管理视频关注分组"
                size="iconXs"
                disabled={loaded() === undefined || interactionBlocked()}
                testID="video-follow-manage-groups"
                onPress={openGroupManager}
              />
            </View>
            <CollectionOption
              label="全部 UP 主"
              selected={effectiveGroup() === null}
              icon="layers-3"
              count={follows().length}
              testID="video-follow-group-all"
              onPress={() => selectGroup(null)}
            />
            <Each of={groupRows()} key={(group) => group.id}>
              {(group) => (
                <CollectionOption
                  label={group().name}
                  selected={effectiveGroup() === group().id}
                  icon={
                    group().id === VIDEO_FOLLOW_UNGROUPED_ID
                      ? "inbox"
                      : "folder-open"
                  }
                  count={group().count}
                  testID={`video-follow-group:${group().id}`}
                  onPress={() => selectGroup(group().id)}
                />
              )}
            </Each>
          </>
        }
      >
        <If when={feedback()}>
          {(notice) => (
            <IptvFollowFeedback
              kind={notice().kind}
              text={notice().text}
              testID="video-follow-feedback"
            />
          )}
        </If>

        <If when={loaded() !== undefined && loadError() !== null}>
          <View
            testID="video-follow-load-warning"
            class="flex-row items-center gap-2 rounded-(--radius) border border-border bg-card px-3 py-2"
          >
            <Icon name="follow" size={16} tone="muted" />
            <Text
              accessibilityLiveRegion="polite"
              class="min-w-0 flex-1 text-sm text-muted-foreground"
            >
              视频关注刷新失败，仍在显示上次读取的列表。
            </Text>
            <Button
              label="重试"
              variant="ghost"
              size="sm"
              disabled={busy()}
              accessibilityLabel="重试刷新视频关注列表"
              testID="video-follow-load-retry"
              onPress={refresh}
            />
          </View>
        </If>

        <If when={loading()}>
          <FollowSkeleton
            testID="video-follow-loading"
            label="正在读取视频关注列表"
            roundAvatar
          />
        </If>

        <If when={loaded() === undefined && loadError() !== null}>
          <RefreshEmpty
            testID="video-follow-error-refresh"
            refreshing={loaded.loading()}
            refreshDisabled={interactionBlocked() || loaded.loading()}
            onRefresh={refresh}
          >
            <EmptyState
              testID="video-follow-error"
              title="视频关注加载失败"
              description={failureText(loadError(), LOAD_FAILURE)}
              icon="follow"
              action={
                <Button
                  label="重试"
                  size="sm"
                  accessibilityLabel="重试读取视频关注列表"
                  testID="video-follow-retry"
                  onPress={refresh}
                />
              }
            />
          </RefreshEmpty>
        </If>

        <If when={loaded() !== undefined && follows().length === 0}>
          <RefreshEmpty
            testID="video-follow-empty-refresh"
            refreshing={loaded.loading()}
            refreshDisabled={interactionBlocked() || loaded.loading()}
            onRefresh={refresh}
          >
            <EmptyState
              testID="video-follow-empty"
              title="还没有关注 UP 主"
              description="在视频播放页关注 UP 主后，会显示在这里。"
              icon="follow"
              collection
              action={
                <Button
                  label="浏览视频"
                  size="compact"
                  accessibilityLabel="浏览视频并关注 UP 主"
                  testID="video-follow-empty-browse"
                  onPress={props.onBrowseVideos}
                />
              }
            />
          </RefreshEmpty>
        </If>

        <If
          when={
            loaded() !== undefined &&
            follows().length > 0 &&
            filteredFollows().length === 0
          }
        >
          <RefreshEmpty
            testID="video-follow-filter-empty-refresh"
            refreshing={loaded.loading()}
            refreshDisabled={interactionBlocked() || loaded.loading()}
            onRefresh={refresh}
          >
            <EmptyState
              testID="video-follow-filter-empty"
              title="当前分组没有 UP 主"
              description="从其他分组或全部 UP 主中调整归属。"
              icon="inbox"
              collection
              action={
                <Button
                  label="查看全部 UP 主"
                  size="compact"
                  accessibilityLabel="查看全部视频关注 UP 主"
                  testID="video-follow-filter-empty-all"
                  onPress={() => selectGroup(null)}
                />
              }
            />
          </RefreshEmpty>
        </If>

        <If when={filteredFollows().length > 0}>
          <RefreshList
            testID="video-follow-list"
            accessibilityLabel="视频关注 UP 主列表"
            each={filteredFollows()}
            keyExtractor={videoFollowIdentity}
            numColumns={collectionColumns()}
            estimatedItemSize={followCardHeight}
            class={followCardListClass}
            contentStyle={followCardListContentStyle}
            scrollbar={collectionScrollbar}
            refreshing={loaded.loading()}
            refreshDisabled={interactionBlocked() || loaded.loading()}
            onRefresh={refresh}
          >
            {(follow, index) => (
              <CollectionRevealItem reveal={reveal} index={index}>
                <VideoFollowCard
                  follow={follow}
                  groups={groups}
                  blocked={interactionBlocked}
                  writing={writing}
                  onOpen={(item) =>
                    props.onOpenAuthor(item.mid, item.name)
                  }
                  onMove={(item, groupId) => void moveFollow(item, groupId)}
                  onRemove={(item) => void requestRemove(item)}
                />
              </CollectionRevealItem>
            )}
          </RefreshList>
        </If>
      </CollectionLayout>

      <If when={managerOpen()}>
        <VideoFollowGroupManagerDialog
          groups={groups}
          counts={groupCounts}
          busy={interactionBlocked}
          writing={writing}
          feedback={managerFeedback}
          onClose={() => {
            if (!busy()) managerOpen.set(false);
          }}
          onSave={saveGroup}
          onRemove={removeGroup}
        />
      </If>
    </View>
  );
}

function VideoFollowCard(props: {
  follow: () => VideoFollowItem;
  groups: () => readonly VideoFollowGroupItem[];
  blocked: () => boolean;
  writing: () => string | null;
  onOpen: (follow: VideoFollowItem) => void;
  onMove: (follow: VideoFollowItem, groupId: string | null) => void;
  onRemove: (follow: VideoFollowItem) => void;
}) {
  const follow = () => props.follow();
  const identity = () => follow().mid;
  const name = () => follow().name.trim() || "未知 UP 主";
  const groupId = () => videoFollowGroupId(follow(), props.groups());
  const groupName = () => videoFollowGroupName(follow(), props.groups());
  const moving = () => props.writing() === `move:${identity()}`;
  const removing = () => props.writing() === `remove:${identity()}`;
  const moveItems = () => [
    ...props.groups().map((group) => ({
      value: group.id,
      title: group.name,
    })),
    {
      value: VIDEO_FOLLOW_UNGROUPED_ID,
      title: VIDEO_FOLLOW_UNGROUPED_NAME,
    },
  ];

  return (
    <View
      testID={`video-follow-card:${identity()}`}
      class={`${followCardFrame} ${colorMotion} hover:bg-card-elevated hover:ring-foreground/20`}
      style={{ height: followCardHeight }}
    >
      <Button
        variant="card"
        class={`absolute inset-0 ${CARD_RADIUS} p-0`}
        disabled={props.blocked()}
        accessibilityLabel={`查看 ${name()} 的投稿视频`}
        accessibilityHint="可通过下方分组选择移动 UP 主"
        testID={`video-follow-open:${identity()}`}
        onPress={() => props.onOpen(follow())}
      />

      <View class={followCardHeader} style={{ pointerEvents: "box-none" }}>
        <View
          class={`pointer-events-none h-10 min-w-0 flex-1 flex-row items-center gap-2.5 ${
            props.blocked() ? "opacity-40" : ""
          }`}
        >
          <AnchorAvatar
            face={() => follow().face}
            name={name}
            class="size-10"
            testID={`video-follow-avatar:${identity()}`}
          />
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="truncate text-sm font-medium leading-snug text-card-foreground">
              {name()}
            </Text>
            <Text class="truncate text-xs font-normal leading-4 text-muted-foreground">
              Bilibili（UID {identity()}）
            </Text>
          </View>
        </View>
        <IconButton
          icon={removing() ? "loader-circle" : "trash"}
          size="iconXs"
          class="group/follow-remove size-7 self-center rounded-[9.6px] hover:bg-destructive/10 active:bg-destructive/10"
          iconClass={
            removing()
              ? spinMotion
              : props.blocked()
                ? undefined
                : "group-hover/follow-remove:tint-destructive"
          }
          disabled={props.blocked()}
          label={`取消关注 ${name()}`}
          testID={`video-follow-remove:${identity()}`}
          onPress={() => props.onRemove(follow())}
        />
      </View>

      <View class={followCardFooter} style={{ pointerEvents: "box-none" }}>
        <Badge label="UP 主" tone="primary" pill />
        <Select
          items={moveItems()}
          value={groupId()}
          onChange={({ value }) => {
            if (!value || value === groupId()) return;
            props.onMove(
              follow(),
              value === VIDEO_FOLLOW_UNGROUPED_ID ? null : value,
            );
          }}
          disabled={props.blocked()}
          accessibilityLabel={`移动 ${name()} 到分组`}
          testID={`video-follow-move:${identity()}`}
          offset={4}
          popupClass={SELECT_POPUP_CLASS}
          backdropClass="bg-background/45"
          itemClass={SELECT_ITEM_CLASS}
          trigger={
            <View
              class={`h-6 min-w-0 max-w-32 shrink flex-row items-center gap-1 px-1 ${followCardGroupTrigger}`}
            >
              <Text class="min-w-0 shrink truncate text-xs font-medium text-muted-foreground">
                {moving() ? "正在移动" : groupName()}
              </Text>
              <Icon name="chevron-down" size={14} />
            </View>
          }
        />
      </View>
    </View>
  );
}

function VideoFollowGroupManagerDialog(props: {
  groups: () => readonly VideoFollowGroupItem[];
  counts: () => ReadonlyMap<string, number>;
  busy: () => boolean;
  writing: () => string | null;
  feedback: () => Notice | null;
  onClose: () => void;
  onSave: (name: string, id: string | null) => Promise<boolean>;
  onRemove: (group: VideoFollowGroupItem) => Promise<boolean>;
}) {
  const name = signal("");
  const nameError = signal("");
  const editing = signal<VideoFollowGroupItem | null>(null);
  const pendingDelete = signal<VideoFollowGroupItem | null>(null);

  let disposed = false;
  cleanup(() => {
    disposed = true;
  });

  function startRename(group: VideoFollowGroupItem) {
    if (props.busy()) return;
    editing.set(group);
    name.set(group.name);
    nameError.set("");
    pendingDelete.set(null);
  }

  function cancelEdit() {
    if (props.busy()) return;
    editing.set(null);
    name.set("");
    nameError.set("");
  }

  async function saveName() {
    if (props.busy()) return;
    const value = name().trim();
    if (value.length === 0) {
      nameError.set("请输入分组名称。");
      return;
    }

    nameError.set("");
    const current = editing();
    const saved = await props.onSave(value, current?.id ?? null);
    if (!saved || disposed) return;
    editing.set(null);
    name.set("");
  }

  function requestDelete(group: VideoFollowGroupItem) {
    if (props.busy()) return;
    cancelEdit();
    pendingDelete.set(group);
  }

  async function confirmDelete(group: VideoFollowGroupItem) {
    if (props.busy()) return;
    const removed = await props.onRemove(group);
    if (!removed || disposed) return;
    pendingDelete.set(null);
  }

  return (
    <Dialog
      testID="video-follow-group-dialog"
      accessibilityLabel="管理视频关注分组"
      accessibilityDescription="创建、重命名或删除视频关注分组；删除分组后 UP 主仍会保留在未分组。"
      animation={reduceMotion() ? "none" : "fade"}
      backdropClass="bg-background/65"
      class="w-128 max-w-full rounded-xl border border-border bg-popover p-5 shadow-lg"
      closeOnBackdropPress={!props.busy()}
      closeOnEscape={!props.busy()}
      onOpenChange={({ open }) => {
        if (!open && !props.busy()) props.onClose();
      }}
    >
      <View class="gap-4">
        <View class="gap-1">
          <Text
            role="header"
            accessibilityLevel={1}
            class="text-lg font-semibold text-foreground"
          >
            管理视频关注分组
          </Text>
          <Text class="text-sm text-muted-foreground">
            分组只用于整理视频关注，不会改变关注状态。
          </Text>
        </View>

        <View class="gap-2 rounded-(--radius) border border-border bg-background/50 p-3">
          <Text class="text-sm font-medium text-foreground">
            {editing() === null
              ? "新建分组"
              : `重命名“${editing()?.name}”`}
          </Text>
          <View class="flex-row items-center gap-2">
            <Input
              testID="video-follow-group-name-input"
              value={name()}
              onChange={({ value }) => {
                name.set(value);
                nameError.set("");
              }}
              onSubmit={() => void saveName()}
              placeholder="分组名称"
              accessibilityLabel="视频关注分组名称"
              maxLength={GROUP_NAME_MAX}
              readonly={props.busy()}
              autoCorrect={false}
              class="h-9 min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            />
            <Button
              label={editing() === null ? "创建" : "保存名称"}
              variant="primary"
              size="sm"
              loading={
                props.busy() &&
                props.writing() ===
                  (editing() === null
                    ? "group:create"
                    : `group:rename:${editing()!.id}`)
              }
              disabled={props.busy() || !name().trim()}
              accessibilityLabel={
                editing() === null
                  ? "创建视频关注分组"
                  : "保存视频关注分组名称"
              }
              testID="video-follow-group-save"
              onPress={() => void saveName()}
            />
            <If when={editing() !== null}>
              <Button
                label="取消"
                variant="ghost"
                size="sm"
                disabled={props.busy()}
                accessibilityLabel="取消编辑分组名称"
                testID="video-follow-group-cancel-edit"
                onPress={cancelEdit}
              />
            </If>
          </View>
          <If when={nameError()}>
            <Text role="alert" class="text-sm text-destructive">
              {nameError()}
            </Text>
          </If>
        </View>

        <If when={props.feedback()}>
          {(notice) => (
            <IptvFollowFeedback
              kind={notice().kind}
              text={notice().text}
              testID="video-follow-group-feedback"
            />
          )}
        </If>

        <Separator />

        <View class="gap-2">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-sm font-medium text-foreground">已有分组</Text>
            <Text class="text-sm text-muted-foreground">
              {props.groups().length} 个分组
            </Text>
          </View>

          <If when={props.groups().length === 0}>
            <View class="items-center gap-2 rounded-(--radius) border border-border bg-background/60 p-6">
              <Text class="text-sm font-medium text-foreground">
                还没有自定义分组
              </Text>
              <Text class="text-center text-sm text-muted-foreground">
                输入名称创建后，可在这里重命名或删除。
              </Text>
            </View>
          </If>

          <If when={props.groups().length > 0}>
            <Scroll
              style={{ maxHeight: 288 }}
              class="min-h-0"
              contentClass="gap-1 py-1"
              accessibilityLabel="视频关注分组列表"
              testID="video-follow-group-list"
            >
              <Each of={props.groups()} key={(group) => group.id}>
                {(group) => (
                  <View
                    testID={`video-follow-group-row:${group().id}`}
                    class="border-b border-border py-2"
                  >
                    <View class="flex-row items-center gap-2">
                      <View class="min-w-0 flex-1 gap-0.5">
                        <Text class="min-w-0 truncate text-sm font-medium text-foreground">
                          {group().name}
                        </Text>
                        <Text class="text-sm text-muted-foreground">
                          {props.counts().get(group().id) ?? 0} 位 UP 主
                        </Text>
                      </View>
                      <Button
                        label="重命名"
                        variant="ghost"
                        size="sm"
                        disabled={props.busy()}
                        accessibilityLabel={`重命名分组 ${group().name}`}
                        testID={`video-follow-group-rename:${group().id}`}
                        onPress={() => startRename(group())}
                      />
                      <Button
                        label="删除"
                        variant="danger"
                        size="sm"
                        disabled={props.busy()}
                        accessibilityLabel={`删除分组 ${group().name}`}
                        testID={`video-follow-group-delete:${group().id}`}
                        onPress={() => requestDelete(group())}
                      />
                    </View>
                  </View>
                )}
              </Each>
            </Scroll>
          </If>
        </View>

        <If when={pendingDelete()}>
          {(group) => (
            <View
              testID="video-follow-group-delete-confirm"
              class="gap-2 rounded-(--radius) border border-destructive/35 bg-destructive/10 p-3"
            >
              <Text role="alert" class="text-sm text-destructive">
                删除“{group().name}”？其中的 UP 主会移至未分组，不会被取消关注。
              </Text>
              <View class="flex-row items-center justify-end gap-2">
                <Button
                  label="取消"
                  size="sm"
                  variant="ghost"
                  disabled={props.busy()}
                  accessibilityLabel="取消删除分组"
                  testID="video-follow-group-delete-cancel"
                  onPress={() => pendingDelete.set(null)}
                />
                <Button
                  label="删除分组"
                  size="sm"
                  variant="danger"
                  loading={
                    props.writing() === `group:remove:${group().id}`
                  }
                  disabled={
                    props.busy() &&
                    props.writing() !== `group:remove:${group().id}`
                  }
                  accessibilityLabel={`确认删除分组 ${group().name}`}
                  testID="video-follow-group-delete-confirm-action"
                  onPress={() => void confirmDelete(group())}
                />
              </View>
            </View>
          )}
        </If>

        <View class="flex-row items-center gap-3">
          <Text class="min-w-0 flex-1 text-sm text-muted-foreground">
            共 {props.groups().length} 个分组，未分组 UP 主仍会保留。
          </Text>
          <Button
            label="完成"
            variant="primary"
            size="sm"
            disabled={props.busy()}
            accessibilityLabel="完成管理视频关注分组"
            testID="video-follow-group-dialog-done"
            onPress={props.onClose}
          />
        </View>
      </View>
    </Dialog>
  );
}
