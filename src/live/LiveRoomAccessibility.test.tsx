import { expect, open, test, type App, type OpenOptions } from "nsh/test";
import type { LiveCaptionPreferences, LiveCaptionSnapshot } from "rlive-native";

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

function captionModules(overrides: NonNullable<OpenOptions["modules"]>[string] = {}) {
  let preferences: LiveCaptionPreferences = {
    model: "qwen3",
    provider: "auto",
    vadEnabled: true,
    punctuationEnabled: true,
    speakerEnabled: false,
    hotwords: [],
    windowSeconds: 0.2,
    fontSize: 20,
    translationEnabled: false,
    translationFrom: "auto",
    translationTo: "zh-CN",
  };
  return {
    "rlive-native": {
      "Settings.getLiveCaptionPreferences": async () => preferences,
      "Settings.setLiveCaptionPreferences": async (next: LiveCaptionPreferences) => {
        preferences = next;
        return next;
      },
      "LiveCaptions.resourcesReady": async () => false,
      "LiveCaptions.start": async () => "caption-test-session",
      "LiveCaptions.snapshot": async (): Promise<LiveCaptionSnapshot> => ({
        state: "listening", text: "字幕样例", fontSize: 20, segments: [], partial: null,
      }),
      "LiveCaptions.stop": async () => {},
      ...overrides,
    },
  };
}

function captionTestState(app: App): {
  enabled: boolean;
  displayLines: { id: string; text: string; speakerId: number | null; translation?: string | null; partial?: boolean }[];
  text: string | null;
  message: string | null;
  translation: string | null;
  active: boolean;
  partial: string | null;
  entries: { text: string; speakerId: number | null; translation?: string }[];
} {
  const prefix = "字幕测试状态 ";
  const state = app.texts().find((text) => text.startsWith(prefix));
  if (!state) throw new Error("字幕测试状态未显示");
  return JSON.parse(state.slice(prefix.length));
}

test("字幕菜单支持悬停移出、点击和 Escape，首次本地开启须确认且选项选择后关闭", async () => {
  const starts: string[] = [];
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
    clock: {},
    reducedMotion: true,
    modules: captionModules({
      "LiveCaptions.start": async (url: string) => {
        starts.push(url);
        return "caption-test-session";
      },
    }),
  });
  const trigger = "id:live-captions-toggle";
  const local = `${trigger}-local`;
  const off = `${trigger}-off`;
  const consent = "id:live-captions-consent";

  await app.waitFor("id:live-native-video");
  await app.hover(trigger);
  await app.waitFor(local);
  expect(app.accessibility(off)?.checked).toBe("true");
  expect(app.enabled(local)).toBe(true);
  await app.hover("id:live-room-tab-chat");
  await app.waitFor(local, { state: "gone" });

  await app.press(trigger);
  await app.waitFor(local);
  await app.keyboard.press("escape");
  await app.waitFor(local, { state: "gone" });
  await app.keyboard.press("return");
  await app.waitFor(local);
  await app.press(local);
  await app.waitFor(local, { state: "gone" });
  await app.waitFor(consent);
  expect(app.accessibility(consent)?.role).toBe("alertdialog");
  expect(app.accessibility(trigger)?.selected).toBe(false);
  expect(starts).toEqual([]);
  await app.press("id:live-captions-consent-cancel");
  await app.waitFor(consent, { state: "gone" });
  expect(app.accessibility(trigger)?.selected).toBe(false);

  await app.press(trigger);
  await app.press(local);
  await app.waitFor(consent);
  await app.press("id:live-captions-consent-enable");
  await app.waitFor(consent, { state: "gone" });
  expect(app.accessibility(trigger)?.selected).toBe(true);
  await app.press(trigger);
  await app.waitFor(off);
  expect(app.accessibility(local)?.checked).toBe("true");
  await app.press(off);
  await app.waitFor(off, { state: "gone" });
  expect(app.accessibility(trigger)?.selected).toBe(false);

  // 已确认后再次开启无需再次检查资源，也不再出现首次确认。
  await app.press(trigger);
  await app.press(local);
  await app.waitUntil(() => app.accessibility(trigger)?.selected === true);
  expect(app.shows(consent)).toBe(false);
}, 15_000);

