import { expect, open, test, type LayoutTreeNode } from "nsh/test";
import type { NativeRecordingItem, VideoSearchFilters } from "rlive-native";

const desktop = { platform: "windows", width: 1280, height: 720, clock: {} } as const;
const minimumWindow = { ...desktop, width: 960, height: 600 };
const transitionCover = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='54'%3E%3Crect width='96' height='54' fill='skyblue'/%3E%3C/svg%3E";
const baseNativeModules = {
  "AppStorage.initialize": () => undefined,
  "Accounts.getProfile": async () => ({ status: "none", hasCookie: false }),
  "BilibiliTv.getProfile": async () => ({ status: "none", hasToken: false }),
  "AnchorFollows.list": async () => [],
  "AnchorFollows.listTags": async () => [],
  "AnchorFollows.refreshStatuses": async () => ({ attempted: 0, refreshed: 0, started: [] }),
  "Iptv.listFavoriteLibrary": async () => ({ favorites: [], groups: [] }),
  "Iptv.loadPlaylist": async () => [],
  "Recording.active": [],
  "Recording.pollAutoTargets": async () => [],
  "VideoDownloads.list": async () => [],
  "Settings.getStartupPreferences": async () => { throw new Error("未提供启动快照"); },
  "Settings.getStartupRecommendations": async () => null,
  "Settings.getTheme": async () => "system",
  "Settings.setTheme": async () => undefined,
  "Settings.getDisabledSiteIds": async () => [],
  "Settings.getIptvEntryVisible": async () => true,
  "Settings.getLiveStartNotificationsEnabled": async () => false,
  "Settings.getIptvCustomM3uUrl": async () => null,
  "Settings.getProxySettings": async () => ({ mode: "auto", address: null }),
  "Settings.setProxySettings": async () => undefined,
  "Settings.getQualityLevel": async () => "high",
  "Settings.getVideoRecommendApi": async () => "app",
  "Settings.getBlockedVideoAuthors": async () => [],
  "Settings.setQualityLevel": async (level: string) => level,
  "Settings.getLiveSitePreferences": async () => ({ defaultSite: "bilibili", disabledSiteIds: [] }),
  "Settings.getVideoEntryVisible": async () => true,
  "Live.browse": async () => ({ items: [], hasMore: false }),
  "Live.categories": async () => [],
  "Video.browse": async () => ({ items: [], hasMore: false }),
  "Video.searchSuggestions": async () => [],
  "VideoLibrary.videoFavoriteList": async () => [],
  "VideoLibrary.videoFavoriteGroups": async () => [],
  "VideoLibrary.videoFollowList": async () => [],
  "VideoLibrary.videoFollowGroupList": async () => [],
  "Video.timelinePreview": async () => ({ images: [], times: [], columns: 0, rows: 0, width: 0, height: 0 }),
  "History.historyList": async () => [],
  "History.historyRemove": async () => undefined,
  "History.historyClear": async () => undefined,
  "History.videoHistoryList": async () => [],
  "History.videoHistoryRemove": async () => undefined,
  "History.videoHistoryClear": async () => undefined,
  "History.danmakuSendHistoryListAll": async () => [],
  "History.danmakuSendHistoryClearAll": async () => undefined,
};

test("启动清理旧版直播线路记忆，不影响搜索历史", async () => {
  const legacyKey = "rlive-playback-line-preferences";
  const app = await open("./App.tsx", {
    ...desktop,
    storage: { [legacyKey]: '[{"sourceId":"second"}]', live_search_history: '["直播"]' },
    modules: { "rlive-native": baseNativeModules },
  });
  await app.waitUntil(() => app.storage()[legacyKey] === undefined);
  expect(app.storage().live_search_history).toBe('["直播"]');
});

async function checkStartupPreferences(platform: "android" | "windows") {
  let snapshots = 0;
  let individualReads = 0;
  const cacheReads: string[] = [];
  const requests: string[] = [];
  const room = { roomId: "cached", title: "历史推荐", userName: "主播", online: 1, cover: "" };
  const readFlag = async () => { individualReads++; return true; };
  const app = await open("./App.tsx", {
    platform, clock: {},
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Settings.getStartupPreferences": async (defer: boolean) => {
          if (!defer) throw new Error("启动偏好不应等待推荐缓存");
          snapshots++;
          return {
            theme: "dark", liveSites: { defaultSite: "huya", disabledSiteIds: ["bilibili"] },
            liveRoomPrefetchEnabled: false, liveStartNotificationsEnabled: false,
            iptvEntryVisible: false, videoEntryVisible: false,
          };
        },
        "Settings.getStartupRecommendations": async (site: string) => {
          cacheReads.push(site);
          return { items: [room], hasMore: false };
        },
        "Settings.getTheme": async () => { individualReads++; return "system"; },
        "Settings.getLiveRoomPrefetchEnabled": readFlag,
        "Settings.getLiveStartNotificationsEnabled": readFlag,
        "Settings.getIptvEntryVisible": readFlag,
        "Settings.getVideoEntryVisible": readFlag,
        "Live.browse": async (site: string) => {
          requests.push(site);
          return { items: [{ ...room, roomId: "fresh", title: "实时推荐" }], hasMore: false };
        },
      },
    },
  });
  await app.waitFor("id:live-room-card-huya-fresh");
  expect(app.shows("id:live-room-card-huya-cached")).toBe(false);
  expect(requests.join(",")).toBe("huya");
  expect(cacheReads.join(",")).toBe("huya");
  expect(snapshots).toBe(1);
  expect(individualReads).toBe(0);
  if (platform === "windows") {
    expect(app.shows("id:nav-iptv")).toBe(false);
    expect(app.shows("id:nav-video")).toBe(false);
    expect(app.shows("id:nav-live")).toBe(true);
  }
}

async function checkStartupFallback(platform: "android" | "windows") {
  let reads = 0;
  const requests: string[] = [];
  const app = await open("./App.tsx", {
    platform, clock: {},
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Settings.getStartupPreferences": async () => { throw new Error("设置格式不兼容"); },
        "Settings.getLiveSitePreferences": async () => {
          reads++;
          return { defaultSite: "douyu", disabledSiteIds: ["bilibili"] };
        },
        "Live.browse": async (site: string) => {
          requests.push(site);
          return { items: [], hasMore: false };
        },
      },
    },
  });
  await app.waitUntil(() => requests.length > 0);
  expect(reads).toBe(1);
  expect(requests.join(",")).toBe("douyu");
}

for (const platform of ["android", "windows"] as const) {
  test(platform + " 首屏复用一次启动偏好，用对应平台的实时推荐替换缓存", () => checkStartupPreferences(platform));
  test(platform + " 启动偏好读取失败时使用单项平台设置", () => checkStartupFallback(platform));
}

test("首次切站并行读取各平台推荐缓存，切回时复用在途请求和最新列表", async () => {
  const reads: string[] = [];
  const requests: string[] = [];
  const release = new Map<string, () => void>();
  const page = (roomId: string) => ({
    items: [{ roomId, title: roomId, userName: "主播", online: 1, cover: "" }], hasMore: false,
  });
  const app = await open("./App.tsx", {
    ...desktop,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Settings.setDefaultLiveSite": async () => undefined,
        "Settings.getStartupRecommendations": async (site: string) => {
          reads.push(site);
          return page(site + "-cached");
        },
        "Live.browse": async (site: string) => {
          requests.push(site);
          await new Promise<void>((resolve) => release.set(site, resolve));
          return page(site + "-fresh");
        },
      },
    },
  });
  await app.waitFor("id:live-room-card-bilibili-bilibili-cached");
  await app.press("id:live-site-douyu");
  await app.waitFor("id:live-room-card-douyu-douyu-cached");
  await app.press("id:live-site-bilibili");
  await app.keyboard.press("f5");
  release.get("bilibili")!();
  await app.waitFor("id:live-room-card-bilibili-bilibili-fresh");
  release.get("douyu")!();
  await app.press("id:live-site-douyu");
  await app.waitFor("id:live-room-card-douyu-douyu-fresh");
  expect(reads).toEqual(["bilibili", "douyu"]);
  expect(requests).toEqual(reads);
}, 15_000);

test("Cookie 失效从设置圆点定位到账号，更新和退出逐个平台解除提醒", async () => {
  let renewed = false;
  let removed = false;
  let holdCheck = false;
  let releaseCheck: (() => void) | undefined;
  const app = await open("./App.tsx", {
    ...minimumWindow,
    reducedMotion: true,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Accounts.getProfile": async (site: string) => {
          if (site === "bilibili") {
            if (renewed) return { status: "valid", hasCookie: true };
            if (holdCheck) await new Promise<void>((resolve) => { releaseCheck = resolve; });
            return { status: "expired", hasCookie: true };
          }
          if (site === "huya") return { status: removed ? "none" : "expired", hasCookie: !removed };
          if (site === "douyin") return { status: "unknown", hasCookie: true };
          throw new Error("暂时无法读取");
        },
        "Accounts.saveCookie": async (site: string) => { renewed = site === "bilibili"; },
        "Accounts.clearCookie": async (site: string) => { removed = site === "huya"; },
      },
    },
  });
  const description = "Cookie 已失效：哔哩哔哩、虎牙直播";
  await app.waitUntil(() => app.accessibility("id:nav-settings")?.description === description);
  expect(app.shows("id:nav-settings-badge-dot")).toBe(true);
  expect(app.shows("id:nav-update")).toBe(false);
  await app.press("id:nav-settings");
  await app.type("id:settings-search", "失效");
  await app.waitFor("id:settings-account-expired-badge >> text:Cookie 已失效");
  expect(app.accessibility("id:settings-open-account")?.description).toBe(description);
  expect(app.layout("id:settings-account-expired-badge")?.clipped).toBe(false);
  holdCheck = true;
  await app.press("id:settings-open-account");
  await app.waitUntil(() => releaseCheck !== undefined);
  await app.waitFor("id:account-huya-status >> text:登录已失效");
  await app.press("id:account-bilibili-manual");
  await app.type("id:account-bilibili-cookie-input", "模拟输入");
  await app.press("id:account-dialog-submit");
  await app.waitFor("text:Web 已登录");
  releaseCheck?.();
  await app.wait(50);
  expect(app.accessibility("id:nav-settings")?.description).toBe("Cookie 已失效：虎牙直播");
  await app.press("id:account-huya-clear");
  await app.press("id:account-dialog-submit");
  await app.waitFor("id:account-huya-status >> text:未登录");
  await app.waitFor("id:nav-settings-badge-dot", { state: "gone" });
  await app.press("id:settings-account-back");
  await app.waitFor("id:settings-open-account");
  expect(app.shows("id:settings-account-expired-badge")).toBe(false);
});

test("Cookie 复查只检查已保存的登录，暂时无法验证时不显示失效徽标", async () => {
  const checks: string[] = [];
  let expired = false;
  const app = await open("./App.tsx", {
    ...desktop,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Accounts.getProfile": async (site: string) => {
          checks.push(site);
          return site === "douyin"
            ? { hasCookie: true, status: expired ? "expired" : "unknown" }
            : { hasCookie: false, status: "none" };
        },
      },
    },
  });
  await app.waitUntil(() => checks.length === 4);
  await app.press("id:nav-settings");
  expect(app.shows("id:nav-settings-badge-dot")).toBe(false);
  expect(app.shows("id:settings-account-expired-badge")).toBe(false);
  expired = true;
  await app.clock!.fastForward(3_600_000);
  await app.waitFor("id:nav-settings-badge-dot");
  await app.waitFor("id:settings-account-expired-badge");
  expect(checks.slice(4)).toEqual(["douyin"]);
});

const updateDialog = "id:update-dialog";
const updateButton = "id:nav-update";
const later = "role:button[稍后]";
const skipUpdate = "role:button[此版本不再提示]";

test("更新弹窗可稍后关闭，从主题按钮上方重新打开并下载或重启", async () => {
  let downloads = 0;
  let restarts = 0;
  const app = await open("./App.tsx", {
    ...minimumWindow,
    modules: {
      "rlive-native": baseNativeModules,
      "nsh/updater": {
        checkForPackage: async () => null,
        checkForUpdate: async () => ({
          version: "1.3.0", url: "https://example.test/rLiveN.zip", canInstall: true, shell: false,
          notes: "## 播放改进\n\n[详情](https://example.test)\n\n" + "- **修复**直播播放问题\n".repeat(30) + "\n公告末尾",
        }),
        downloadUpdate: async () => {
          if (++downloads === 1) throw new Error("测试下载失败");
        },
        installAndRestart: async () => { restarts++; },
      },
    },
  });

  await app.waitFor(updateDialog);
  await app.waitFor("text:可更新至 1.3.0。");
  await app.waitFor("text:更新公告");
  await app.waitFor("text:播放改进");
  const scroll = app.layout("id:update-notes")!;
  expect(scroll.height).toBeGreaterThan(0);
  expect(scroll.height).toBeLessThanOrEqual(256);
  expect(app.layout(later)?.clipped).toBe(false);
  await app.scroll("id:update-notes", 2000);
  await app.waitFor("text:公告末尾");
  await app.press(later);
  await app.waitFor(updateDialog, { state: "gone" });
  expect(app.storage()["updates.skippedNotice"]).toBe(undefined);
  const upgrade = app.layout(updateButton)!;
  expect(upgrade.y + upgrade.height + 8).toBe(app.layout("id:appearance-toggle")?.y);
  await app.press(updateButton);
  await app.waitFor(updateDialog);
  await app.keyboard.press("enter");
  await app.waitFor(updateDialog, { state: "gone" });
  await app.press(updateButton);
  await app.keyboard.press("escape");
  await app.waitFor(updateDialog, { state: "gone" });
  await app.press(updateButton);
  await app.press("role:button[下载更新]");
  await app.waitFor("text:测试下载失败");
  expect(app.shows("id:update-notes")).toBe(true);
  await app.press("role:button[下载更新]");
  await app.waitFor("role:button[重启安装]");
  expect(restarts).toBe(0);
  await app.press("role:button[重启安装]");
  expect(restarts).toBe(1);
}, 15_000);

test("更新跳过偏好跨启动生效，仍可手动打开，同版本较新的 OTA 构建会提示", async () => {
  const start = (build: number, storage: Record<string, string> = {}) => open("./App.tsx", {
    ...minimumWindow,
    storage,
    reducedMotion: true,
    modules: {
      "rlive-native": baseNativeModules,
      "nsh/updater": { checkForPackage: async () => ({
        version: "1.3.0", build, notes: build === 7 ? "  \n" : "**优化窗口背景**",
      }) },
    },
  });
  const first = await start(7);
  await first.waitFor(updateDialog);
  expect(first.shows("id:update-notes")).toBe(false);
  expect(first.layout("id:update-dialog-status")).toMatchObject({ x: 289, width: 382, clipped: false });
  await first.press(skipUpdate);
  await first.waitFor(updateDialog, { state: "gone" });
  const saved = first.storage();
  expect(saved["updates.skippedNotice"]).toBe("package:1.3.0:7");

  const reopened = await start(7, saved);
  await reopened.waitFor(updateButton);
  expect(reopened.shows(updateDialog)).toBe(false);
  await reopened.press(updateButton);
  await reopened.waitFor("role:button[下载更新]");
  expect(reopened.shows(skipUpdate)).toBe(false);

  const newer = await start(8, saved);
  await newer.waitFor(updateDialog);
  await newer.waitFor("text:优化窗口背景");
  expect(newer.shows(skipUpdate)).toBe(true);
}, 15_000);

test("没有更新时不增加升级入口，Android 发现更新仍使用通知", async () => {
  const desktopApp = await open("./App.tsx", {
    ...minimumWindow,
    modules: {
      "rlive-native": baseNativeModules,
      "nsh/updater": { checkForPackage: async () => null, checkForUpdate: async () => null },
    },
  });
  await desktopApp.waitFor("id:appearance-toggle");
  expect(desktopApp.shows(updateButton)).toBe(false);
  expect(desktopApp.shows(updateDialog)).toBe(false);

  const mobileApp = await open("./App.tsx", {
    platform: "android",
    modules: {
      "rlive-native": baseNativeModules,
      "nsh/updater": { checkForPackage: async () => ({ version: "1.3.0", build: 7 }) },
    },
  });
  await mobileApp.waitFor("id:update-available-info");
  expect(mobileApp.shows(updateButton)).toBe(false);
  expect(mobileApp.shows(updateDialog)).toBe(false);
}, 15_000);

function openRoomTransitions(reducedMotion = false, cover = transitionCover, storage?: Record<string, string>) {
  const room = { siteId: "bilibili", roomId: "123", title: "共享过渡", userName: "测试主播", online: 1, cover, liveStatus: true };
  const otherRoom = { ...room, roomId: "456", userName: "另一位主播" };
  return open("./App.tsx", {
    ...desktop,
    reducedMotion,
    storage,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Live.browse": async () => ({ items: [room], hasMore: false }),
        "Live.prepareRoom": async (_site: string, id: string) => ({
          room: { ...(id === otherRoom.roomId ? otherRoom : room), liveStatus: false }, playbackToken: null,
        }),
        "AnchorFollows.list": async () => [room, otherRoom].map((item) => ({ ...item, tagIds: [], face: cover })),
        "History.historyList": async () => [{ ...room, watchedAt: Date.now() }],
        "ImageCache.source": async (url: string) => url,
      },
    },
  });
}

const videoTransitionCover = "https://example.test/video-cover.jpg";

async function openVideoTransitions(options: {
  reducedMotion?: boolean;
  cover?: string;
  holdDetail?: boolean;
  failDetail?: boolean;
} = {}) {
  const cover = options.cover ?? videoTransitionCover;
  const card = {
    id: "BV1transition", kind: "ugc", siteId: "bilibili", title: "点播共享过渡",
    cover, author: "测试作者", duration: 90,
  };
  let detailStarted = false;
  let releaseDetail = () => {};
  let holdDetail = Boolean(options.holdDetail);
  const app = await open("./App.tsx", {
    ...desktop,
    reducedMotion: options.reducedMotion ?? false,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Video.browse": async (_site: string, section: string) => ({
          items: [{
            ...card,
            id: section === "search" ? "BV1search" : card.id,
            title: section === "search" ? "搜索共享视频" : card.title,
          }],
          hasMore: false,
        }),
        "Video.detail": async (_kind: string, id: string) => {
          if (options.failDetail) throw new Error("资料加载失败");
          if (holdDetail) {
            holdDetail = false;
            detailStarted = true;
            await new Promise<void>((resolve) => { releaseDetail = resolve; });
          }
          return {
            ...card, id, description: "", related: [],
            parts: [
              { id: "1", cid: 1, title: "正片", duration: 90 },
              { id: "2", cid: 2, title: "花絮", duration: 30 },
            ],
          };
        },
        "Video.open": async (_kind: string, id: string) => ({
          sessionId: id, url: `https://example.test/${id}.mp4`, qualities: [], quality: "0",
        }),
        "Video.close": () => undefined,
        "Video.searchZones": async () => [],
        "Video.comments": async () => ({ items: [], hasMore: false }),
        "Video.playerMeta": async () => ({ subtitles: [], chapters: [] }),
        "Video.danmaku": async () => ({ items: [] }),
        "Video.sidebarStats": async () => ({}),
        "LiveDanmakuSend.status": async () => ({ available: false }),
        "VideoLibrary.videoHistoryGet": async () => null,
        "History.videoHistoryList": async () => [{
          kind: "ugc", oid: card.id, title: "历史共享视频", cover, author: "测试作者",
          partTitle: "正片", bvid: "", cid: 1, epId: "", aid: "", partId: "",
          progress: 20, duration: 90, watchedAt: Date.now(),
        }],
        "ImageCache.source": async (url: string) => url,
      },
    },
  });
  return {
    app,
    detailStarted: () => detailStarted,
    releaseDetail: () => releaseDetail(),
  };
}

