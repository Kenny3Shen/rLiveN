import { computed, keymap, signal, Text, View, type InputRef, type ListRef } from "nsh";
import { FollowGroupManagerDialog } from "../follow/IptvFollowGroupDialog";
import { isMobile } from "../shell/device";
import {
  Button, collectionColumns, CollectionLayout, collectionListClass, CollectionOption, EmptyState, FeedbackToasts,
  Icon, IconButton, Input, RefreshEmpty, Select,
} from "../ui";
import { createCollectionMotion } from "../ui/CollectionMotion";
import type { VideoImage } from "../ui/imageTransition";
import type { VideoRoute } from "./routes";
import { createVideoCardActions } from "./VideoCardMenu";
import { VideoCardList, VideoCardSkeletonGrid } from "./VideoCatalog";
import {
  createVideoFavorites, defaultFavoriteGroup, filterFavoriteCards, VideoFavorites, type VideoFavoriteView,
} from "./videoFavorites";
import { videoErrorText } from "./videoFeed";

const kinds = [
  { value: "all", title: "全部类型" },
  { value: "ugc", title: "B 站视频" },
  { value: "pgc", title: "番剧与影视" },
  { value: "acfun", title: "AcFun 视频" },
];
const orders = [
  { value: "recent", title: "最近收藏" },
  { value: "oldest", title: "最早收藏" },
  { value: "longest", title: "时长从长到短" },
  { value: "shortest", title: "时长从短到长" },
];

type FavoritesProps = {
  initialView?: VideoFavoriteView;
  onOpen: (route: VideoRoute, image: VideoImage | undefined, view: VideoFavoriteView) => void;
};

export function VideoFavoritesPage(props: FavoritesProps) {
  return <FeedbackToasts><FavoriteSession {...props} /></FeedbackToasts>;
}

function FavoriteSession(props: FavoritesProps) {
  const favorites = createVideoFavorites();
  return (
    <VideoFavorites.Provider value={favorites}>
      <VideoFavoritesList {...props} />
    </VideoFavorites.Provider>
  );
}