test("字幕资源已准备时直接开启，关闭后再次开启不显示首次确认", async () => {
  let checks = 0;
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    platform: "windows", width: 1200, height: 800, clock: {}, reducedMotion: true,
    modules: captionModules({ "LiveCaptions.resourcesReady": async () => { checks++; return true; } }),
  });
  const trigger = "id:live-captions-toggle";
  await app.waitFor("id:live-native-video");
  for (let attempt = 0; attempt < 2; attempt++) {
    await app.press(trigger);
    await app.press(`${trigger}-local`);
    await app.waitUntil(() => app.accessibility(trigger)?.selected === true);
    expect(app.shows("id:live-captions-consent")).toBe(false);
    await app.press(trigger);
    await app.press(`${trigger}-off`);
    await app.waitUntil(() => app.accessibility(trigger)?.selected === false);
  }
  expect(checks).toBe(2);
}, 15_000);

test("字幕资源检查失败时仍需确认，不静默开启字幕", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    platform: "windows", width: 1200, height: 800, clock: {}, reducedMotion: true,
    modules: captionModules({ "LiveCaptions.resourcesReady": async () => { throw new Error("资源检查失败"); } }),
  });
  await app.waitFor("id:live-native-video");
  await app.press("id:live-captions-toggle");
  await app.press("id:live-captions-toggle-local");
  await app.waitFor("id:live-captions-consent");
  expect(app.accessibility("id:live-captions-toggle")?.selected).toBe(false);
  await app.keyboard.press("escape");
  await app.waitFor("id:live-captions-consent", { state: "gone" });
  expect(app.accessibility("id:live-captions-toggle")?.selected).toBe(false);
}, 15_000);

test("资源检查期间禁用重复开启，离房后丢弃检查结果", async () => {
  let finishCheck: ((ready: boolean) => void) | undefined;
  let checks = 0;
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    platform: "windows", width: 1200, height: 800, clock: {}, reducedMotion: true,
    modules: captionModules({
      "LiveCaptions.resourcesReady": () => {
        checks++;
        return new Promise<boolean>((resolve) => { finishCheck = resolve; });
      },
    }),
  });
  const trigger = "id:live-captions-toggle";
  await app.waitFor("id:live-native-video");
  await app.press(trigger);
  const enablePress = app.press(`${trigger}-local`);
  await app.waitUntil(() => checks === 1);
  await app.press(trigger);
  await app.waitFor(`${trigger}-local`);
  expect(app.enabled(`${trigger}-local`)).toBe(false);
  expect(checks).toBe(1);
  await app.keyboard.press("escape");
  await app.press("id:live-back");
  finishCheck?.(false);
  await enablePress;
  await app.wait(50);
  expect(app.shows("id:live-captions-consent")).toBe(false);
  expect(app.shows("id:live-caption-overlay")).toBe(false);
}, 15_000);