async function expectVideoReturn(app: Awaited<ReturnType<typeof openVideoTransitions>>["app"], card: string, source?: string) {
  await app.waitFor("id:video-return-image");
  expect(app.layout("id:video-return-image")?.clipped).toBe(false);
  if (source) {
    expect(app.viewStyle(source)?.opacity).toBe(0);
    const { x, y, width, height } = app.layout(source)!;
    expect(app.layout("id:video-return-image")).toMatchObject({ x, y, width, height });
  }
  await app.clock!.runFor(300);
  if (source) expect(app.viewStyle(source)?.opacity ?? 1).toBe(1);
  expect(app.layout("id:video-return-image-start")).toBe(null);
  expect(app.layout("id:video-return-image")).toBe(null);
  expect(app.shows(card)).toBe(true);
}

test("点播封面从推荐、搜索和历史进入并返回，资料到达后仍保留封面至媒体推进", async () => {
  const { app, detailStarted, releaseDetail } = await openVideoTransitions({ holdDetail: true });
  await app.clock!.pause();
  await app.press("id:nav-video");
  const card = "label:打开 点播共享过渡";
  await app.waitFor(card);
  const opening = app.press(card);
  await app.waitUntil(detailStarted);
  expect(app.layout("id:video-entry-cover")).not.toBe(null);
  expect(app.layout("id:video-entry-cover-bounds")?.clipped).toBe(false);
  releaseDetail();
  await opening;
  await app.waitFor("id:seekable-video");
  expect(app.layout("id:video-entry-cover")).not.toBe(null);
  await app.clock!.runFor(400);
  await app.press("role:button[返回]");
  await app.waitFor(card);
  await expectVideoReturn(app, card, "id:video-catalog-cover:ugc:BV1transition");

  await app.press("id:video-search-open");
  await app.type("id:video-search-input", "共享");
  await app.keyboard.press("enter");
  const search = "label:打开 搜索共享视频";
  await app.waitFor(search);
  await app.press(search);
  await app.waitFor("id:video-entry-cover");
  await app.clock!.runFor(300);
  await app.press("role:button[返回]");
  await app.waitFor(search);
  expect(app.value("id:video-search-input")).toBe("共享");
  await expectVideoReturn(app, search, "id:video-catalog-cover:ugc:BV1search");

  await app.press("id:nav-history");
  await app.press("id:history-tab-video");
  const history = "label:继续观看 历史共享视频";
  await app.waitFor(history);
  await app.press(history);
  await app.waitFor("id:video-entry-cover");
  await app.clock!.runFor(300);
  await app.press("role:button[返回]");
  await app.waitFor(history);
  await expectVideoReturn(app, history);
});

test("点播封面快速返回时不播放回程，随后成功打开仍可使用共享过渡", async () => {
  const { app, detailStarted, releaseDetail } = await openVideoTransitions({ holdDetail: true });
  await app.clock!.pause();
  await app.press("id:nav-video");
  const card = "label:打开 点播共享过渡";
  await app.waitFor(card);
  const opening = app.press(card);
  await app.waitUntil(detailStarted);
  expect(app.layout("id:video-entry-cover")).not.toBe(null);
  const closing = app.press("role:button[返回]");
  await app.waitFor(card);
  releaseDetail();
  await Promise.all([opening, closing]);
  await app.clock!.runFor(16);
  expect(app.layout("id:video-entry-cover")).toBe(null);
  expect(app.layout("id:video-return-image-start")).toBe(null);
  expect(app.layout("id:video-return-image")).toBe(null);

  await app.press(card);
  await app.waitFor("id:video-entry-cover");
  await app.clock!.runFor(300);
  await app.press("role:button[返回]");
  await app.waitFor(card);
  await expectVideoReturn(app, card);
});

test("点播换集后不重放旧封面，封面加载失败仍可进入播放器", async () => {
  const { app } = await openVideoTransitions();
  await app.clock!.pause();
  await app.press("id:nav-video");
  const card = "label:打开 点播共享过渡";
  await app.waitFor(card);
  await app.press(card);
  await app.waitFor("id:video-entry-cover");
  await app.clock!.runFor(300);
  await app.press("id:video-parts-2");
  await app.waitFor("id:seekable-video");
  expect(app.layout("id:video-entry-cover")).toBe(null);
  await app.press("role:button[返回]");
  await app.waitFor(card);
  expect(app.layout("id:video-return-image")).toBe(null);
  await app.failImages(videoTransitionCover);
  await app.press(card);
  await app.waitFor("id:seekable-video");
  expect(app.layout("id:video-entry-cover")).toBe(null);
});

test("无封面、资料失败和减少动态效果时不残留点播过渡图片", async () => {
  const withoutCover = await openVideoTransitions({ cover: "" });
  await withoutCover.app.clock!.pause();
  await withoutCover.app.press("id:nav-video");
  const missing = "label:打开 点播共享过渡";
  await withoutCover.app.waitFor(missing);
  await withoutCover.app.press(missing);
  await withoutCover.app.waitFor("id:video-playback");
  expect(withoutCover.app.layout("id:video-entry-cover")).toBe(null);
  await withoutCover.app.press("role:button[返回]");
  await withoutCover.app.waitFor(missing);
  expect(withoutCover.app.layout("id:video-return-image-start")).toBe(null);
  expect(withoutCover.app.layout("id:video-return-image")).toBe(null);

  const failed = await openVideoTransitions({ failDetail: true });
  await failed.app.clock!.pause();
  await failed.app.press("id:nav-video");
  await failed.app.waitFor("label:打开 点播共享过渡");
  await failed.app.press("label:打开 点播共享过渡");
  await failed.app.waitFor("视频播放失败");
  expect(failed.app.layout("id:video-entry-cover")).toBe(null);
  await failed.app.press("role:button[返回]");
  await failed.app.waitFor("label:打开 点播共享过渡");
  expect(failed.app.layout("id:video-return-image-start")).toBe(null);
  expect(failed.app.layout("id:video-return-image")).toBe(null);

  const reduced = await openVideoTransitions({ reducedMotion: true });
  await reduced.app.clock!.pause();
  await reduced.app.press("id:nav-video");
  await reduced.app.waitFor("label:打开 点播共享过渡");
  await reduced.app.press("label:打开 点播共享过渡");
  await reduced.app.waitFor("id:video-playback");
  expect(reduced.app.layout("id:video-entry-cover")).toBe(null);
  await reduced.app.press("role:button[返回]");
  await reduced.app.waitFor("label:打开 点播共享过渡");
  expect(reduced.app.layout("id:video-return-image-start")).toBe(null);
  expect(reduced.app.layout("id:video-return-image")).toBe(null);
});

test("直播、历史与关注的共享图片返回原卡片，未开播不遮挡提示", async () => {
  const app = await openRoomTransitions();
  await app.clock!.pause();
  for (const [route, card, image, source] of [
    ["live", "live-room-card-bilibili-123", "cover", "id:live-room-cover-bilibili-123"],
    ["history", "open-watch:bilibili:123", "cover", "id:watch-cover:bilibili:123"],
    ["follow", "anchor-follow-open:bilibili:123", "avatar", "id:anchor-follow-avatar:bilibili:123"],
  ]) {
    if (route !== "live") await app.press(`id:nav-${route}`);
    if (route === "follow") await app.waitFor("id:anchor-follow-avatar-image:bilibili:123");
    await app.waitFor(`id:${card}`);
    await app.press(`id:${card}`);
    await app.waitFor("id:live-room-offline");
    await app.clock!.runFor(240);
    if (image === "avatar") expect(app.viewStyle("id:room-entry-avatar")?.opacity).toBe(0);
    await app.clock!.runFor(150);
    expect(app.layout(`id:room-entry-${image}`)).toBe(null);
    await app.press("id:live-back");
    await app.waitFor(`id:${card}`);
    await app.waitFor("id:room-return-image");
    expect(app.layout("id:room-return-image")?.clipped).toBe(false);
    expect(app.viewStyle(source)?.opacity).toBe(0);
    if (route === "follow") {
      expect(app.viewStyle("id:anchor-follow-avatar:bilibili:456")?.opacity ?? 1).toBe(1);
    }
    await app.clock!.runFor(300);
    expect(app.layout("id:room-return-image")).toBe(null);
    expect(app.viewStyle(source)?.opacity ?? 1).toBe(1);
    expect(app.shows(source)).toBe(true);
  }
});

test("收起直播间右栏后返回关注页，不从已隐藏的头像位置播放回程", async () => {
  const app = await openRoomTransitions();
  await app.clock!.pause();
  await app.press("id:nav-follow");
  const avatar = "id:anchor-follow-avatar-image:bilibili:123";
  await app.waitFor(avatar);
  await app.press("id:anchor-follow-open:bilibili:123");
  await app.waitFor("id:live-room-offline");
  await app.clock!.runFor(400);
  await app.press("id:live-chat-toggle");
  await app.press("id:live-back");
  await app.waitFor("id:anchor-follow-list");
  expect(app.layout("id:room-return-image-start")).toBe(null);
  expect(app.layout("id:room-return-image")).toBe(null);
  await app.waitFor(avatar);
});

test("历史回程未结束就再次进房会立即撤销旧图片", async () => {
  const app = await openRoomTransitions();
  await app.clock!.pause();
  await app.press("id:nav-history");
  const card = "id:open-watch:bilibili:123";
  await app.waitFor(card);
  await app.press(card);
  await app.waitFor("id:live-room-offline");
  await app.press("id:live-back");
  await app.waitFor("id:room-return-image");
  await app.press(card);
  await app.waitFor("id:live-room-offline");
  expect(app.layout("id:room-return-image")).toBe(null);
  await app.clock!.runFor(400);
  await app.press("id:live-back");
  await app.waitFor("id:room-return-image");
});

test("三种来源连续往返后只保留原列表，不残留播放页和过渡图片", async () => {
  const app = await openRoomTransitions();
  await app.clock!.pause();
  for (const [route, card, list] of [
    ["live", "live-room-card-bilibili-123", "live-room-list"],
    ["history", "open-watch:bilibili:123", "history-list-watch"],
    ["follow", "anchor-follow-open:bilibili:123", "anchor-follow-list"],
  ]) {
    if (route !== "live") await app.press(`id:nav-${route}`);
    for (let turn = 0; turn < 20; turn++) {
      await app.waitFor(`id:${card}`);
      if (route === "follow") await app.waitFor("id:anchor-follow-avatar-image:bilibili:123");
      await app.press(`id:${card}`);
      await app.waitFor("id:live-room-offline");
      expect(app.count("id:live-room")).toBe(1);
      await app.clock!.runFor(400);
      await app.press("id:live-back");
      await app.waitFor("id:room-return-image");
      expect(app.count("id:room-return-image")).toBe(1);
      await app.clock!.runFor(300);
      expect(app.count(`id:${list}`)).toBe(1);
      expect(app.layout("id:live-room")).toBe(null);
      expect(app.layout("id:room-return-image-start")).toBe(null);
      expect(app.layout("id:room-return-image")).toBe(null);
    }
  }
}, 30_000);

test("历史来源记录已删除时等待一个过渡周期后释放起点图", async () => {
  const room = { siteId: "bilibili", roomId: "gone", title: "已移除", userName: "主播", cover: transitionCover };
  let removed = false;
  const app = await open("./App.tsx", {
    ...minimumWindow,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "History.historyList": async () => removed ? [] : [{ ...room, watchedAt: Date.now() }],
        "Live.prepareRoom": async () => ({ room: { ...room, liveStatus: false }, playbackToken: null }),
      },
    },
  });
  await app.clock!.pause();
  await app.press("id:nav-history");
  await app.waitFor("id:open-watch:bilibili:gone");
  await app.press("id:open-watch:bilibili:gone");
  await app.waitFor("id:live-room-offline");
  await app.clock!.runFor(400);
  removed = true;
  await app.press("id:live-back");
  await app.waitFor("id:room-return-image-start");
  await app.clock!.runFor(240);
  expect(app.layout("id:room-return-image-start")).toBe(null);
  expect(app.layout("id:room-return-image")).toBe(null);
  expect(app.shows("暂无观看记录")).toBe(true);
});

test("回程图片加载失败后立即清除共享元素且保留来源卡片", async () => {
  const cover = "https://example.test/transition-cover.jpg";
  const app = await openRoomTransitions(false, cover);
  await app.clock!.pause();
  const card = "id:open-watch:bilibili:123";
  await app.press("id:nav-history");
  await app.waitFor(card);
  await app.press(card);
  await app.waitFor("id:live-room-offline");
  await app.clock!.runFor(400);
  await app.press("id:live-back");
  await app.waitFor(card);
  expect(
    app.layout("id:room-return-image-start") ??
    app.layout("id:room-return-image"),
  ).not.toBe(null);
  await app.failImages(cover);
  await app.waitUntil(() =>
    app.layout("id:room-return-image-start") === null &&
    app.layout("id:room-return-image") === null
  );
  expect(app.shows(card)).toBe(true);
  expect(app.shows("id:watch-cover:bilibili:123")).toBe(true);
  await app.press(card);
  await app.waitFor("id:live-room-offline");
  expect(app.layout("id:room-entry-cover-bounds")).toBe(null);
  await app.press("id:live-back");
  await app.waitFor(card);
  expect(app.layout("id:room-return-image-start")).toBe(null);
  expect(app.layout("id:room-return-image")).toBe(null);
});

test("直播返回在窗口调整后缩回当前卡片", async () => {
  const app = await openRoomTransitions();
  await app.clock!.pause();
  const card = "id:live-room-card-bilibili-123";
  await app.waitFor(card);
  await app.press(card);
  await app.waitFor("id:live-room-offline");
  await app.clock!.runFor(400);
  await app.setViewport(1100, 650);
  await app.clock!.runFor(16);
  await app.press("id:live-back");
  await app.waitFor("id:room-return-image");
  const cover = app.layout("id:live-room-cover-bilibili-123")!;
  expect(app.layout("id:room-return-image")).toMatchObject({
    x: cover.x, y: cover.y, width: cover.width, height: cover.height,
  });
  await app.setViewport(960, 600);
  await app.clock!.runFor(16);
  expect(app.layout("id:room-return-image")).toBe(null);
  const source = "id:live-room-cover-bilibili-123";
  expect(app.viewStyle(source)?.opacity ?? 1).toBe(1);
  await app.press(card);
  await app.waitFor("id:live-room-offline");
  await app.clock!.runFor(300);
  await app.press("id:live-back");
  await app.waitFor("id:room-return-image");
  expect(app.viewStyle(source)?.opacity).toBe(0);
  await app.clock!.runFor(300);
  expect(app.layout("id:room-return-image")).toBe(null);
  expect(app.shows(source)).toBe(true);
  expect(app.viewStyle(source)?.opacity ?? 1).toBe(1);
});

test("进房动画未结束时返回不叠加回程图片，快速重进只返回一次", async () => {
  const app = await openRoomTransitions();
  await app.clock!.pause();
  const card = "id:live-room-card-bilibili-123";
  await app.waitFor(card);
  for (let turn = 0; turn < 2; turn++) {
    await app.press(card);
    await app.waitFor("id:live-room-page");
    await app.waitFor("id:live-room-offline");
    await app.press("id:live-back");
    await app.waitFor(card);
    expect(app.layout("id:room-return-image-start")).toBe(null);
    expect(app.layout("id:room-return-image")).toBe(null);
    expect(app.layout("id:live-room-page")).toBe(null);
    expect(app.shows("id:live-room-cover-bilibili-123")).toBe(true);
  }
});

test("直播间换房后清除原封面配对，一次返回原列表", async () => {
  const app = await openRoomTransitions();
  await app.clock!.pause();
  const card = "id:live-room-card-bilibili-123";
  await app.waitFor(card);
  await app.press(card);
  await app.waitFor("id:live-room-offline");
  await app.clock!.runFor(400);
  await app.press("id:live-room-tab-follow");
  const next = "id:live-room-follow-open:bilibili:456";
  await app.waitFor(next);
  await app.press(next);
  await app.waitFor("id:live-room-host >> text:另一位主播");
  expect(app.layout("id:room-entry-cover")).toBe(null);
  await app.press("id:live-back");
  await app.waitFor(card);
  expect(app.layout("id:live-room-page")).toBe(null);
  expect(app.layout("id:room-return-image")).toBe(null);
});

test("减少动态效果时跳过共享图片并正常返回直播列表", async () => {
  const app = await openRoomTransitions(true);
  const card = "id:live-room-card-bilibili-123";
  await app.waitFor(card);
  await app.press(card);
  await app.waitFor("id:live-room-offline");
  expect(app.layout("id:room-entry-cover")).toBe(null);
  await app.press("id:live-back");
  await app.waitFor(card);
  expect(app.layout("id:room-return-image")).toBe(null);
});

test("直播长列表返回时浮层不被虚拟列表裁剪，原卡片位置保持", async () => {
  const rooms = Array.from({ length: 32 }, (_, index) => ({
    siteId: "bilibili", roomId: `page-${index}`, title: `直播 ${index}`, userName: `主播 ${index}`,
    cover: transitionCover, liveStatus: true, online: index + 1,
  }));
  const app = await open("./App.tsx", {
    ...desktop,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Live.browse": async () => ({ items: rooms, hasMore: false }),
        "Live.prepareRoom": async (_site: string, roomId: string) => ({
          room: { ...rooms.find((room) => room.roomId === roomId)!, liveStatus: false },
          playbackToken: null,
        }),
        "ImageCache.source": async (url: string) => url,
      },
    },
  });
  await app.clock!.pause();
  await app.waitFor("id:live-room-list");
  await app.scroll("id:live-room-list", 600);
  const card = `id:live-room-card-bilibili-page-${rooms.findIndex((_, index) => {
    const box = app.layout(`id:live-room-card-bilibili-page-${index}`);
    return box && !box.hidden && !box.clipped;
  })}`;
  await app.waitFor(card);
  const before = app.layout(card)!;
  expect(before.clipped).toBe(false);
  await app.press(card);
  await app.waitFor("id:live-room-offline");
  await app.clock!.runFor(300);
  await app.press("id:live-back");
  await app.waitFor(card);
  expect(app.layout(card)?.y).toBe(before.y);
  await app.waitFor("id:room-return-image");
  expect(app.count("id:room-return-image")).toBe(1);
  expect(app.layout("id:room-return-image")?.clipped).toBe(false);
  await app.scroll("id:live-room-list", -32);
  await app.clock!.runFor(16);
  expect(app.layout("id:room-return-image")).toBe(null);
  expect(app.viewStyle(card.replace("-card-", "-cover-"))?.opacity).toBe(1);
});

