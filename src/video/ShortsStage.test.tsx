import { expect, open, test } from "nsh/test";

const cards = [1, 2, 3].map((index) => ({
  kind: "ugc",
  siteId: "bilibili",
  id: `BV${index}`,
  title: `短片${index}`,
  cover: "",
  author: "测试作者",
  duration: 60,
  publishedAt: 0,
  playCount: 0,
  orientation: "portrait",
  cid: index,
  aid: String(index + 10),
}));

const modules = {
  "rlive-native": {
    "Settings.getVideoRecommendApi": async () => "app",
    "Video.browse": async () => ({ items: [], hasMore: false }),
    "Video.shorts": async () => ({ items: cards, hasMore: false }),
    "Video.open": async (_kind: string, id: string) => ({
      sessionId: id,
      url: `https://example.test/${id}.mp4`,
    }),
    "Video.close": () => undefined,
    "VideoLibrary.videoFollowList": async () => [],
    "VideoLibrary.videoFollowGroupList": async () => [],
    "Video.danmaku": async () => ({ items: [] }),
    "LiveDanmakuSend.status": async () => ({ available: false }),
  },
};

async function openShorts() {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android",
    width: 360,
    height: 780,
    clock: {},
    reducedMotion: true,
    safeArea: { top: 40, bottom: 32, left: 0, right: 0 },
    host: { params: { catalog: true } },
    modules,
  });
  await app.waitFor("id:video-shorts-open");
  await app.press("id:video-shorts-open");
  await app.waitFor("id:shorts-info >> text:短片1");
  return app;
}

test("手机短视频只接受竖向换片，轻点和长按不会误切，横向拖动不会换片", async () => {
  const app = await openShorts();
  await app.press("id:shorts-gestures");
  await app.waitFor("label:播放");
  await app.press("label:播放");
  await app.waitFor("label:暂停");

  await app.longPress("id:shorts-gestures");
  expect(app.shows("id:shorts-info >> text:短片1")).toBe(true);
  expect(app.shows("label:暂停")).toBe(true);
  expect(app.shows("label:播放")).toBe(false);

  await app.drag("id:shorts-gestures", { x: -140, y: 0 });
  expect(app.shows("id:shorts-info >> text:短片1")).toBe(true);

  await app.drag("id:shorts-gestures", { x: 0, y: 120 });
  expect(app.shows("id:shorts-info >> text:短片1")).toBe(true);

  await app.drag("id:shorts-gestures", { x: 0, y: -100 });
  await app.waitFor("id:shorts-info >> text:短片2");
  await app.drag("id:shorts-gestures", { x: 0, y: 100 });
  await app.waitFor("id:shorts-info >> text:短片1");
}, 15_000);

test("手机短视频底栏不溢出，播放设置菜单可切换条目、清屏和全屏", async () => {
  const app = await openShorts();
  expect(app.shows("id:shorts-step-capsule")).toBe(false);
  expect(app.shows("id:shorts-rate-toggle")).toBe(false);
  expect(app.shows("id:shorts-playback-settings")).toBe(true);

  const bar = app.layout("id:shorts-bottom-bar")!;
  const controls = app.layout("id:seekable-player-controls")!;
  expect(controls.x).toBeGreaterThanOrEqual(bar.x);
  expect(controls.x + controls.width).toBeLessThanOrEqual(bar.x + bar.width);
  expect(bar.y + bar.height).toBeLessThanOrEqual(780);

  const settings = "id:shorts-playback-settings";
  await app.press(settings);
  const rate = "role:menuitemradio[1.5 倍]";
  await app.waitFor(rate);
  expect(app.layout(rate)!.height).toBeGreaterThanOrEqual(48);
  expect(app.enabled("role:menuitem[上一条短视频]")).toBe(false);
  await app.press(rate);
  await app.waitFor(rate, { state: "gone" });

  await app.press(settings);
  await app.waitFor(rate);
  expect(app.accessibility(rate)?.checked).toBe("true");
  await app.press("role:menuitemcheckbox[清屏]");
  await app.waitUntil(() => app.accessibility("id:shorts-author-name") === null);
  expect(app.layout("id:shorts-bottom-bar")).not.toBe(null);

  await app.press(settings);
  await app.press("role:menuitemcheckbox[清屏]");
  await app.waitFor("id:shorts-author-name");
  await app.press(settings);
  await app.press("role:menuitem[下一条短视频]");
  await app.waitFor("id:shorts-info >> text:短片2");

  await app.press(settings);
  expect(app.enabled("role:menuitem[上一条短视频]")).toBe(true);
  await app.press("role:menuitem[全屏]");
  await app.waitFor("label:退出全屏");
  expect(app.layout("label:退出全屏")!.y).toBeGreaterThanOrEqual(40);
  const fullscreenControls = app.layout("id:seekable-player-controls")!;
  expect(fullscreenControls.y + fullscreenControls.height).toBeLessThanOrEqual(780 - 32);

  await app.press("label:发送弹幕");
  await app.waitFor("id:video-danmaku-composer");
  await app.keyboard.press("escape");
  await app.waitFor("id:video-danmaku-composer", { state: "gone" });
  expect(app.shows("label:退出全屏")).toBe(true);
}, 15_000);