test("字幕浮层字号保存失败回滚，重试成功后更新文字并可关闭会话", async () => {
  let failWrites = true;
  const sizes: number[] = [];
  const stops: string[] = [];
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { captionTest: true } },
    platform: "windows",
    width: 960,
    height: 600,
    clock: {},
    reducedMotion: true,
    modules: captionModules({
      "Settings.setLiveCaptionPreferences": async (next: LiveCaptionPreferences) => {
        sizes.push(next.fontSize);
        if (failWrites) throw new Error("字幕设置只读");
        return next;
      },
      "LiveCaptions.stop": async (sessionId: string) => { stops.push(sessionId); },
    }),
  });

  await app.waitFor("id:live-caption-text");
  const toolbar = app.layout("id:live-caption-toolbar")!;
  // 两个 28 DIP 点击热区和 32 DIP 数值槽，不再显示标签与单位。
  expect(app.layout("id:live-caption-font-size")!.width).toBe(88);
  expect(app.shows("id:live-caption-font-size >> text:字号")).toBe(false);
  expect(app.layout("label:减小字幕字号")!.width).toBe(28);
  expect(app.layout("label:增大字幕字号")!.width).toBe(28);
  const close = app.layout("label:关闭字幕")!;
  const source = app.layout("id:live-caption-translation-from")!;
  expect(close.y).toBe(source.y);
  expect(close.x + close.width).toBe(toolbar.x + toolbar.width - 8);
  await app.setViewport(640, 600);
  const narrowToolbar = app.layout("id:live-caption-toolbar")!;
  const narrowClose = app.layout("label:关闭字幕")!;
  const narrowSeparateWindow = app.layout("label:在独立窗口显示字幕")!;
  expect(narrowClose.y).toBe(narrowToolbar.y + 8);
  expect(narrowClose.x + narrowClose.width).toBe(narrowToolbar.x + narrowToolbar.width - 8);
  expect(narrowSeparateWindow.y).toBe(narrowClose.y);
  expect(narrowSeparateWindow.x + narrowSeparateWindow.width).toBeLessThanOrEqual(narrowClose.x);
  expect(app.layout("label:开启翻译")!.y).toBeGreaterThan(narrowClose.y);
  await app.setViewport(1440, 600);
  const wideToolbar = app.layout("id:live-caption-toolbar")!;
  expect(wideToolbar.width).toBeGreaterThan(1280);
  expect(app.layout("label:关闭字幕")!.x + app.layout("label:关闭字幕")!.width).toBe(wideToolbar.x + wideToolbar.width - 8);
  expect(app.layout("label:开启翻译")!.y).toBe(app.layout("label:关闭字幕")!.y);
  expect(app.spanStyle("id:live-caption-text >> text:字幕样例").fontSize).toBe(20);
  await app.press("label:增大字幕字号");
  await app.waitFor("text:字幕字号保存失败，请重试。");
  expect(app.shows("id:live-caption-font-size >> text:20")).toBe(true);
  expect(app.spanStyle("id:live-caption-text >> text:字幕样例").fontSize).toBe(20);
  expect(app.enabled("label:增大字幕字号")).toBe(true);

  failWrites = false;
  await app.press("label:增大字幕字号");
  await app.waitFor("id:live-caption-font-size >> text:22");
  await app.waitUntil(() => app.enabled("label:增大字幕字号"));
  expect(app.shows("text:字幕字号保存失败，请重试。")).toBe(false);
  expect(app.spanStyle("id:live-caption-text >> text:字幕样例").fontSize).toBe(22);
  expect(sizes).toEqual([22, 22]);

  await app.press("label:关闭字幕");
  await app.waitFor("id:live-caption-overlay", { state: "gone" });
  await app.waitUntil(() => stops.length === 1);
  expect(stops).toEqual(["caption-test-session"]);
  expect(app.accessibility("id:live-captions-toggle")?.selected).toBe(false);
  expect(captionTestState(app)).toMatchObject({ enabled: false, active: false, partial: null });
}, 15_000);