test("历史半裁剪卡片返回时终点与列表内可见区域一致", async () => {
  const rooms = Array.from({ length: 40 }, (_, index) => ({
    siteId: "bilibili", roomId: `clip-${index}`, title: `直播 ${index}`, userName: `主播 ${index}`,
    cover: transitionCover, liveStatus: true, watchedAt: Date.now() - index * 1000,
  }));
  const app = await open("./App.tsx", {
    ...desktop,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "History.historyList": async () => rooms,
        "Live.prepareRoom": async (_site: string, roomId: string) => ({
          room: { ...rooms.find((room) => room.roomId === roomId)!, liveStatus: false }, playbackToken: null,
        }),
        "ImageCache.source": async (url: string) => url,
      },
    },
  });
  const list = "id:history-list-watch";
  await app.clock!.pause();
  await app.press("id:nav-history");
  await app.waitFor(list);
  await app.clock!.runFor(800);
  await app.scroll(list, 350);
  const listBox = app.layout(list)!;
  const found = rooms.flatMap(({ roomId }) => {
    const card = app.layout(`id:open-watch:bilibili:${roomId}`);
    const cover = app.layout(`id:watch-cover:bilibili:${roomId}`);
    if (!card || !cover || card.hidden || cover.hidden || !cover.clipped) return [];
    const top = Math.max(cover.y, listBox.y);
    const bottom = Math.min(cover.y + cover.height, listBox.y + listBox.height);
    return bottom > top ? [{ roomId, card, cover, top, bottom }] : [];
  })[0];
  if (!found) throw new Error("预期有部分可见的历史卡片");
  await app.press(`id:open-watch:bilibili:${found.roomId}`, {
    position: { x: found.card.width / 2, y: (found.top + found.bottom) / 2 - found.card.y },
  });
  await app.waitFor("id:live-room-offline");
  await app.clock!.runFor(400);
  await app.press("id:live-back");
  await app.waitFor("id:room-return-image");
  await app.clock!.runFor(16);
  const source = app.layout(`id:watch-cover:bilibili:${found.roomId}`)!;
  const viewport = app.layout(list)!;
  const target = {
    x: Math.max(source.x, viewport.x),
    y: Math.max(source.y, viewport.y),
    width: Math.min(source.x + source.width, viewport.x + viewport.width) - Math.max(source.x, viewport.x),
    height: Math.min(source.y + source.height, viewport.y + viewport.height) - Math.max(source.y, viewport.y),
  };
  expect(app.layout("id:room-return-image")).toMatchObject(target);
  await app.clock!.runFor(300);
  expect(app.layout("id:room-return-image")).toBe(null);
});

for (const route of ["follow", "history"] as const) {
  test(`${route} 长列表进房卸载来源页，返回只重读一次`, async () => {
    const follow = route === "follow";
    const list = follow ? "id:anchor-follow-list" : "id:history-list-watch";
    const card = (id: string) => `id:${follow ? "anchor-follow-open" : "open-watch"}:bilibili:${id}`;
    const now = Date.now();
    const rooms = Array.from({ length: 96 }, (_, index) => ({
      siteId: "bilibili", roomId: String(index), title: `直播 ${index}`, userName: `主播 ${index}`,
      liveStatus: true, watchedAt: now - index * 1000, tagIds: [index % 2 ? "music" : "favorite"],
      cover: transitionCover, face: transitionCover,
    }));
    let historyRooms = rooms;
    let reads = 0;
    const app = await open("./App.tsx", {
      ...desktop,
      modules: {
        "rlive-native": {
          ...baseNativeModules,
          "AnchorFollows.list": async () => follow ? rooms : [],
          "AnchorFollows.listTags": async () => {
            if (follow) reads++;
            return [{ id: "favorite", name: "常看" }, { id: "music", name: "音乐" }];
          },
          "History.historyList": async () => {
            if (!follow) reads++;
            return historyRooms;
          },
          "Live.prepareRoom": async (_site: string, roomId: string) => {
            if (!follow) {
              const current = { ...rooms.find((room) => room.roomId === roomId)!, watchedAt: now + 1 };
              historyRooms = [current, ...rooms.filter((room) => room.roomId !== roomId)];
            }
            return { room: { ...rooms[Number(roomId)], liveStatus: false }, playbackToken: null };
          },
        },
      },
    });
    await app.clock!.pause();
    await app.press(`id:nav-${route}`);
    await app.waitFor(list);
    if (follow) await app.press("id:anchor-follow-group-filter-option:favorite");
    else await app.type("id:history-search", "直播");
    await app.clock!.runFor(800);
    const top = app.layout(card(rooms[0].roomId))!.y;
    await app.scroll(list, follow ? 600 : 450);
    const visible = rooms.filter(({ roomId }) => {
      const box = app.layout(card(roomId));
      return box && !box.hidden && !box.clipped;
    });
    const kept = visible[0];
    const clicked = visible[1] ?? kept;
    const before = app.layout(card(kept.roomId))!;
    const source = card(clicked.roomId);
    const readsBefore = reads;
    await app.press(source);
    await app.waitFor("id:live-room-offline");
    await app.clock!.runFor(400);
    expect(app.layout(list)).toBe(null);
    expect(reads).toBe(readsBefore);
    let stage: ReturnType<typeof app.layout> = null;
    if (!follow) {
      await app.setViewport(1100, 650);
      await app.clock!.runFor(16);
      stage = app.layout("id:room-entry-cover-bounds");
    }
    await app.press("id:live-back");
    await app.waitFor(list);
    if (follow) {
      await app.clock!.runFor(800);
    } else {
      await app.waitUntil(() => app.layout("id:room-return-image-start") !== null);
      expect(app.viewStyle("id:room-return-image-start")?.opacity ?? 1).toBe(1);
      expect(app.layout("id:room-return-image-start")).toMatchObject({
        x: stage!.x, y: stage!.y, width: stage!.width, height: stage!.height,
      });
      await app.clock!.runFor(300);
      expect(app.layout("id:room-return-image-start")).toBe(null);
    }
    expect(reads).toBe(readsBefore + 1);
    expect(app.layout(card(kept.roomId))?.y).toBe(before.y);
    if (follow) {
      expect(app.accessibility("id:anchor-follow-group-filter-option:favorite")?.selected).toBe(true);
    } else {
      expect(app.value("id:history-search")).toBe("直播");
    }
    await app.press("id:nav-live");
    await app.press(`id:nav-${route}`);
    await app.waitFor(list);
    await app.waitFor(card(route === "follow" ? rooms[0].roomId : historyRooms[0].roomId));
    await app.clock!.runFor(800);
    expect(app.layout(card(route === "follow" ? rooms[0].roomId : historyRooms[0].roomId))?.y).toBe(top);
    if (follow) {
      expect(app.accessibility("id:anchor-follow-group-filter-option:favorite")?.selected).not.toBe(true);
    } else {
      expect(app.value("id:history-search")).toBe("");
    }
  });
}

test("启动自动检测主播状态，切页复用结果并在失败后定时重试", async () => {
  let checks = 0;
  let liveStatus = false;
  const app = await open("./App.tsx", {
    ...desktop,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "AnchorFollows.list": async () => [{
          siteId: "bilibili", roomId: "123", userName: "测试主播", tagIds: [], liveStatus,
        }],
        "AnchorFollows.refreshStatuses": async () => {
          checks++;
          if (checks === 2) throw new Error("模拟网络失败");
          liveStatus = checks === 1;
          return { attempted: 1, refreshed: 1, started: [] };
        },
      },
    },
  });

  const status = "id:anchor-follow-live-status:bilibili:123";
  await app.waitFor("id:live-route");
  await app.waitUntil(() => checks === 1);
  await app.press("id:nav-follow");
  await app.waitUntil(() => app.accessibility(status)?.name === "直播中");
  expect(checks).toBe(1);

  await app.press("id:nav-live");
  await app.press("id:nav-follow");
  await app.waitUntil(() => app.accessibility(status)?.name === "直播中");
  await app.clock!.fastForward(60_000);
  expect(checks).toBe(1);
  await app.clock!.fastForward(60_000);
  await app.waitUntil(() => checks === 2);
  expect(app.accessibility(status)?.name).toBe("直播中");
  await app.clock!.fastForward(60_000);
  expect(checks).toBe(2);
  expect(app.accessibility(status)?.name).toBe("直播中");
  await app.clock!.fastForward(60_000);
  await app.waitUntil(() => app.accessibility(status)?.name === "未开播");
  expect(checks).toBe(3);
}, 15_000);

test("主播关注读取失败可重试，缺库时引导到历史并等待用户建库", async () => {
  let attempts = 0;
  let created = false;
  const app = await open("./App.tsx", {
    ...minimumWindow,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "AnchorFollows.list": async () => {
          if (++attempts === 1) throw new Error("读取失败");
          throw new Error("history_database_missing: 未找到现有数据库");
        },
        "History.historyList": async () => { throw new Error("history_database_missing"); },
        "Database.creationTarget": async () => "rlive.db",
        "Database.create": async () => { created = true; },
      },
    },
  });
  await app.press("id:nav-follow");
  await app.waitFor("id:anchor-follow-retry");
  await app.press("id:anchor-follow-retry");
  await app.waitFor("text:还没有本机数据库");
  expect(app.texts().join(" ")).not.toContain("history_database_missing");
  await app.press("id:anchor-follow-open-history");
  await app.waitFor("id:create-local-database");
  expect(app.accessibility("id:nav-history")?.selected).toBe(true);
  expect(created).toBe(false);
});

test("最小窗口放大文字后可用键盘切到最后一个直播平台，搜索入口不遮挡页签", async () => {
  const app = await open("./App.tsx", {
    ...minimumWindow,
    fontScale: 1.5,
    reducedMotion: true,
    modules: { "rlive-native": baseNativeModules },
  });
  await app.waitFor("id:live-search-open");
  expect(app.shows("id:live-search-open >> text:搜索")).toBe(true);
  expect(app.layout("id:nav-settings")?.clipped).toBe(false);
  expect(app.layout("id:nav-multi-room >> text:多画面")?.clipped).toBe(false);
  for (let step = 0; step < 9; step++) await app.keyboard.press("tab");
  await app.keyboard.press("end");
  await app.waitUntil(() => app.accessibility("id:live-site-acfun")?.selected === true);
  const last = app.layout("id:live-site-acfun")!;
  expect(last.clipped).toBe(false);
  expect(last.x + last.width).toBeLessThan(app.layout("id:live-search-open")!.x);
  await app.keyboard.press("home");
  await app.waitUntil(() => app.accessibility("id:live-site-bilibili")?.selected === true);
  expect(app.layout("id:live-site-bilibili")?.clipped).toBe(false);
  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  await app.waitFor("id:live-search-input");
  await app.keyboard.press("escape");
  await app.waitFor("id:live-search-open");
});

test("Windows 外壳、设置入口与键盘焦点导航", async () => {
  let playlistRequests = 0;
  let favoriteRequests = 0;
  const app = await open("./App.tsx", {
    ...desktop,
    colorScheme: "dark",
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Iptv.listFavoriteLibrary": async () => {
          favoriteRequests++;
          return { favorites: [], groups: [] };
        },
        "Iptv.loadPlaylist": async () => {
          playlistRequests++;
          return [];
        },
      },
    },
  });

  await app.waitFor("id:live-route");
  expect(app.layout("id:shell-titlebar")).toMatchObject({ height: 36 });
  expect(app.layout("id:app-sidebar")).toMatchObject({ width: 68 });
  expect(app.layout("id:nav-live")).toMatchObject({ width: 52, height: 52 });
  expect(app.layout("id:nav-live-icon")).toMatchObject({ width: 20, height: 20 });
  expect(app.spanStyle("id:nav-live >> text:直播")).toMatchObject({ fontSize: 12, fontWeight: 500, lineHeight: 16 });
  expect(app.shows("id:nav-follow >> text:关注")).toBe(true);
  expect(app.shows("id:nav-video >> text:视频")).toBe(true);
  expect(app.shows("id:nav-iptv >> text:IPTV")).toBe(true);
  expect(app.shows("id:nav-multi-room >> text:多画面")).toBe(true);
  expect(app.shows("id:nav-history >> text:历史")).toBe(true);
  expect(app.shows("id:nav-settings >> text:设置")).toBe(true);
  expect(app.layout("id:shell-workspace")).toMatchObject({ height: 684 });
  expect(app.layout("id:live-route")).toMatchObject({ width: 1212, height: 684 });
  expect(app.shows("text:rLiveN")).toBe(true);
  expect(app.shows("id:live-page")).toBe(true);
  expect(app.shows("id:history-page")).toBe(false);
  expect(app.spanStyle("text:Twitch").fontFamily).toBe(
    "Geist, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', ui-sans-serif, system-ui, sans-serif",
  );

  expect(app.enabled("id:nav-history")).toBe(true);
  expect(app.enabled("id:nav-live")).toBe(true);
  expect(app.enabled("id:nav-settings")).toBe(true);
  expect(app.accessibility("id:nav-live")?.selected).toBe(true);
  expect(app.shows("id:iptv-page")).toBe(false);
  expect(playlistRequests).toBe(0);
  expect(favoriteRequests).toBe(0);

  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  await app.waitFor("id:anchor-follow-page");
  expect(app.accessibility("id:follow-tab-anchors")?.selected).toBe(true);
  expect(app.accessibility("id:nav-follow")?.selected).toBe(true);
  expect(app.shows("id:iptv-follow-page")).toBe(false);
  expect(playlistRequests).toBe(0);
  expect(favoriteRequests).toBe(0);

  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  await app.waitFor("id:video-catalog");
  expect(app.accessibility("id:nav-video")?.selected).toBe(true);

  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  await app.waitFor("id:iptv-empty");
  expect(app.shows("id:history-page")).toBe(false);
  expect(app.shows("id:iptv-follow-page")).toBe(false);
  expect(app.accessibility("id:nav-iptv")?.selected).toBe(true);
  expect(playlistRequests).toBe(1);

  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  await app.waitFor("id:multi-room-page");
  expect(app.accessibility("id:nav-multi-room")?.selected).toBe(true);

  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  expect(app.shows("label:切换为深色模式")).toBe(true);

  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  await app.waitFor("text:暂无观看记录");
  expect(app.shows("text:去直播看看")).toBe(true);
  expect(app.spanStyle("text:暂无观看记录").fontFamily).toContain("'Microsoft YaHei'");
  expect(app.shows("id:iptv-page")).toBe(false);
  expect(app.accessibility("id:nav-history")?.selected).toBe(true);

  await app.keyboard.press("shift+tab");
  await app.keyboard.press("space");
  expect(app.shows("label:切换为浅色模式")).toBe(true);

  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  await app.waitFor("id:settings-page");
  await app.press("id:settings-open-network");
  await app.waitFor("id:proxy-mode-auto");
  expect(app.accessibility("id:nav-settings")?.selected).toBe(true);
  expect(app.shows("id:proxy-save")).toBe(false);
  expect(app.layout("id:settings-route")).toMatchObject({ width: 1212, height: 684 });

  await app.press("id:nav-history");
  await app.waitFor("id:history-route");
  expect(app.shows("id:history-page")).toBe(true);
  expect(app.accessibility("id:nav-history")?.selected).toBe(true);

  await app.setViewport(960, 600);
  expect(app.layout("id:shell-titlebar")).toMatchObject({ height: 36 });
  expect(app.layout("id:app-sidebar")).toMatchObject({ width: 68 });
  expect(app.layout("id:history-route")).toMatchObject({ width: 892, height: 564 });

  await app.press("id:nav-follow");
  await app.press("id:follow-tab-iptv");
  await app.waitFor("id:iptv-follow-page");
  await app.waitUntil(() => favoriteRequests === 1);
}, 25_000);

test("主导航切页保留直播和 IPTV 的在途列表请求，但取消离页前的频道检测", async () => {
  let releaseRooms = () => {};
  let releasePlaylist = () => {};
  let releaseCheck = () => {};
  const requests = { rooms: 0, playlist: 0, checks: 0 };
  const app = await open("./App.tsx", {
    ...desktop,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Settings.setDefaultLiveSite": async () => undefined,
        "Live.browse": async (site: string) => {
          if (site !== "douyu") return { items: [], hasMore: false };
          requests.rooms++;
          await new Promise<void>((resolve) => { releaseRooms = resolve; });
          return {
            items: [{ roomId: "pending", title: "延迟推荐", userName: "主播", online: 1, cover: "" }],
            hasMore: false,
          };
        },
        "Iptv.listFavorites": async () => [],
        "Iptv.loadPlaylist": async () => {
          requests.playlist++;
          await new Promise<void>((resolve) => { releasePlaylist = resolve; });
          return [{ id: "pending", name: "延迟频道", group: "测试", protocol: "hls", url: "https://example.test/live.m3u8" }];
        },
        "Iptv.checkChannels": async () => {
          requests.checks++;
          if (requests.checks === 1) {
            await new Promise<void>((resolve) => { releaseCheck = resolve; });
            return [{ available: false, latencyMs: 10, httpStatus: 404, message: "HTTP 404" }];
          }
          return [{ available: true, latencyMs: 15, httpStatus: 200 }];
        },
      },
    },
  });
  await app.waitFor("id:live-browse-empty");
  const switchingSite = app.press("id:live-site-douyu");
  await app.waitUntil(() => requests.rooms === 1);
  const openingPlaylist = app.press("id:nav-iptv");
  await app.waitUntil(() => requests.playlist === 1);
  const returning = app.press("id:nav-live");
  await app.waitFor("id:live-browse-loading");
  releaseRooms();
  releasePlaylist();
  await Promise.all([switchingSite, openingPlaylist, returning]);
  await app.waitFor("id:live-room-card-douyu-pending");
  await app.press("id:nav-iptv");
  await app.waitFor("id:iptv-channel-pending");
  const checking = app.press("id:iptv-check");
  await app.waitUntil(() => requests.checks === 1);
  const leaving = app.press("id:nav-live");
  await app.waitFor("id:live-room-card-douyu-pending");
  const reopening = app.press("id:nav-iptv");
  await app.waitFor("id:iptv-channel-pending");
  expect(app.shows("id:iptv-check-progress")).toBe(false);
  const rechecking = app.press("id:iptv-check");
  await app.waitFor("text:已检测 1 个频道");
  releaseCheck();
  await Promise.all([checking, leaving, reopening, rechecking]);
  expect(app.shows("text:网络可达 15 ms")).toBe(true);
  expect(requests).toEqual({ rooms: 1, playlist: 1, checks: 2 });
});

