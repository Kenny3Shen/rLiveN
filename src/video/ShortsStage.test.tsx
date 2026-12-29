import { expect, open, test } from "nsh/test";

const cards = [1, 2, 3].map((index) => ({
  kind: "ugc",
  siteId: "bilibili",
  id: `BV${index}`,
  title: `短片${index}`,
  cover: "",
  author: "测试作者",
  authorId: `author${index}`,
  duration: 60,
  publishedAt: 0,
  playCount: 0,
  orientation: index === 2 ? "landscape" : "portrait",
  commentCount: 12,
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
    "VideoLibrary.videoFavoriteList": async () => [],
    "VideoLibrary.videoFavoriteGroups": async () => [],
    "VideoLibrary.videoFollowGroupList": async () => [],
    "VideoLibrary.videoFollowUpsert": async () => undefined,
    "VideoLibrary.videoFollowRemove": async () => undefined,
    "Video.danmaku": async () => ({ items: [] }),
    "LiveDanmakuSend.status": async () => ({ available: false }),
  },
};

async function openShorts(platform: "android" | "windows" = "android") {
  const mobile = platform === "android";
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform,
    width: mobile ? 360 : 1280,
    height: mobile ? 780 : 720,
    clock: {},
    reducedMotion: true,
    ...(mobile ? { safeArea: { top: 40, bottom: 32, left: 0, right: 0 } } : {}),
    host: { params: { catalog: true } },
    modules,
  });
  await app.waitFor("id:video-shorts-open");
  await app.press("id:video-shorts-open");
  await app.waitFor("id:shorts-info >> text:短片1");
  expect(app.shows("id:shorts-portrait")).toBe(false);
  expect(app.shows("id:shorts-mixed")).toBe(false);
  expect(app.shows("id:shorts-step-capsule")).toBe(false);
  expect(app.shows("id:shorts-danmaku-button")).toBe(false);
  expect(app.shows("id:shorts-action-rail >> text:12")).toBe(true);
  for (const text of ["评论", "复制链接", "详情"]) {
    expect(app.shows(`id:shorts-action-rail >> text:${text}`)).toBe(false);
  }
  const buttons = ["shorts-author-avatar", "shorts-comment-button", "shorts-share-button", "shorts-detail-button"];
  const portrait = app.layout("id:shorts-author-portrait")!;
  const center = portrait.x + portrait.width / 2;
  expect(portrait.width).toBe(32);
  expect(portrait.height).toBe(32);
  for (const id of buttons) {
    const button = app.layout(`id:${id}`)!;
    expect(button.width).toBe(48);
    expect(button.height).toBe(48);
    expect(button.x + button.width / 2).toBe(center);
    const style = app.viewStyle(`id:${id}`)!;
    expect(style.backgroundColor).toBe(undefined);
    expect(style.borderWidths).toBe(undefined);
  }
  const follow = app.layout("id:shorts-follow-button")!;
  expect(follow.width).toBe(24);
  expect(follow.height).toBe(24);
  expect(follow.x + follow.width / 2).toBe(center);
  const comment = app.layout("id:shorts-comment-button")!;
  expect(follow.y).toBeGreaterThan(portrait.y + portrait.height / 2);
  expect(follow.y).toBeLessThan(portrait.y + portrait.height);
  expect(follow.y + follow.height).toBeGreaterThan(portrait.y + portrait.height);
  const followBottom = follow.y + (mobile ? 48 : follow.height);
  expect(comment.y - followBottom).toBeGreaterThanOrEqual(mobile ? 8 : 16);
  expect(app.viewStyle("id:shorts-follow-button")!.backgroundColor).not.toBe(undefined);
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
  expect(app.shows("id:shorts-action-rail >> label:下一条短视频")).toBe(false);
  expect(app.shows("id:shorts-rate-toggle")).toBe(false);
  expect(app.shows("id:shorts-playback-settings")).toBe(true);
  expect(app.shows("id:video-danmaku-composer")).toBe(true);

  const followColor = app.viewStyle("id:shorts-follow-button")!.backgroundColor;
  await app.press("id:shorts-follow-button");
  await app.waitFor("label:取消关注 测试作者");
  expect(app.layout("id:shorts-follow-button")!.width).toBe(24);
  expect(app.viewStyle("id:shorts-follow-button")!.backgroundColor).toBe(followColor);

  const bar = app.layout("id:shorts-bottom-bar")!;
  const controls = app.layout("id:seekable-player-controls")!;
  const composer = app.layout("id:video-danmaku-composer")!;
  const toggle = app.layout("id:shorts-danmaku-toggle")!;
  const settingsLayout = app.layout("id:shorts-playback-settings")!;
  expect(controls.x).toBeGreaterThanOrEqual(bar.x);
  expect(controls.x + controls.width).toBeLessThanOrEqual(bar.x + bar.width);
  expect(bar.y + bar.height).toBeLessThanOrEqual(780);
  expect(composer.x + composer.width).toBeLessThanOrEqual(toggle.x);
  expect(toggle.x + toggle.width).toBeLessThanOrEqual(settingsLayout.x);

  await app.press("id:shorts-danmaku-toggle");
  await app.waitFor("label:开启飘屏");
  await app.press("id:shorts-danmaku-toggle");
  await app.waitFor("label:关闭飘屏");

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
  await app.waitFor("id:video-danmaku-composer");
  expect(app.shows("label:退出全屏")).toBe(true);
}, 15_000);