test("字幕转录只保存定稿，重复快照不重复且相同文本的新序号仍保留", async () => {
  let polls = 0;
  let snapshot: LiveCaptionSnapshot = {
    state: "listening", text: "未定稿甲", partial: "未定稿甲", fontSize: 20, segments: [],
  };
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { captionTest: true } },
    platform: "windows",
    width: 960,
    height: 600,
    clock: {},
    reducedMotion: true,
    modules: captionModules({
      "LiveCaptions.snapshot": async () => { polls++; return snapshot; },
    }),
  });

  await app.waitUntil(() => captionTestState(app).partial === "未定稿甲");
  expect(captionTestState(app)).toMatchObject({ active: true, entries: [] });
  snapshot = {
    ...snapshot, text: "定稿甲", partial: "未定稿乙",
    segments: [{ seq: 1, text: "定稿甲", speakerId: 1 }],
  };
  await app.waitUntil(() => captionTestState(app).partial === "未定稿乙");
  expect(captionTestState(app).entries).toEqual([{ text: "定稿甲", speakerId: 1 }]);
  expect(captionTestState(app).displayLines.map((line) => line.text)).toEqual(["定稿甲", "未定稿乙"]);
  const previousPolls = polls;
  await app.waitUntil(() => polls >= previousPolls + 2);
  expect(captionTestState(app).entries).toEqual([{ text: "定稿甲", speakerId: 1 }]);

  snapshot = {
    ...snapshot, partial: null,
    segments: [...snapshot.segments, { seq: 2, text: "定稿甲", speakerId: 2 }],
  };
  await app.waitUntil(() => captionTestState(app).entries.length === 2);
  const finalized = [{ text: "定稿甲", speakerId: 1 }, { text: "定稿甲", speakerId: 2 }];
  expect(captionTestState(app)).toMatchObject({ partial: null, entries: finalized });
  expect(captionTestState(app).displayLines.map((line) => line.speakerId)).toEqual([1, 2]);
  expect(captionTestState(app).displayLines[0].id).not.toBe(captionTestState(app).displayLines[1].id);
  snapshot = { ...snapshot, text: null, message: "暂未采集到播放声音；静音时暂停识别" };
  await app.waitUntil(() => captionTestState(app).message === "暂未采集到播放声音；静音时暂停识别");
  expect(captionTestState(app).displayLines.map((line) => line.text)).toEqual(["定稿甲", "定稿甲"]);
  await app.press("label:关闭字幕");
  await app.waitUntil(() => !captionTestState(app).active);
  expect(captionTestState(app).entries).toEqual(finalized);
}, 15_000);

test("独立字幕窗口重复打开复用，关闭窗口后字幕会话继续且可以重开", async () => {
  const starts: string[] = [];
  const stops: string[] = [];
  let polls = 0;
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { captionTest: true } },
    platform: "windows",
    width: 960,
    height: 600,
    clock: {},
    reducedMotion: true,
    modules: captionModules({
      "LiveCaptions.start": async (url: string) => {
        starts.push(url);
        return "caption-test-session";
      },
      "LiveCaptions.snapshot": async (): Promise<LiveCaptionSnapshot> => {
        polls++;
        return { state: "listening", text: "窗口字幕", fontSize: 20, segments: [], partial: null };
      },
      "LiveCaptions.stop": async (sessionId: string) => { stops.push(sessionId); },
    }),
  });

  await app.waitFor("id:live-caption-text");
  expect(app.windowIds()).toEqual(["main"]);
  await app.press("label:在独立窗口显示字幕");
  await app.waitUntil(() => app.windowIds().includes("live-captions"));
  await app.press("label:在独立窗口显示字幕");
  expect(app.windowIds()).toEqual(["main", "live-captions"]);
  expect(app.window("live-captions").state()).not.toBeNull();

  await app.window("live-captions").pressClose();
  await app.waitUntil(() => app.windowIds().length === 1);
  expect(app.windowIds()).toEqual(["main"]);
  const previousPolls = polls;
  await app.waitUntil(() => polls > previousPolls);
  expect(stops).toEqual([]);
  expect(starts).toEqual(["https://example.com/live-old.m3u8"]);
  expect(captionTestState(app)).toMatchObject({ enabled: true, active: true });
  expect(app.shows("id:live-caption-overlay")).toBe(true);

  await app.press("label:在独立窗口显示字幕");
  await app.waitUntil(() => app.windowIds().includes("live-captions"));
  expect(app.windowIds()).toEqual(["main", "live-captions"]);
  await app.window("live-captions").pressClose();
  expect(stops).toEqual([]);
  await app.press("label:关闭字幕");
  await app.waitUntil(() => stops.length === 1);
}, 15_000);