test("IPTV 分批检测在同一条 Toast 更新进度，失败后显示告警", async () => {
  let releaseCheck = () => {};
  const app = await open("./App.tsx", {
    ...desktop,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Iptv.loadPlaylist": async () => Array.from({ length: 25 }, (_, index) => ({
          id: String(index), name: "测试频道 " + index, group: "测试", protocol: "hls", url: "https://example.test/" + index + ".m3u8",
        })),
        "Iptv.checkChannels": async (checks: unknown[]) => {
          if (checks.length === 24) return checks.map(() => ({ available: true, latencyMs: 15, httpStatus: 200 }));
          await new Promise<void>((resolve) => { releaseCheck = resolve; });
          throw new Error("检测失败");
        },
      },
    },
  });
  await app.press("id:nav-iptv");
  await app.waitFor("id:iptv-channel-list");
  const checking = app.press("id:iptv-check");
  await app.waitFor("text:正在检测频道网络可达性 24/25");
  releaseCheck();
  await checking;
  await app.waitFor("id:iptv-check-error");
  expect(app.accessibility("id:iptv-check-error")).toMatchObject({ role: "alert", label: "频道检测失败，请稍后重试" });
  expect(app.shows("id:iptv-check-progress")).toBe(false);
});

test("主导航往返复用浏览结果和频道搜索，手动刷新仍重新请求", async () => {
  const requests = { live: 0, categories: 0, video: 0, iptv: 0 };
  const app = await open("./App.tsx", {
    ...desktop,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Live.browse": async () => { requests.live++; return { items: [], hasMore: false }; },
        "Live.categories": async () => { requests.categories++; return []; },
        "Video.browse": async () => { requests.video++; return { items: [], hasMore: false }; },
        "Iptv.listFavorites": async () => [],
        "Iptv.loadPlaylist": async () => {
          requests.iptv++;
          return Array.from({ length: 60 }, (_, index) => ({
            id: `nav-${index}`, name: index === 1 ? "新闻" : `体育 ${index}`, group: "测试", protocol: "hls", logo: null,
            url: `https://example.test/${index}.m3u8`,
          }));
        },
      },
    },
  });
  await app.waitFor("id:live-browse-empty");
  expect(requests).toEqual({ live: 1, categories: 1, video: 0, iptv: 0 });
  await app.press("id:nav-video");
  await app.waitFor("id:video-browse-empty");
  await app.press("id:nav-iptv");
  await app.waitFor("id:iptv-channel-nav-1");
  await app.scroll("id:iptv-channel-list", 240);
  const browseCard = "id:iptv-channel-nav-16";
  await app.waitFor(browseCard);
  const browsePosition = app.layout(browseCard);
  await app.press("id:iptv-search-open");
  await app.type("id:iptv-search-input", "体育");
  await app.keyboard.press("enter");
  await app.waitFor("id:iptv-channel-nav-0");
  expect(app.shows("id:iptv-channel-nav-1")).toBe(false);
  await app.scroll("id:iptv-channel-list", 450);
  const visibleCard = "id:iptv-channel-nav-27";
  await app.waitFor(visibleCard);
  const position = app.layout(visibleCard);
  await app.press("id:nav-live");
  await app.waitFor("id:live-browse-empty");
  await app.press("id:nav-video");
  await app.waitFor("id:video-browse-empty");
  await app.press("id:nav-iptv");
  await app.waitFor(visibleCard);
  expect(requests).toEqual({ live: 1, categories: 1, video: 1, iptv: 1 });
  expect(app.value("id:iptv-search-input")).toBe("体育");
  expect(app.layout(visibleCard)).toEqual(position);
  await app.press("id:iptv-search-back");
  await app.waitFor(browseCard);
  expect(app.layout(browseCard)).toEqual(browsePosition);
  await app.keyboard.press("f5");
  await app.waitUntil(() => requests.iptv === 2);
}, 15_000);

test("B 站推荐切换接口只刷新推荐，保存失败保留原列表并可重试", async () => {
  let saved = "app";
  let writes = 0;
  const loads: string[] = [];
  const app = await open("./App.tsx", {
    ...minimumWindow,
    modules: { "rlive-native": {
      ...baseNativeModules,
      "Settings.setVideoRecommendApi": async (api: string) => {
        if (++writes === 1) throw new Error("模拟写入失败");
        saved = api;
        return saved;
      },
      "Video.browse": async (_site: string, section: string) => {
        loads.push(`${section}:${saved}`);
        return { items: [{ id: saved, kind: "ugc", title: `${saved}推荐`, cover: "", author: "作者" }], hasMore: false };
      },
    } },
  });
  await app.press("id:nav-video");
  await app.waitFor("app推荐");
  expect(app.accessibility("id:video-api-app")?.selected).toBe(true);
  await app.press("id:video-api-web");
  await app.waitFor("id:video-api-retry");
  expect(app.shows("app推荐")).toBe(true);
  await app.press("id:video-api-retry");
  await app.waitFor("web推荐");
  await app.press("id:video-api-web");
  expect(writes).toBe(2);
  await app.press("id:nav-settings");
  await app.press("id:settings-open-playback");
  expect(app.accessibility("id:video-api-web")?.selected).toBe(true);
  await app.press("id:video-api-app");
  await app.press("id:nav-video");
  await app.waitFor("app推荐");
  expect(loads).toEqual(["recommend:app", "recommend:web", "recommend:app"]);
  await app.press("id:video-section-bilibili-popular");
  expect(app.shows("id:video-api-app")).toBe(false);
});

test("短视频不按画幅筛选，按推荐顺序播放并跳过已屏蔽作者", async () => {
  let requests = 0;
  const opened: string[] = [];
  const app = await open("./App.tsx", {
    ...minimumWindow,
    modules: { "rlive-native": {
      ...baseNativeModules,
      "Settings.getBlockedVideoAuthors": async () => [{ platform: "bilibili", authorId: "42", name: "已屏蔽" }],
      "Video.shorts": async () => {
        requests++;
        const items = ["landscape", "portrait", "unknown"].map((orientation, index) => ({
          id: `BV${index + 1}`, kind: "ugc", siteId: "bilibili", cid: index + 1, title: `画幅测试${index + 1}`,
          author: "作者", cover: "", duration: 60, orientation,
        }));
        return { items: [{ ...items[0], id: "hidden", title: "已屏蔽的短片", authorId: "42" }, ...items], hasMore: false };
      },
      "Video.open": async (_kind: string, id: string) => {
        opened.push(id);
        return { sessionId: id, url: `https://example.com/${id}.mp4` };
      },
      "Video.close": () => {},
    } },
  });
  await app.press("id:nav-video");
  await app.press("id:video-shorts-open");
  await app.waitFor("画幅测试1");
  expect(app.shows("label:短视频画幅")).toBe(false);
  await app.press("label:下一条短视频");
  await app.waitFor("画幅测试2");
  await app.press("label:下一条短视频");
  await app.waitFor("画幅测试3");
  await app.press("label:上一条短视频");
  await app.waitFor("画幅测试2");
  expect(requests).toBe(1);
  expect(opened.includes("hidden")).toBe(false);
});

test("短视频预载相邻画面，清屏保持舞台尺寸，评论停靠时滚轮和拖动复用会话", async () => {
  const items = [1, 2, 3].map((index) => ({
    kind: "ugc", siteId: "bilibili", id: `BV${index}`, cid: index, aid: `${index + 10}`,
    title: `短片${index}`, author: "测试作者", cover: transitionCover, duration: 30, playCount: 50,
  }));
  const opened: string[] = [];
  const closed: string[] = [];
  let release!: () => void;
  let comments = 0;
  let details = 0;
  const app = await open("./App.tsx", {
    ...minimumWindow,
    modules: { "rlive-native": {
      ...baseNativeModules,
      "Video.shorts": async () => ({ items, hasMore: false }),
      "Video.open": async (_kind: string, id: string, part: string) => {
        opened.push(`${id}:${part}`);
        const sessionId = String(opened.length);
        if (sessionId === "1") await new Promise<void>((resolve) => { release = resolve; });
        return { sessionId, url: `https://example.com/${sessionId}.mp4` };
      },
      "Video.close": (session: string) => { closed.push(session); },
      "Video.comments": async () => { comments++; return { items: [], hasMore: false }; },
      "Video.detail": async () => {
        details++;
        return { ...items[2], description: "", parts: [{ id: "3", cid: 3, title: "测试详情", duration: 30 }], related: [] };
      },
      "VideoLibrary.videoHistoryGet": async () => null,
      "Video.playerMeta": async () => ({ subtitles: [], chapters: [] }),
      "Video.sidebarStats": async () => ({}),
      "Video.danmaku": async () => ({ items: [] }),
      "LiveDanmakuSend.status": async () => ({ available: false }),
    } },
  });
  await app.press("id:nav-video");
  const opening = app.press("id:video-shorts-open");
  await app.waitUntil(() => opened.length >= 2);
  await app.waitFor("短片1");
  const moving = app.keyboard.press("down");
  await app.waitFor("短片2");
  release();
  await Promise.all([opening, moving]);
  await app.waitFor("id:seekable-video");
  const playerIds = ["shorts-video-prev", "seekable-video", "shorts-video-next"];
  const collectVideos = (nodes: LayoutTreeNode[]): LayoutTreeNode[] => nodes.flatMap((node) =>
    node.type === "native" && playerIds.includes(node.testID ?? "") ? [node] : collectVideos(node.children));
  await app.waitUntil(() => collectVideos(app.layoutTree()).length === playerIds.length);
  const videos = collectVideos(app.layoutTree());
  expect(videos.map((node) => node.testID)).toEqual(playerIds);
  expect(app.nativeProps("id:seekable-video")?.name).toBe("rlive/MpvVideo");
  expect(opened).toEqual(["BV1:1", "BV2:2", "BV3:3"]);
  expect(closed).toEqual([]);
  const media = app.layout("id:seekable-video")!;
  expect(videos[0].frame.y).toBe(media.y - media.height);
  expect(videos[2].frame.y).toBe(media.y + media.height);
  const info = app.layout("id:shorts-info")!;
  expect(info.y).toBeGreaterThan(media.y);
  expect(info.y + info.height).toBeLessThanOrEqual(app.layout("id:shorts-bottom-bar")!.y);
  expect(comments).toBe(0);
  expect(details).toBe(0);
  await app.press("label:隐藏界面");
  expect(app.accessibility("id:shorts-author-name")).toBe(null);
  expect(app.layout("id:seekable-video")).toEqual(media);
  await app.press("id:shorts-gestures");
  expect(app.accessibility("id:shorts-author-name")?.name).toBe("测试作者");
  expect(app.accessibility("label:关闭飘屏")?.selected).toBe(true);
  await app.press("label:关闭飘屏");
  await app.waitFor("label:开启飘屏");
  await app.press("label:开启飘屏");
  await app.waitFor("label:关闭飘屏");
  await app.press("label:查看评论");
  await app.waitFor("id:shorts-comments");
  await app.waitUntil(() => comments === 1);
  expect(app.layout("id:seekable-video")!.width).toBeLessThan(media.width);
  await app.wheel("id:shorts-gestures", { y: 80 });
  await app.waitFor("短片3");
  expect(closed).toEqual(["1"]);
  expect(opened.length).toBe(3);
  expect(app.shows("id:shorts-comments")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("label:下一条短视频");
  await app.press("label:上一条短视频");
  await app.waitFor("短片2");
  await app.drag("id:shorts-gestures", { x: 0, y: -100 });
  await app.waitFor("短片3");
  expect(opened).toEqual(["BV1:1", "BV2:2", "BV3:3", "BV1:1"]);
  expect(closed).toEqual(["1", "4"]);
  await app.press("label:打开视频详情");
  await app.waitUntil(() => app.enabled("label:看短视频"));
  await app.press("label:看短视频");
  await app.waitFor("id:shorts-info");
  await app.waitFor("短片3");
  expect(details).toBe(1);
  expect(app.enabled("label:上一条短视频")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:video-shorts-open");
  expect(opened.length).toBe(6);
  expect(closed.sort()).toEqual(["1", "2", "3", "4", "5", "6"]);
}, 15_000);

test("最小窗口的点播加载、侧栏与选集切换", async () => {
  const id = "BV1GJ411x7h7";
  const otherId = "BV1xx411c7mD";
  const card = { id, kind: "ugc", siteId: "bilibili", title: "点播排版测试", cover: "", author: "测试作者", duration: 95 };
  const first = { id: "11", bvid: id, aid: "101", cid: 11, index: 1, title: "稿件第一段", duration: 95 };
  const second = { id: "12", bvid: id, cid: 12, index: 2, title: "稿件第二段", duration: 88 };
  const other = { id: "21", bvid: otherId, cid: 21, index: 1, title: "合集下一首", duration: 75 };
  const searches: string[] = [];
  const opened: string[] = [];
  const closed: string[] = [];
  let commentLoads = 0;
  const loading = { started: false, release: null as (() => void) | null };
  const app = await open("./App.tsx", {
    ...minimumWindow,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Video.browse": async (site: string, section: string, keyword: string | null, page: number) => {
          if (section === "search") searches.push(`${site}:${keyword}:${page}`);
          return { items: [card], hasMore: false, nextCursor: null };
        },
        "Video.searchZones": async () => [],
        "Video.detail": async (_kind: string, workId: string) => {
          if (workId === id) await new Promise<void>((resolve) => {
            loading.started = true;
            loading.release = resolve;
          });
          return {
            ...card, id: workId, title: workId === id ? card.title : other.title,
            description: "播放页布局回归", commentCount: 9800, danmakuCount: 1281,
            tags: ["音乐", " 中文翻唱 & Live ", "", "音乐"],
            parts: workId === id ? [first, second] : [other],
            collection: { title: "中文歌", parts: [first, other] },
            related: [],
          };
        },
        "VideoLibrary.videoHistoryGet": async () => null,
        "Video.open": async (_kind: string, workId: string, partId: string) => {
          const sessionId = `${workId}:${partId}`;
          opened.push(sessionId);
          return { sessionId, url: "", qualities: [{ id: "32", label: "480P", available: true }], quality: "32" };
        },
        "Video.close": (sessionId: string) => { closed.push(sessionId); },
        "Video.comments": async () => {
          commentLoads += 1;
          return { items: [{ id: "comment-1", author: "保留的评论", content: "本段内容", createdAt: 0, likeCount: 0, isUploader: false, pictures: [], replies: [], replyCount: 0 }], hasMore: false, total: 1, nextPage: null };
        },
        "Video.playerMeta": async () => ({ subtitles: [], chapters: [] }),
        "LiveDanmakuSend.status": async () => ({ available: false }),
        "Video.danmaku": async () => ({ items: Array.from({ length: 78 }, (_, index) => ({
          id: String(index), progressMs: index * 1000, mode: 1, fontSize: 25, color: 0xffffff,
          content: `测试弹幕 ${index}`, weight: 1, pool: 0,
        })) }),
        "Video.sidebarStats": async () => ({ followerCount: 317000, archiveCount: 150, onlineTotal: "51" }),
      },
    },
  });

  await app.press("id:nav-video");
  await app.waitFor("label:打开 点播排版测试");
  const openVideo = app.press("label:打开 点播排版测试");
  await app.waitUntil(() => loading.started);
  const initialStage = app.layout("id:seekable-player");
  const initialActions = app.layout("id:video-playback-actions");
  const controlSelectors = [
    "id:seekable-player-hud", "id:video-audio-only", "label:看短视频", "id:video-more-actions",
    "id:seekable-player-controls", "label:下一集", "label:刷新播放", "id:video-volume-toggle",
    "id:video-danmaku-composer", "id:seekable-player-playback-settings", "id:video-captions-toggle",
    "label:关闭飘屏", "id:video-window-fill", "id:video-sidebar-toggle",
  ];
  const initialControls = controlSelectors.map((selector) => app.layout(selector));
  expect(app.shows("label:播放倍速")).toBe(false);
  expect(app.enabled("id:seekable-player-playback-settings")).toBe(false);
  expect(app.enabled("id:video-more-actions")).toBe(false);
  expect(app.enabled("id:video-danmaku-input")).toBe(false);
  const hasLoadingIndicator = app.shows("label:正在加载视频资料");
  loading.release?.();
  await openVideo;
  expect(hasLoadingIndicator).toBe(true);
  await app.waitFor("id:video-sidebar-related");
  expect(app.layout("id:seekable-player")).toEqual(initialStage);
  expect(app.layout("id:video-playback-actions")).toEqual(initialActions);
  controlSelectors.forEach((selector, index) => {
    expect(initialControls[index]).not.toBeNull();
    expect(app.layout(selector)).toEqual(initialControls[index]);
  });
  expect(app.enabled("id:video-more-actions")).toBe(true);
  expect(app.enabled("id:video-captions-toggle")).toBe(false);
  expect(app.shows("id:video-chapters-toggle")).toBe(false);
  const timeline = app.layout("id:seekable-timeline-row");
  const controls = app.layout("id:seekable-player-controls");
  expect(timeline?.height).toBe(28);
  expect(controls?.y).toBeGreaterThan((timeline?.y ?? 0) + (timeline?.height ?? 0));
  expect(app.layout("id:video-playback-sidebar")?.width).toBe(320);
  expect(app.layout("id:video-playback-actions")).toMatchObject({ height: 41, width: 892 });
  const tabWidths = ["related", "comments", "danmaku", "settings"].map((tab) => app.layout(`id:video-sidebar-${tab}`)?.width ?? 0);
  expect(Math.min(...tabWidths)).toBeGreaterThan(70);
  expect(Math.max(...tabWidths) - Math.min(...tabWidths)).toBeLessThanOrEqual(1);
  await app.waitFor("text:78");
  expect(app.texts()).not.toContain("1.3k");
  await app.waitFor("text:31.7万");
  expect(app.texts()).toContain("150");
  expect(app.texts()).toContain("51");

  await app.press("id:video-description-toggle");
  await app.press("role:button[搜索标签 中文翻唱 & Live]");
  await app.waitFor("id:video-search-filters");
  expect(app.value("id:video-search-input")).toBe("中文翻唱 & Live");
  await app.keyboard.press("escape");
  await app.waitFor("role:button[搜索标签 音乐]");
  await app.press("role:button[搜索标签 音乐]");
  await app.waitFor("id:video-search-filters");
  expect(searches).toEqual(["bilibili:中文翻唱 & Live:1", "bilibili:音乐:1"]);
  await app.press("label:返回视频播放");
  await app.waitFor("id:video-description-body");
  expect(opened).toEqual([`${id}:11`]);
  expect(closed).toEqual([]);

  await app.press("id:video-sidebar-comments");
  await app.waitFor("text:保留的评论");
  expect(commentLoads).toBe(1);
  await app.press("id:video-sidebar-danmaku");
  await app.waitFor("id:video-danmaku-list");
  await app.press("id:video-sidebar-comments");
  await app.waitFor("text:保留的评论");
  expect(commentLoads).toBe(1);

  await app.press("id:video-sidebar-danmaku");
  await app.waitFor("id:video-danmaku-list");
  await app.press("id:video-sidebar-settings");
  await app.waitFor("id:settings-danmaku-filter");

  await app.press("id:seekable-time-display");
  expect(app.accessibility("id:seekable-time-display")?.name).toContain("总时长 1:35");
  await app.press("id:video-sidebar-toggle");
  await app.waitFor("id:video-playback-sidebar", { state: "gone" });
  await app.press("id:video-sidebar-toggle");
  await app.waitFor("id:settings-danmaku-filter");
  await app.press("id:video-download-current");
  await app.waitFor("id:download-dialog");
  await app.keyboard.press("escape");
  await app.waitFor("id:download-dialog", { state: "gone" });
  expect(app.shows("id:seekable-player")).toBe(true);

  await app.press("id:video-sidebar-related");
  await app.press("id:video-parts-toggle");
  await app.waitFor("id:video-parts-12", { state: "gone" });
  await app.press("id:video-parts-toggle");
  await app.press("id:video-parts-12");
  await app.waitUntil(() => opened.length === 2 && closed.includes(`${id}:11`));
  expect(opened[1]).toBe(`${id}:12`);

  await app.press("id:video-collection-toggle");
  await app.press("label:合集下一首");
  await app.waitUntil(() => opened.includes(`${otherId}:21`));
  expect(opened).toEqual([`${id}:11`, `${id}:12`, `${otherId}:21`]);
  expect(closed).toContain(`${id}:12`);
  expect(app.shows("id:video-parts-toggle")).toBe(false);
  await app.waitFor("text:2/2");
});

