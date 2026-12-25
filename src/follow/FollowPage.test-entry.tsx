import { host, mount, setColorScheme, signal, Text, View } from "nsh";
import { Button } from "../ui";
import { createRecordingController } from "../recording/recordingController";
import { FollowPage } from "./FollowPage";
import { IptvFollowPage } from "./IptvFollowPage";
import type { AnchorFollowApi, AnchorFollowItem, AnchorTag, FollowView, IptvFavorite } from "./types";

const INITIAL_FOLLOWS: AnchorFollowItem[] = [
  {
    siteId: "twitch",
    roomId: "alpha",
    userName: "主播甲",
    liveStatus: true,
    liveStartedAt: Date.now() - 90 * 60_000,
    tagIds: ["favorite", "music"],
  },
  { siteId: "huya", roomId: "beta", userName: "主播乙", liveStatus: false, tagIds: ["missing", "game"] },
  { siteId: "acfun", roomId: "23682490", userName: "AcFun 主播", liveStatus: null, tagIds: [] },
  { siteId: "bilibili", roomId: "legacy", userName: "旧版主播", liveStatus: null, tagIds: ["favorite"] },
  { siteId: "douyin", roomId: "123456", userName: "抖音主播", liveStatus: true, tagIds: [] },
  { siteId: "mystery", roomId: "ghost", userName: "未知平台主播", liveStatus: null, tagIds: ["favorite"] },
];

const INITIAL_GROUPS: AnchorTag[] = [
  { id: "favorite", name: "常看" },
  { id: "music", name: "音乐" },
  { id: "game", name: "游戏" },
];

const INITIAL_CHANNELS: IptvFavorite[] = [{
  id: "sample",
  source_id: "chinese",
  name: "测试频道",
  group: "测试分类",
  url: "https://example.invalid/sample.m3u8",
  logo: null,
  protocol: "hls",
  headers: {},
  favorite_group_id: null,
  updated_at: 0,
}];

