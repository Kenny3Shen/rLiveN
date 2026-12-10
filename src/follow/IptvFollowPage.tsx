import { cleanup, computed, List, resource, signal, Text, View } from "nsh";
import { Select } from "nsh/base";
import {
  IPTV_FOLLOW_UNGROUPED_ID,
  IPTV_FOLLOW_UNGROUPED_NAME,
  iptvFavoriteBelongsToGroup,
  iptvFavoriteGroupId,
  iptvFollowGroups,
} from "../features/follow/iptvFollowGroups";
import {
  iptvFavoriteSourceLabel,
  iptvUrlFingerprint,
} from "../features/iptv/playlistSource";
import { IptvPlayer } from "../iptv/IptvPlayer";
import type { RecordingController } from "../recording/recordingController";
import type { IptvChannel, IptvPageProps } from "../iptv/types";
import { Badge, Button, EmptyState, Icon } from "../ui";
import { IptvFollowFeedback, type IptvFollowFeedbackState } from "./IptvFollowFeedback";
import { IptvFollowGroupDialog } from "./IptvFollowGroupDialog";
import type { IptvFavorite, IptvFavoriteGroup, IptvFollowLibraryApi } from "./types";

const EMPTY_FAVORITES: IptvFavorite[] = [];
const EMPTY_GROUPS: IptvFavoriteGroup[] = [];
const ALL_SOURCES = "__iptv_follow_all_sources__";
const ALL_GROUPS = "__iptv_follow_all_groups__";
const SELECT_POPUP_CLASS =
  "min-w-48 rounded-(--radius) border border-border bg-popover p-1 shadow-lg";