for (const colorScheme of ["dark", "light"] as const) {
  test(`视频播放浮层对齐直播，平台字幕支持悬停和键盘（${colorScheme}）`, async () => {
    const id = "BV1GJ411x7h7";
    const card = { id, kind: "ugc", siteId: "bilibili", title: "播放浮层回归", cover: "", author: "测试作者", duration: 95 };
    const qualities = [{ id: "32", label: "480P", available: true }, { id: "64", label: "720P", available: true }, { id: "80", label: "1080P", available: false }];
    const opened: string[] = [];
    const subtitleRequests: string[] = [];
    const app = await open("./App.tsx", {
      ...minimumWindow, colorScheme, reducedMotion: colorScheme === "light",
      modules: {
        "rlive-native": {
          ...baseNativeModules,
          "Video.browse": async () => ({ items: [card], hasMore: false }),
          "Video.detail": async () => ({ ...card, description: "", descriptionSpans: [{ kind: "link", text: "查看资料", url: "https://example.com/info" }], parts: [{ id: "11", cid: 11, title: "第一集", duration: 95 }, { id: "12", cid: 12, title: "第二集", duration: 90 }], related: [] }),
          "VideoLibrary.videoHistoryGet": async () => null,
          "Video.open": async (_kind: string, _id: string, _part: string, quality: string | null) => {
            opened.push(quality ?? "32");
            return { sessionId: `popup-${opened.length}`, url: "https://example.com/video.mp4", qualities, quality: quality ?? "32" };
          },
          "Video.close": () => {},
          "Video.danmaku": async () => ({ items: [] }),
          "Video.sidebarStats": async () => ({ followerCount: 0, archiveCount: 0, onlineTotal: "" }),
          "Video.playerMeta": async () => ({
            chapters: [{ title: "片头", startTime: 0, endTime: 19 }, { title: "正片", startTime: 19, endTime: 95 }],
            subtitles: [{ lan: "zh-CN", label: "简体中文", url: "https://example.com/zh.json" }, { lan: "en", label: "English", url: "https://example.com/en.json" }],
          }),
          "Video.subtitle": async (url: string) => { subtitleRequests.push(url); return JSON.stringify({ body: [] }); },
        },
      },
    });
    await app.press("id:nav-video");
    await app.press("label:打开 播放浮层回归");
    await app.waitUntil(() => app.enabled("id:seekable-player-playback-settings"));

    await app.press("id:video-description-toggle");
    await app.press("text:查看资料");
    await app.waitUntil(() => app.openedUrls().includes("https://example.com/info"));
    const chapters = "id:video-chapters-toggle";
    await app.waitFor(chapters);
    const row = app.layout("id:seekable-timeline-row")!;
    const track = app.layout("id:media-timeline")!;
    expect(app.layout(chapters)!.x).toBe(row.x);
    expect(app.layout(chapters)!.y).toBeLessThan(row.y);
    const boundary = app.layout("id:timeline-boundary-19")!;
    expect(Math.abs(boundary.x + boundary.width / 2 - track.x - track.width / 5)).toBeLessThanOrEqual(2);
    await app.hover("id:media-timeline");
    await app.waitFor("text:正片");
    await app.hover(chapters);
    await app.waitFor("id:video-chapter-19");
    expect(app.accessibility("id:video-chapter-0")?.checked).toBe("true");
    await app.hover("id:video-chapter-19");
    await app.wait(300);
    await app.press("id:video-chapter-19");
    await app.waitFor("id:video-chapters-list", { state: "gone" });
    await app.press(chapters);
    await app.waitFor("id:video-chapter-0");
    await app.keyboard.press("escape");
    await app.waitFor("id:video-chapters-list", { state: "gone" });

    const caption = "id:video-captions-toggle";
    const off = "id:video-captions-off";
    const primary = "role:combobox[主字幕]";
    const secondary = "role:combobox[副字幕]";
    const chinese = "role:option[简体中文]";
    await app.hover(caption);
    await app.waitFor(off);
    expect(app.accessibility(off)?.selected).toBe(true);
    expect(app.shows(primary)).toBe(true);
    expect(app.shows(secondary)).toBe(true);
    expect(app.shows("双语字幕")).toBe(false);
    expect(app.shows(chinese)).toBe(false);
    await app.hover(primary);
    await app.wait(300);
    expect(app.shows(off)).toBe(true);
    await app.press(primary);
    await app.press(chinese);
    await app.waitUntil(() => subtitleRequests.length === 1);
    expect(subtitleRequests).toEqual(["https://example.com/zh.json"]);
    expect(app.accessibility(caption)?.selected).toBe(true);
    await app.press(primary);
    expect(app.accessibility(chinese)?.selected).toBe(true);
    await app.keyboard.press("escape");
    await app.waitFor(chinese, { state: "gone" });
    await app.hover("id:video-sidebar-related");
    await app.waitFor(off, { state: "gone" });
    expect(app.shows(primary)).toBe(false);
    await app.press(caption);
    await app.waitFor(off);
    await app.keyboard.press("escape");
    await app.waitFor(off, { state: "gone" });
    await app.keyboard.press("return");
    await app.waitFor(off);
    await app.press(off);
    await app.waitFor(off, { state: "gone" });
    expect(app.accessibility(caption)?.selected).toBe(false);

    const settings = "id:seekable-player-playback-settings";
    await app.hover(settings);
    await app.waitFor("role:menuitemradio[480P]");
    await app.hover("role:menuitemradio[720P]");
    await app.wait(300);
    expect(app.accessibility("role:menuitemradio[480P]")?.checked).toBe("true");
    expect(app.enabled("role:menuitemradio[1080P]")).toBe(false);
    const qualityRow = app.layout("role:menuitemradio[480P]")!;
    expect(qualityRow.height).toBe(28);
    expect(app.layout("role:menuitemradio[720P]")!.x).toBe(qualityRow.x);
    expect(app.layout("role:menuitemradio[720P]")!.y).toBeGreaterThan(qualityRow.y);
    const rateTiles = [0.5, 1, 1.25, 1.5, 2, 3].map((rate) => app.layout(`role:menuitemradio[${rate} 倍]`)!);
    expect(rateTiles.every((tile) => tile.height === 28 && Math.abs(tile.width - rateTiles[0].width) <= 1)).toBe(true);
    expect(rateTiles.slice(0, 3).every((tile) => tile.y === rateTiles[0].y)).toBe(true);
    expect(rateTiles.slice(3).every((tile) => tile.y === rateTiles[3].y)).toBe(true);
    expect(rateTiles[1].x).toBeGreaterThan(rateTiles[0].x);
    expect(rateTiles[2].x).toBeGreaterThan(rateTiles[1].x);
    expect(rateTiles[3].y).toBeGreaterThan(rateTiles[0].y);
    expect(rateTiles.slice(3).every((tile, index) => tile.x === rateTiles[index].x)).toBe(true);
    expect(rateTiles[0].y).toBeGreaterThan(app.layout("role:menuitemradio[1080P]")!.y);
    expect(app.layout("role:menuitemcheckbox[循环播放]")!.y).toBeGreaterThan(rateTiles[5].y + rateTiles[5].height);
    await app.press("role:menuitemradio[720P]");
    await app.waitFor("role:menuitemradio[720P]", { state: "gone" });
    await app.waitUntil(() => opened.length === 2);
    expect(opened).toEqual(["32", "64"]);
    await app.waitUntil(() => app.enabled(settings));
    await app.hover("id:video-sidebar-related");
    await app.wait(300);
    await app.hover(settings);
    await app.waitFor("role:menuitemradio[1.5 倍]");
    expect(app.accessibility("role:menuitemradio[720P]")?.checked).toBe("true");
    await app.press("role:menuitemradio[1.5 倍]");
    await app.waitFor("role:menuitemradio[1.5 倍]", { state: "gone" });
    await app.press(settings);
    await app.waitFor("role:menuitemradio[1.5 倍]");
    expect(app.accessibility("role:menuitemradio[1.5 倍]")?.checked).toBe("true");
    await app.press("role:menuitemcheckbox[循环播放]");
    await app.press(settings);
    await app.waitFor("role:menuitemcheckbox[循环播放]");
    expect(app.accessibility("role:menuitemcheckbox[循环播放]")?.checked).toBe("true");
    expect(app.accessibility("role:menuitemcheckbox[自动切集]")?.checked).toBe("true");
    await app.press("role:menuitemcheckbox[自动切集]");
    await app.press(settings);
    await app.waitFor("role:menuitemcheckbox[自动切集]");
    expect(app.accessibility("role:menuitemcheckbox[自动切集]")?.checked).toBe("false");
    await app.keyboard.press("escape");
    await app.waitFor("role:menuitemcheckbox[自动切集]", { state: "gone" });

    const more = "id:video-more-actions";
    const popup = "id:video-more-actions-menu";
    await app.press(more);
    await app.waitFor(popup);
    const tiles = ["favorite", "danmaku-settings", "download", "copy-link", "open-link"].map((name) => app.layout(`id:video-more-${name}`)!);
    expect(tiles.every((tile) => tile.height === 64)).toBe(true);
    expect(tiles.every((tile) => tile.y === tiles[0].y)).toBe(true);
    expect(tiles[4].x + tiles[4].width - tiles[0].x).toBeLessThanOrEqual(500);
    await app.press("id:video-more-copy-link");
    await app.waitFor(popup, { state: "gone" });
    await app.press(more);
    await app.press("id:video-more-download");
    await app.waitFor("id:download-dialog");
    expect(app.shows(popup)).toBe(false);
    await app.keyboard.press("escape");
    await app.waitFor("id:download-dialog", { state: "gone" });
    await app.press(more);
    await app.press("id:video-more-danmaku-settings");
    await app.waitFor("id:settings-danmaku-filter");
    expect(app.shows(popup)).toBe(false);
    await app.setViewport(1280, 720);
    await app.press(more);
    await app.waitFor(popup);
    expect(app.layout("id:video-more-download")!.height).toBe(64);
    await app.keyboard.press("escape");
    await app.waitFor(popup, { state: "gone" });
  }, 25_000);
}

test("视频列表滚动追加，尾部失败后重试保留旧结果", async () => {
  const pages: number[] = [];
  const card = (index: number) => ({ id: `video-${index}`, kind: "ugc", siteId: "bilibili", title: `测试视频 ${index}`, cover: "", author: "测试作者", duration: 30 });
  const first = Array.from({ length: 40 }, (_, index) => card(index + 1));
  const app = await open("./App.tsx", {
    ...minimumWindow,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Video.browse": async (_site: string, _section: string, _query: string, page: number) => {
          pages.push(page);
          if (page === 1) return { items: first, hasMore: true };
          if (pages.length === 2) throw new Error("续载失败");
          return { items: [first[39], card(41)], hasMore: false };
        },
      },
    },
  });

  await app.press("id:nav-video");
  await app.waitFor("label:打开 测试视频 1");
  expect(pages).toEqual([1]);
  await app.scroll("id:video-cards", 3000);
  await app.waitFor("id:video-feed-retry");
  expect(pages).toEqual([1, 2]);
  await app.press("id:video-feed-retry");
  await app.scroll("id:video-cards", 3000);
  await app.waitFor("label:打开 测试视频 41");
  expect(pages).toEqual([1, 2, 2]);
  await app.scroll("id:video-cards", -3000);
  await app.waitFor("label:打开 测试视频 1");
});

test("设置页可重试读取，保存时同时提交模式与地址且不泄露凭证", async () => {
  let loadCount = 0;
  let saved: { mode: string; address: string | null } = {
    mode: "auto",
    address: "http://user:secret@127.0.0.1:7890",
  };
  const saveCalls: { mode: string; address: string | null }[] = [];

  const app = await open("./App.tsx", {
    ...desktop,
    colorScheme: "dark",
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Settings.getProxySettings": async () => {
          loadCount++;
          if (loadCount === 1) throw new Error("settings unavailable");
          return { ...saved };
        },
        "Settings.setProxySettings": async (mode: string, address?: string | null) => {
          saveCalls.push({ mode, address: address ?? null });
          if (address?.startsWith("file:")) {
            throw new Error("file:///tmp/proxy?token=supersecret");
          }
          saved = {
            mode,
            address: mode === "custom" ? (address ?? null) : saved.address,
          };
        },
      },
    },
  });

  await app.press("id:nav-settings");
  await app.press("id:settings-open-network");
  await app.waitFor("id:settings-load-error");
  expect(app.texts().join("\n")).not.toContain("secret");
  expect(app.shows("id:settings-retry")).toBe(true);

  await app.press("id:settings-retry");
  await app.waitFor("id:proxy-mode-auto");
  expect(app.accessibility("id:proxy-mode-auto")?.selected).toBe(true);

  await app.press("id:proxy-mode-custom");
  await app.waitFor("id:proxy-address");
  expect(app.value("id:proxy-address")).toBe("http://user:secret@127.0.0.1:7890");
  expect(app.texts().join("\n")).not.toContain("secret");

  await app.clear("id:proxy-address");
  await app.type("id:proxy-address", "alice:supersecret@127.0.0.1:7890");
  expect(saveCalls).toHaveLength(0);

  await app.press("id:proxy-save");
  await app.waitFor("id:proxy-save-success");
  expect(saveCalls).toHaveLength(1);
  expect(app.accessibility("id:proxy-save-success")?.name).toBe("代理设置已保存");
  expect(saveCalls[0]).toEqual({
    mode: "custom",
    address: "alice:supersecret@127.0.0.1:7890",
  });
  expect(app.texts().join("\n")).not.toContain("supersecret");

  await app.press("id:proxy-mode-off");
  expect(saveCalls).toHaveLength(1);
  await app.press("id:proxy-save");
  await app.waitFor("id:proxy-save-success");
  expect(saveCalls[1]).toEqual({
    mode: "off",
    address: null,
  });

  await app.press("id:proxy-mode-custom");
  expect(app.value("id:proxy-address")).toBe("alice:supersecret@127.0.0.1:7890");
  await app.clear("id:proxy-address");
  await app.type("id:proxy-address", "bob:hidden@127.0.0.1:8080");
  await app.press("id:proxy-mode-off");
  await app.press("id:proxy-save");
  await app.waitFor("id:proxy-save-success");
  expect(saveCalls[2]).toEqual({
    mode: "off",
    address: null,
  });
  await app.press("id:proxy-mode-custom");
  expect(app.value("id:proxy-address")).toBe("alice:supersecret@127.0.0.1:7890");

  await app.clear("id:proxy-address");
  await app.type("id:proxy-address", "file:///tmp/proxy");
  await app.press("id:proxy-save");
  await app.waitFor("id:proxy-save-error");
  expect(app.texts().join("\n")).toContain("代理设置保存失败，请重试。");
  expect(app.texts().join("\n")).not.toContain("supersecret");
  expect(saveCalls).toHaveLength(4);
}, 25_000);

function backgroundAlpha(app: Awaited<ReturnType<typeof open>>, selector: string) {
  const color = app.viewStyle(selector)?.backgroundColor;
  return Number.parseInt(color?.slice(7) ?? "", 16);
}

test("窗口背景材质覆盖直播卡片和二级页，播放器画面保持不透明", async () => {
  const app = await openRoomTransitions(false, transitionCover, { "appearance.windowBackground": "mica" });
  const card = "id:live-room-card-bilibili-123";
  await app.waitFor(card);
  expect(backgroundAlpha(app, card)).toBeLessThan(255);
  await app.press(card);
  await app.waitFor("id:live-room-offline");
  await app.clock!.runFor(400);
  expect(app.shows("id:live-room")).toBe(true);
  expect(app.viewStyle("id:live-room")?.backgroundColor).toBe(undefined);
  expect(backgroundAlpha(app, "id:live-player-stage")).toBe(255);
  for (const panel of ["id:live-room-sidebar", "id:live-room-link-bar"]) {
    expect(backgroundAlpha(app, panel)).toBeGreaterThan(0);
    expect(backgroundAlpha(app, panel)).toBeLessThan(255);
  }
  await app.press("id:live-back");
  await app.waitFor(card);
  expect(backgroundAlpha(app, card)).toBeLessThan(255);
});

