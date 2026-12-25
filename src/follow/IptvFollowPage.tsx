import { cleanup, computed, resource, signal, Text, View } from "nsh";
import { Select } from "nsh/base";
import {
  IPTV_FOLLOW_UNGROUPED_ID,
  IPTV_FOLLOW_UNGROUPED_NAME,
  iptvFavoriteBelongsToGroup,
  iptvFavoriteGroupId,
  iptvFollowGroups,
  iptvM3uGroupName,
} from "../features/follow/iptvFollowGroups";
import {
  iptvFavoriteSourceLabel,
  iptvUrlFingerprint,
} from "../features/iptv/playlistSource";
import { IptvPlayer } from "../iptv/IptvPlayer";
import { IptvChannelLogo } from "../iptv/IptvChannelLogo";
import type { RecordingController } from "../recording/recordingController";
import type { IptvChannel, IptvPageProps } from "../iptv/types";
import { Button, collectionColumns, CollectionLayout, CollectionOption, collectionScrollbar, EmptyState, Icon, IconButton, RefreshEmpty, RefreshList, Separator } from "../ui";
import { CollectionRevealItem, createCollectionMotion } from "../ui/CollectionMotion";
import { FollowCard, followCardGroupTrigger, followCardHeight, followCardListClass, followCardListContentStyle } from "./FollowCard";
import { FollowSkeleton } from "./FollowSkeleton";
import { IptvFollowFeedback, type IptvFollowFeedbackState } from "./IptvFollowFeedback";
import { IptvFollowGroupDialog } from "./IptvFollowGroupDialog";
import { UnfollowDialog } from "./UnfollowDialog";
import { isMobile } from "../shell/device";
import type { IptvFavorite, IptvFavoriteGroup, IptvFollowLibraryApi } from "./types";

const EMPTY_FAVORITES: IptvFavorite[] = [];
const EMPTY_GROUPS: IptvFavoriteGroup[] = [];
const ALL_SOURCES = "__iptv_follow_all_sources__";
const SELECT_POPUP_CLASS =
  "min-w-48 rounded-(--radius) border border-border bg-popover p-1 shadow-lg";
const SELECT_ITEM_CLASS =
  "rounded-md px-2.5 py-2 text-sm text-popover-foreground hover:bg-muted focus:bg-muted selected:bg-muted selected:font-medium";
const LOAD_FAILURE = "无法读取本机保存的关注频道，请确认 rLive 数据库可用后重试。";

function favoriteKey(favorite: Pick<IptvFavorite, "source_id" | "url">): string {
  return `${favorite.source_id}\u0000${favorite.url}`;
}

function favoriteControlSuffix(favorite: IptvFavorite): string {
  return `${favorite.source_id}:${iptvUrlFingerprint(favorite.url)}`;
}

function favoriteTestID(action: string, favorite: IptvFavorite): string {
  return `${action}:${favoriteControlSuffix(favorite)}`;
}

function favoriteGroupName(favorite: IptvFavorite, groups: readonly IptvFavoriteGroup[]): string {
  const groupID = iptvFavoriteGroupId(favorite, groups);
  if (groupID === IPTV_FOLLOW_UNGROUPED_ID) return IPTV_FOLLOW_UNGROUPED_NAME;
  return groups.find((group) => group.id === groupID)?.name ?? IPTV_FOLLOW_UNGROUPED_NAME;
}

function shortSourceID(sourceID: string): string {
  const value = sourceID.startsWith("custom:") ? sourceID.slice("custom:".length) : sourceID;
  return value.length > 8 ? value.slice(0, 8) : value;
}

function favoriteSourceTitle(sourceID: string): string {
  const label = iptvFavoriteSourceLabel(sourceID);
  return sourceID.startsWith("custom:") ? `${label}（${shortSourceID(sourceID)}）` : label;
}