test("多个字幕定稿按序批量翻译，原文与译文逐句分行显示并同步回填转录", async () => {
  const requests: string[][] = [];
  const preferences: LiveCaptionPreferences = {
    model: "qwen3", provider: "auto", vadEnabled: true, punctuationEnabled: true,
    speakerEnabled: false, hotwords: [], windowSeconds: 0.2, fontSize: 20,
    translationEnabled: true, translationFrom: "en", translationTo: "zh-CN",
  };
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { captionTest: true } }, platform: "windows", width: 960, height: 600,
    clock: {}, reducedMotion: true,
    modules: captionModules({
      "Settings.getLiveCaptionPreferences": async () => preferences,
      "LiveCaptions.snapshot": async (): Promise<LiveCaptionSnapshot> => ({
        state: "listening", text: "World", partial: null, fontSize: 20,
        segments: [{ seq: 1, text: "Hello" }, { seq: 2, text: "World" }, { seq: 3, text: "Hello" }],
      }),
      "LiveCaptions.translateBatch": async (texts: string[]) => {
        requests.push(texts);
        return texts.map((text) => `译文 ${text}`);
      },
    }),
  });

  await app.waitUntil(() => requests.length === 1);
  expect(requests[0]).toEqual(["Hello", "World"]);
  await app.waitUntil(() => captionTestState(app).entries.length === 3 && captionTestState(app).entries.every((entry) => !!entry.translation));
  expect(captionTestState(app).entries.map((entry) => entry.translation)).toEqual(["译文 Hello", "译文 World", "译文 Hello"]);
  const rows = ["World", "译文 World", "Hello", "译文 Hello"].map((text) =>
    app.layout(`id:live-caption-text >> text:${text}`)!,
  );
  expect(rows.map((row) => row?.clipped)).toEqual([false, false, false, false]);
  for (let index = 1; index < rows.length; index++) {
    const previous = rows[index - 1];
    expect(rows[index].y).toBeGreaterThanOrEqual(previous.y + previous.height);
  }
  await app.press("label:关闭字幕");
}, 15_000);

test("顶栏源语言和目标语言用于定稿翻译，同步转录且关闭翻译后保留原文", async () => {
  const requests: { texts: string[]; from: string; to: string }[] = [];
  let snapshot: LiveCaptionSnapshot = {
    state: "listening", text: "Hello", partial: "下一句假设", fontSize: 20,
    segments: [{ seq: 1, text: "Hello" }],
  };
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { captionTest: true } }, platform: "windows", width: 960, height: 600,
    clock: {}, reducedMotion: true,
    modules: captionModules({
      "LiveCaptions.snapshot": async () => snapshot,
      "LiveCaptions.translateBatch": async (texts: string[], from: string, to: string) => {
        requests.push({ texts, from, to });
        return texts.map(() => to === "ja" ? "こんにちは" : "第一段中文译文");
      },
    }),
  });
  await app.waitFor("id:live-caption-text");
  await app.waitUntil(() => app.enabled("label:开启翻译"));
  expect(requests.length).toBe(0);
  await app.press("id:live-caption-translation-from");
  await app.keyboard.press("e");
  await app.keyboard.press("return");
  await app.waitUntil(() => app.enabled("label:开启翻译"));
  await app.press("label:开启翻译");
  await app.waitUntil(() => requests.length === 1);
  expect(requests[0]).toMatchObject({ texts: ["Hello"], from: "en", to: "zh-CN" });
  await app.waitUntil(() => captionTestState(app).displayLines.some((line) => !!line.translation));
  await app.press("id:live-caption-translation-to");
  await app.waitFor("role:option[日本语]");
  await app.press("role:option[日本语]");
  await app.waitUntil(() => app.enabled("label:开启翻译"));
  await app.waitFor("text:日本语");
  await app.waitUntil(() => requests.length === 2);
  expect(requests[1]).toMatchObject({ texts: ["Hello"], from: "en", to: "ja" });
  await app.waitUntil(() => captionTestState(app).displayLines.some((line) => !!line.translation));
  await app.waitUntil(() => captionTestState(app).entries[0]?.translation === "こんにちは");
  expect(app.shows("id:live-caption-text >> text:第一段中文译文")).toBe(false);
  expect(app.shows("id:live-caption-text >> text:Hello")).toBe(true);
  expect(app.spanStyle("id:live-caption-text >> text:こんにちは").fontSize).toBe(20);
  await app.press("label:仅翻译");
  expect(app.shows("id:live-caption-text >> text:Hello")).toBe(false);
  expect(app.shows("id:live-caption-text >> text:こんにちは")).toBe(true);
  expect(app.shows("id:live-caption-text >> text:下一句假设")).toBe(true);
  await app.press("label:在独立窗口显示字幕");
  await app.waitUntil(() => app.windowIds().includes("live-captions"));
  expect(app.texts()).toContain("こんにちは");
  await app.window("live-captions").pressClose();
  await app.press("label:开启翻译");
  await app.waitUntil(() => captionTestState(app).displayLines.every((line) => !line.translation));
  expect(app.shows("id:live-caption-text >> text:Hello")).toBe(true);
  snapshot = { ...snapshot, text: "Bye", partial: null, segments: [...snapshot.segments, { seq: 2, text: "Bye" }] };
  await app.waitUntil(() => captionTestState(app).entries.length === 2);
  expect(requests.length).toBe(2);
  expect(app.shows("id:live-caption-text")).toBe(true);
  await app.press("label:关闭字幕");
}, 15_000);

