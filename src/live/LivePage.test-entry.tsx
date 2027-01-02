import { host, mount, setColorScheme, signal, Text, View } from "nsh";
import { createLiveBrowseSession, LivePage } from "./LivePage";
import type {
  LiveApi,
  LiveRoomItem,
  LiveRoomPage,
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
  const params = host.params as {
    followSystemTheme?: boolean;
    externalRoom?: boolean;
    infinite?: boolean;
    hot?: boolean;
    cover?: string;
    appendDelay?: number;
    openDelay?: number;
    categoriesDelay?: number;
    browseDelay?: number;
    categoryNames?: string[];
    cachedStartup?: boolean;
    cacheDelay?: number;
    failBrowseOnce?: boolean;
    prefetch?: boolean;
    preview?: boolean;
  };
  if (params.followSystemTheme) setColorScheme("system");
  const target = signal<LiveRoomTarget | null>(
    params.externalRoom ? { siteId: "bilibili", roomId: "external" } : null,
  );
  const calls = signal<string[]>([]);
  let nextPageFailed = false;
  let browseAttempts = 0;

  function delay(milliseconds: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
  }

  function record(call: string) {
    calls.update((current) => [...current, call]);
  }

  const prefetch = params.prefetch
    ? {
        schedule(target: LiveRoomTarget) {
          record(`prefetch:schedule:${target.siteId}:${target.roomId}`);
        },
        cancel(target?: LiveRoomTarget) {
          record(target
            ? `prefetch:cancel:${target.siteId}:${target.roomId}`
            : "prefetch:cancel:*");
        },
        retain(target: LiveRoomTarget) {
          record(`prefetch:retain:${target.siteId}:${target.roomId}`);
        },
        take(_target: LiveRoomTarget) {
          return undefined;
        },
      }
    : undefined;

  function feedPage(siteId: LiveSiteId, page: number): LiveRoomPage {
    if (!params.infinite) {
      const room = roomFor(siteId, page);
      const item = { ...room, cover: params.cover ?? room.cover };
      if (params.preview) {
        const items = [item, roomFor(siteId, page + 1)].map((room) => ({ ...room, liveStatus: true, online: 12_345 }));
        return { items, hasMore: false };
      }
      return { items: [params.hot ? { ...item, online: 12_345, liveStatus: true } : item], hasMore: false };
    }
    const items = Array.from(
      { length: page === 1 ? 60 : 49 },
      (_, index) => roomFor(siteId, index + (page === 1 ? 1 : 60)),
    );
    if (params.hot) items[0] = { ...items[0], online: 12_345, liveStatus: true };
    return { items, hasMore: page === 1 };
  }

  const api: LiveApi = {
    roomPreview: params.preview ? {
      enabled: async () => true,
      open: async (_, roomId) => {
        await delay(400);
        return `preview:${roomId}`;
      },
      close: (url) => record(`close:${url}`),
    } : undefined,
    browse: async (siteId, keyword, page) => {
      record(`browse:${siteId}:${keyword ?? ""}:${page}`);
      browseAttempts += 1;
      if (params.browseDelay) await delay(params.browseDelay);
      if (params.failBrowseOnce && browseAttempts === 1) throw new Error("推荐刷新失败");
      if (page > 1 && params.appendDelay) await delay(params.appendDelay);
      return feedPage(siteId, page);
    },
    categories: async (siteId) => {
      record(`categories:${siteId}`);
      if (params.categoriesDelay) await delay(params.categoriesDelay);
      if (params.categoryNames) {
        return [{
          id: "game",
          name: "游戏",
          children: params.categoryNames.map((name, index) => ({ id: String(index + 1), name, parentId: "game" })),
        }];
      }
      return [
        {
          id: "game",
          name: "游戏",
          children: [
            { id: "0", name: "全部游戏", parentId: "game" },
            { id: "strategy", name: "策略游戏", parentId: "game", pic: "https://example.test/category.png" },
          ],
        },
        { id: "music", name: "音乐", children: [{ id: "0", name: "全部音乐", parentId: "music" }] },
      ];
    },
    categoryRooms: async (siteId, category, page) => {
      record(`category:${siteId}:${category.id}:${page}`);
      if (params.infinite && page === 2 && !nextPageFailed) {
        nextPageFailed = true;
        throw new Error("连接中断");
      }
      return feedPage(siteId, page);
    },
    openRoom: async (roomTarget) => {
      record(`open:${roomTarget.siteId}:${roomTarget.roomId}`);
      if (params.openDelay) await delay(params.openDelay);
      return sessionFor(roomTarget);
    },
    closeRoom: () => {},
    recordWatch: async (siteId, room) => {
      record(`watch:${siteId}:${room.roomId}`);
    },
  };

  const cachedRoom = { ...roomFor("bilibili", 99), roomId: "cached" };
  const recommendation = params.cachedStartup
    ? params.cacheDelay
      ? delay(params.cacheDelay).then(() => ({ items: [cachedRoom], hasMore: false }))
      : Promise.resolve({ items: [cachedRoom], hasMore: false })
    : Promise.resolve(null);
  const session = params.cachedStartup
    ? createLiveBrowseSession(api, Promise.resolve({
        theme: "dark",
        liveSites: { defaultSite: "bilibili", disabledSiteIds: [] },
        recommendations: recommendation,
        liveRoomPrefetchEnabled: false,
        liveStartNotificationsEnabled: false,
        iptvEntryVisible: false,
        videoEntryVisible: false,
      }))
    : undefined;

  return (
    <View testID="live-test-shell" class="min-h-0 flex-1 flex-col bg-background">
      <Text testID="live-test-calls" class="px-5 py-2 text-sm text-muted-foreground">
        {calls().join(" || ")}
      </Text>
      <LivePage
        api={api}
        session={session}
        prefetch={prefetch}
        target={target()}
        onOpen={(next) => {
          prefetch?.retain(next);
          target.set(next);
        }}
        onBack={() => target.set(null)}
      />
    </View>
  );
}

mount(() => <TestEntry />);
