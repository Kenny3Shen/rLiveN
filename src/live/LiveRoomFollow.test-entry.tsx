import { host, mount, setColorScheme, signal, Text, View } from "nsh";
import { Button } from "../ui";
import type { AnchorFollowApi, AnchorFollowItem, AnchorTag } from "../follow/types";
import { LiveRoomView } from "./LiveRoomView";
import { createLiveRoomPrefetch } from "./liveRoomPrefetch";
import type {
  LiveApi,
  LivePreparedRoom,
  LiveRoomSession,
  LiveRoomTarget,
} from "./types";

type PrepareStep = {
  outcome: "success" | "fail";
  afterMs: number;
};

function preparePlanFrom(value: unknown): Record<string, PrepareStep[]> {
  if (value === null || typeof value !== "object") return {};
  const plan: Record<string, PrepareStep[]> = {};
  for (const [roomId, rawSteps] of Object.entries(
    value as Record<string, unknown>,
  )) {
    if (!Array.isArray(rawSteps)) continue;
    const steps: PrepareStep[] = [];
    for (const rawStep of rawSteps) {
      if (rawStep === null || typeof rawStep !== "object") continue;
      const step = rawStep as Record<string, unknown>;
      const afterMs = Number(step.afterMs);
      if (
        (step.outcome === "success" || step.outcome === "fail") &&
        Number.isFinite(afterMs) &&
        afterMs >= 0
      ) {
        steps.push({ outcome: step.outcome, afterMs });
      }
    }
    plan[roomId] = steps;
  }
  return plan;
}

function canonicalRoom(input: string): { roomId: string; userName: string } {
  if (input.includes("acfun.cn/live/")) {
    return { roomId: "23682490", userName: "AcFun 主播" };
  }
  if (input === "300") return { roomId: "300", userName: "主播丙" };
  if (input === "400") return { roomId: "400", userName: "主播丁" };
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
  const delayFirstRead = host.params?.delayFirstRead === true;
  const hoverPreparation = host.params?.hoverPreparation === true;
  const removeDelayMs = Number(host.params?.removeDelayMs ?? 0);
  const failRemove = host.params?.failRemove === true;
  const appearance = host.params?.appearance;
  if (appearance === "light" || appearance === "dark") setColorScheme(appearance);
  const target = signal<LiveRoomTarget>({
    siteId: "twitch",
    roomId: "https://www.twitch.tv/alias",
  });
  const openedRoom = signal("");
  const followedRows = signal<AnchorFollowItem[]>([
    { siteId: "twitch", roomId: "100", userName: "主播甲", liveStatus: hoverPreparation ? true : null, tagIds: [] },
    ...(holdSwitch
      ? [{ siteId: "twitch" as const, roomId: "200", userName: "主播乙", liveStatus: null, tagIds: [] }]
      : []),
    ...(hoverPreparation
      ? [
          { siteId: "twitch" as const, roomId: "200", userName: "主播乙", liveStatus: true, tagIds: [] },
          { siteId: "twitch" as const, roomId: "300", userName: "主播丙", liveStatus: false, tagIds: [] },
          { siteId: "twitch" as const, roomId: "400", userName: "主播丁", liveStatus: true, tagIds: [] },
        ]
      : []),
  ]);
  const calls = signal<string[]>([]);
  const tags = signal<AnchorTag[]>([]);
  const holdAdd = signal(false);
  const prefetchEnabled = signal(true);
  const preparePlan = preparePlanFrom(host.params?.preparePlan);
  const prepareCounts = new Map<string, number>();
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
    roomPreparation: holdSwitch || hoverPreparation ? {
      prepare: async (roomTarget) => {
        if (holdSwitch) {
          const switching = roomTarget.roomId === "200";
          if (switching) {
            const success = await new Promise<boolean>((resolve) => { finishRoomLoad = resolve; });
            if (!success) throw new Error("无法取得测试主播资料");
          }
          return { room: sessionFor(roomTarget).room, playbackToken: switching ? "test-play" : null };
        }

        const room = canonicalRoom(roomTarget.roomId);
        const count = (prepareCounts.get(room.roomId) ?? 0) + 1;
        prepareCounts.set(room.roomId, count);
        if (room.roomId === "100") {
          record(`prepare:100:${count}`);
          return { room: sessionFor(roomTarget).room, playbackToken: null };
        }

        const token = `hover-token-${room.roomId}-${count}`;
        const steps = preparePlan[room.roomId] ?? [];
        const step = steps[count - 1] ?? { outcome: "success" as const, afterMs: 500 };
        record(`prepare:${room.roomId}:${count}`);
        return new Promise<LivePreparedRoom>((resolve, reject) => {
          setTimeout(() => {
            if (step.outcome === "fail") {
              record(`prepare-fail:${room.roomId}:${count}`);
              reject(new Error("悬停准备失败"));
              return;
            }
            resolve({
              room: sessionFor(roomTarget).room,
              playbackToken: token,
            });
          }, step.afterMs);
        });
      },
      play: (token, roomTarget) => {
        if (holdSwitch) return new Promise<LiveRoomSession>(() => {});
        const room = canonicalRoom(roomTarget.roomId);
        record(`play:${token}:${room.roomId}`);
        return Promise.resolve(sessionFor({ ...roomTarget, roomId: room.roomId }));
      },
      discard: (token) => {
        if (hoverPreparation) record(`discard:${token}`);
      },
    } : undefined,
    closeRoom: () => {},
    recordWatch: async () => {},
  };

  const prefetch = createLiveRoomPrefetch(api.roomPreparation, prefetchEnabled);
  const follows: AnchorFollowApi = {
    list: async () => {
      record(`list:${openedRoom()}`);
      if (delayFirstRead && openedRoom() === "100") {
        await new Promise<void>((resolve) => setTimeout(resolve, 2_000));
        record("list-finished:100");
      }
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
      if (Number.isFinite(removeDelayMs) && removeDelayMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, removeDelayMs));
      }
      if (failRemove) throw new Error("模拟取消失败");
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
    refreshStatuses: async () => ({ attempted: 1, refreshed: 1 }),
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
        <If when={hoverPreparation}>
          <Button label="关闭预取" testID="live-follow-test-disable-prefetch" onPress={() => prefetchEnabled.set(false)} />
        </If>
      </View>

      <LiveRoomView
        api={api}
        prefetch={prefetch}
        follows={follows}
        target={() => target()}
        onOpenRoom={(next) => {
          prefetch.retain(next);
          target.set(next);
        }}
        onBack={() => {}}
      />
    </View>
  );
}

mount(() => <TestEntry />);