test("说话人移至顶栏，保存失败可重试，成功后重启识别且来源菜单只包含来源", async () => {
  let failWrites = true;
  const speakers: boolean[] = [];
  let starts = 0;
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { captionTest: true } }, platform: "windows", width: 720, height: 600,
    clock: {}, reducedMotion: true,
    modules: captionModules({
      "Settings.setLiveCaptionPreferences": async (next: LiveCaptionPreferences) => {
        speakers.push(next.speakerEnabled);
        if (failWrites) throw new Error("只读设置");
        return next;
      },
      "LiveCaptions.start": async () => `caption-${++starts}`,
    }),
  });
  await app.waitUntil(() => app.enabled("label:区分说话人"));
  await app.press("label:区分说话人");
  await app.waitFor("text:字幕设置保存失败，请重试。");
  expect(starts).toBe(1);
  failWrites = false;
  await app.press("label:区分说话人");
  await app.waitUntil(() => starts === 2);
  expect(speakers).toEqual([true, true]);
  await app.press("id:live-captions-toggle");
  await app.waitFor("id:live-captions-toggle-local");
  expect(app.shows("id:live-captions-toggle-speaker")).toBe(false);
  expect(app.shows("id:live-captions-toggle-window")).toBe(false);
  await app.keyboard.press("escape");
  await app.press("label:关闭字幕");
}, 15_000);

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

test("弹幕框内显示发送回执，失败时同时保留草稿和错误提示", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { composer: true, chatTest: true } },
    platform: "windows",
    width: 1200,
    height: 800,
    reducedMotion: true,
  });
  const input = "id:live-danmaku-send-input";
  const composer = "id:live-danmaku-composer";
  const feedback = "id:live-danmaku-send-feedback";
  await app.waitFor(input);

  await app.type(input, "框内反馈");
  await app.press("id:live-danmaku-send-submit");
  await app.waitUntil(() => app.accessibility(input)?.description === "平台已接受弹幕。");
  expect(app.value(input)).toBe("");
  expect(app.shows(`${composer} >> text:平台已接受弹幕。`)).toBe(true);

  await app.type(input, "发送失败");
  await app.press("id:live-danmaku-send-submit");
  await app.waitFor(feedback);
  expect(app.value(input)).toBe("发送失败");
  expect(app.accessibility(input)?.description).toBe("发送失败：模拟发送失败");
  const frame = app.layout(composer);
  const message = app.layout(feedback);
  const draft = app.layout(input);
  if (!frame || !message || !draft) throw new Error("弹幕框未布局");
  expect(draft.width).toBeGreaterThan(0);
  expect(message.width).toBeGreaterThan(0);
  expect(message.x).toBeGreaterThanOrEqual(draft.x + draft.width - 1);
  expect(message.x + message.width).toBeLessThanOrEqual(frame.x + frame.width);
  expect(message.y).toBeGreaterThanOrEqual(frame.y);
  expect(message.y + message.height).toBeLessThanOrEqual(frame.y + frame.height);
  await app.type(input, "重试");
  expect(app.shows(feedback)).toBe(false);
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

