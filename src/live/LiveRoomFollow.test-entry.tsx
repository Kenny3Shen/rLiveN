import { mount, signal, Text, View } from "nsh";
import { Button } from "../ui";
import type { AnchorFollowApi, AnchorFollowItem } from "../follow/types";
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
  const target = signal<LiveRoomTarget>({
    siteId: "twitch",
    roomId: "https://www.twitch.tv/alias",
  });
  const openedRoom = signal("");
  const followedRows = signal<AnchorFollowItem[]>([
    { siteId: "twitch", roomId: "100", userName: "主播甲", liveStatus: null, tagIds: [] },
  ]);
  const calls = signal<string[]>([]);
  const holdAdd = signal(false);
  let releaseAdd: (() => void) | null = null;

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
    closeRoom: () => {},
    recordWatch: async () => {},
  };

  const follows: AnchorFollowApi = {
    list: async () => {
      record(`list:${openedRoom()}`);
      return [...followedRows()];
    },
    add: async (siteId, roomId, userName) => {
      record(`add:${siteId}:${roomId}:${userName}`);
      if (holdAdd()) {
        holdAdd.set(false);
        await new Promise<void>((resolve) => {
          releaseAdd = resolve;
        });
      }
      followedRows.update((current) => [
        { siteId, roomId, userName, liveStatus: null, tagIds: [] },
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
    listTags: async () => [],
    saveTag: async (name, id) => ({ id: id ?? name, name }),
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
          label="切换主播"
          size="sm"
          testID="live-follow-test-switch-target"
          onPress={() => target.set({ siteId: "twitch", roomId: "beta" })}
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
      </View>

      <LiveRoomView
        api={api}
        follows={follows}
        target={() => target()}
        onBack={() => {}}
      />
    </View>
  );
}

mount(() => <TestEntry />);
