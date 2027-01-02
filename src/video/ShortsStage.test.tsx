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
    "VideoLibrary.videoFavoriteSet": async () => undefined,
    "VideoLibrary.videoFavoriteGroups": async () => [],
    "VideoLibrary.videoFollowGroupList": async () => [],
    "VideoLibrary.videoFollowUpsert": async () => undefined,
    "VideoLibrary.videoFollowRemove": async () => undefined,
    "Video.danmaku": async () => ({ items: [] }),
    "LiveDanmakuSend.status": async () => ({ available: false }),
  },
};

async function openShorts(platform: "android" | "windows" = "android", reducedMotion = true) {
  const mobile = platform === "android";
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform,
    width: mobile ? 360 : 1280,
    height: mobile ? 780 : 720,
    clock: {},
    reducedMotion,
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
  expect(app.shows("id:shorts-bottom-bar >> id:shorts-danmaku-toggle")).toBe(false);
  expect(app.shows("id:shorts-action-rail >> text:12")).toBe(true);
  for (const text of ["评论", "复制链接", "详情"]) {
    expect(app.shows(`id:shorts-action-rail >> text:${text}`)).toBe(false);
  }
  const buttons = ["shorts-author-avatar", "shorts-comment-button", "shorts-danmaku-toggle", "shorts-favorite-toggle", "shorts-share-button"];
  const portrait = app.layout("id:shorts-author-portrait")!;
  const center = portrait.x + portrait.width / 2;
  expect(portrait.width).toBe(32);
  expect(portrait.height).toBe(32);
  let lastBottom = 0;
  for (const id of buttons) {
    const button = app.layout(`id:shorts-action-rail >> id:${id}`)!;
    expect(button.y).toBeGreaterThanOrEqual(lastBottom);
    lastBottom = button.y + button.height;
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

test("短视频等待推荐、取流和缓冲时保留上下栏和进度条", async () => {
  let showCards!: () => void;
  let openStream!: () => void;
  const feed = new Promise<void>((resolve) => { showCards = resolve; });
  const stream = new Promise<void>((resolve) => { openStream = resolve; });
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 360, height: 780, clock: {},
    host: { params: { catalog: true } },
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Video.shorts": () => feed.then(() => ({ items: cards, hasMore: false })),
      "Video.open": (_kind: string, id: string) => stream.then(() => ({ sessionId: id, url: `https://example.test/${id}.mp4` })),
    } },
  });
  const opening = app.press("id:video-shorts-open");
  await app.waitFor("label:正在加载短视频");
  const controls = ["seekable-player-hud", "media-timeline", "seekable-player-controls", "video-danmaku-composer", "shorts-clean-toggle"];
  const frames = () => controls.map((id) => {
    const selector = `id:${id}`;
    expect(app.viewStyle(selector)?.effectiveOpacity).toBe(1);
    const frame = app.layout(selector)!;
    expect(frame.width).toBeGreaterThan(0);
    expect(frame.height).toBeGreaterThan(0);
    expect(frame.y + frame.height).toBeLessThanOrEqual(780);
    return frame;
  });
  const initial = frames();
  expect(app.enabled("role:adjustable[播放进度]")).toBe(false);
  await app.dragAndHold("id:shorts-gestures", { x: 0, y: 180 });
  expect(frames()).toEqual(initial);
  await app.drop();
  showCards();
  await app.waitFor("id:shorts-info >> text:短片1");
  expect(frames()).toEqual(initial);
  openStream();
  await opening;
  const video = "id:seekable-video";
  await app.waitFor(video);
  expect(frames()).toEqual(initial);
  await app.nativeEvent(video, "load", { duration: 60, size: { width: 720, height: 1280 } });
  expect(app.enabled("role:adjustable[播放进度]")).toBe(true);
  await app.nativeEvent(video, "progress", { currentTime: 0, duration: 60 });
  await app.nativeEvent(video, "progress", { currentTime: 0.25, duration: 60 });
  await app.nativeEvent(video, "buffer", { isBuffering: true });
  await app.waitFor("label:正在缓冲");
  expect(frames()).toEqual(initial);
  await app.drag("id:shorts-gestures", { x: 0, y: -160 });
  await app.waitFor("id:shorts-ui-current >> text:短片2");
  expect(frames()).toEqual(initial);
  expect(Number(app.accessibility("role:adjustable[播放进度]")?.value)).toBe(0);
  expect(app.enabled("role:adjustable[播放进度]")).toBe(false);
});