test("窗口背景与亮暗模式同步更新搜索框和范围选择框", async () => {
  const app = await open("./App.tsx", {
    ...minimumWindow, colorScheme: "light", reducedMotion: true,
    storage: { "appearance.windowBackground": "mica" },
    modules: { "rlive-native": baseNativeModules },
  });
  await app.press("id:live-search-open");
  const search = "id:live-search-frame";
  const scope = "id:live-search-scope-trigger";
  await app.waitFor(scope);
  const light = app.viewStyle(search)!;
  expect(backgroundAlpha(app, search)).toBeGreaterThan(0);
  expect(backgroundAlpha(app, search)).toBeLessThan(255);
  expect(app.viewStyle(scope)?.backgroundColor).toBe(light.backgroundColor);
  expect(app.viewStyle(scope)?.borderColors).toEqual(light.borderColors);
  await app.press("id:appearance-toggle");
  const dark = app.viewStyle(search)!;
  expect(dark.backgroundColor).not.toBe(light.backgroundColor);
  expect(dark.borderColors).not.toEqual(light.borderColors);
  expect(app.viewStyle(scope)?.backgroundColor).toBe(dark.backgroundColor);
  expect(app.viewStyle(scope)?.borderColors).toEqual(dark.borderColors);
  await app.hover(scope);
  expect(app.viewStyle(scope)?.backgroundColor).not.toBe(dark.backgroundColor);
  expect(backgroundAlpha(app, scope)).toBeLessThan(255);
  await app.press("id:live-search-scope");
  const selected = "role:option[全部]";
  await app.waitFor(selected);
  expect(app.accessibility(selected)?.selected).toBe(true);
  expect(backgroundAlpha(app, selected)).toBeGreaterThan(190);
  expect(backgroundAlpha(app, selected)).toBeLessThan(255);
  await app.press("role:option[主播]");
  await app.waitFor("id:live-search-scope >> text:主播");
});

test("窗口背景覆盖弹窗字段，切换系统亮暗保留草稿", async () => {
  const dialog = "id:iptv-follow-group-dialog";
  const field = "id:iptv-follow-group-name-input";
  for (const background of ["solid", "mica", "mica-alt", "acrylic"]) {
    const app = await open("./App.tsx", {
      ...minimumWindow, reducedMotion: true, colorScheme: "light",
      storage: { "appearance.windowBackground": background },
      modules: { "rlive-native": baseNativeModules },
    });
    await app.press("id:nav-follow");
    await app.press("id:follow-tab-iptv");
    await app.waitUntil(() => app.enabled("id:iptv-follow-manage-groups"));
    await app.press("id:iptv-follow-manage-groups");
    await app.waitFor(field);
    await app.type(field, "draft");
    const lightField = app.viewStyle(field)?.backgroundColor;
    await app.setColorScheme("dark");
    expect(app.value(field)).toBe("draft");
    expect(app.viewStyle(field)?.backgroundColor).not.toBe(lightField);
    if (background === "solid") {
      expect(backgroundAlpha(app, field)).toBe(255);
    } else {
      expect(backgroundAlpha(app, field)).toBeLessThan(255);
    }
    await app.keyboard.press("escape");
    await app.waitFor(dialog, { state: "gone" });
  }
}, 20_000);

test("设置保存和清除 IPTV 自定义源后即时同步频道源", async () => {
  let customUrl: string | null = null;
  const loads: string[] = [];
  const app = await open("./App.tsx", {
    ...desktop,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Iptv.listFavorites": async () => [],
        "Iptv.loadPlaylist": async (url: string) => {
          loads.push(url);
          const id = url.includes("first") ? "first" : url.includes("updated") ? "updated" : "builtin";
          return [{
            id,
            name: id === "builtin" ? "默认频道" : `自定义频道 ${id}`,
            group: "测试",
            protocol: "hls",
            logo: null,
            url: `https://example.test/${id}.m3u8`,
          }];
        },
        "Settings.getIptvCustomM3uUrl": async () => customUrl,
        "Settings.setIptvCustomM3uUrl": async (url?: string | null) => {
          customUrl = url?.trim() || null;
        },
      },
    },
  });

  await app.press("id:nav-iptv");
  await app.waitFor("id:iptv-channel-builtin");
  expect(app.shows("id:iptv-source-custom")).toBe(false);

  await app.press("id:nav-settings");
  await app.press("id:settings-open-network");
  await app.waitFor("id:iptv-m3u-url");
  await app.type("id:iptv-m3u-url", "https://example.test/first.m3u");
  await app.press("id:iptv-m3u-save");
  await app.waitFor("id:iptv-m3u-save-success");
  expect(app.accessibility("id:iptv-m3u-save-success")?.name).toBe("自定义 M3U 地址已保存");

  await app.press("id:nav-iptv");
  await app.waitFor("id:iptv-source-custom");
  await app.press("id:iptv-source-custom");
  await app.waitFor("id:iptv-channel-first");
  expect(app.accessibility("id:iptv-source-custom")?.selected).toBe(true);

  await app.press("id:nav-settings");
  await app.press("id:settings-open-network");
  await app.waitFor("id:iptv-m3u-url");
  expect(app.value("id:iptv-m3u-url")).toBe("https://example.test/first.m3u");
  await app.clear("id:iptv-m3u-url");
  await app.type("id:iptv-m3u-url", "https://example.test/updated.m3u");
  await app.press("id:iptv-m3u-save");
  await app.waitFor("id:iptv-m3u-save-success");
  expect(customUrl).toBe("https://example.test/updated.m3u");

  await app.press("id:nav-iptv");
  await app.waitFor("id:iptv-source-custom");
  await app.waitUntil(() => app.accessibility("id:iptv-source-chinese")?.selected === true);
  await app.waitFor("id:iptv-channel-builtin");
  await app.press("id:iptv-source-custom");
  await app.waitFor("id:iptv-channel-updated");
  expect(loads).toContain("https://example.test/first.m3u");
  expect(loads).toContain("https://example.test/updated.m3u");

  await app.press("id:nav-settings");
  await app.press("id:settings-open-network");
  await app.waitFor("id:iptv-m3u-url");
  expect(app.value("id:iptv-m3u-url")).toBe("https://example.test/updated.m3u");
  await app.clear("id:iptv-m3u-url");
  await app.press("id:iptv-m3u-save");
  await app.waitFor("id:iptv-m3u-save-success");
  expect(app.accessibility("id:iptv-m3u-save-success")?.name).toBe("自定义 M3U 地址已清除");
  expect(customUrl).toBeNull();

  await app.press("id:nav-iptv");
  await app.waitFor("id:iptv-source-custom", { state: "gone" });
  await app.waitUntil(() => app.accessibility("id:iptv-source-chinese")?.selected === true);
  await app.waitFor("id:iptv-channel-builtin");
}, 20_000);

test("窗口背景可切换四种材质，重启恢复偏好且不改变亮暗模式", async () => {
  const start = async (storage: Record<string, string>) => {
    const app = await open("./App.tsx", {
      ...minimumWindow, storage, reducedMotion: true, modules: { "rlive-native": baseNativeModules },
    });
    await app.press("id:nav-settings");
    await app.press("id:settings-open-appearance");
    await app.waitFor("id:window-background-solid");
    return app;
  };
  const key = "appearance.windowBackground";
  const app = await start({ [key]: "invalid" });
  expect(app.accessibility("id:window-background-solid")?.selected).toBe(true);
  const solidCard = app.viewStyle("id:theme-settings")?.backgroundColor;
  const solidAlpha = backgroundAlpha(app, "id:theme-settings");
  expect(backgroundAlpha(app, "id:theme-dark")).toBe(255);
  expect(backgroundAlpha(app, "id:app-sidebar")).toBe(255);
  for (const [value, label] of [["mica", "Mica"], ["mica-alt", "Mica Alt"], ["acrylic", "亚克力"]]) {
    await app.press(`role:button[${label}]`);
    expect(app.accessibility(`id:window-background-${value}`)?.selected).toBe(true);
    expect(backgroundAlpha(app, "id:app-sidebar")).toBeLessThan(255);
    expect(backgroundAlpha(app, "id:theme-settings")).toBeLessThan(solidAlpha);
    expect(backgroundAlpha(app, "id:theme-dark")).toBeLessThan(255);
    await app.waitUntil(() => app.storage()[key] === value);
  }
  const restored = await start(app.storage());
  expect(restored.accessibility("id:window-background-acrylic")?.selected).toBe(true);
  expect(restored.accessibility("id:theme-system")?.selected).toBe(true);
  for (const mode of ["dark", "light"]) {
    await restored.press(`id:theme-${mode}`);
    expect(backgroundAlpha(restored, "id:theme-settings")).toBeLessThan(solidAlpha);
  }
  await restored.press("role:button[纯色]");
  expect(backgroundAlpha(restored, "id:app-sidebar")).toBe(255);
  expect(backgroundAlpha(restored, "id:theme-dark")).toBe(255);
  expect(restored.viewStyle("id:theme-settings")?.backgroundColor).toBe(solidCard);
  await restored.waitUntil(() => restored.storage()[key] === "solid");
}, 25_000);

test("Windows 页签默认滑动，可切换淡入并在重启后恢复", async () => {
  const start = async (storage: Record<string, string>) => {
    const app = await open("./App.tsx", {
      ...minimumWindow, storage, modules: { "rlive-native": baseNativeModules },
    });
    await app.press("id:nav-settings");
    await app.type("id:settings-search", "滑动");
    await app.press("id:settings-open-appearance");
    await app.waitFor("页签切换动画");
    return app;
  };
  const key = "appearance.tabTransition";
  const app = await start({});
  expect(app.accessibility("id:tab-transition-slide")?.selected).toBe(true);
  await app.press("role:button[淡入]");
  expect(app.accessibility("id:tab-transition-fade")?.selected).toBe(true);
  await app.waitUntil(() => app.storage()[key] === "fade");
  const restored = await start(app.storage());
  expect(restored.accessibility("id:tab-transition-fade")?.selected).toBe(true);
  await restored.press("role:button[滑动]");
  expect(restored.accessibility("id:tab-transition-slide")?.selected).toBe(true);
  await restored.waitUntil(() => restored.storage()[key] === "slide");
});

test("主题偏好启动读取，设置页与侧栏同步并实时跟随系统", async () => {
  const setCalls: string[] = [];
  const app = await open("./App.tsx", {
    ...desktop,
    colorScheme: "dark",
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Settings.getTheme": async () => "light",
        "Settings.setTheme": async (theme: string) => {
          setCalls.push(theme);
        },
      },
    },
  });

  await app.waitFor("label:切换为深色模式");

  await app.press("id:nav-settings");
  await app.press("id:settings-open-appearance");
  await app.waitFor("id:theme-settings");
  expect(app.accessibility("id:theme-light")?.selected).toBe(true);
  expect(app.accessibility("id:theme-system")?.selected).toBe(false);

  await app.press("id:theme-system");
  expect(app.shows("label:切换为浅色模式")).toBe(true);
  await app.setColorScheme("light");
  await app.waitFor("label:切换为深色模式");
  await app.setColorScheme("dark");
  await app.waitFor("label:切换为浅色模式");

  await app.press("id:theme-light");
  await app.setColorScheme("dark");
  expect(app.shows("label:切换为深色模式")).toBe(true);

  await app.press("id:theme-dark");
  expect(app.accessibility("id:theme-dark")?.selected).toBe(true);
  await app.press("id:appearance-toggle");
  expect(app.accessibility("id:theme-light")?.selected).toBe(true);
  await app.waitUntil(() => setCalls.length >= 4);
  expect(setCalls).toEqual(["system", "light", "dark", "light"]);
}, 25_000);

test("主题读取失败时默认跟随系统，写入失败提示仅本次生效并在成功后清除", async () => {
  let failWrites = true;
  const setCalls: string[] = [];
  const app = await open("./App.tsx", {
    ...desktop,
    colorScheme: "dark",
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Settings.getTheme": async () => {
          throw new Error("settings unavailable");
        },
        "Settings.setTheme": async (theme: string) => {
          setCalls.push(theme);
          if (failWrites) throw new Error("settings read only");
        },
      },
    },
  });

  await app.press("id:nav-settings");
  await app.press("id:settings-open-appearance");
  await app.waitFor("id:theme-settings");
  expect(app.accessibility("id:theme-system")?.selected).toBe(true);

  await app.setColorScheme("light");
  await app.waitFor("label:切换为深色模式");
  await app.setColorScheme("dark");
  await app.waitFor("label:切换为浅色模式");

  await app.press("id:appearance-toggle");
  await app.waitFor("text:仅本次生效");
  expect(app.accessibility("id:theme-light")?.selected).toBe(true);
  expect(setCalls).toEqual(["light"]);

  const toast = "id:theme-write-error";
  expect(backgroundAlpha(app, toast)).toBe(255);
  await app.press("id:window-background-acrylic");
  expect(backgroundAlpha(app, toast)).toBeGreaterThan(230);
  expect(backgroundAlpha(app, toast)).toBeLessThan(255);
  await app.press("id:window-background-solid");
  expect(backgroundAlpha(app, toast)).toBe(255);

  failWrites = false;
  await app.press("id:theme-dark");
  await app.waitFor("text:仅本次生效", { state: "gone" });
  expect(setCalls).toEqual(["light", "dark"]);
  expect(app.accessibility("id:theme-dark")?.selected).toBe(true);
}, 25_000);

test("历史记录按原生直播能力标记 B站与抖音可进房", async () => {
  const now = Date.UTC(2026, 0, 15, 6);
  const app = await open("./App.tsx", {
    ...desktop,
    clock: { time: now },
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "History.historyList": async () => [
          {
            siteId: "bilibili",
            roomId: "23058",
            title: "B站历史直播",
            userName: "B站主播",
            cover: "",
            watchedAt: now,
          },
          {
            siteId: "douyin",
            roomId: "100",
            title: "抖音历史直播",
            userName: "抖音主播",
            cover: "",
            watchedAt: now - 60_000,
          },
        ],
      },
    },
  });

  await app.press("id:nav-history");
  await app.waitFor("text:B站历史直播");
  expect(app.shows("text:抖音历史直播")).toBe(true);
  expect(app.shows("id:open-watch:bilibili:23058")).toBe(true);
  expect(app.enabled("id:open-watch:bilibili:23058")).toBe(true);
  expect(app.shows("id:open-watch:douyin:100")).toBe(true);
  expect(app.enabled("id:open-watch:douyin:100")).toBe(true);
}, 15_000);

test("关闭默认续录后先等待录制操作，再换台或离页", async () => {
  const channels = [
    { id: "parity-a", name: "测试频道甲", url: "https://example.test/a.m3u8" },
    { id: "parity-b", name: "测试频道乙", url: "https://example.test/b.m3u8" },
  ].map((channel) => ({ ...channel, protocol: "hls", group: "测试", logo: null, headers: {} }));
  const items = channels.map(({ id, name }) => ({
    id, sourceKey: `iptv:${id}`, title: name, status: "recording", includeDanmaku: false,
    continueOnLeave: false, startedAt: 0, sizeBytes: 1024, durationMs: 1000, danmakuCount: 0,
    userName: name, cover: "", userAvatar: "", protocol: "hls",
  }));
  const findItem = (id: string) => items.find((item) => item.id === id)!;
  let startChoice: boolean | undefined;
  let continued: string | undefined;
  let stopped: string | undefined;
  let finishContinue: (() => void) | undefined;
  let finishStop: (() => void) | undefined;
  let noteContinue: (() => void) | undefined;
  let noteStop: (() => void) | undefined;
  const continuing = new Promise<void>((resolve) => { noteContinue = resolve; });
  const stopping = new Promise<void>((resolve) => { noteStop = resolve; });
  let stopAttempts = 0;
  const app = await open("./App.tsx", {
    ...desktop,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Recording.active": items,
        "Recording.startIptv": async (request: { channelId: string; continueOnLeave: boolean }) => {
          startChoice = request.continueOnLeave;
          return findItem(request.channelId);
        },
        "Recording.continueAfterLeave": async (id: string) => {
          await new Promise<void>((resolve) => { finishContinue = resolve; noteContinue?.(); });
          continued = id;
          return { ...findItem(id), continueOnLeave: true };
        },
        "Recording.stop": async (id: string) => {
          if (++stopAttempts === 1) throw new Error("测试收尾失败");
          await new Promise<void>((resolve) => { finishStop = resolve; noteStop?.(); });
          stopped = id;
          return { ...findItem(id), status: "completed" };
        },
        "Iptv.listFavoriteLibrary": async () => ({ favorites: [], groups: [] }),
        "Iptv.loadPlaylist": async () => channels,
        "Iptv.openPreview": async () => "http://127.0.0.1:43210/iptv",
        "Iptv.closePreview": () => undefined,
      },
    },
  });

  const stage = () => app.accessibility("id:iptv-player-stage")?.name;
  const startRecording = async () => {
    await app.press("id:iptv-recording");
    const keep = "id:iptv-recording-continue-on-leave";
    await app.waitFor(keep);
    expect(app.accessibility(keep)?.checked).toBe("true");
    expect(app.enabled("id:iptv-recording-danmaku")).toBe(false);
    await app.press(keep);
    await app.press("id:iptv-recording-start");
    await app.waitFor("label:停止录制并保存");
  };

  await app.press("id:nav-iptv");
  await app.waitFor("id:iptv-channel-parity-a");
  await app.press("id:iptv-channel-parity-a");
  await startRecording();
  expect(startChoice).toBe(false);

  await app.press("id:nav-settings");
  await app.waitFor("id:recording-leave-dialog");
  await app.press("role:button[留在频道]");
  await app.waitFor("id:recording-leave-dialog", { state: "gone" });
  expect(stage()).toBe("测试频道甲 播放器");

  await app.press("id:iptv-player-channel-parity-b");
  const continuePress = app.press("role:button[继续录制并离开]");
  await continuing;
  expect(stage()).toBe("测试频道甲 播放器");
  finishContinue?.();
  await continuePress;
  await app.waitUntil(() => stage() === "测试频道乙 播放器");
  expect(continued).toBe("parity-a");

  await app.press("id:nav-settings");
  await app.press("role:button[停止录制并离开]");
  await app.waitFor("text:停止录制失败：测试收尾失败");
  expect(stage()).toBe("测试频道乙 播放器");
  const stopPress = app.press("role:button[停止录制并离开]");
  await stopping;
  expect(stage()).toBe("测试频道乙 播放器");
  finishStop?.();
  await stopPress;
  await app.waitFor("id:settings-route");
  expect(stopped).toBe("parity-b");
}, 15_000);