test("侧栏与飘屏按需共用弹幕连接，关闭最后一个入口或离房只断开一次", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { chatTest: true, chatCount: 1 } },
    platform: "windows",
    width: 1200,
    height: 800,
    clock: {},
  });
  const calls = () => app.texts().join("\n").match(/chat:(start|stop)/g) ?? [];
  await app.waitFor(chatRowID(1));
  await app.press("id:live-danmaku-toggle");
  expect(calls()).toEqual(["chat:start"]);
  await app.press("id:live-chat-toggle");
  expect(calls()).toEqual(["chat:start", "chat:stop"]);
  await app.press("id:live-danmaku-toggle");
  await app.waitUntil(() => calls().length === 3);
  await app.press("id:live-chat-toggle");
  await app.waitFor(chatRowID(1));
  expect(calls()).toEqual(["chat:start", "chat:stop", "chat:start"]);
  await app.press("id:live-back");
  expect(calls()).toEqual(["chat:start", "chat:stop", "chat:start", "chat:stop"]);
}, 15_000);

test("弹幕操作菜单使用原生菜单语义，选择复制后关闭并反馈结果", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { chatTest: true, chatCount: 1 } },
    platform: "windows",
    width: 1200,
    height: 800,
  });

  await app.waitFor(chatRowID(1));
  await app.press(chatRowID(1));
  await app.waitFor("id:live-chat-actions");
  expect(app.enabled("role:menuitem[复制]")).toBe(true);
  await app.press("role:menuitem[复制]");
  await app.waitFor("id:live-chat-actions", { state: "gone" });
  await app.waitUntil(() => {
    const texts = app.texts();
    return [
      "弹幕已复制",
      "复制请求已发送，请确认剪贴板内容",
      "复制弹幕失败，请重试。",
    ].some((text) => texts.includes(text));
  });
}, 15_000);

test("本人回显在舞台顶部居中停留十五秒后移除", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { selfEchoTest: true } },
    platform: "windows",
    width: 1200,
    height: 800,
    clock: {},
    reducedMotion: true,
  });
  const overlay = "id:live-danmaku-overlay";
  const item = "id:live-danmaku-item:0";
  await app.waitFor("id:live-echo-test-state");
  await app.waitFor(item);
  const stage = app.layout(overlay);
  const bullet = app.layout("id:live-danmaku-text:0");
  expect(app.spanStyle(`${item} >> text:回显样例`)).toMatchObject({ fontSize: 20, fontWeight: 700 });
  if (!stage || !bullet) throw new Error("本人弹幕布局未生成");
  expect(Math.abs((bullet.x + bullet.width / 2) - (stage.x + stage.width / 2))).toBeLessThanOrEqual(1);
  expect(bullet.y - stage.y).toBeLessThanOrEqual(1);

  await app.clock!.runFor(4_100);
  expect(app.shows("id:live-danmaku-item:1")).toBe(false);
  await app.clock!.runFor(9_900);
  expect(app.shows(item)).toBe(true);
  await app.waitUntil(() => !app.shows(item), { timeout: 2_000 });
  expect(app.shows(item)).toBe(false);
}, 15_000);

test("多轨弹幕同时滚动", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { selfEchoTest: true, chatCount: 6 } },
    width: 1280, height: 720, clock: {}, reducedMotion: false,
  });
  await app.clock!.pause();
  await app.waitFor("id:live-danmaku-item:6");
  const steady = app.workCounts();
  await app.clock!.runFor(2_000);
  expect(app.workCounts().commits).toBe(steady.commits);
  const tracks = new Set<number>();
  for (let index = 1; index <= 6; index++) {
    const row = app.layout(`id:live-danmaku-item:${index}`);
    if (!row) throw new Error(`第 ${index} 条滚动弹幕提前离场`);
    tracks.add(row.y);
  }
  expect(tracks.size).toBe(6);
});