test("桌面短视频首片取流未完成时可连续滑入两条预取视频，复用播放器并丢弃迟到的首片", async () => {
  let releaseFirst!: () => void;
  const first = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const requests: string[] = [];
  const closed: string[] = [];
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 1280, height: 720, clock: {}, reducedMotion: false,
    host: { params: { catalog: true } },
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Video.open": async (kind: string, id: string) => {
        requests.push(id);
        if (id === "BV1") await first;
        return modules["rlive-native"]["Video.open"](kind, id);
      },
      "Video.close": (id: string) => { closed.push(id); },
    } },
  });
  const opening = app.press("id:video-shorts-open");
  await app.waitUntil(() => requests.length >= 3);
  expect(requests).toEqual(["BV1", "BV2", "BV3"]);
  expect(app.shows("id:shorts-info >> text:短片1")).toBe(true);
  expect(app.shows("id:seekable-video")).toBe(false);

  const player = (selector: string) => app.nativeProps(selector)!.props as {
    playerId: number; src: string; paused: boolean; muted: boolean;
  };
  for (const index of [2, 3]) {
    await app.dragAndHold("id:shorts-gestures", { x: 0, y: -180 });
    const next = player("id:shorts-video-next");
    expect(next.src).toBe(`https://example.test/BV${index}.mp4`);
    expect(next.paused).toBe(true);
    expect(next.muted).toBe(true);
    await app.drop();
    await app.waitFor(`id:shorts-info >> text:短片${index}`);
    const current = player("id:seekable-video");
    expect(current.playerId).toBe(next.playerId);
    expect(current.src).toBe(next.src);
    expect(current.paused).toBe(false);
  }
  releaseFirst();
  await opening;
  await app.waitUntil(() => closed.includes("BV1"));
  expect(closed).toEqual(["BV1"]);
  expect(requests).toEqual(["BV1", "BV2", "BV3"]);
  expect(player("id:seekable-video").src).toBe("https://example.test/BV3.mp4");
}, 15_000);

test("手机短视频没有推荐时仍能从顶部返回", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 360, height: 780, clock: {}, reducedMotion: true,
    host: { params: { catalog: true } },
    modules: { "rlive-native": { ...modules["rlive-native"], "Video.shorts": async () => ({ items: [], hasMore: false }) } },
  });
  await app.press("id:video-shorts-open");
  await app.waitFor("没有可播放的短视频");
  await app.press("id:seekable-player-hud >> label:返回");
  await app.waitFor("id:video-shorts-open");
});

test("手机短视频只接受竖向换片，轻点和长按不会误切，横向拖动不会换片", async () => {
  const app = await openShorts();
  const paused = () => (app.nativeProps("id:seekable-video")!.props as { paused: boolean }).paused;
  expect(app.shows("id:shorts-bottom-bar >> label:暂停")).toBe(false);
  await app.press("id:shorts-gestures");
  await app.waitUntil(paused);
  expect(app.shows("id:shorts-bottom-bar >> label:播放")).toBe(false);
  await app.clock!.runFor(550);
  await app.press("id:shorts-gestures");
  await app.waitUntil(() => !paused());

  await app.longPress("id:shorts-gestures");
  expect(app.shows("id:shorts-info >> text:短片1")).toBe(true);
  expect(paused()).toBe(false);

  await app.drag("id:shorts-gestures", { x: -140, y: 0 });
  expect(app.shows("id:shorts-info >> text:短片1")).toBe(true);

  await app.drag("id:shorts-gestures", { x: 0, y: 120 });
  expect(app.shows("id:shorts-info >> text:短片1")).toBe(true);

  await app.drag("id:shorts-gestures", { x: 0, y: -100 });
  await app.waitFor("id:shorts-info >> text:短片2");
  await app.drag("id:shorts-gestures", { x: 0, y: 100 });
  await app.waitFor("id:shorts-info >> text:短片1");
}, 15_000);