function VideoFavoritesList(props: FavoritesProps) {
  const actions = createVideoCardActions();
  const favorites = actions.favorites;
  const view = signal<VideoFavoriteView>(props.initialView ?? {
    groupId: null, query: "", kind: "all", sort: "recent", scrollTop: 0,
  });
  let scrollTop = view().scrollTop;
  let list: ListRef | null = null;
  let search: InputRef | undefined;
  const columns = () => isMobile ? 2 : collectionColumns(172);
  const reveal = createCollectionMotion(columns, !props.initialView);
  const managing = signal(false);
  const error = signal("");
  const groups = computed(() => [defaultFavoriteGroup, ...favorites.groups()]);
  const selected = computed(() => groups().find((group) => group.id === view().groupId));
  const counts = computed(() => {
    const totals = new Map<string, number>();
    for (const item of favorites.cards()) {
      const id = item.groupId ?? "";
      totals.set(id, (totals.get(id) ?? 0) + 1);
    }
    return totals;
  });
  const visible = computed(() => filterFavoriteCards(favorites.cards(), { ...view(), groupId: selected()?.id ?? null }));
  const filtering = () => Boolean(view().query.trim()) || view().kind !== "all";
  const blocked = () => favorites.busy() || managing();

  function change(filters: Partial<VideoFavoriteView>) {
    scrollTop = 0;
    view.set({ ...view(), ...filters, scrollTop: 0 });
    list?.scrollToOffset({ offset: 0, animated: false });
  }

  function clearSearch() {
    change({ query: "" });
    search?.focus();
  }

  keymap.bind("mod+f", () => {
    if (managing()) return;
    search?.focus();
    search?.setSelection(0, view().query.length);
  });

  async function editGroup(operation: () => Promise<boolean>) {
    error.set("");
    try {
      return await operation();
    } catch (reason) {
      const message = videoErrorText(reason, "");
      const detail = /^(?:invalid_video_favorite_group|video_favorite_group_conflict|video_favorite_group_reserved|not_found): (.+)$/.exec(message);
      error.set(detail?.[1] ?? "无法保存收藏栏，请检查本机数据库后重试。");
      return false;
    }
  }

  return (
    <View class="min-h-0 flex-1" testID="video-favorites">
      <CollectionLayout sidebarLabel="视频收藏栏" filterSummary={selected()?.name} sidebar={
        <>
          <View class="flex-row items-center justify-between pl-2">
            <Text class="text-xs font-medium text-muted-foreground">收藏栏</Text>
            <Button variant="ghost" size="compact" accessibilityLabel="管理视频收藏栏"
              testID="video-favorite-manage" disabled={blocked() || !favorites.ready() || favorites.failed()}
              onPress={() => { error.set(""); managing.set(true); }}>
              <Icon name="folder-cog" size={14} tone="muted" />
              <Text class="text-xs font-medium text-muted-foreground">管理</Text>
            </Button>
          </View>
          <CollectionOption label="全部收藏" icon="layers-3" count={favorites.cards().length}
            selected={!selected()} testID="video-favorite-all" onPress={() => change({ groupId: null })} />
          <Each of={groups()} key={(group) => group.id}>
            {(group) => (
              <CollectionOption label={group().name} icon={group().id ? "folder-open" : "inbox"}
                count={counts().get(group().id) ?? 0} selected={selected()?.id === group().id}
                testID={group().id ? "video-favorite-group:" + group().id : "video-favorite-default"}
                onPress={() => change({ groupId: group().id })} />
            )}
          </Each>
        </>
      }>
        <View class={isMobile ? "gap-2" : "mb-1 flex-row items-center gap-2 pr-2.5"}>
          <View class={isMobile ? "flex-row items-center gap-1" : "min-w-0 flex-1 flex-row items-center gap-1"}>
            <Input ref={search} testID="video-favorite-search" class="min-w-0 flex-1" accessibilityLabel="搜索视频收藏"
              placeholder="搜索标题、作者或编号" returnKeyType="search" autoCorrect={false} value={view().query}
              onChange={({ value }) => change({ query: value })}
              onKeyPress={({ key }) => { if (key === "Escape" && view().query) clearSearch(); }} />
            <If when={view().query.length > 0}>
              <IconButton label="清除搜索" icon="x" size="iconSm" onPress={clearSearch} />
            </If>
          </View>
          <View class="flex-row items-center gap-2">
            <Select class={isMobile ? "flex-1" : "w-32"} testID="video-favorite-kind" accessibilityLabel="作品类型"
              items={kinds} value={view().kind} highlighted={view().kind !== "all"}
              onChange={({ value }) => change({ kind: value ?? "all" })} />
            <Select class={isMobile ? "flex-1" : "w-36"} testID="video-favorite-sort" accessibilityLabel="收藏排序"
              items={orders} value={view().sort} onChange={({ value }) => change({ sort: value ?? "recent" })} />
            <Text class="text-sm tabular-nums text-muted-foreground" accessibilityLiveRegion="polite">{visible().length} 个视频</Text>
          </View>
        </View>
        <If when={favorites.failed() && !favorites.ready()}>
          <EmptyState icon="circle-alert" title="无法读取视频收藏" description="请检查本机数据库后重试。"
            action={<Button label="重试" size="sm" disabled={blocked()} onPress={favorites.retry} />} />
        </If>
        <If when={favorites.failed() && favorites.ready()}>
          <View class="flex-row items-center gap-2">
            <Text role="alert" class="min-w-0 flex-1 text-sm text-muted-foreground">刷新失败，仍显示上次读取的收藏。</Text>
            <Button size="sm" variant="ghost" label="重试" disabled={blocked()} onPress={favorites.retry} />
          </View>
        </If>
        <If when={!favorites.ready() && favorites.loading()}>
          <View class={collectionListClass}><VideoCardSkeletonGrid columns={columns()} /></View>
        </If>
        <If when={favorites.ready() && visible().length === 0}>
          <RefreshEmpty refreshing={favorites.loading()} onRefresh={favorites.retry} refreshDisabled={blocked()}>
            <If when={filtering()} else={
              <If when={selected()} else={
                <EmptyState collection icon="star" title="还没有收藏的视频" description="在视频卡片菜单或播放页选择「收藏视频」。" />
              }>
                <EmptyState collection icon="folder-open" title="这个收藏栏还是空的"
                  description={favorites.groups().length ? "可在全部收藏中右键视频，选择「移至收藏栏」。" : "在视频卡片菜单或播放页选择「收藏视频」。"}
                  action={<Button size="sm" label="查看全部收藏" onPress={() => change({ groupId: null })} />} />
              </If>
            }>
              <EmptyState collection icon="search" title="没有匹配的视频"
                action={<Button size="sm" label="清除筛选" onPress={() => change({ query: "", kind: "all" })} />} />
            </If>
          </RefreshEmpty>
        </If>
        <If when={visible().length > 0}>
          <View class={collectionListClass}>
            <VideoCardList items={visible()} actions={actions} label="视频收藏列表" reveal={reveal} columns={columns()}
              listRef={(node) => { list = node; }} scrollTop={view().scrollTop} onScroll={(offset) => { scrollTop = Math.max(0, offset); }}
              refreshing={favorites.loading()} onRefresh={favorites.retry} refreshDisabled={blocked()}
              onOpen={(route, image) => props.onOpen(route, image, { ...view(), scrollTop })} />
          </View>
        </If>
      </CollectionLayout>
      <If when={managing()}>
        <FollowGroupManagerDialog scope="favorite" groups={favorites.groups} counts={counts} busy={favorites.busy}
          writing={favorites.writing} feedback={() => error() ? { kind: "error", text: error() } : null}
          onClose={() => managing.set(false)} onSave={(name, id) => editGroup(() => favorites.saveGroup(name, id))}
          onRemove={(group) => editGroup(async () => {
            const removed = await favorites.removeGroup(group);
            if (removed && view().groupId === group.id) change({ groupId: null });
            return removed;
          })} />
      </If>
    </View>
  );
}