export function IptvFollowPage(props: {
  recording?: RecordingController;
  library: IptvFollowLibraryApi;
  mediaPreview: IptvPageProps["mediaPreview"];
  onBrowse: () => void;
  onPlayingChange?: (playing: boolean) => void;
  onWindowFillChange?: (filled: boolean) => void;
}) {
  const loaded = resource(async () => await props.library.load());
  const snapshot = computed(() => loaded());
  const favorites = computed(() => snapshot()?.favorites ?? EMPTY_FAVORITES);
  const groups = computed(() => snapshot()?.groups ?? EMPTY_GROUPS);
  const loading = computed(() => snapshot() === undefined && loaded.loading());
  const loadError = computed(() => (loaded.state() === "errored" ? loaded.error() : null));

  const sourceFilter = signal<string | null>(null);
  const groupFilter = signal<string | null>(null);
  const playing = signal<IptvFavorite | null>(null);
  const playingKey = computed(() => {
    const favorite = playing();
    return favorite ? favoriteKey(favorite) : null;
  });
  const writing = signal<string | null>(null);
  const busy = () => writing() !== null || loaded.loading();
  const feedback = signal<IptvFollowFeedbackState | null>(null);
  const groupDialogOpen = signal(false);
  const unfollowTarget = signal<IptvFavorite | null>(null);
  const reveal = createCollectionMotion(collectionColumns);

  const groupRows = computed(() => iptvFollowGroups(favorites(), groups()));
  const groupCounts = computed(() => {
    const counts = new Map<string, number>();
    for (const group of groupRows()) counts.set(group.id, group.count);
    return counts;
  });

  const sourceOptions = computed(() => {
    const seen = new Set<string>();
    const options: { value: string; title: string }[] = [];
    for (const favorite of favorites()) {
      if (seen.has(favorite.source_id)) continue;
      seen.add(favorite.source_id);
      options.push({
        value: favorite.source_id,
        title: favoriteSourceTitle(favorite.source_id),
      });
    }
    return options.sort((left, right) =>
      left.title.localeCompare(right.title, "zh-CN", { numeric: true }),
    );
  });

  const sourceFilterItems = computed(() => [
    { value: ALL_SOURCES, title: "全部来源" },
    ...sourceOptions(),
  ]);
  const effectiveSource = computed(() => {
    const current = sourceFilter();
    if (current === null || !sourceOptions().some((option) => option.value === current)) {
      return null;
    }
    return current;
  });

  const effectiveGroup = computed(() => {
    const current = groupFilter();
    if (current === null) return null;
    if (current === IPTV_FOLLOW_UNGROUPED_ID) return current;
    return groups().some((group) => group.id === current) ? current : null;
  });

  const selectedSourceTitle = computed(() => {
    const current = effectiveSource();
    if (current === null) return "全部来源";
    return sourceOptions().find((option) => option.value === current)?.title ?? "全部来源";
  });

  const sourceFavorites = computed(() => {
    const source = effectiveSource();
    return source === null ? favorites() : favorites().filter((favorite) => favorite.source_id === source);
  });
  const sourceGroups = computed(() => iptvFollowGroups(sourceFavorites(), groups()));

  const filteredFavorites = computed(() => {
    const selectedGroup = effectiveGroup();
    return sourceFavorites().filter((favorite) =>
      iptvFavoriteBelongsToGroup(favorite, selectedGroup, groups()),
    );
  });

  const playingChannels = computed(() => {
    const favorite = playing();
    if (!favorite) return EMPTY_FAVORITES;
    return favorites().filter((item) => item.source_id === favorite.source_id);
  });

  const playingSourceLabel = computed(() => {
    const favorite = playing();
    return favorite ? favoriteSourceTitle(favorite.source_id) : "";
  });

  const emptyState = computed(() => {
    if (loading()) return null;
    if (snapshot() === undefined) {
      return loadError() === null
        ? null
        : {
            kind: "error" as const,
            testID: "iptv-follow-error",
            title: "关注列表加载失败",
            description: LOAD_FAILURE,
            icon: "follow" as const,
          };
    }
    if (filteredFavorites().length > 0) return null;
    if (favorites().length === 0) {
      return {
        kind: "empty" as const,
        testID: "iptv-follow-empty",
        title: "还没有关注 IPTV 频道",
        description: "打开 IPTV 频道列表即可添加关注。",
        icon: "iptv" as const,
      };
    }
    return {
      kind: "filter" as const,
      testID: "iptv-follow-filter-empty",
      title: "没有符合条件的频道",
      description: "调整来源或关注分组后再试。",
      icon: "iptv" as const,
    };
  });

  let disposed = false;

  function resetFeedback() {
    feedback.set(null);
  }

  cleanup(() => {
    disposed = true;
    props.onPlayingChange?.(false);
  });

  function refresh() {
    if (busy()) return;
    resetFeedback();
    loaded.refetch();
  }

  function selectSource(value: string) {
    const next = value === ALL_SOURCES ? null : value;
    if (next === sourceFilter()) return;
    resetFeedback();
    sourceFilter.set(next);
  }

  function selectGroup(value: string | null) {
    if (value === groupFilter()) return;
    resetFeedback();
    groupFilter.set(value);
  }

  function clearFilters() {
    resetFeedback();
    sourceFilter.set(null);
    groupFilter.set(null);
  }

  function openFavorite(favorite: IptvFavorite) {
    resetFeedback();
    playing.set(favorite);
    props.onPlayingChange?.(true);
  }

  function closePlayer() {
    playing.set(null);
    props.onPlayingChange?.(false);
  }

  function selectPlayingChannel(channel: IptvChannel) {
    const current = playing();
    if (!current) return;
    const next = favorites().find(
      (favorite) => favorite.source_id === current.source_id && favorite.url === channel.url,
    );
    if (next) playing.set(next);
  }

  async function runWrite<T>(
    key: string,
    action: string,
    task: () => Promise<T>,
    successText: (result: T) => string,
  ): Promise<boolean> {
    if (busy() || disposed) return false;
    writing.set(key);
    resetFeedback();
    try {
      const result = await task();
      if (disposed) return false;
      loaded.refetch();
      feedback.set({ kind: "success", text: successText(result) });
      return true;
    } catch {
      if (!disposed) {
        feedback.set({ kind: "error", text: `${action}失败，请稍后重试。` });
      }
      return false;
    } finally {
      if (!disposed) writing.set(null);
    }
  }

  async function moveFavorite(favorite: IptvFavorite, groupID: string | null) {
    const currentGroupID = iptvFavoriteGroupId(favorite, groups());
    const currentResolvedID = currentGroupID === IPTV_FOLLOW_UNGROUPED_ID ? null : currentGroupID;
    if (currentResolvedID === groupID) return;

    const targetName =
      groupID === null
        ? IPTV_FOLLOW_UNGROUPED_NAME
        : (groups().find((group) => group.id === groupID)?.name ?? "目标分组");
    await runWrite(
      `channel:move:${favoriteControlSuffix(favorite)}`,
      "移动分组",
      () => props.library.move(favorite.source_id, favorite.url, groupID),
      () => `已移至${targetName}`,
    );
  }

  function requestRemoveFavorite(favorite: IptvFavorite) {
    if (busy() || disposed) return;
    unfollowTarget.set(favorite);
  }

  async function confirmRemoveFavorite() {
    const favorite = unfollowTarget();
    if (!favorite || busy() || disposed) return;
    const key = favoriteKey(favorite);
    try {
      const removed = await runWrite(
        `channel:remove:${favoriteControlSuffix(favorite)}`,
        "取消关注",
        () => props.library.remove(favorite.source_id, favorite.url),
        () => "已取消关注",
      );
      if (removed && playingKey() === key) closePlayer();
    } finally {
      if (!disposed) unfollowTarget.set(null);
    }
  }

  async function saveGroup(name: string, id: string | null): Promise<boolean> {
    return await runWrite(
      id === null ? "group:create" : `group:rename:${id}`,
      id === null ? "创建分组" : "重命名分组",
      () => props.library.saveGroup(name, id),
      (group) => (id === null ? `已创建分组“${group.name}”` : `已重命名分组“${group.name}”`),
    );
  }

  async function removeGroup(group: IptvFavoriteGroup): Promise<boolean> {
    const removed = await runWrite(
      `group:remove:${group.id}`,
      "删除分组",
      () => props.library.removeGroup(group.id),
      () => `已删除分组“${group.name}”，其中的频道已移至未分组`,
    );
    if (removed && groupFilter() === group.id) groupFilter.set(null);
    return removed;
  }

  return (
    <View testID="iptv-follow-page" class="min-h-0 flex-1 bg-background">
      <If when={playing()}>
        {(favorite) => (
          <IptvPlayer
            recording={props.recording}
            mediaPreview={props.mediaPreview}
            channel={favorite()}
            channels={playingChannels()}
            sourceLabel={playingSourceLabel()}
            onSelect={selectPlayingChannel}
            onBack={closePlayer}
            onWindowFillChange={props.onWindowFillChange}
            favorite={{
              selected: true,
              disabled: busy(),
              pending: writing() === `channel:remove:${favoriteControlSuffix(favorite())}`,
              onPress: () => requestRemoveFavorite(favorite()),
            }}
          />
        )}
      </If>

      <If when={!playing()}>
        <View class="relative min-h-0 flex-1 flex-col">
          <CollectionLayout
            sidebarLabel="IPTV 分组"
            filterSummary={isMobile ? [
              effectiveSource() !== null && selectedSourceTitle(),
              sourceGroups().find((group) => group.id === effectiveGroup())?.name,
            ].filter(Boolean).join("、") : undefined}
            sidebarTestID="iptv-follow-group-filter"
            sidebar={<>
              <FilterSelect
                items={sourceFilterItems()}
                value={effectiveSource() ?? ALL_SOURCES}
                title={selectedSourceTitle()}
                label="按频道源筛选关注频道"
                testID="iptv-follow-source-filter"
                onChange={selectSource}
              />
              <Separator class="my-1" />
              <View class="mb-1 flex-row items-center justify-between px-2">
                <Text class="text-xs font-medium text-muted-foreground">IPTV 分组</Text>
                <IconButton icon="folder-cog" iconSize={14} label="管理 IPTV 关注分组" size="iconXs" disabled={snapshot() === undefined || busy()} testID="iptv-follow-manage-groups" onPress={() => groupDialogOpen.set(true)} />
              </View>
              <CollectionOption
                label="全部频道"
                selected={effectiveGroup() === null}
                icon="layers-3"
                count={sourceFavorites().length}
                onPress={() => selectGroup(null)}
              />
              <Each of={sourceGroups()} key={(group) => group.id}>
                {(group) => <CollectionOption
                  label={group().name}
                  selected={effectiveGroup() === group().id}
                  icon={group().id === IPTV_FOLLOW_UNGROUPED_ID ? "inbox" : "folder-open"}
                  count={group().count}
                  onPress={() => selectGroup(group().id)}
                />}
              </Each>
              <If when={emptyState()?.kind !== "empty"}>
                <Button
                  label="浏览频道源"
                  size="compact"
                  variant="ghost"
                  accessibilityLabel="浏览 IPTV 频道源以关注更多频道"
                  testID="iptv-follow-browse"
                  onPress={props.onBrowse}
                />
              </If>
            </>}
          >
            <If when={snapshot() !== undefined && loadError() !== null}>
              <View
                testID="iptv-follow-load-warning"
                class="flex-row items-center gap-2 rounded-(--radius) border border-border bg-card px-3 py-2"
              >
                <Icon name="follow" size={16} tone="muted" />
                <Text
                  accessibilityLiveRegion="polite"
                  class="min-w-0 flex-1 text-sm text-muted-foreground"
                >
                  关注列表刷新失败，仍在显示上次读取的频道。
                </Text>
                <Button
                  label="重试"
                  variant="ghost"
                  size="sm"
                  disabled={busy()}
                  accessibilityLabel="重试刷新 IPTV 关注列表"
                  testID="iptv-follow-load-retry"
                  onPress={refresh}
                />
              </View>
            </If>

            <If when={feedback()}>
              {(current) => <IptvFollowFeedback kind={current().kind} text={current().text} />}
            </If>
              <If when={loading()}>
                <FollowSkeleton testID="iptv-follow-loading" label="正在读取关注列表" />
              </If>

              <If when={emptyState()}>
                {(state) => (
                  <RefreshEmpty
                    testID="iptv-follow-empty-refresh"
                    refreshing={loaded.loading()}
                    refreshDisabled={busy()}
                    onRefresh={refresh}
                  >
                    <EmptyState
                      testID={state().testID}
                      title={state().title}
                      description={state().description}
                      icon={state().icon}
                      collection
                      action={
                        <Button
                          label={
                            state().kind === "error"
                              ? "重试"
                              : state().kind === "filter"
                                ? "清除筛选"
                                : "浏览频道源"
                          }
                          size="compact"
                          accessibilityLabel={
                            state().kind === "error"
                              ? "重试读取 IPTV 关注列表"
                              : state().kind === "filter"
                                ? "清除 IPTV 关注筛选"
                                : "浏览 IPTV 频道源以关注频道"
                          }
                          testID={
                            state().kind === "error"
                              ? "iptv-follow-retry"
                              : state().kind === "filter"
                                ? "iptv-follow-filter-empty-clear"
                                : "iptv-follow-empty-browse"
                          }
                          onPress={
                            state().kind === "error"
                              ? refresh
                              : state().kind === "filter"
                                ? clearFilters
                                : props.onBrowse
                          }
                        />
                      }
                    />
                  </RefreshEmpty>
                )}
              </If>

              <If when={!loading() && snapshot() !== undefined && filteredFavorites().length > 0}>
                <RefreshList
                  testID="iptv-follow-list"
                  accessibilityLabel="IPTV 关注频道列表"
                  each={filteredFavorites()}
                  keyExtractor={favoriteKey}
                  numColumns={collectionColumns()}
                  estimatedItemSize={followCardHeight}
                  class={followCardListClass}
                  contentStyle={followCardListContentStyle}
                  scrollbar={collectionScrollbar}
                  refreshing={loaded.loading()}
                  refreshDisabled={busy()}
                  onRefresh={refresh}
                >
                  {(favorite, index) => (
                    <CollectionRevealItem reveal={reveal} index={index}>
                      <IptvFollowRow
                        favorite={favorite}
                        groups={groups}
                        busy={busy}
                        writing={writing}
                        onOpen={openFavorite}
                        onMove={(item, groupID) => void moveFavorite(item, groupID)}
                        onRemove={requestRemoveFavorite}
                      />
                    </CollectionRevealItem>
                  )}
                </RefreshList>
              </If>
          </CollectionLayout>

          <If when={groupDialogOpen()}>
            <IptvFollowGroupDialog
              groups={groups}
              counts={groupCounts}
              busy={busy}
              writing={writing}
              feedback={feedback}
              onClose={() => groupDialogOpen.set(false)}
              onSave={saveGroup}
              onRemove={removeGroup}
            />
          </If>
        </View>
      </If>
      <UnfollowDialog
        open={unfollowTarget() !== null}
        name={unfollowTarget()?.name || "未命名频道"}
        kind="channel"
        busy={writing() !== null}
        testID="iptv-follow-remove-dialog"
        onCancel={() => unfollowTarget.set(null)}
        onConfirm={() => void confirmRemoveFavorite()}
      />
    </View>
  );
}