test("手机竖滑时上下栏和互动信息随画面移动，回弹或落位后只有当前片可操作", async () => {
  const app = await openShorts("android", false);
  const stage = "id:shorts-gestures";
  const bar = "id:shorts-bottom-bar";
  const previous = "id:shorts-ui-prev";
  const current = "id:shorts-ui-current";
  const next = "id:shorts-ui-next";
  await app.clock!.runFor(400);
  await app.dragAndHold(stage, { x: 0, y: -40 });
  expect(app.shows(next)).toBe(true);
  expect(app.enabled(next)).toBe(false);
  await app.drop();
  await app.waitFor(next, { state: "gone" });
  expect(app.shows(`${current} >> text:短片1`)).toBe(true);

  await app.dragAndHold(stage, { x: 0, y: -240 });
  expect(app.shows(`${current} >> text:短片1`)).toBe(true);
  expect(app.shows(`${current} >> id:seekable-player-hud`)).toBe(false);
  expect(app.shows(`${next} >> id:seekable-player-hud`)).toBe(true);
  await app.drop();
  await app.waitFor(`${current} >> text:短片2`);
  expect(app.enabled("id:shorts-comment-button")).toBe(true);

  await app.dragAndHold(stage, { x: 0, y: 240 });
  expect(app.shows(bar)).toBe(false);
  expect(app.shows(`${previous} >> id:media-timeline`)).toBe(true);
  expect(app.shows(`${previous} >> id:seekable-player-controls`)).toBe(true);
  expect(app.enabled(`${previous} >> id:shorts-clean-toggle`)).toBe(false);
  expect(app.shows(`${previous} >> text:短片1`)).toBe(true);
  expect(app.enabled(`${previous} >> id:shorts-comment-button`)).toBe(false);
  await app.drop();
  await app.waitFor(`${current} >> text:短片1`);
  expect(app.enabled(bar)).toBe(true);
  expect(app.shows(previous)).toBe(false);
  await app.press("id:shorts-more-actions");
  await app.waitFor("role:button[下一条短视频]");
  await app.back();
  await app.waitFor("role:button[下一条短视频]", { state: "gone" });
}, 15_000);

test("短视频收藏跟随当前条目，飘屏开关跨条目保留", async () => {
  const app = await openShorts();
  await app.press("label:收藏视频");
  await app.waitFor("label:取消收藏");
  await app.waitFor("已收藏到本机");
  await app.press("label:关闭飘屏");
  await app.drag("id:shorts-gestures", { x: 0, y: -100 });
  await app.waitFor("id:shorts-info >> text:短片2");
  expect(app.accessibility("id:shorts-favorite-toggle")?.name).toBe("收藏视频");
  expect(app.accessibility("id:shorts-danmaku-toggle")?.name).toBe("开启飘屏");
  await app.press("label:复制视频链接");
  expect(app.clipboard()).toBe("https://www.bilibili.com/video/BV2");
  await app.drag("id:shorts-gestures", { x: 0, y: 100 });
  await app.press("label:取消收藏");
  await app.waitFor("label:收藏视频");
});

test("短视频长按三倍速临时隐藏界面，松手恢复原倍速和手动隐藏状态", async () => {
  const app = await openShorts();
  const video = "id:seekable-video";
  const gestures = "id:shorts-gestures";
  const playback = () => app.nativeProps(video)!.props as { rate: number; paused: boolean };
  await app.nativeEvent(video, "load", { duration: 60, size: { width: 720, height: 1280 } });
  await app.nativeEvent(video, "progress", { currentTime: 0, duration: 60 });
  await app.nativeEvent(video, "progress", { currentTime: 0.25, duration: 60 });
  await app.press("id:shorts-more-actions");
  await app.press("role:button[1.5 倍]");
  await app.waitUntil(() => playback().rate === 1.5);
  for (const manual of [false, true]) {
    if (manual) await app.press("label:隐藏界面");
    await app.dragAndHold(gestures, { x: 0, y: 0 }, { hold: 600 });
    expect(playback().rate).toBe(3);
    await app.nativeEvent(video, "buffer", { isBuffering: true });
    expect(app.shows("3 倍速播放中")).toBe(true);
    for (const id of ["shorts-author-name", "shorts-favorite-toggle"]) {
      expect(app.viewStyle(`id:${id}`)?.effectiveOpacity ?? 0).toBe(0);
      expect(app.accessibility(`id:${id}`)).toBe(null);
      expect(app.enabled(`id:${id}`)).toBe(false);
    }
    expect(app.enabled("role:adjustable[播放进度]")).toBe(true);
    for (const control of ["id:shorts-more-actions", "id:media-timeline", "id:shorts-clean-toggle", "id:shorts-detail-button"]) {
      expect(app.viewStyle(control)?.effectiveOpacity).toBe(1);
      expect(app.enabled(control)).toBe(true);
    }
    await app.nativeEvent(video, "buffer", { isBuffering: false });
    await app.drop();
    expect(playback().rate).toBe(1.5);
    expect(app.enabled("id:shorts-favorite-toggle")).toBe(!manual);
    expect(app.accessibility("id:shorts-clean-toggle")?.selected).toBe(manual);
  }
  await app.press(gestures);
  expect(app.viewStyle("id:shorts-bottom-bar")?.effectiveOpacity).toBe(1);
  expect(app.enabled("id:shorts-clean-toggle")).toBe(true);
  expect(playback().paused).toBe(false);
});

