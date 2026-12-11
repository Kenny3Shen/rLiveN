import { expect, open, test } from "nsh/test";

test("原生直播 Video 直接暴露等待播放位置标签，且不新增视觉文字", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });

  await app.waitFor("id:live-native-video");
  expect(app.accessibility("id:live-native-video")?.name).toBe(
    "直播播放器，等待播放位置",
  );
  expect(app.shows("text:直播播放器，等待播放位置")).toBe(false);
  expect(app.shows("id:live-playback-status")).toBe(false);
}, 15_000);

test("快捷弹幕贴底居中，选取表情、收藏或历史不直接发送", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { composer: true } },
    platform: "windows",
    width: 960,
    height: 600,
    reducedMotion: true,
  });
  const stageID = "id:live-player-stage";
  const composerID = "id:live-danmaku-composer";
  const input = "id:live-danmaku-send-input";
  const togglePicker = "id:live-danmaku-picker-open";
  const popup = "id:live-danmaku-picker";
  await app.waitFor("id:live-native-video");
  await app.waitFor(togglePicker);
  expect(app.enabled(togglePicker)).toBe(true);
  await app.waitFor("id:live-room-tab-chat");
  expect(app.shows("id:live-danmaku-favorites-open")).toBe(false);

  function verifyCenter() {
    const stage = app.layout(stageID);
    const composer = app.layout(composerID);
    const pause = app.layout("id:live-pause-toggle");
    if (!stage || !composer || !pause) throw new Error("播放底栏未布局");
    expect(Math.abs(composer.x + composer.width / 2 - stage.x - stage.width / 2)).toBeLessThan(1);
    expect(Math.abs(composer.y - pause.y)).toBeLessThan(1);
    expect(composer.width).toBeGreaterThan(100);
  }

  verifyCenter();
  await app.press("id:live-window-fill");
  await app.waitFor("label:退出窗口全屏");
  verifyCenter();
  await app.press("id:live-back");
  await app.setViewport(1280, 720);
  verifyCenter();

  await app.type(input, "你好");
  await app.press(togglePicker);
  await app.waitFor(popup);
  expect(app.accessibility("id:live-danmaku-picker-emoji")?.selected).toBe(true);
  const tabList = app.layout("label:快捷弹幕来源");
  if (!tabList) throw new Error("快捷弹幕页签栏未布局");
  const tabWidth = tabList.width / 3;
  for (const [index, tab] of ["emoji", "favorites", "history"].entries()) {
    const layout = app.layout(`id:live-danmaku-picker-${tab}`);
    if (!layout) throw new Error(`快捷弹幕页签未布局：${tab}`);
    expect(Math.abs(layout.width - tabWidth)).toBeLessThan(1);
    expect(Math.abs(layout.x - tabList.x - index * tabWidth)).toBeLessThan(1);
  }
  await app.press("label:插入表情 微笑");
  await app.waitFor(popup, { state: "gone" });
  expect(app.value(input)).toBe("你好😀");
  await app.press(togglePicker);
  await app.press("id:live-danmaku-picker-favorites");
  await app.waitFor("label:填入收藏弹幕：收藏样例");
  await app.press("label:填入收藏弹幕：收藏样例");
  await app.waitFor(popup, { state: "gone" });
  expect(app.value(input)).toBe("收藏样例");
  await app.press(togglePicker);
  await app.press("id:live-danmaku-picker-history");
  await app.waitFor("label:填入发送历史：历史样例");
  await app.press("label:填入发送历史：历史样例");
  await app.waitFor(popup, { state: "gone" });
  expect(app.value(input)).toBe("历史样例");
  await app.press(togglePicker);
  await app.keyboard.press("escape");
  await app.waitFor(popup, { state: "gone" });
  expect(app.texts().join("\n")).not.toContain("send:");
}, 15_000);

test("窗口全屏返回只退一层，恢复原侧栏页签且不换流", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });

  await app.waitFor("id:live-native-video");
  await app.press("id:live-room-tab-follow");
  await app.press("id:live-window-fill");
  await app.waitFor("label:退出窗口全屏");
  expect(app.accessibility("id:live-room-tab-follow")).toBeNull();
  await app.press("id:live-back");

  await app.waitFor("id:live-room-tab-follow");
  expect(app.accessibility("id:live-room-tab-follow")?.selected).toBe(true);
  expect(app.shows("id:live-native-video")).toBe(true);
  expect(app.texts().join("\n")).not.toContain("close:https://example.com/live-old.m3u8");
}, 15_000);