function FilterSelect(props: {
  items: { value: string; title: string }[];
  value: string;
  title: string;
  label: string;
  testID: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select
      items={props.items}
      value={props.value}
      onChange={({ value }) => {
        if (value !== null) props.onChange(value);
      }}
      accessibilityLabel={props.label}
      testID={props.testID}
      offset={4}
      popupClass={SELECT_POPUP_CLASS}
      backdropClass="bg-background/45"
      itemClass={SELECT_ITEM_CLASS}
      trigger={
        <View class={`w-full flex-row items-center gap-1.5 rounded-[9.6px] border border-input px-2.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring ${isMobile ? "h-12" : "h-7"}`}>
          <Icon name="iptv" size={16} tone="foreground" />
          <Text class="min-w-0 flex-1 truncate text-sm leading-5 text-foreground">{props.title}</Text>
          <Icon name="chevron-down" size={14} />
        </View>
      }
    />
  );
}

function IptvFollowRow(props: {
  favorite: () => IptvFavorite;
  groups: () => readonly IptvFavoriteGroup[];
  busy: () => boolean;
  writing: () => string | null;
  onOpen: (favorite: IptvFavorite) => void;
  onMove: (favorite: IptvFavorite, groupID: string | null) => void;
  onRemove: (favorite: IptvFavorite) => void;
}) {
  const favorite = () => props.favorite();
  const controlSuffix = () => favoriteControlSuffix(favorite());
  const name = () => favorite().name || "未命名频道";
  const source = () => favoriteSourceTitle(favorite().source_id);
  const groupID = () => iptvFavoriteGroupId(favorite(), props.groups());
  const groupName = () => favoriteGroupName(favorite(), props.groups());
  const busy = props.busy;
  const moving = () => props.writing() === `channel:move:${controlSuffix()}`;
  const removing = () => props.writing() === `channel:remove:${controlSuffix()}`;
  const moveItems = () => [
    ...props.groups().map((group) => ({ value: group.id, title: group.name })),
    { value: IPTV_FOLLOW_UNGROUPED_ID, title: IPTV_FOLLOW_UNGROUPED_NAME },
  ];
  const accessibilityLabel = () =>
    ["打开保存频道", name(), `来源 ${source()}`, `分组 ${groupName()}`].join("，");

  return (
    <FollowCard
      kind="iptv"
      itemID={controlSuffix()}
      avatar={
        <IptvChannelLogo
          url={() => favorite().logo}
          class="size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted ring-1 ring-border-subtle"
          iconSize={20}
          imageClass="size-full object-contain p-1"
        />
      }
      name={name()}
      detail={source()}
      openDisabled={removing()}
      openLabel={accessibilityLabel()}
      removeDisabled={busy()}
      removeLabel={`取消关注 ${name()}`}
      removing={removing()}
      onOpen={() => props.onOpen(favorite())}
      onRemove={() => props.onRemove(favorite())}
    >
      <View class="pointer-events-none h-5 min-w-0 max-w-[45%] shrink justify-center rounded-full border border-border px-2">
        <Text class="truncate text-xs font-medium text-muted-foreground">{iptvM3uGroupName(favorite())}</Text>
      </View>
      <Select
        items={moveItems()}
        value={groupID()}
        onChange={({ value }) => {
          if (value === null || value === groupID()) return;
          props.onMove(favorite(), value === IPTV_FOLLOW_UNGROUPED_ID ? null : value);
        }}
        disabled={busy()}
        accessibilityLabel={`移动 ${name()} 到分组`}
        testID={favoriteTestID("iptv-follow-move", favorite())}
        offset={4}
        popupClass={SELECT_POPUP_CLASS}
        backdropClass="bg-background/45"
        itemClass={SELECT_ITEM_CLASS}
        trigger={
          <View class={`h-6 min-w-0 max-w-32 shrink flex-row items-center gap-1 px-1 ${followCardGroupTrigger}`}>
            <Text class="min-w-0 shrink truncate text-xs font-medium text-muted-foreground">
              {moving() ? "正在移动" : groupName()}
            </Text>
            <Icon name="chevron-down" size={14} />
          </View>
        }
      />
    </FollowCard>
  );
}