test("视频搜索联想支持键盘选词和点击，最近搜索独立保存、复用和清理", async () => {
  const searches: string[] = [];
  const app = await open("./App.tsx", {
    ...minimumWindow,
    storage: { video_search_history: '[" 电影 ","电影","纪录片"]', live_search_history: '["直播"]' },
    modules: { "rlive-native": {
      ...baseNativeModules,
      "Video.searchSuggestions": async (site: string, keyword: string) => [keyword + "短片", keyword + "电影", site],
      "Video.browse": async (_site: string, section: string, keyword: string) => {
        if (section === "search") searches.push(keyword);
        return { items: [], hasMore: false };
      },
    } },
  });
  await app.press("id:nav-video");
  await app.press("id:video-search-open");
  await app.waitFor("label:复用最近搜索 电影");
  expect(app.shows("label:复用最近搜索 直播")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitFor("id:video-search-history", { state: "gone" });
  await app.type("id:video-search-input", "动画");
  await app.waitFor("label:搜索联想 动画电影");
  expect(searches).toEqual([]);
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitFor("id:video-search-empty");
  expect(app.value("id:video-search-input")).toBe("动画电影");
  expect(searches).toEqual(["动画电影"]);
  await app.press("id:video-search-clear");
  await app.waitFor("label:复用最近搜索 动画电影");
  await app.press("label:删除最近搜索 纪录片");
  await app.waitFor("label:复用最近搜索 纪录片", { state: "gone" });
  await app.press("label:复用最近搜索 电影");
  await app.waitFor("id:video-search-empty");
  expect(searches).toEqual(["动画电影", "电影"]);
  expect(app.storage().video_search_history).toBe('["电影","动画电影"]');
  await app.press("id:video-search-clear");
  app.onDialog(() => "取消");
  await app.press("id:video-search-history-clear");
  await app.waitFor("id:video-search-history");
  expect(app.storage().video_search_history).toBe('["电影","动画电影"]');
  app.onDialog(() => "清空");
  await app.press("id:video-search-history-clear");
  await app.waitFor("id:video-search-history", { state: "gone" });
  expect(app.storage().video_search_history).toBe("[]");
  expect(app.storage().live_search_history).toBe('["直播"]');
  await app.press("id:video-site-acfun");
  await app.type("id:video-search-input", "动画");
  await app.waitFor("label:搜索联想 acfun");
  await app.press("label:搜索联想 动画短片");
  await app.waitFor("id:video-search-empty");
  expect(app.storage().video_search_history).toBe('["动画短片"]');
});

test("视频搜索联想防抖并忽略迟到回复，失败仍可提交，链接不请求联想", async () => {
  const requests: string[] = [];
  let finish: ((values: string[]) => void) | undefined;
  const app = await open("./App.tsx", {
    ...minimumWindow,
    reducedMotion: true,
    colorScheme: "dark",
    modules: { "rlive-native": {
      ...baseNativeModules,
      "Video.searchSuggestions": async (_site: string, keyword: string) => {
        requests.push(keyword);
        if (keyword === "动画") return new Promise<string[]>((resolve) => { finish = resolve; });
        if (keyword === "动画片") return ["动画片推荐"];
        throw new Error("联想不可用");
      },
    } },
  });
  await app.press("id:nav-video");
  await app.press("id:video-search-open");
  await app.type("id:video-search-input", "动");
  await app.type("id:video-search-input", "画");
  await app.waitUntil(() => !!finish);
  await app.type("id:video-search-input", "片");
  await app.waitFor("label:搜索联想 动画片推荐");
  finish?.(["动画过期"]);
  await app.wait(300);
  expect(app.shows("label:搜索联想 动画片推荐")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:video-search-suggestions", { state: "gone" });
  await app.type("id:video-search-input", "集");
  await app.wait(400);
  expect(app.shows("id:video-search-suggestions")).toBe(false);
  await app.keyboard.press("enter");
  await app.waitFor("id:video-search-empty");
  expect(app.storage().video_search_history).toBe('["动画片集"]');
  await app.press("id:video-search-clear");
  await app.type("id:video-search-input", "片集");
  await app.waitFor("label:搜索联想 动画片集");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.storage().video_search_history === '["片集","动画片集"]');
  await app.press("id:video-search-clear");
  await app.type("id:video-search-input", "https://www.bilibili.com/video/BV1GJ411x7h7");
  await app.waitFor("id:video-search-direct-open");
  await app.wait(400);
  expect(requests).toEqual(["动画", "动画片", "动画片集", "片集"]);
  expect(app.storage().video_search_history).toBe('["片集","动画片集"]');
});

test("视频搜索组合筛选从首屏重查，续载保留条件，换词后重置", async () => {
  const requests: { keyword: string; page: number; filters: VideoSearchFilters }[] = [];
  const app = await open("./App.tsx", {
    ...minimumWindow,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Video.browse": async (_site: string, section: string, keyword: string, page: number, _cursor: null, filters: VideoSearchFilters) => {
          if (section !== "search") return { items: [], hasMore: false };
          requests.push({ keyword, page, filters });
          const items = Array.from({ length: page === 1 ? 40 : 1 }, (_, index) => ({
            id: `${page}-${index}`, kind: "ugc", siteId: "bilibili", cover: "", author: "作者", duration: 30,
            title: `请求${requests.length} 视频${index}`,
          }));
          return { items, hasMore: page === 1 };
        },
      },
    },
  });

  await app.press("id:nav-video");
  await app.press("id:video-search-open");
  expect(app.shows("id:video-search-filters")).toBe(false);
  await app.type("id:video-search-input", "动画");
  await app.keyboard.press("enter");
  await app.waitFor("label:打开 请求1 视频0");
  const lastOrder = app.layout("label:评论最多")!;
  expect(lastOrder.x + lastOrder.width).toBeLessThanOrEqual(app.layout("label:按时长筛选")!.x);
  const defaults = { order: "", duration: 0, zone: 0, pubTime: "" };
  expect(requests[0].filters).toEqual(defaults);
  await app.press("label:最新发布");
  await app.waitFor("label:打开 请求2 视频0");
  await app.press("label:最新发布");
  await app.press("label:按时长筛选");
  await app.press("10-30分钟");
  await app.waitFor("label:打开 请求3 视频0");
  await app.press("label:按分区筛选");
  await app.press("音乐");
  await app.waitFor("label:打开 请求4 视频0");
  await app.press("label:按发布时间筛选");
  await app.press("最近一周");
  await app.waitFor("label:打开 请求5 视频0");
  const combined = { order: "pubdate", duration: 2, zone: 3, pubTime: "week" };
  expect(requests[4]).toEqual({ keyword: "动画", page: 1, filters: combined });
  await app.scroll("id:video-cards", 3000);
  await app.waitFor("label:打开 请求6 视频0");
  expect(requests[5]).toEqual({ keyword: "动画", page: 2, filters: combined });

  await app.press("label:按发布时间筛选");
  await app.press("全部时间");
  await app.waitFor("label:打开 请求7 视频0");
  expect(requests[6]).toEqual({ keyword: "动画", page: 1, filters: { ...combined, pubTime: "" } });
  await app.press("label:按分区筛选");
  await app.keyboard.press("escape");
  await app.waitFor("id:video-search-input");
  await app.type("id:video-search-input", "电影");
  await app.keyboard.press("enter");
  await app.waitFor("label:打开 请求8 视频0");
  expect(requests[7]).toEqual({ keyword: "动画电影", page: 1, filters: defaults });
  await app.press("id:video-search-clear");
  await app.waitFor("id:video-search-hint");
  expect(app.shows("id:video-search-filters")).toBe(false);
});

test("视频搜索按平台和文章入口请求，原生失败可重试", async () => {
  const queries: string[][] = [];
  const suggestions: string[] = [];
  const app = await open("./App.tsx", {
    ...minimumWindow,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Video.searchSuggestions": async (_site: string, keyword: string) => {
          suggestions.push(keyword);
          return [];
        },
        "Video.browse": async (site: string, section: string, keyword: string | null, page: number) => {
          if (!keyword) return { items: [], hasMore: false };
          queries.push([site, section, keyword, String(page)]);
          if (queries.length === 2) throw new Error("AcFun 视频搜索服务暂不可用");
          const title = site === "bilibili" ? "B 站搜索结果" : "AcFun 视频搜索结果";
          return {
            items: section === "article-search" ? [] : [{
              id: site === "bilibili" ? "BV1search" : "ac123", kind: site === "bilibili" ? "ugc" : "acfun",
              siteId: site, title, cover: "", author: "测试作者", duration: 30,
            }],
            hasMore: false,
          };
        },
      },
    },
  });

  await app.press("id:nav-video");
  await app.press("id:video-search-open");
  await app.waitFor("id:video-search-hint");
  expect(app.shows("id:video-refresh")).toBe(false);
  await app.type("id:video-search-input", " 动画 ");
  await app.keyboard.press("enter");
  await app.waitFor("label:打开 B 站搜索结果");

  await app.press("id:video-site-acfun");
  await app.waitFor("text:AcFun 视频搜索服务暂不可用");
  expect(app.shows("id:video-search-filters")).toBe(false);
  await app.press("role:button[重试]");
  await app.waitFor("label:打开 AcFun 视频搜索结果");

  await app.keyboard.press("escape");
  await app.waitFor("id:video-search-open");
  await app.press("id:video-section-acfun-article");
  await app.press("id:video-search-open");
  await app.waitFor("text:没有找到相关文章");
  await app.press("id:video-search-clear");
  await app.type("id:video-search-input", "动");
  await app.waitFor("label:搜索联想 动画");
  await app.wait(300);
  expect(suggestions).toEqual([]);
  expect(queries).toEqual([
    ["bilibili", "search", "动画", "1"],
    ["acfun", "search", "动画", "1"],
    ["acfun", "search", "动画", "1"],
    ["acfun", "article-search", "动画", "1"],
  ]);
});

test("视频卡片右键复制、浏览器打开和查看投稿均不启动播放", async () => {
  const cardData = { kind: "ugc", id: "BV1GJ411x7h7", siteId: "bilibili", title: "示例视频", author: "示例作者", authorId: "123", duration: 60, cover: "" };
  const app = await open("./App.tsx", {
    ...minimumWindow,
    modules: { "rlive-native": {
      ...baseNativeModules,
      "Video.browse": async (_site: string, section: string, keyword: string) => {
        if (section === "author") return { items: [{ ...cardData, title: "投稿" + keyword }], hasMore: false };
        return { items: [cardData, { ...cardData, kind: "pgc", id: "456", title: "示例番剧" }], hasMore: false };
      },
    } },
  });
  await app.press("id:nav-video");
  const card = "label:打开 示例视频";
  async function choose(target: string, action: string) {
    await app.rightClick(target);
    await app.press("text:" + action);
    await app.waitFor("text:" + action, { state: "gone" });
  }
  await app.waitFor(card);
  await choose(card, "复制视频链接");
  expect(app.clipboard()).toBe("https://www.bilibili.com/video/BV1GJ411x7h7");
  await app.waitFor("id:video-card-action-info");
  await choose("label:打开 示例番剧", "复制视频编号");
  expect(app.clipboard()).toBe("ss456");
  await choose(card, "复制标题");
  expect(app.clipboard()).toBe("示例视频");
  await choose("label:打开 示例番剧", "在浏览器中打开");
  expect(app.openedUrls()).toEqual(["https://www.bilibili.com/bangumi/play/ss456"]);
  await choose(card, "查看作者投稿");
  const submission = "label:打开 投稿123";
  await app.waitFor(submission);
  await app.rightClick(submission);
  await app.waitFor("text:复制视频链接");
  expect(app.shows("text:查看作者投稿")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("text:复制视频链接", { state: "gone" });
  expect(app.shows(submission)).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor(card);
  expect(app.shows("id:seekable-video")).toBe(false);
}, 15_000);

test("视频卡片右键屏蔽 UP 主后按平台与 ID 隐藏，设置解除后恢复缓存", async () => {
  const card = { kind: "ugc", id: "BV1", siteId: "bilibili", title: "首条投稿", author: "示例作者", authorId: "42", duration: 60, cover: "" };
  const writes: unknown[][] = [];
  let reads = 0;
  const app = await open("./App.tsx", {
    ...minimumWindow, reducedMotion: true,
    modules: { "rlive-native": {
      ...baseNativeModules,
      "Settings.setVideoAuthorBlocked": async (platform: string, authorId: string, name: string, blocked: boolean) => {
        writes.push([platform, authorId, name, blocked]);
        if (writes.length === 1) throw new Error("模拟写入失败");
        return blocked ? [{ platform, authorId, name }] : [];
      },
      "Video.browse": async () => {
        reads++;
        return { items: [card,
          { ...card, id: "BV2", title: "另一条投稿", author: "作者旧名" },
          { ...card, id: "BV3", title: "同名投稿", authorId: "43" },
          { ...card, id: "BV4", title: "无编号投稿", authorId: null },
          { ...card, id: "ss1", kind: "pgc", title: "番剧" },
        ], hasMore: false };
      },
    } },
  });
  await app.press("id:nav-video");
  const target = "label:打开 首条投稿";
  await app.waitFor(target);
  await app.rightClick("label:打开 无编号投稿");
  await app.waitFor("text:复制视频链接");
  expect(app.shows("text:屏蔽此 UP 主")).toBe(false);
  await app.keyboard.press("escape");
  await app.rightClick(target);
  await app.press("text:屏蔽此 UP 主");
  await app.waitFor("id:video-card-action-error");
  expect(app.shows(target)).toBe(true);
  await app.press("id:video-card-action-retry");
  await app.waitFor(target, { state: "gone" });
  expect(app.shows("label:打开 另一条投稿")).toBe(false);
  expect(app.shows("label:打开 同名投稿")).toBe(true);
  expect(app.shows("label:打开 番剧")).toBe(true);
  expect(app.shows("id:seekable-video")).toBe(false);
  await app.press("id:nav-settings");
  await app.press("id:settings-open-playback");
  await app.press("id:settings-blocked-authors-manage");
  await app.waitFor("text:Bilibili UID 42");
  await app.press("label:解除屏蔽 示例作者");
  await app.waitFor("text:还没有屏蔽 UP 主");
  await app.keyboard.press("escape");
  await app.waitFor("id:settings-blocked-authors-manage");
  await app.press("id:nav-video");
  await app.waitFor(target);
  expect(reads).toBe(1);
  expect(writes).toEqual([true, true, false].map((blocked) => ["bilibili", "42", "示例作者", blocked]));
}, 15_000);

test("屏蔽 UP 主过滤整页后仍能续载，搜索和 AcFun 同号作者按平台区分", async () => {
  const card = { kind: "ugc", id: "BV1", siteId: "bilibili", title: "已屏蔽投稿", author: "同号作者", authorId: "42", duration: 60, cover: "" };
  const app = await open("./App.tsx", {
    ...minimumWindow, reducedMotion: true,
    modules: { "rlive-native": {
      ...baseNativeModules,
      "Settings.getBlockedVideoAuthors": async () => [{ platform: "bilibili", authorId: "42", name: "历史作者" }],
      "Video.browse": async (site: string, section: string, _keyword: string, page: number) => {
        if (site === "acfun") return { items: [{ ...card, kind: "acfun", siteId: site, id: "123", title: "同号投稿" }], hasMore: false };
        if (page === 1) return { items: [card], hasMore: section !== "search" };
        return { items: [{ ...card, id: "BV2" }, { ...card, id: "BV3", authorId: "7", title: "可见投稿" }], hasMore: false };
      },
    } },
  });
  await app.press("id:nav-video");
  await app.waitFor("text:当前结果已全部屏蔽");
  await app.press("role:button[加载更多]");
  await app.waitFor("label:打开 可见投稿");
  expect(app.shows("label:打开 已屏蔽投稿")).toBe(false);
  await app.press("id:video-search-open");
  await app.type("id:video-search-input", "投稿");
  await app.keyboard.press("enter");
  await app.waitFor("text:当前结果已全部屏蔽");
  await app.press("id:video-site-acfun");
  await app.waitFor("label:打开 同号投稿");
  await app.rightClick("label:打开 同号投稿");
  await app.waitFor("text:屏蔽此 UP 主");
  expect(app.shows("text:查看作者投稿")).toBe(false);
});

test("视频首页仅标记竖屏卡片，保留时长并显示有效播放数", async () => {
  const items = ["portrait", "landscape", "square", "unknown"].map((orientation, index) => ({
    id: `video-${index}`, kind: "ugc", siteId: "bilibili", title: `视频 ${index}`,
    cover: "", author: "作者", duration: 61, orientation, playCount: [12500, 0, -1, 897][index],
  }));
  const app = await open("./App.tsx", {
    ...minimumWindow,
    modules: { "rlive-native": {
      ...baseNativeModules,
      "Video.browse": async () => ({ items, hasMore: false }),
    } },
  });
  await app.press("id:nav-video");
  await app.waitFor("label:打开 视频 0，竖屏");
  expect(app.texts().filter((text) => text === "竖屏")).toHaveLength(1);
  expect(app.viewStyle("text:竖屏")?.backgroundColor).not.toBe(undefined);
  expect(app.texts().filter((text) => text === "1:01")).toHaveLength(4);
  expect(app.shows("label:打开 视频 0，竖屏 >> text:1.3万")).toBe(true);
  expect(app.shows("label:打开 视频 1 >> text:0")).toBe(false);
  expect(app.shows("label:打开 视频 2 >> text:0")).toBe(false);
  expect(app.shows("label:打开 视频 3 >> text:897")).toBe(true);
});

test("视频发现按 F5 刷新失败保留位置，成功回到首屏", async () => {
  let requests = 0;
  const items = Array.from({ length: 60 }, (_, index) => ({
    id: `video-${index}`, kind: "ugc", siteId: "bilibili", title: `发现视频 ${index}`,
    cover: "", author: "测试作者", duration: 30,
  }));
  const app = await open("./App.tsx", {
    ...minimumWindow,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Video.browse": async () => {
          requests++;
          if (requests === 2) throw new Error("测试刷新失败");
          return { items: requests === 1 ? items : [{ ...items[0], title: "刷新后的首屏" }, ...items.slice(1)], hasMore: false };
        },
      },
    },
  });

  await app.press("id:nav-video");
  const first = "label:打开 发现视频 0";
  await app.waitFor(first);
  const catalog = app.layout("id:video-catalog")!;
  const list = app.layout("id:video-cards")!;
  const scrollbar = app.layout("label:视频列表滚动条")!;
  const rightmost = app.layout("label:打开 发现视频 3")!;
  const categoryBar = app.layout("id:video-category-bar")!;
  const tabs = ["recommend", "popular", "bangumi", "movie"].map((id) => app.layout(`id:video-section-bilibili-${id}`)!);
  expect(categoryBar.height).toBe(40);
  expect(tabs[0].height).toBe(28);
  expect(tabs[0].y - categoryBar.y).toBe(6);
  expect(list.y - categoryBar.y - categoryBar.height).toBe(12);
  expect(tabs.map(({ width }) => width)).toEqual([88, 88, 88, 88]);
  expect(Math.abs((tabs[0].x + tabs[3].x + tabs[3].width) / 2 - (categoryBar.x + categoryBar.width / 2))).toBeLessThanOrEqual(1);
  expect(Math.abs(list.x + list.width - (catalog.x + catalog.width))).toBeLessThanOrEqual(1);
  expect(Math.abs(scrollbar.x + scrollbar.width - (list.x + list.width))).toBeLessThanOrEqual(1);
  expect(rightmost.x + rightmost.width).toBeLessThanOrEqual(scrollbar.x);
  expect(app.shows("id:video-refresh")).toBe(false);
  expect(app.shows("id:video-catalog-footer")).toBe(false);
  await app.scroll("id:video-cards", 2000);
  await app.waitUntil(() => !app.shows(first));

  await app.keyboard.press("f5");
  await app.waitFor("id:video-refresh-warning");
  await app.press("id:video-search-open");
  await app.press("id:video-search-back");
  await app.waitFor("id:video-cards");
  expect(app.shows(first)).toBe(false);

  await app.keyboard.press("f5");
  await app.waitFor("label:打开 刷新后的首屏");
  expect(requests).toBe(3);
});

