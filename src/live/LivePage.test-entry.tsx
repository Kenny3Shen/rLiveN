import { host, mount, signal, Text, View } from "nsh";
import { LivePage } from "./LivePage";
import type {
  LiveApi,
  LiveRoomItem,
  LiveRoomSession,
  LiveRoomTarget,
  LiveSiteId,
} from "./types";

const SITE_LABELS: Record<LiveSiteId, string> = {
  twitch: "Twitch",
  youtube: "YouTube",
  douyu: "斗鱼",
  huya: "虎牙",
  douyin: "抖音",
  acfun: "AcFun",
  bilibili: "B站",
};

function roomFor(siteId: LiveSiteId, page: number): LiveRoomItem {
  return {
    roomId: `${siteId}-${page}`,
    title: `${SITE_LABELS[siteId]} 直播 ${page}`,
    userName: `${SITE_LABELS[siteId]} 主播`,
    cover: "",
    online: 0,
    liveStatus: false,
  };
}

function sessionFor(target: LiveRoomTarget): LiveRoomSession {
  return {
    room: {
      roomId: target.roomId,
      title: `${SITE_LABELS[target.siteId]} 房间 ${target.roomId}`,
      userName: `${SITE_LABELS[target.siteId]} 主播`,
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
  const params = host.params as { externalRoom?: boolean };
  const target = signal<LiveRoomTarget | null>(
    params.externalRoom ? { siteId: "bilibili", roomId: "external" } : null,
  );
  const calls = signal<string[]>([]);

  function record(call: string) {
    calls.update((current) => [...current, call]);
  }

  const api: LiveApi = {
    browse: async (siteId, keyword, page) => {
      record(`browse:${siteId}:${keyword ?? ""}:${page}`);
      return { items: [roomFor(siteId, page)], hasMore: false };
    },
    categories: async (siteId) => {
      record(`categories:${siteId}`);
      return [
        {
          id: "game",
          name: "游戏",
          children: [{ id: "all", name: "全部游戏", parentId: "game" }],
        },
      ];
    },
    categoryRooms: async (siteId, category, page) => {
      record(`category:${siteId}:${category.id}:${page}`);
      return { items: [roomFor(siteId, page)], hasMore: false };
    },
    openRoom: async (roomTarget) => {
      record(`open:${roomTarget.siteId}:${roomTarget.roomId}`);
      return sessionFor(roomTarget);
    },
    closeRoom: () => {},
    recordWatch: async (siteId, room) => {
      record(`watch:${siteId}:${room.roomId}`);
    },
  };

  return (
    <View class="min-h-0 flex-1 flex-col">
      <Text testID="live-test-calls" class="px-5 py-2 text-sm text-muted-foreground">
        {calls().join(" || ")}
      </Text>
      <LivePage
        api={api}
        target={target()}
        onOpen={(next) => target.set(next)}
        onBack={() => target.set(null)}
      />
    </View>
  );
}

mount(() => <TestEntry />);
