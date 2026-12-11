import { host, mount, setColorScheme, signal, Text, View } from "nsh";
import { Button } from "../ui";
import type { AnchorFollowApi, AnchorFollowItem, AnchorTag } from "../follow/types";
import { LiveRoomView } from "./LiveRoomView";
import type { LiveApi, LiveRoomSession, LiveRoomTarget } from "./types";

function canonicalRoom(input: string): { roomId: string; userName: string } {
  if (input.includes("acfun.cn/live/")) {
    return { roomId: "23682490", userName: "AcFun 主播" };
  }
  return input.includes("alias")
    ? { roomId: "100", userName: "主播甲" }
    : { roomId: "200", userName: "主播乙" };
}

function sessionFor(target: LiveRoomTarget): LiveRoomSession {
  const room = canonicalRoom(target.roomId);
  return {
    room: {
      roomId: room.roomId,
      title: `${room.userName} 直播间`,
      userName: room.userName,
      cover: "",
      online: 0,
      liveStatus: false,
    },
    qualities: [],
    selectedQuality: null,
    sources: [],
    selectedSourceId: null,
    playbackUrl: null,
  };
}

function TestEntry() {
  const holdSwitch = host.params?.holdSwitch === true;
  const appearance = host.params?.appearance;
  if (appearance === "light" || appearance === "dark") setColorScheme(appearance);
  const target = signal<LiveRoomTarget>({
    siteId: "twitch",
    roomId: "https://www.twitch.tv/alias",
  });
  const openedRoom = signal("");
  const followedRows = signal<AnchorFollowItem[]>([
    { siteId: "twitch", roomId: "100", userName: "主播甲", liveStatus: null, tagIds: [] },
    ...(holdSwitch
      ? [{ siteId: "twitch" as const, roomId: "200", userName: "主播乙", liveStatus: null, tagIds: [] }]
      : []),
  ]);
  const calls = signal<string[]>([]);
  const tags = signal<AnchorTag[]>([]);
  const holdAdd = signal(false);
  let releaseAdd: (() => void) | null = null;
  let finishRoomLoad: ((success: boolean) => void) | undefined;

  function record(call: string) {
    calls.update((current) => [...current, call]);
  }

  const api: LiveApi = {
    browse: async () => ({ items: [], hasMore: false }),
    categories: async () => [],
    categoryRooms: async () => ({ items: [], hasMore: false }),
    openRoom: async (roomTarget) => {
      const room = canonicalRoom(roomTarget.roomId);
      openedRoom.set(room.roomId);
      record(`open:${roomTarget.roomId}->${room.roomId}`);
      return sessionFor(roomTarget);
    },
    roomPreparation: holdSwitch ? {
      prepare: async (roomTarget) => {
        const switching = roomTarget.roomId === "200";
        if (switching) {
          const success = await new Promise<boolean>((resolve) => { finishRoomLoad = resolve; });
          if (!success) throw new Error("无法取得测试主播资料");
        }
        return { room: sessionFor(roomTarget).room, playbackToken: switching ? "test-play" : null };
      },
      play: () => new Promise<LiveRoomSession>(() => {}),
      discard: () => {},
    } : undefined,
    closeRoom: () => {},
    recordWatch: async () => {},
  };

  const follows: AnchorFollowApi = {
    list: async () => {
      record(`list:${openedRoom()}`);
      return [...followedRows()];
    },
    add: async (siteId, roomId, userName, _face, groupId) => {
      record(`add:${siteId}:${roomId}:${userName}:${groupId ?? "未分组"}`);
      if (holdAdd()) {
        holdAdd.set(false);
        await new Promise<void>((resolve) => {
          releaseAdd = resolve;
          target.set({ siteId: "twitch", roomId: "beta" });
        });
      }
      followedRows.update((current) => [
        { siteId, roomId, userName, liveStatus: null, tagIds: groupId ? [groupId] : [] },
        ...current.filter(
          (item) => item.siteId !== siteId || item.roomId !== roomId,
        ),
      ]);
      record(`add-finished:${roomId}`);
    },
    remove: async (siteId, roomId) => {
      record(`remove:${siteId}:${roomId}`);
      followedRows.update((current) =>
        current.filter(
          (item) => item.siteId !== siteId || item.roomId !== roomId,
        ),
      );
    },
    listTags: async () => tags(),
    saveTag: async (name, id) => {
      const tag = { id: id ?? name, name };
      tags.update((current) => [...current, tag]);
      return tag;
    },
    removeTag: async () => {},
    setTags: async () => {},
    refreshStatuses: async () => ({ attempted: 0, refreshed: 0 }),
  };

  return (
    <View class="min-h-0 flex-1 flex-col">
      <View class="flex-row items-center gap-2 border-b border-border px-5 py-2">
        <Text
          testID="live-follow-test-calls"
          class="min-w-0 flex-1 text-sm text-muted-foreground"
        >
          {calls().join(" || ")}
        </Text>
        <Button
          label="挂起关注"
          size="sm"
          testID="live-follow-test-hold-add"
          onPress={() => holdAdd.set(true)}
        />
        <Button
          label="释放关注"
          size="sm"
          testID="live-follow-test-release-add"
          onPress={() => {
            releaseAdd?.();
            releaseAdd = null;
          }}
        />
        <Button
          label="切换 AcFun"
          size="sm"
          testID="live-follow-test-switch-acfun"
          onPress={() =>
            target.set({
              siteId: "acfun",
              roomId: "https://live.acfun.cn/live/23682490",
            })
          }
        />
        <If when={holdSwitch}>
          <Button label="资料加载失败" size="sm" onPress={() => finishRoomLoad?.(false)} />
          <Button label="资料加载成功" size="sm" onPress={() => finishRoomLoad?.(true)} />
        </If>
      </View>

      <LiveRoomView
        api={api}
        follows={follows}
        target={() => target()}
        onOpenRoom={target.set}
        onBack={() => {}}
      />
    </View>
  );
}

mount(() => <TestEntry />);