const SELECT_ITEM_CLASS =
  "rounded-(--radius-sm) px-2.5 py-2 text-sm text-popover-foreground hover:bg-muted focus:bg-muted selected:bg-muted selected:font-medium";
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
  const groupFilterItems = computed(() => [
    { value: ALL_GROUPS, title: "全部分组" },
    ...groupRows().map((group) => ({ value: group.id, title: group.name })),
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

  const selectedGroupTitle = computed(() => {
    const current = effectiveGroup();
    if (current === null) return "全部分组";
    if (current === IPTV_FOLLOW_UNGROUPED_ID) return IPTV_FOLLOW_UNGROUPED_NAME;
    return groups().find((group) => group.id === current)?.name ?? "全部分组";
  });

  const filteredFavorites = computed(() => {
    const source = effectiveSource();
    const selectedGroup = effectiveGroup();
    return favorites().filter(
      (favorite) =>
        (source === null || favorite.source_id === source) &&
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
        description: "在 IPTV 频道页关注频道后，会汇总到这里，并按来源和关注分组整理。",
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

  function selectGroup(value: string) {
    const next = value === ALL_GROUPS ? null : value;
    if (next === groupFilter()) return;
    resetFeedback();
    groupFilter.set(next);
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

  async function removeFavorite(favorite: IptvFavorite) {
    const key = favoriteKey(favorite);
    const removed = await runWrite(
      `channel:remove:${favoriteControlSuffix(favorite)}`,
      "取消关注",
      () => props.library.remove(favorite.source_id, favorite.url),
      () => "已取消关注",
    );
    if (removed && playingKey() === key) closePlayer();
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
              onPress: () => void removeFavorite(favorite()),
            }}
          />
        )}
      </If>

      <If when={!playing()}>
        <View class="min-h-0 flex-1 flex-col">
          <View class="mx-auto w-full max-w-6xl flex-col gap-3 px-5 pb-3 pt-4">
            <View class="flex-row items-start justify-between gap-4">
              <View class="min-w-0 flex-1 flex-row items-baseline gap-2">
                <Text
                  role="header"
                  accessibilityLevel={1}
                  class="text-xl font-semibold text-foreground"
                >
                  IPTV 关注
                </Text>
                <If when={snapshot() !== undefined}>
                  <Text class="text-sm text-muted-foreground">共 {favorites().length} 个频道</Text>
                </If>
              </View>

              <View class="flex-row items-center gap-2">
                <Button
                  label="浏览频道源"
                  size="sm"
                  accessibilityLabel="浏览 IPTV 频道源以关注更多频道"
                  testID="iptv-follow-browse"
                  onPress={props.onBrowse}
                />
                <Button
                  label="刷新"
                  size="sm"
                  loading={!loading() && loaded.loading()}
                  disabled={busy()}
                  accessibilityLabel="刷新 IPTV 关注列表"
                  testID="iptv-follow-reload"
                  onPress={refresh}
                />
                <Button
                  label="管理分组"
                  size="sm"
                  disabled={snapshot() === undefined || busy()}
                  accessibilityLabel="管理 IPTV 关注分组"
                  testID="iptv-follow-manage-groups"
                  onPress={() => groupDialogOpen.set(true)}
                />
              </View>
            </View>

            <View class="flex-row items-center gap-2">
              <Text class="text-sm text-muted-foreground">筛选</Text>
              <FilterSelect
                items={sourceFilterItems()}
                value={effectiveSource() ?? ALL_SOURCES}
                title={selectedSourceTitle()}
                label="按频道源筛选关注频道"
                testID="iptv-follow-source-filter"
                onChange={selectSource}
              />
              <FilterSelect
                items={groupFilterItems()}
                value={effectiveGroup() ?? ALL_GROUPS}
                title={selectedGroupTitle()}
                label="按关注分组筛选频道"
                testID="iptv-follow-group-filter"
                onChange={selectGroup}
              />
            </View>

            <View class="flex-row items-center gap-x-3 gap-y-1">
              <Text class="text-sm font-medium text-foreground">{selectedSourceTitle()}</Text>
              <Text class="text-sm text-muted-foreground">
                分组：{selectedGroupTitle()}，显示 {filteredFavorites().length} /{" "}
                {favorites().length}
              </Text>
            </View>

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
          </View>

          <View class="mx-auto min-h-0 w-full max-w-6xl flex-1 flex-row gap-4 px-5 pb-5">
            <View class="min-w-0 flex-1 flex-col gap-2">
              <If when={loading()}>
                <View testID="iptv-follow-loading" class="items-center justify-center p-8">
                  <Text class="text-sm text-muted-foreground">正在读取关注列表</Text>
                </View>
              </If>

              <If when={emptyState()}>
                {(state) => (
                  <EmptyState
                    testID={state().testID}
                    title={state().title}
                    description={state().description}
                    icon={state().icon}
                    action={
                      <Button
                        label={
                          state().kind === "error"
                            ? "重试"
                            : state().kind === "filter"
                              ? "清除筛选"
                              : "浏览频道源"
                        }
                        size="sm"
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
                )}
              </If>

              <If when={!loading() && snapshot() !== undefined && filteredFavorites().length > 0}>
                <List
                  testID="iptv-follow-list"
                  accessibilityLabel="IPTV 关注频道列表"
                  each={filteredFavorites()}
                  keyExtractor={(favorite) => favoriteKey(favorite)}
                  estimatedItemSize={84}
                  class="min-h-0 flex-1"
                  contentClass="gap-2 pb-4"
                >
                  {(favorite) => (
                    <IptvFollowRow
                      favorite={favorite}
                      groups={groups}
                      busy={busy}
                      writing={writing}
                      onOpen={openFavorite}
                      onMove={(item, groupID) => void moveFavorite(item, groupID)}
                      onRemove={(item) => void removeFavorite(item)}
                    />
                  )}
                </List>
              </If>
            </View>
          </View>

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
        <View class="h-8 w-48 flex-row items-center rounded-(--radius) border border-border bg-background px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring">
          <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{props.title}</Text>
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
    <View class="flex-row items-stretch gap-2">
      <Button
        variant="ghost"
        disabled={removing()}
        accessibilityLabel={accessibilityLabel()}
        testID={favoriteTestID("iptv-follow-open", favorite())}
        class="min-w-0 flex-1 justify-start gap-3 rounded-(--radius) border border-border bg-card px-3 py-2.5 hover:bg-muted/40 active:bg-muted/70"
        onPress={() => props.onOpen(favorite())}
      >
        <View class="size-9 shrink-0 items-center justify-center rounded-lg bg-muted ring-1 ring-border">
          <Icon name="iptv" size={20} />
        </View>

        <View class="min-w-0 flex-1 gap-0.5">
          <View class="flex-row items-center gap-2">
            <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {name()}
            </Text>
          </View>
          <View class="flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
            <Text class="text-sm text-muted-foreground">{source()}</Text>
            <Badge
              label={`分组 ${groupName()}`}
              tone={groupID() === IPTV_FOLLOW_UNGROUPED_ID ? "muted" : "primary"}
            />
          </View>
        </View>
      </Button>

      <View class="w-36 shrink-0 flex-col justify-center gap-1.5">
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
            <View class="h-8 w-36 flex-row items-center rounded-(--radius) border border-border bg-background px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring">
              <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                {moving() ? "正在移动" : `移至 ${groupName()}`}
              </Text>
            </View>
          }
        />
        <Button
          label="取消关注"
          variant="danger"
          size="sm"
          loading={removing()}
          disabled={busy() && !removing()}
          accessibilityLabel={`取消关注 ${name()}`}
          testID={favoriteTestID("iptv-follow-remove", favorite())}
          class="w-36 justify-center"
          onPress={() => props.onRemove(favorite())}
        />
      </View>
    </View>
  );
}