function TestEntry() {
  const appearance = host.params?.appearance;
  if (appearance === "light" || appearance === "dark") setColorScheme(appearance);
  const { autoRecord, checkLiveStatus, manyLive, missingDatabase } = host.params as {
    autoRecord?: boolean;
    missingDatabase?: boolean;
    checkLiveStatus?: boolean;
    manyLive?: boolean;
  };
  const view = signal<FollowView>("iptv");
  const recording = autoRecord == null ? undefined : createRecordingController();
  const baseRows = checkLiveStatus
    ? INITIAL_FOLLOWS.map((item) => item.roomId === "alpha" ? { ...item, liveStatus: false } : item)
    : autoRecord == null
      ? INITIAL_FOLLOWS
      : INITIAL_FOLLOWS.map((item) => item.roomId === "alpha" ? { ...item, autoRecord } : item);
  const bulkRows: AnchorFollowItem[] = Array.from({ length: 16 }, (_, index) => ({
    siteId: "bilibili",
    roomId: `bulk-${index}`,
    userName: `批量主播${index}`,
    liveStatus: true,
    tagIds: ["favorite"],
  }));
  const rows = signal<AnchorFollowItem[]>(manyLive ? [...baseRows, ...bulkRows] : baseRows);
  const groups = signal<AnchorTag[]>(INITIAL_GROUPS);
  const channels = signal<IptvFavorite[]>(INITIAL_CHANNELS);
  const calls = signal<string[]>([]);
  const opened = signal("");
  const holdNextList = signal(false);
  const failNextRemove = signal(false);
  const failNextSetTags = signal(false);
  const failNextListTags = signal(false);
  const failNextSaveTag = signal(false);
  const failNextRemoveTag = signal(false);
  const listCalls = signal(0);
  let nextTagNumber = 1;
  let releaseList: (() => void) | null = null;
  let refreshCalls = 0;

  function record(call: string) {
    calls.update((current) => [...current, call]);
  }

  const prefetch = {
    schedule(target: { siteId: string; roomId: string }) {
      record(`prefetch.schedule:${target.siteId}:${target.roomId}`);
    },
    cancel(target?: { siteId: string; roomId: string }) {
      record(target
        ? `prefetch.cancel:${target.siteId}:${target.roomId}`
        : "prefetch.cancel:*");
    },
    retain(target: { siteId: string; roomId: string }) {
      record(`prefetch.retain:${target.siteId}:${target.roomId}`);
    },
    take(_target: { siteId: string; roomId: string }) {
      return undefined;
    },
  };

  const follows: AnchorFollowApi = {
    list: async () => {
      if (missingDatabase) throw new Error("history_database_missing");
      const snapshot = [...rows()];
      listCalls.update((current) => current + 1);
      record(`list:${snapshot.length}`);
      if (holdNextList()) {
        holdNextList.set(false);
        await new Promise<void>((resolve) => {
          releaseList = resolve;
        });
        record(`list-released:${snapshot.length}`);
      }
      return snapshot;
    },
    add: async (siteId, roomId, userName) => {
      record(`add:${siteId}:${roomId}:${userName}`);
    },
    remove: async (siteId, roomId) => {
      record(`remove:${siteId}:${roomId}`);
      if (failNextRemove()) {
        failNextRemove.set(false);
        throw new Error("模拟取消失败");
      }
      rows.update((current) =>
        current.filter(
          (item) => item.siteId !== siteId || item.roomId !== roomId,
        ),
      );
    },
    listTags: async () => {
      const snapshot = [...groups()];
      record(`listTags:${snapshot.length}`);
      if (failNextListTags()) {
        failNextListTags.set(false);
        throw new Error("模拟分组读取失败");
      }
      return snapshot;
    },
    saveTag: async (name, id) => {
      record(`saveTag:${name}:${id ?? "new"}`);
      if (failNextSaveTag()) {
        failNextSaveTag.set(false);
        throw new Error("模拟保存失败");
      }
      const saved = { id: id ?? `tag-${nextTagNumber++}`, name };
      groups.update((current) =>
        id === null
          ? [...current, saved]
          : current.map((group) => (group.id === id ? saved : group)),
      );
      return saved;
    },
    removeTag: async (id) => {
      record(`removeTag:${id}`);
      if (failNextRemoveTag()) {
        failNextRemoveTag.set(false);
        throw new Error("模拟删除失败");
      }
      groups.update((current) => current.filter((group) => group.id !== id));
      rows.update((current) =>
        current.map((item) => ({
          ...item,
          tagIds: item.tagIds.filter((tagId) => tagId !== id),
        })),
      );
    },
    setTags: async (siteId, roomId, tagIds) => {
      record(`setTags:${siteId}:${roomId}:${tagIds.join(",")}`);
      if (failNextSetTags()) {
        failNextSetTags.set(false);
        throw new Error("模拟标签写入失败");
      }
      rows.update((current) =>
        current.map((item) =>
          item.siteId === siteId && item.roomId === roomId
            ? { ...item, tagIds }
            : item,
        ),
      );
    },
    refreshStatuses: async () => {
      if (!checkLiveStatus) return { attempted: 0, refreshed: 0 };
      refreshCalls++;
      record(`refreshStatuses:${refreshCalls}`);
      if (refreshCalls === 2) throw new Error("模拟网络失败");
      rows.update((current) => current.map((item) => item.roomId === "alpha"
        ? { ...item, liveStatus: true }
        : item));
      return { attempted: 1, refreshed: 1 };
    },
  };

  return (
    <View class="min-h-0 flex-1 flex-col">
      <View class="flex-row items-center gap-2 border-b border-border px-5 py-2">
        <Text
          testID="follow-test-state"
          class="min-w-32 flex-1 truncate text-sm text-muted-foreground"
        >
          {calls().join(" || ")} | opened={opened()} | lists={listCalls()}
        </Text>
        <Button
          label="挂起下一次读取"
          size="sm"
          testID="follow-test-hold-next-list"
          onPress={() => holdNextList.set(true)}
        />
        <Button
          label="释放读取"
          size="sm"
          testID="follow-test-release-list"
          onPress={() => {
            releaseList?.();
            releaseList = null;
          }}
        />
        <Button
          label="模拟取消失败"
          size="sm"
          testID="follow-test-fail-remove"
          onPress={() => failNextRemove.set(true)}
        />
        <Button
          label="模拟标签写入失败"
          size="sm"
          testID="follow-test-fail-set-tags"
          onPress={() => failNextSetTags.set(true)}
        />
        <Button
          label="模拟分组读取失败"
          size="sm"
          testID="follow-test-fail-list-tags"
          onPress={() => failNextListTags.set(true)}
        />
        <Button
          label="模拟保存分组失败"
          size="sm"
          testID="follow-test-fail-save-tag"
          onPress={() => failNextSaveTag.set(true)}
        />
        <Button
          label="模拟删除分组失败"
          size="sm"
          testID="follow-test-fail-remove-tag"
          onPress={() => failNextRemoveTag.set(true)}
        />
      </View>

      <FollowPage
        view={view()}
        prefetch={prefetch}
        onViewChange={view.set}
        follows={follows}
        recording={recording}
        onOpenHistory={() => record("open:history")}
        onOpenRoom={(target) => {
          opened.set(`${target.siteId}:${target.roomId}`);
        }}
        video={() => (
          <View testID="follow-test-video-stub" class="flex-1 p-4">
            <Text>视频关注占位</Text>
          </View>
        )}
        iptv={(onPlayingChange) => (
          <IptvFollowPage
            onBrowse={() => {}}
            onPlayingChange={onPlayingChange}
            library={{
              load: async () => ({ favorites: channels(), groups: [{ id: "favorite", name: "常看频道" }] }),
              saveGroup: async (name, id) => ({ id: id ?? "new-group", name }),
              removeGroup: async () => {},
              move: async (sourceId, url, groupId) => {
                channels.update((current) => current.map((item) => item.source_id === sourceId && item.url === url
                  ? { ...item, favorite_group_id: groupId }
                  : item));
              },
              remove: async (sourceId, url) => {
                channels.update((current) => current.filter((item) => item.source_id !== sourceId || item.url !== url));
              },
            }}
            mediaPreview={{ open: async () => { throw new Error("本测试不播放媒体"); }, close: () => {} }}
          />
        )}
      />
    </View>
  );
}

mount(() => <TestEntry />);
