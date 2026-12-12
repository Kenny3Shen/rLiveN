import { expect, open, test, type App } from "nsh/test";
import theme from "../../theme.json";

const CHAT_LIST_ID = "id:live-chat-messages";
const SCROLL_TO_BOTTOM_ID = "id:live-chat-scroll-to-bottom";
const UNREAD_BADGE_ID = "id:live-chat-unread-count";

function chatRowID(id: number) {
  return `id:live-chat-row:${id}`;
}

function visibleChatRow(app: App, id: number) {
  const list = app.layout(CHAT_LIST_ID);
  const row = app.layout(chatRowID(id));
  if (!list || !row || row.hidden || row.clipped) return null;
  if (row.y < list.y - 1 || row.y + row.height > list.y + list.height + 1) return null;
  return { list, row };
}

function requireVisibleChatRow(app: App, id: number) {
  const result = visibleChatRow(app, id);
  if (!result) throw new Error(`弹幕 ${id} 未完整显示在弹幕栏视口内`);
  return result;
}

function scrollToBottomName(app: App) {
  return app.accessibility(SCROLL_TO_BOTTOM_ID)?.name ?? "";
}

function expectRowAtBottom(app: App, id: number) {
  const { list, row } = requireVisibleChatRow(app, id);
  expect(row.y).toBeGreaterThanOrEqual(list.y - 1);
  expect(list.y + list.height - (row.y + row.height)).toBeLessThanOrEqual(16);
}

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

test("点击静音时音量滑条归零，再次点击恢复原音量", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });
  const toggle = "id:live-volume-toggle";
  const thumb = "role:adjustable[直播音量]";

  await app.waitFor(toggle);
  await app.hover(toggle);
  await app.waitFor(thumb);
  expect(app.accessibility(thumb)?.value).toBe("80");

  await app.press(toggle);
  expect(app.accessibility(toggle)?.name).toBe("音量，已静音");
  expect(app.accessibility(thumb)?.value).toBe("0");
  expect(JSON.parse(app.storage()["rlive-player-volume"])).toEqual({ volume: 80, muted: true });

  await app.press(toggle);
  expect(app.accessibility(toggle)?.name).toBe("音量 80%");
  expect(app.accessibility(thumb)?.value).toBe("80");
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

test("进入直播间默认开启飘屏弹幕，允许手动关闭和重新开启", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { chatTest: true } },
    platform: "windows",
    width: 1200,
    height: 800,
  });

  const toggle = "id:live-danmaku-toggle";
  await app.waitFor(toggle);
  expect(app.accessibility(toggle)?.selected).toBe(true);
  expect(app.accessibility(toggle)?.name).toBe("关闭飘屏弹幕");

  await app.press(toggle);
  expect(app.accessibility(toggle)?.selected).toBe(false);
  expect(app.accessibility(toggle)?.name).toBe("打开飘屏弹幕");

  await app.press("id:live-room-tab-follow");
  await app.press("id:live-room-tab-chat");
  expect(app.accessibility(toggle)?.selected).toBe(false);

  await app.press(toggle);
  expect(app.accessibility(toggle)?.selected).toBe(true);
}, 15_000);

test("少量弹幕从侧栏顶部向下排列，追加消息接在旧消息下方", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { chatTest: true, chatCount: 5 } },
    platform: "windows",
    width: 1200,
    height: 800,
  });

  await app.waitFor(chatRowID(5));
  const chatTextStyle = {
    fontSize: 14,
    fontWeight: 600,
    lineHeight: 22.75,
    fontFamily: theme.cssVars.theme["font-live-content"],
  };
  const userStyle = app.spanStyle(`${chatRowID(1)} >> text:用户1：`);
  const messageStyle = app.spanStyle(`${chatRowID(1)} >> text:弹幕 1`);
  expect(userStyle).toMatchObject(chatTextStyle);
  expect(messageStyle).toMatchObject(chatTextStyle);
  expect(userStyle.color).not.toBe(messageStyle.color);
  const first = requireVisibleChatRow(app, 1);
  expect(first.row.y - first.list.y).toBeGreaterThanOrEqual(0);
  expect(first.row.y - first.list.y).toBeLessThanOrEqual(16);

  let previous = first.row;
  for (let id = 2; id <= 5; id++) {
    const current = requireVisibleChatRow(app, id).row;
    expect(current.y).toBeGreaterThanOrEqual(previous.y + previous.height - 1);
    previous = current;
  }

  await app.press("label:追加测试弹幕");
  await app.waitFor(chatRowID(6));
  const firstAfterAppend = requireVisibleChatRow(app, 1).row;
  const appended = requireVisibleChatRow(app, 6).row;
  expect(Math.abs(firstAfterAppend.y - first.row.y)).toBeLessThan(1);
  expect(appended.y).toBeGreaterThanOrEqual(previous.y + previous.height - 1);
}, 15_000);

test("弹幕满列表小幅上滚即暂停跟随，保留阅读位置并在回底后恢复", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { chatTest: true, chatCount: 200 } },
    platform: "windows",
    width: 1200,
    height: 800,
    reducedMotion: true,
  });

  await app.waitFor(chatRowID(200));
  await app.waitFor(SCROLL_TO_BOTTOM_ID, { state: "gone" });
  expectRowAtBottom(app, 200);

  const anchorID = 194;
  const anchorBeforeScroll = requireVisibleChatRow(app, anchorID).row;

  await app.scroll(CHAT_LIST_ID, -44);
  await app.waitFor(SCROLL_TO_BOTTOM_ID);

  const anchorAfterScroll = requireVisibleChatRow(app, anchorID).row;
  const scrolledBy = anchorAfterScroll.y - anchorBeforeScroll.y;
  expect(scrolledBy).toBeGreaterThanOrEqual(36);
  expect(scrolledBy).toBeLessThanOrEqual(52);

  await app.press("label:追加测试弹幕");
  await app.waitFor(UNREAD_BADGE_ID);
  await app.waitUntil(() => scrollToBottomName(app).includes("1 条未读消息"));
  const anchorAfter = requireVisibleChatRow(app, anchorID).row;
  expect(Math.abs(anchorAfter.y - anchorAfterScroll.y)).toBeLessThan(1);

  await app.press(SCROLL_TO_BOTTOM_ID);
  await app.waitFor(SCROLL_TO_BOTTOM_ID, { state: "gone" });
  await app.waitFor(chatRowID(201));
  expect(app.texts()).toContain("用户201：弹幕 201");
  expectRowAtBottom(app, 201);

  await app.press("label:追加测试弹幕");
  await app.waitFor(chatRowID(202));
  await app.waitFor(SCROLL_TO_BOTTOM_ID, { state: "gone" });
  expect(app.shows(UNREAD_BADGE_ID)).toBe(false);
  expectRowAtBottom(app, 202);

  await app.scroll(CHAT_LIST_ID, -44);
  await app.waitFor(SCROLL_TO_BOTTOM_ID);
  await app.press("label:追加测试弹幕");
  await app.waitFor(UNREAD_BADGE_ID);
  await app.waitUntil(() => scrollToBottomName(app).includes("1 条未读消息"));

  await app.scroll(CHAT_LIST_ID, 140);
  await app.waitFor(SCROLL_TO_BOTTOM_ID, { state: "gone" });
  expect(app.shows(UNREAD_BADGE_ID)).toBe(false);

  await app.press("label:追加测试弹幕");
  await app.waitFor(chatRowID(204));
  await app.waitFor(SCROLL_TO_BOTTOM_ID, { state: "gone" });
  expectRowAtBottom(app, 204);
}, 45_000);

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