test("关注页取消关注 UP 主和删除分组均需确认，取消不写入", async () => {
  let followRemoves = 0;
  let groupRemoves = 0;
  let follows = [{ siteId: "bilibili", mid: "42", name: "测试 UP 主", groupId: "g1", updatedAt: 1 }];
  let groups = [{ id: "g1", name: "常看" }];
  const app = await open("./App.tsx", {
    ...minimumWindow,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "VideoLibrary.videoFollowList": async () => follows,
        "VideoLibrary.videoFollowGroupList": async () => groups,
        "VideoLibrary.videoFollowRemove": async (mid: string) => {
          followRemoves++;
          follows = follows.filter((item) => item.mid !== mid);
        },
        "VideoLibrary.videoFollowGroupRemove": async (id: string) => {
          groupRemoves++;
          groups = groups.filter((group) => group.id !== id);
        },
      },
    },
  });
  const card = "id:video-follow-card:42";
  const unfollowDialog = "id:video-follow-remove-dialog";

  await app.press("id:nav-follow");
  await app.press("id:follow-tab-video");
  await app.waitFor(card);

  await app.press("id:video-follow-remove:42");
  await app.waitFor(unfollowDialog);
  expect(app.texts().join("\n")).toContain("测试 UP 主");
  await app.keyboard.press("return");
  await app.waitUntil(() => !app.shows(unfollowDialog));
  expect(followRemoves).toBe(0);
  expect(app.shows(card)).toBe(true);

  await app.press("id:video-follow-remove:42");
  await app.waitFor(unfollowDialog);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows(unfollowDialog));
  expect(followRemoves).toBe(0);

  await app.press("id:video-follow-remove:42");
  await app.waitFor(unfollowDialog);
  await app.press(`${unfollowDialog}-confirm`);
  await app.waitUntil(() => !app.shows(unfollowDialog) && !app.shows(card));
  expect(followRemoves).toBe(1);

  await app.press("id:video-follow-manage-groups");
  await app.waitFor("id:video-follow-group-dialog");
  await app.press("id:video-follow-group-delete:g1");
  await app.waitFor("id:video-follow-group-delete-confirm");
  expect(app.texts().join("\n")).toContain("常看");
  await app.press("id:video-follow-group-delete-cancel");
  await app.waitUntil(() => !app.shows("id:video-follow-group-delete-confirm"));
  expect(groupRemoves).toBe(0);
  expect(app.shows("id:video-follow-group-row:g1")).toBe(true);

  await app.press("id:video-follow-group-delete:g1");
  await app.waitFor("id:video-follow-group-delete-confirm");
  await app.press("id:video-follow-group-delete-confirm-action");
  await app.waitUntil(() => !app.shows("id:video-follow-group-row:g1"));
  expect(groupRemoves).toBe(1);
}, 20_000);

test("视频收藏读取失败后可重试，同编号番剧和 AcFun 视频独立显示", async () => {
  let reads = 0;
  const item = { id: "123", cover: "", author: "", duration: 0 };
  const app = await open("./App.tsx", {
    ...minimumWindow, reducedMotion: true,
    modules: { "rlive-native": {
      ...baseNativeModules,
      "VideoLibrary.videoFavoriteSet": async () => undefined,
      "VideoLibrary.videoFavoriteList": async () => {
        if (++reads === 1) throw new Error("读取失败");
        return [{ ...item, kind: "pgc", title: "番剧" }, { ...item, kind: "acfun", title: "A 站视频" }];
      },
    } },
  });
  await app.press("id:nav-follow");
  await app.press("id:follow-tab-video");
  await app.press("id:follow-category-favorites");
  await app.waitFor("text:无法读取视频收藏");
  await app.press("text:重试");
  await app.waitFor("label:打开 番剧");
  await app.rightClick("label:打开 A 站视频");
  await app.press("text:取消收藏");
  await app.waitFor("label:打开 A 站视频", { state: "gone" });
  expect(app.shows("label:打开 番剧")).toBe(true);
  expect(app.accessibility("id:follow-category-favorites")?.selected).toBe(true);
});

test("关注页视频分类可打开收藏并从播放页返回，取消收藏后原位显示空态", async () => {
  const card = { kind: "ugc", id: "BV1saved", title: "收藏作品", author: "示例作者", cover: "", duration: 120 };
  let saved = true;
  const app = await open("./App.tsx", {
    ...minimumWindow, reducedMotion: true,
    modules: { "rlive-native": {
      ...baseNativeModules,
      "VideoLibrary.videoFavoriteList": async () => saved ? [card] : [],
      "VideoLibrary.videoFavoriteSet": async (_item: unknown, favorite: boolean) => { saved = favorite; },
      "VideoLibrary.videoHistoryGet": async () => null,
      "Video.detail": async () => { throw new Error("测试视频不可用"); },
    } },
  });
  await app.press("id:nav-follow");
  expect(app.layout("id:follow-category-bar")?.height).toBe(40);
  expect(app.shows("id:follow-tab-recording")).toBe(false);
  expect(app.shows("id:follow-tab-downloads")).toBe(false);
  expect(app.shows("id:follow-category-downloads")).toBe(false);
  await app.press("id:follow-tab-video");
  expect(app.accessibility("id:follow-category-video")?.selected).toBe(true);
  await app.press("id:follow-category-favorites");
  const target = "label:打开 收藏作品";
  await app.waitFor(target);
  expect(app.shows("label:返回视频发现")).toBe(false);
  await app.press("id:video-favorite-default");
  await app.type("id:video-favorite-search", "bvsaved");
  await app.waitFor("text:没有匹配的视频");
  await app.press("text:清除筛选");
  await app.type("id:video-favorite-search", "示例 bv1saved");
  await app.waitFor(target);
  await app.press(target);
  await app.waitFor("id:video-playback");
  await app.keyboard.press("escape");
  await app.waitFor(target);
  expect(app.value("id:video-favorite-search")).toBe("示例 bv1saved");
  expect(app.accessibility("id:video-favorite-default")?.selected).toBe(true);
  await app.press("label:清除搜索");
  await app.press("id:video-favorite-all");
  expect(app.accessibility("id:follow-tab-video")?.selected).toBe(true);
  expect(app.accessibility("id:follow-category-favorites")?.selected).toBe(true);
  await app.rightClick(target);
  await app.press("text:取消收藏");
  await app.waitFor("text:还没有收藏的视频");
  expect(saved).toBe(false);
});

test("视频收藏自定义栏可创建、重命名、移动作品并确认删除", async () => {
  let groups = [{ id: "g1", name: "常看" }];
  let items = [
    { kind: "pgc", id: "123", title: "番剧作品", cover: "", author: "", duration: 120, savedAt: 200, groupId: "g1" },
    { kind: "acfun", id: "123", title: "A 站作品", cover: "", author: "", duration: 60, savedAt: 100 },
  ];
  const moves: string[][] = [];
  let groupDeletes = 0;
  const app = await open("./App.tsx", {
    ...desktop, reducedMotion: true,
    modules: { "rlive-native": {
      ...baseNativeModules,
      "VideoLibrary.videoFavoriteList": async () => items,
      "VideoLibrary.videoFavoriteGroups": async () => groups,
      "VideoLibrary.videoFavoriteGroupCreate": async (name: string) => {
        if (name === "常看") throw new Error("video_favorite_group_conflict: 收藏栏名称已存在");
        const group = { id: "g2", name };
        groups = [...groups, group];
        return group;
      },
      "VideoLibrary.videoFavoriteGroupRename": async (id: string, name: string) => {
        groups = groups.map((group) => group.id === id ? { ...group, name } : group);
      },
      "VideoLibrary.videoFavoriteGroupDelete": async (id: string) => {
        groupDeletes++;
        groups = groups.filter((group) => group.id !== id);
        items = items.map((item) => item.groupId === id ? { ...item, groupId: undefined } : item);
      },
      "VideoLibrary.videoFavoriteMove": async (kind: string, id: string, groupId: string) => {
        moves.push([kind, id, groupId]);
        items = items.map((item) => item.kind === kind && item.id === id
          ? { ...item, groupId: groupId || undefined } : item);
      },
    } },
  });
  const pgc = "label:打开 番剧作品";
  const acfun = "label:打开 A 站作品";
  await app.press("id:nav-follow");
  await app.press("id:follow-tab-video");
  await app.press("id:follow-category-favorites");
  await app.waitFor(pgc);
  await app.press("id:video-favorite-manage");
  await app.waitFor("id:video-favorite-group-dialog");
  await app.type("id:video-favorite-group-name-input", "常看");
  await app.press("id:video-favorite-group-save");
  await app.waitFor("text:收藏栏名称已存在");
  expect(app.value("id:video-favorite-group-name-input")).toBe("常看");
  await app.clear("id:video-favorite-group-name-input");
  await app.type("id:video-favorite-group-name-input", "待看");
  await app.press("id:video-favorite-group-save");
  await app.waitFor("id:video-favorite-group-row:g2");
  await app.press("id:video-favorite-group-rename:g2");
  await app.clear("id:video-favorite-group-name-input");
  await app.type("id:video-favorite-group-name-input", "学习");
  await app.press("id:video-favorite-group-save");
  await app.waitUntil(() => groups[1]?.name === "学习");
  await app.press("id:video-favorite-group-dialog-done");
  await app.waitUntil(() => !app.shows("id:video-favorite-group-dialog"));

  await app.rightClick(pgc);
  await app.press("id:video-favorite-choose");
  await app.press("id:video-favorite-target:g2");
  await app.waitUntil(() => moves.length === 1);
  expect(moves[0]).toEqual(["pgc", "123", "g2"]);
  await app.press("id:video-favorite-group:g2");
  await app.waitFor(pgc);
  await app.waitUntil(() => !app.shows(acfun));

  await app.press("id:video-favorite-manage");
  await app.waitFor("id:video-favorite-group-dialog");
  await app.press("id:video-favorite-group-delete:g2");
  await app.waitFor("id:video-favorite-group-delete-confirm");
  await app.press("id:video-favorite-group-delete-cancel");
  await app.waitUntil(() => !app.shows("id:video-favorite-group-delete-confirm"));
  expect(groupDeletes).toBe(0);
  await app.press("id:video-favorite-group-delete:g2");
  await app.waitFor("id:video-favorite-group-delete-confirm");
  await app.press("id:video-favorite-group-delete-confirm-action");
  await app.waitUntil(() => groupDeletes === 1 && !app.shows("id:video-favorite-group-row:g2"));
  await app.press("id:video-favorite-group-dialog-done");
  await app.waitUntil(() => !app.shows("id:video-favorite-group-dialog"));
  await app.waitFor(pgc);
  await app.waitFor(acfun);
  expect(app.accessibility("id:video-favorite-all")?.selected).toBe(true);
  expect(items).toHaveLength(2);
});

test("视频收藏可按类型、标题和作者筛选，清空搜索并切换排序", async () => {
  const items = [
    { kind: "ugc", id: "BVnew", title: "新动画", cover: "", author: "乙", duration: 120, savedAt: 300 },
    { kind: "acfun", id: "123", title: "AcFun 作品", cover: "", author: "创作者", duration: 900, savedAt: 200 },
    { kind: "pgc", id: "123", title: "热门番剧", cover: "", author: "", duration: 60, savedAt: 100 },
    { kind: "ugc", id: "BVold", title: "旧动画", cover: "", author: "甲", duration: 30, savedAt: 50 },
  ];
  const titles = items.map((item) => item.title);
  const app = await open("./App.tsx", {
    ...desktop, reducedMotion: true,
    modules: { "rlive-native": {
      ...baseNativeModules,
      "VideoLibrary.videoFavoriteList": async () => items,
    } },
  });
  const order = () => titles.flatMap((title) => {
    const frame = app.layout(`label:打开 ${title}`);
    return frame ? [{ title, frame }] : [];
  }).sort((left, right) => left.frame.y - right.frame.y || left.frame.x - right.frame.x)
    .map((entry) => entry.title);
  const only = (title: string) => app.waitUntil(() =>
    app.shows(`label:打开 ${title}`) && titles.filter((item) => item !== title)
      .every((item) => !app.shows(`label:打开 ${item}`)));
  await app.press("id:nav-follow");
  await app.press("id:follow-tab-video");
  await app.press("id:follow-category-favorites");
  await app.waitUntil(() => order().join("|") === [...titles].join("|"));

  await app.press("id:video-favorite-kind");
  await app.press("text:AcFun 视频");
  await only("AcFun 作品");
  await app.press("id:video-favorite-kind");
  await app.press("text:全部类型");
  await app.waitUntil(() => order().length === titles.length);

  await app.type("id:video-favorite-search", "创作者");
  await only("AcFun 作品");
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.value("id:video-favorite-search") === "" && order().length === titles.length);
  await app.type("id:video-favorite-search", "旧动画");
  await only("旧动画");
  await app.clear("id:video-favorite-search");
  await app.waitUntil(() => order().length === titles.length);

  await app.press("id:video-favorite-sort");
  await app.press("text:最早收藏");
  await app.waitUntil(() => order()[0] === "旧动画");
  await app.press("id:video-favorite-sort");
  await app.press("text:时长从长到短");
  await app.waitUntil(() => order()[0] === "AcFun 作品");
  await app.press("id:video-favorite-sort");
  await app.press("text:时长从短到长");
  await app.waitUntil(() => order()[0] === "旧动画");
});

test("离线播放从续播位置读取本地弹幕，开关飘屏不访问平台", async () => {
  const segments: number[] = [];
  let online = 0;
  const item = {
    id: "offline", kind: "ugc", contentId: "BV1offline", partId: "1", title: "离线视频", cover: "",
    author: "示例作者", duration: 900, quality: 80, qualityLabel: "1080P", status: "completed",
    downloadedBytes: 1024, totalBytes: 1024, createdAt: 1, watchProgress: 420, watchDuration: 900,
    cacheDanmaku: true,
  };
  const app = await open("./App.tsx", {
    ...minimumWindow,
    modules: { "rlive-native": {
      ...baseNativeModules,
      "VideoDownloads.list": async () => [item],
      "VideoDownloads.playbackInfo": async () => ({ item, url: "http://127.0.0.1/offline", progress: 420, duration: 900 }),
      "VideoDownloads.reportWatchProgress": async () => undefined,
      "VideoDownloads.danmaku": async (id: string, segment: number) => {
        if (id === item.id) segments.push(segment);
        return { items: [], hasMore: false };
      },
      "Video.danmaku": async () => { online++; return { items: [] }; },
    } },
  });
  await app.press("id:nav-follow");
  await app.press("id:follow-tab-video");
  await app.press("id:follow-category-downloads");
  await app.waitFor("id:download-play:offline");
  await app.press("id:download-play:offline");
  await app.waitFor("label:关闭飘屏");
  expect(app.shows("id:follow-category-bar")).toBe(false);
  await app.press("label:关闭飘屏");
  await app.press("label:开启飘屏");
  await app.waitFor("label:关闭飘屏");
  expect(segments).toEqual([2]);
  expect(online).toBe(0);
});

test("删除录制和下载均需确认，取消不写入", async () => {
  let recordingDeletes = 0;
  let downloadRemoves = 0;
  const now = Date.now();
  let recordings: NativeRecordingItem[] = [{
    id: "rec-1", sourceKey: "iptv:rec-1", title: "示例录制", userName: "", cover: "", userAvatar: "",
    protocol: "hls", status: "completed", startedAt: now, durationMs: 60_000, sizeBytes: 1024,
    includeDanmaku: false, continueOnLeave: true, danmakuCount: 0,
  }];
  recordings.push({ ...recordings[0], id: "rec-2", sourceKey: "live:twitch:alpha", title: "主播录制", siteId: "twitch" });
  let downloads = [{
    id: "download-1", kind: "ugc", contentId: "BV1confirm", partId: "1", title: "示例下载", cover: "",
    author: "示例作者", duration: 60, quality: 80, qualityLabel: "1080P", status: "completed",
    downloadedBytes: 1024, totalBytes: 1024, createdAt: now, watchProgress: 0, watchDuration: 0,
  }];
  const app = await open("./App.tsx", {
    ...minimumWindow,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Recording.list": async () => recordings,
        "Recording.delete": async (id: string) => {
          recordingDeletes++;
          recordings = recordings.filter((item) => item.id !== id);
        },
        "VideoDownloads.list": async () => downloads,
        "VideoDownloads.remove": async (id: string) => {
          downloadRemoves++;
          downloads = downloads.filter((item) => item.id !== id);
        },
      },
    },
  });

  await app.press("id:nav-follow");
  await app.press("id:follow-category-recording");
  await app.waitFor("label:回放 主播录制");
  expect(app.shows("label:回放 示例录制")).toBe(false);
  await app.press("id:follow-tab-iptv");
  await app.press("id:follow-category-iptv-recording");
  await app.waitFor("label:回放 示例录制");
  expect(app.shows("label:回放 主播录制")).toBe(false);
  await app.press("label:删除录制");
  await app.waitFor("id:recording-delete-dialog");
  expect(app.texts().join("\n")).toContain("示例录制");
  await app.keyboard.press("return");
  await app.waitUntil(() => !app.shows("id:recording-delete-dialog"));
  expect(recordingDeletes).toBe(0);
  expect(app.shows("id:recording-row")).toBe(true);

  await app.press("label:删除录制");
  await app.waitFor("id:recording-delete-dialog");
  await app.press("id:recording-delete-dialog-confirm");
  await app.waitUntil(() => !app.shows("id:recording-delete-dialog") && !app.shows("id:recording-row"));
  expect(recordingDeletes).toBe(1);

  await app.press("id:follow-tab-video");
  await app.press("id:follow-category-downloads");
  await app.waitFor("id:downloads-list");
  await app.press("id:download-delete:download-1");
  await app.waitFor("id:download-delete-dialog");
  expect(app.texts().join("\n")).toContain("示例下载");
  await app.keyboard.press("return");
  await app.waitUntil(() => !app.shows("id:download-delete-dialog"));
  expect(downloadRemoves).toBe(0);

  await app.press("id:download-delete:download-1");
  await app.waitFor("id:download-delete-dialog");
  await app.press("id:download-delete-dialog-confirm");
  await app.waitUntil(() => !app.shows("id:download-delete-dialog") && !app.shows("id:download-row"));
  expect(downloadRemoves).toBe(1);
}, 25_000);