test("手机短视频点头像中心进入作者投稿，不误触关注徽标", async () => {
  const app = await openShorts();
  await app.press("id:shorts-author-avatar");
  await app.waitFor("id:video-author");
});

test("桌面短视频按列表顺序播放，换片与互动同列且底栏只保留图标", async () => {
  const app = await openShorts("windows");
  const previous = app.layout("id:shorts-action-rail >> label:上一条短视频")!;
  const next = app.layout("id:shorts-action-rail >> label:下一条短视频")!;
  const avatar = app.layout("id:shorts-author-avatar")!;
  const center = avatar.x + avatar.width / 2;
  expect(previous.x + previous.width / 2).toBe(center);
  expect(next.x + next.width / 2).toBe(center);
  expect(next.y).toBeGreaterThanOrEqual(previous.y + previous.height);
  expect(avatar.y - (next.y + next.height)).toBeGreaterThanOrEqual(16);
  expect(app.enabled("label:上一条短视频")).toBe(false);
  await app.hover("label:下一条短视频");
  const hovered = app.viewStyle("label:下一条短视频")!;
  expect(hovered.backgroundColor).toBe(undefined);
  expect(hovered.borderWidths).toBe(undefined);
  expect(hovered.opacity).toBeLessThan(1);
  expect(app.accessibility("id:shorts-comment-button")?.name).toBe("查看评论");
  expect(app.accessibility("id:shorts-share-button")?.name).toBe("复制视频链接");
  expect(app.accessibility("id:shorts-detail-button")?.name).toBe("打开视频详情");

  const bar = app.layout("id:shorts-bottom-bar")!;
  const toggle = app.layout("id:shorts-danmaku-toggle")!;
  expect(toggle.y).toBeGreaterThanOrEqual(bar.y);
  expect(toggle.y + toggle.height).toBeLessThanOrEqual(bar.y + bar.height);
  expect(app.shows("id:shorts-rate-toggle >> text:倍速")).toBe(false);
  expect(app.shows("id:shorts-autonext-toggle >> text:循环")).toBe(false);
  expect(app.shows("id:shorts-clean-toggle >> text:清屏")).toBe(false);
  expect(app.accessibility("id:shorts-rate-toggle")?.name).toBe("播放倍速 1 倍");
  expect(app.accessibility("id:shorts-clean-toggle")?.name).toContain("清屏");
  await app.press("id:shorts-rate-toggle");
  await app.waitFor("text:1.5x");
  await app.press("text:1.5x");
  await app.waitFor("label:播放倍速 1.5 倍");
  expect(app.shows("id:shorts-rate-toggle >> text:1.5x")).toBe(false);
  await app.press("id:shorts-autonext-toggle");
  await app.waitFor("label:播完自动连播，点击切换单集循环");
  expect(app.shows("id:shorts-autonext-toggle >> text:连播")).toBe(false);

  await app.press("label:下一条短视频");
  await app.waitFor("id:shorts-info >> text:短片2");
  await app.press("label:下一条短视频");
  await app.waitFor("id:shorts-info >> text:短片3");
  await app.press("label:上一条短视频");
  await app.waitFor("id:shorts-info >> text:短片2");
  await app.press("id:shorts-danmaku-toggle");
  await app.waitFor("label:开启飘屏");
}, 15_000);

test("短视频暂停时拖动进度条立即更新位置并保持暂停", async () => {
  const app = await openShorts();
  const video = "id:seekable-video";
  await app.nativeEvent(video, "load", { duration: 60, size: { width: 720, height: 1280 } });
  await app.press("id:shorts-gestures");
  await app.waitFor("label:播放");
  const thumb = app.layout("role:adjustable[播放进度]")!;
  await app.touch([{ id: 1, actions: [
    { type: "down", target: "role:adjustable[播放进度]" },
    { type: "move", position: { x: thumb.width / 2 + 80, y: thumb.height / 2 } },
    { type: "up" },
  ] }]);
  const seeks = (app.nativeCommands(video) ?? []).filter(({ name }) => name === "seek");
  expect(seeks).toHaveLength(1);
  const target = seeks[0].args as number;
  expect(target).toBeGreaterThan(10);
  expect(Number(app.accessibility("role:adjustable[播放进度]")?.value)).toBeCloseTo(target, 1);
  expect(app.shows("label:播放")).toBe(true);
});