test("手机短视频底栏不溢出，隐藏界面后返回可恢复，更多操作可换片和全屏", async () => {
  const app = await openShorts();
  expect(app.shows("id:shorts-action-rail >> label:下一条短视频")).toBe(false);
  expect(app.shows("id:shorts-rate-toggle")).toBe(false);
  const more = "id:seekable-player-hud >> id:shorts-more-actions";
  const detail = "id:shorts-bottom-bar >> id:shorts-detail-button";
  expect(app.shows("id:shorts-playback-settings")).toBe(false);
  expect(app.shows("id:shorts-action-rail >> id:shorts-detail-button")).toBe(false);
  expect(app.accessibility(more)?.name).toBe("更多操作");
  expect(app.accessibility(detail)?.name).toBe("返回详情页");
  const hud = app.layout("id:seekable-player-hud")!;
  const trigger = app.layout(more)!;
  expect(trigger.y - hud.y).toBe(3);
  expect(hud.x + hud.width - trigger.x - trigger.width).toBe(6);
  expect(app.viewStyle(more)!.backgroundColor).toBe(undefined);
  expect(app.shows("id:video-danmaku-composer")).toBe(true);

  const followColor = app.viewStyle("id:shorts-follow-button")!.backgroundColor;
  await app.press("id:shorts-follow-button");
  await app.waitFor("label:取消关注 测试作者");
  expect(app.layout("id:shorts-follow-button")!.width).toBe(24);
  expect(app.viewStyle("id:shorts-follow-button")!.backgroundColor).toBe(followColor);

  const bar = app.layout("id:shorts-bottom-bar")!;
  const controls = app.layout("id:seekable-player-controls")!;
  const composer = app.layout("id:video-danmaku-composer")!;
  const toggle = app.layout("id:shorts-bottom-bar >> id:shorts-clean-toggle")!;
  const detailLayout = app.layout(detail)!;
  expect(controls.x).toBeGreaterThanOrEqual(bar.x);
  expect(controls.x + controls.width).toBeLessThanOrEqual(bar.x + bar.width);
  expect(bar.y + bar.height).toBeLessThanOrEqual(780);
  expect(composer.x + composer.width).toBeLessThanOrEqual(toggle.x);
  expect(toggle.x + toggle.width).toBeLessThanOrEqual(detailLayout.x);

  await app.press("id:shorts-danmaku-toggle");
  await app.waitFor("label:开启飘屏");
  await app.press("id:shorts-danmaku-toggle");
  await app.waitFor("label:关闭飘屏");

  await app.press(more);
  const rate = "role:button[1.5 倍]";
  await app.waitFor(rate);
  expect(app.shows("label:关闭播放操作")).toBe(true);
  const tiles = ["auto", "mute", "prev", "next"].map((id) => app.layout(`id:shorts-more-${id}`)!);
  expect(tiles[0].height).toBe(64);
  expect(tiles[0].y).toBe(tiles[2].y);
  expect(tiles[0].x).toBe(tiles[3].x);
  expect(tiles[3].y).toBeGreaterThan(tiles[0].y);
  expect(app.layout(rate)!.height).toBeGreaterThanOrEqual(48);
  expect(app.enabled("role:button[上一条短视频]")).toBe(false);
  await app.press(rate);
  await app.waitFor(rate, { state: "gone" });

  await app.press(more);
  await app.waitFor(rate);
  expect(app.accessibility(rate)?.selected).toBe(true);
  await app.back();
  await app.press("role:button[隐藏界面]");
  expect(app.accessibility("id:shorts-author-name")).toBe(null);
  expect(app.enabled(detail)).toBe(true);
  await app.press(more);
  await app.waitFor(rate);
  await app.back();
  await app.waitFor("role:button[显示界面]");
  await app.back();
  await app.waitFor("role:button[隐藏界面]");
  await app.press(more);
  await app.press("role:button[下一条短视频]");
  await app.waitFor("id:shorts-info >> text:短片2");

  await app.press(more);
  expect(app.enabled("role:button[上一条短视频]")).toBe(true);
  await app.press("role:button[全屏]");
  await app.waitFor("label:退出全屏");
  expect(app.layout("label:退出全屏")!.y).toBeGreaterThanOrEqual(40);
  expect(app.layout(more)!.y).toBeGreaterThanOrEqual(40);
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

test("桌面短视频顶部换片和打开详情，右侧只显示互动按钮", async () => {
  const app = await openShorts("windows");
  expect(app.shows("id:shorts-bottom-bar >> label:暂停")).toBe(true);
  expect(app.shows("id:shorts-more-actions")).toBe(false);
  const previous = app.layout("id:seekable-player-hud >> label:上一条短视频")!;
  const next = app.layout("id:seekable-player-hud >> label:下一条短视频")!;
  const detail = app.layout("id:seekable-player-hud >> id:shorts-detail-button")!;
  expect(next.x).toBeGreaterThanOrEqual(previous.x + previous.width);
  expect(detail.x).toBeGreaterThanOrEqual(next.x + next.width);
  expect(app.enabled("label:上一条短视频")).toBe(false);
  await app.hover("id:shorts-favorite-toggle");
  const hovered = app.viewStyle("id:shorts-favorite-toggle")!;
  expect(hovered.backgroundColor).toBe(undefined);
  expect(hovered.borderWidths).toBe(undefined);
  expect(hovered.opacity).toBeLessThan(1);
  expect(app.accessibility("id:shorts-comment-button")?.name).toBe("查看评论");
  expect(app.accessibility("id:shorts-share-button")?.name).toBe("复制视频链接");
  expect(app.accessibility("id:shorts-detail-button")?.name).toBe("打开视频详情");

  const bar = app.layout("id:shorts-bottom-bar")!;
  const toggle = app.layout("id:shorts-clean-toggle")!;
  expect(toggle.y).toBeGreaterThanOrEqual(bar.y);
  expect(toggle.y + toggle.height).toBeLessThanOrEqual(bar.y + bar.height);
  expect(app.shows("id:shorts-rate-toggle >> text:倍速")).toBe(false);
  expect(app.shows("id:shorts-autonext-toggle >> text:循环")).toBe(false);
  expect(app.shows("id:shorts-clean-toggle >> text:隐藏界面")).toBe(false);
  expect(app.accessibility("id:shorts-rate-toggle")?.name).toBe("播放倍速 1 倍");
  await app.press("label:隐藏界面");
  expect(app.enabled("id:shorts-favorite-toggle")).toBe(false);
  expect(app.enabled("label:下一条短视频")).toBe(true);
  expect(app.enabled("id:shorts-rate-toggle")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.enabled("id:shorts-favorite-toggle"));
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

test("短视频暂停并隐藏界面后仍能拖动进度条，恢复界面保持暂停", async () => {
  const app = await openShorts();
  const video = "id:seekable-video";
  await app.nativeEvent(video, "load", { duration: 60, size: { width: 720, height: 1280 } });
  await app.press("id:shorts-gestures");
  const paused = () => (app.nativeProps(video)!.props as { paused: boolean }).paused;
  await app.waitUntil(paused);
  await app.press("label:隐藏界面");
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
  await app.press("label:显示界面");
  expect(app.enabled("id:shorts-favorite-toggle")).toBe(true);
  expect(paused()).toBe(true);
});