test("Android 满轨时合并重复弹幕不重排，退场后可复用轨道", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { selfEchoTest: true, chatCount: 50 } },
    platform: "android",
    width: 360, height: 780, clock: {}, reducedMotion: false,
  });
  await app.clock!.pause();
  const first = "id:live-danmaku-item:1";
  await app.waitFor("id:live-danmaku-item:11");
  const row = app.layout(first);
  expect(row?.height).toBe(17);
  expect(app.shows("id:live-danmaku-item:12")).toBe(false);
  await app.clock!.runFor(1_500);
  const before = app.workCounts();
  await app.press("回显测试就绪");
  expect(app.layout(first)).toEqual(row);
  await app.waitFor("id:live-danmaku-item:12");
  expect(app.shows("id:live-danmaku-item:13")).toBe(false);
  expect(app.workCounts().textMeasures).toBe(before.textMeasures);
  await app.clock!.runFor(8_000);
  expect(app.shows(first)).toBe(false);
  await app.press("回显测试就绪");
  await app.waitFor("id:live-danmaku-item:13");
  expect(app.layout("id:live-danmaku-item:13")?.y).toBe(17);
});

test("舞台缩放和后续消息不清空在途飘屏，固定回显继续居中", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { selfEchoTest: true } },
    platform: "windows",
    width: 1200,
    height: 800,
    reducedMotion: false,
    clock: {},
  });
  await app.clock!.pause();
  const scrolling = "id:live-danmaku-item:1";
  await app.waitFor(scrolling);
  await app.setViewport(960, 600);
  expect(app.shows(scrolling)).toBe(true);
  await app.press("回显测试就绪");
  await app.waitFor("id:live-danmaku-item:2");
  expect(app.shows(`${scrolling} >> text:滚动样例`)).toBe(true);
  expect(app.shows(`${scrolling} >> text:×2`)).toBe(true);
  expect(app.shows("id:live-danmaku-item:3")).toBe(false);
  const stage = app.layout("id:live-danmaku-overlay");
  const bullet = app.layout("id:live-danmaku-text:0");
  if (!stage || !bullet) throw new Error("舞台缩放后本人弹幕消失");
  expect(Math.abs(bullet.x + bullet.width / 2 - stage.x - stage.width / 2)).toBeLessThanOrEqual(1);
  await app.clock!.runFor(2_000);
  expect(app.shows(scrolling)).toBe(true);
  expect(app.shows("id:live-danmaku-item:2")).toBe(true);
  await app.clock!.runFor(12_000);
  expect(app.shows(scrolling)).toBe(false);
  expect(app.shows("id:live-danmaku-item:2")).toBe(false);
});

test("少量弹幕从侧栏顶部向下排列，追加消息接在旧消息下方", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { chatTest: true, chatCount: 5 } },
    platform: "windows",
    width: 1200,
    height: 800,
  });

  await app.waitFor(chatRowID(5));
  expect(app.accessibility(chatRowID(1))?.label).toBe("选择我发送的弹幕");
  expect(app.accessibility(chatRowID(2))?.label).toBe("选择 用户2 的弹幕");
  const chatTextStyle = {
    fontSize: 14,
    fontWeight: 400,
    lineHeight: 20,
  };
  const userStyle = app.spanStyle(`${chatRowID(1)} >> text:用户1：`);
  const messageStyle = app.spanStyle(`${chatRowID(1)} >> text:弹幕 1`);
  expect(userStyle).toMatchObject(chatTextStyle);
  expect(messageStyle).toMatchObject(chatTextStyle);
  expect(userStyle.fontFamily).toBe(messageStyle.fontFamily);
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
