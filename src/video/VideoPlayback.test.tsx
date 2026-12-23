import { expect, open, test } from "nsh/test";

const modules = {
  "rlive-native": {
    "Video.detail": async (_kind: string, id: string) => ({
      id, kind: "ugc", siteId: "bilibili", title: "竖屏测试视频", cover: "", author: "测试作者", duration: 120,
      description: "",
      parts: [{ id: "1", cid: 1, title: "正片", duration: 120 }],
      related: [],
      descriptionSpans: [],
    }),
    "Video.open": async () => ({ sessionId: "test", url: "https://example.test/test.mp4", qualities: [], quality: "0" }),
    "VideoDownloads.start": async (request: { kind: string; contentId: string; partId: string; quality: number; title: string }) => ({
      id: "download-test", kind: request.kind, contentId: request.contentId, partId: request.partId,
      title: request.title, cover: "", author: "测试作者", duration: 120, quality: request.quality, qualityLabel: "平台默认",
      status: "queued", downloadedBytes: 0, totalBytes: 0, createdAt: 1, watchProgress: 0, watchDuration: 120,
    }),
    "ImageCache.source": async (url: string) => url,
    "Video.close": () => undefined,
    "Video.playerMeta": async () => ({ subtitles: [], chapters: [] }),
    "Video.danmaku": async () => ({ items: [] }),
    "Video.comments": async () => ({ items: [], hasMore: false }),
    "Video.sidebarStats": async () => ({}),
    "VideoLibrary.videoHistoryGet": async () => null,
  },
};

test("手机播放操作从底部打开，返回不离开播放器，横屏选择设置后只留详情抽屉", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 360, height: 780, clock: {}, modules, reducedMotion: true,
  });
  const trigger = "id:video-more-actions";
  const panel = "id:video-more-actions-menu";
  await app.waitUntil(() => app.enabled(trigger));
  await app.press(trigger);
  await app.waitFor(panel);
  expect(app.layout(panel)!.y).toBeGreaterThan(390);
  expect(app.layout(panel)!.width).toBeGreaterThan(300);
  expect(app.shows("id:video-more-download")).toBe(true);
  await app.press("id:video-more-download");
  await app.waitFor("id:download-dialog");
  await app.press("id:download-dialog-confirm");
  await app.waitFor("已加入下载队列，可到关注页查看。");
  await app.back();
  await app.waitFor(panel, { state: "gone" });
  await app.press(trigger);
  await app.press("label:关闭播放操作");
  await app.waitFor(panel, { state: "gone" });
  await app.setViewport(780, 360);
  await app.press(trigger);
  await app.press("id:video-more-danmaku-settings");
  await app.waitFor(panel, { state: "gone" });
  await app.waitFor("id:video-sidebar-close");
  expect(app.accessibility("id:video-sidebar-settings")?.selected).toBe(true);
  await app.back();
  await app.waitFor("id:video-sidebar-close", { state: "gone" });
  expect(app.shows("id:seekable-player")).toBe(true);
}, 15_000);

test("触屏播放设置使用宽菜单，切换倍速后关闭并保留选择", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "ios", width: 390, height: 844, clock: {}, modules, colorScheme: "light",
    safeArea: { top: 40, bottom: 32, left: 0, right: 0 },
  });
  const trigger = "id:seekable-player-playback-settings";
  const option = "role:menuitemradio[1.5 倍]";
  await app.waitUntil(() => app.enabled(trigger));
  await app.press(trigger);
  await app.waitFor(option);
  expect(app.layout("id:seekable-player-rate-options")!.width).toBeGreaterThan(320);
  expect(app.layout(option)!.height).toBeGreaterThanOrEqual(48);
  await app.press(option);
  await app.waitFor(option, { state: "gone" });
  await app.press(trigger);
  await app.waitFor(option);
  expect(app.accessibility(option)?.checked).toBe("true");
  await app.keyboard.press("escape");
  await app.waitFor(option, { state: "gone" });
}, 15_000);

test("桌面播放操作锚定在顶部，Escape 只关闭浮层", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 1280, height: 720, clock: {}, modules, reducedMotion: true,
  });
  await app.waitUntil(() => app.enabled("id:video-more-actions"));
  await app.press("id:video-more-actions");
  await app.waitFor("id:video-more-download");
  expect(app.layout("id:video-more-actions-menu")!.y).toBeLessThan(360);
  await app.keyboard.press("escape");
  await app.waitFor("id:video-more-actions-menu", { state: "gone" });
  expect(app.shows("id:video-playback-actions")).toBe(true);
}, 15_000);

test("媒体流加载期间顶部 HUD 不显示视频标题", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 1280, height: 720, clock: {}, modules,
    reducedMotion: true,
  });
  await app.waitFor("id:seekable-player-hud");
  expect(app.shows("id:seekable-player-hud >> text:竖屏测试视频")).toBe(false);
}, 15_000);

test("手机竖屏把视频详情放在画面下方，旋转后收起并在返回时恢复", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 412, height: 850, clock: {}, modules,
  });
  await app.waitFor("id:seekable-player");
  await app.waitFor("id:video-playback-sidebar");
  const player = app.layout("id:seekable-player")!;
  const sidebar = app.layout("id:video-playback-sidebar")!;
  expect(sidebar.y).toBeGreaterThanOrEqual(player.y + player.height);
  expect(sidebar.width).toBe(412);
  expect(app.layout("id:video-playback-actions")).toBe(null);

  await app.setViewport(850, 412);
  await app.waitUntil(() => app.layout("id:video-playback-sidebar") === null);
  expect(app.layout("id:seekable-player")?.width).toBe(850);
  await app.press("id:video-sidebar-toggle");
  await app.waitFor("id:video-playback-sidebar");
  expect(app.layout("id:seekable-player")?.width).toBe(850);
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.layout("id:video-playback-sidebar") === null);

  await app.setViewport(412, 850);
  await app.waitFor("id:video-playback-sidebar");
  await app.press("id:video-sidebar-toggle");
  await app.waitUntil(() => app.layout("id:video-playback-sidebar") === null);
  expect(app.layout("id:seekable-player")?.height).toBe(850);
  await app.press("id:seekable-player-hud >> label:退出全屏");
  await app.waitFor("id:video-playback-sidebar");
  expect(app.layout("id:seekable-player")?.height).toBe(player.height);
  expect(app.shows("id:seekable-player")).toBe(true);
}, 15_000);

test("手机默认收起选区和合集，点按后可以展开", async () => {
  const parts = [
    { id: "1", cid: 1, title: "第一集", duration: 120 },
    { id: "2", cid: 2, title: "第二集", duration: 120 },
  ];
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 412, height: 850, clock: {},
    modules: {
      ...modules,
      "rlive-native": {
        ...modules["rlive-native"],
        "Video.detail": async (_kind: string, id: string) => ({
          id, kind: "ugc", siteId: "bilibili", title: "多选集测试视频", cover: "", author: "测试作者", duration: 120,
          description: "", parts, related: [], descriptionSpans: [],
          collection: { title: "测试合集", parts: [{ ...parts[0], bvid: id }, { ...parts[1], bvid: id }] },
        }),
      },
    },
    reducedMotion: true,
  });
  await app.waitFor("id:seekable-player");
  expect(app.shows("id:video-parts-list")).toBe(false);
  expect(app.shows("id:video-collection-list")).toBe(false);
  await app.press("id:video-parts-toggle");
  await app.waitFor("id:video-parts-list");
  await app.press("id:video-collection-toggle");
  await app.waitFor("id:video-collection-list");
}, 15_000);

test("横屏详情覆盖画面，关闭键、右滑和系统返回逐层收起", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 850, height: 412, clock: {}, modules,
  });
  await app.waitFor("id:seekable-player");
  expect(app.layout("id:video-playback-sidebar")).toBe(null);
  expect(app.layout("id:video-sidebar-backdrop")).toBe(null);
  await app.press("id:video-sidebar-toggle");
  await app.waitFor("id:video-playback-sidebar");
  await app.waitFor("id:video-sidebar-backdrop");
  expect(app.layout("id:seekable-player")?.width).toBe(850);
  await app.dragAndHold("id:video-playback-sidebar", { x: 30, y: 0 });
  await app.drop();
  await app.waitFor("id:video-sidebar-close");
  await app.press("id:video-sidebar-settings");
  await app.drag("id:video-playback-sidebar", { x: 120, y: 0 });
  expect(app.shows("id:video-sidebar-backdrop")).toBe(true);
  await app.press("id:video-sidebar-related");
  await app.press("id:video-sidebar-close");
  await app.waitUntil(() => app.layout("id:video-playback-sidebar") === null);
  await app.waitUntil(() => app.layout("id:video-sidebar-backdrop") === null);
  expect(app.layout("id:seekable-player")?.width).toBe(850);

  await app.press("id:video-sidebar-toggle");
  await app.waitFor("id:video-playback-sidebar");
  await app.drag("id:video-playback-sidebar", { x: 240, y: 0 });
  await app.waitUntil(() => app.layout("id:video-playback-sidebar") === null);
  await app.waitUntil(() => app.layout("id:video-sidebar-backdrop") === null);
  await app.press("id:video-sidebar-toggle");
  await app.waitFor("id:video-playback-sidebar");
  await app.back();
  await app.waitUntil(() => app.layout("id:video-playback-sidebar") === null);
  expect(app.layout("id:seekable-player")?.width).toBe(850);
}, 15_000);

test("横屏抽屉退场中重新打开不被旧回调关闭，旋转不残留遮罩", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 850, height: 412, clock: {}, modules,
  });
  await app.waitFor("id:video-sidebar-toggle");
  await app.press("id:video-sidebar-toggle");
  await app.waitFor("id:video-sidebar-close");
  app.clock!.pause();
  await app.press("id:video-sidebar-close");
  await app.clock!.runFor(48);
  expect(app.layout("id:video-sidebar-backdrop")).not.toBe(null);
  await app.press("id:video-sidebar-toggle");
  await app.clock!.runFor(600);
  app.clock!.resume();
  expect(app.shows("id:video-sidebar-close")).toBe(true);
  await app.setViewport(412, 850);
  await app.waitFor("id:video-playback-sidebar");
  expect(app.layout("id:video-sidebar-backdrop")).toBe(null);
  await app.setViewport(850, 412);
  await app.waitFor("id:video-sidebar-backdrop");
  await app.press("id:video-sidebar-backdrop", { position: { x: 80, y: 100 } });
  await app.waitUntil(() => app.layout("id:video-sidebar-backdrop") === null);
}, 15_000);
