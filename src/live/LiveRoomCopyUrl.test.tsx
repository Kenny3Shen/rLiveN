import { expect, open, test } from "nsh/test";

const PUBLIC_ONLINE_URL = "https://live.example.com/rooms/100?from=public";
const PUBLIC_OFFLINE_URL = "https://live.example.com/rooms/100/offline?from=public";
const desktop = { platform: "windows", width: 1200, height: 800, clock: {} } as const;

async function feedbackForClipboardResult(
  writeText: () => Promise<string>,
): Promise<string | undefined> {
  const app = await open("./LiveRoomCopyUrl.test-entry.tsx", {
    ...desktop,
    modules: {
      nsh: {
        "Clipboard.writeText": writeText,
      },
    },
  });

  await app.waitUntil(() => app.enabled("id:live-copy-room-url"));
  await app.press("id:live-copy-room-url");
  await app.waitFor("id:live-copy-room-url-feedback");
  return app.accessibility("id:live-copy-room-url-feedback")?.name;
}

test("手机房间操作收进底部面板，窄屏可展开定时工具和复制链接", async () => {
  const app = await open("./LiveRoomCopyUrl.test-entry.tsx", {
    platform: "android", width: 360, height: 780, clock: {}, reducedMotion: true,
  });
  await app.waitFor("id:live-room-more-actions");
  expect(app.shows("id:live-room-link-bar")).toBe(false);
  await app.press("id:live-room-more-actions");
  await app.waitFor("id:live-room-more-actions-menu");
  expect(app.layout("id:live-room-more-actions-menu")!.width).toBeLessThanOrEqual(360);
  await app.press("id:live-room-more-sleep-timer");
  await app.waitFor("id:live-room-sleep-timer-start");
  expect(app.layout("id:live-room-sleep-timer-start")!.height).toBeGreaterThanOrEqual(48);
  await app.waitUntil(() => app.enabled("id:live-room-more-copy-room-url"));
  await app.press("id:live-room-more-copy-room-url");
  await app.waitFor("id:live-room-more-actions-menu", { state: "gone" });
  await app.waitFor("id:live-copy-room-url-feedback");
}, 15_000);

test("手机直播竖屏面板可收起，横屏抽屉可右滑或返回关闭", async () => {
  const app = await open("./LiveRoomCopyUrl.test-entry.tsx", {
    platform: "android", width: 412, height: 850, clock: {}, reducedMotion: true,
  });
  await app.waitFor("id:live-room-sidebar");
  expect(app.layout("id:live-room-sidebar")?.width).toBe(412);
  expect(app.layout("id:live-room-sidebar-close")).toBe(null);
  await app.press("id:live-mobile-fullscreen");
  await app.waitUntil(() => app.layout("id:live-room-sidebar") === null);
  await app.press("id:live-mobile-fullscreen");
  await app.waitFor("id:live-room-sidebar");

  await app.setViewport(850, 412);
  await app.waitUntil(() => app.layout("id:live-room-sidebar") === null);
  expect(app.layout("id:live-room-sidebar-backdrop")).toBe(null);
  await app.press("id:live-chat-toggle");
  await app.waitFor("id:live-room-sidebar");
  await app.waitFor("id:live-room-sidebar-backdrop");
  expect(app.layout("id:live-room-sidebar")?.width).toBeLessThan(850);
  await app.press("id:live-room-sidebar-close");
  await app.waitUntil(() => app.layout("id:live-room-sidebar") === null);
  await app.waitUntil(() => app.layout("id:live-room-sidebar-backdrop") === null);
  await app.press("id:live-chat-toggle");
  await app.waitFor("id:live-room-sidebar");
  await app.drag("id:live-room-sidebar", { x: 220, y: 0 });
  await app.waitUntil(() => app.layout("id:live-room-sidebar") === null);
  await app.press("id:live-chat-toggle");
  await app.waitFor("id:live-room-sidebar");
  await app.back();
  await app.waitUntil(() => app.layout("id:live-room-sidebar") === null);
}, 15_000);

test("手机直播全屏锁定按钮固定在左侧并可解锁控制栏", async () => {
  const app = await open("./LiveRoomCopyUrl.test-entry.tsx", {
    platform: "android", width: 412, height: 850, clock: {}, reducedMotion: true,
  });
  await app.press("id:live-mobile-fullscreen");
  await app.waitFor("id:live-player-lock");
  expect(app.accessibility("id:live-player-lock")?.name).toBe("锁定播放器");
  await app.press("id:live-player-lock");
  await app.waitFor("label:解锁播放器");
  expect(app.layout("id:live-player-lock")!.x).toBeLessThan(80);
  await app.press("id:live-player-lock");
  await app.waitFor("label:锁定播放器");
}, 15_000);

test("首次进房即显示底部横栏，等待房间资料不改变布局", async () => {
  const app = await open("./LiveRoomCopyUrl.test-entry.tsx", {
    ...desktop,
    width: 960,
    height: 600,
    reducedMotion: true,
    host: { params: { openDelayMs: 3000, chat: true } },
  });
  const bar = "id:live-room-link-bar";
  const roomLink = "id:live-copy-room-url";
  const directLink = "id:live-copy-playback-url";
  const controls = "id:live-player-controls";
  const loading = "id:live-room-loading";
  const actionIDs = [
    "id:live-back",
    "id:live-pause-toggle",
    "id:live-refresh-playback",
    "id:live-volume-toggle",
    "id:live-audio-only-toggle",
    "id:live-room-more-actions",
    "id:live-playback-settings",
    "id:live-danmaku-toggle",
    "id:live-captions-toggle",
    "id:live-window-fill",
    "id:live-fullscreen-toggle",
    "id:live-chat-toggle",
  ];

  await app.waitFor(loading);
  expect(app.accessibility("id:live-room-title")?.name).toBe("Twitch online");
  expect(app.accessibility(loading)).toMatchObject({
    role: "progressbar",
    name: "正在加载直播流",
    busy: true,
  });
  expect(app.texts()).not.toContain("正在加载直播流");
  expect(app.texts()).not.toContain("正在读取房间资料");
  const bounds = app.layout(bar);
  expect(bounds?.height).toBe(41);
  expect(app.shows(roomLink)).toBe(true);
  expect(app.shows(directLink)).toBe(true);
  expect(app.enabled(roomLink)).toBe(false);
  expect(app.enabled(directLink)).toBe(false);
  expect(app.viewStyle(controls)?.effectiveOpacity).toBe(1);
  expect(app.shows("id:live-playback-status")).toBe(false);
  const actionBounds = actionIDs.map((id) => app.layout(id));
  for (const bounds of actionBounds) expect(bounds).not.toBeNull();
  expect(app.enabled("id:live-audio-only-toggle")).toBe(false);
  expect(app.enabled("id:live-room-more-actions")).toBe(false);
  expect(app.enabled("id:live-playback-settings")).toBe(false);
  expect(app.enabled("id:live-danmaku-toggle")).toBe(false);

  await app.clock!.fastForward(2_500);
  expect(app.shows(loading)).toBe(true);
  expect(app.enabled(roomLink)).toBe(false);
  expect(app.layout(bar)).toEqual(bounds);
  expect(app.viewStyle(controls)?.effectiveOpacity).toBe(1);
  await app.waitUntil(() => app.enabled(roomLink));
  await app.waitFor("id:live-room-title");
  expect(app.accessibility("id:live-room-title")?.name).toBe("复制房间链接测试");
  await app.waitUntil(() => app.enabled("id:live-audio-only-toggle"));
  await app.waitUntil(() => app.enabled("id:live-room-more-actions"));
  await app.waitUntil(() => app.enabled("id:live-danmaku-toggle"));
  expect(app.layout(bar)).toEqual(bounds);
  expect(app.viewStyle(controls)?.effectiveOpacity).toBe(1);
  actionIDs.forEach((id, index) => expect(app.layout(id)).toEqual(actionBounds[index]));
  expect(app.enabled("id:live-playback-settings")).toBe(false);
  expect(app.shows(loading)).toBe(true);

  await app.press("id:live-pause-toggle");
  await app.waitFor(loading, { state: "gone" });
  await app.press("id:live-pause-toggle");
  await app.waitFor(loading);

  await app.press("id:live-window-fill");
  await app.waitFor(bar, { state: "gone" });
  await app.press("id:live-back");
  expect(app.layout(bar)).toEqual(bounds);
}, 15_000);

test("复制房间链接只写公开地址，并在换房后清除旧反馈", async () => {
  const app = await open("./LiveRoomCopyUrl.test-entry.tsx", {
    ...desktop,
    clipboard: "旧的剪贴板内容",
  });

  await app.waitUntil(() => app.enabled("id:live-copy-room-url"));
  await app.press("id:live-copy-room-url");
  await app.waitFor("id:live-copy-room-url-feedback");
  expect(app.accessibility("id:live-copy-room-url-feedback")?.name).toBe(
    "复制请求已发送，请确认剪贴板内容",
  );
  expect(app.clipboardItem()?.text).toBe(PUBLIC_ONLINE_URL);

  await app.press("id:live-copy-test-offline");
  await app.waitFor("id:live-room-offline");
  expect(app.shows("id:live-room-loading")).toBe(false);
  expect(app.shows("id:live-copy-room-url-feedback")).toBe(false);
  expect(app.enabled("id:live-copy-room-url")).toBe(true);
  await app.press("id:live-copy-room-url");
  await app.waitFor("id:live-copy-room-url-feedback");
  expect(app.clipboardItem()?.text).toBe(PUBLIC_OFFLINE_URL);

  await app.press("id:live-copy-test-missing");
  await app.waitUntil(() => !app.enabled("id:live-copy-room-url"));
  expect(app.shows("id:live-copy-room-url-feedback")).toBe(false);
  await expect(app.press("id:live-copy-room-url")).rejects.toMatchObject({
    code: "ERR_NSH_TEST_DISABLED",
  });
  expect(app.clipboardItem()?.text).toBe(PUBLIC_OFFLINE_URL);
}, 15_000);

test("复制直链只接受原生桥返回的可分享地址，不回退到本机中继", async () => {
  for (const direct of ["public", "relay"]) {
    const app = await open("./LiveRoomCopyUrl.test-entry.tsx", {
      ...desktop,
      clipboard: "原内容",
      host: { params: { direct } },
    });
    await app.waitUntil(() => app.enabled("id:live-copy-playback-url"));
    await app.press("id:live-copy-playback-url");
    await app.waitFor("id:live-copy-room-url-feedback");
    if (direct === "public") {
      expect(app.clipboardItem()?.text).toBe("https://live.example.com/public.m3u8");
    } else {
      expect(app.clipboardItem()?.text).toBe("原内容");
      expect(app.accessibility("id:live-copy-room-url-feedback")?.name).toBe("当前播放直链不可用，请刷新播放后重试。");
    }
  }
}, 15_000);

test("复制在途时两个入口共用待处理状态，切房后忽略迟到的失败回执", async () => {
  let release: (() => void) | undefined;
  const app = await open("./LiveRoomCopyUrl.test-entry.tsx", {
    ...desktop,
    host: { params: { direct: "public" } },
    modules: {
      nsh: {
        "Clipboard.writeText": async (url: string) => {
          if (url !== PUBLIC_ONLINE_URL) return "written";
          await new Promise<void>((resolve) => { release = resolve; });
          return "failed";
        },
      },
    },
  });
  const feedback = "id:live-copy-room-url-feedback";
  await app.waitUntil(() => app.enabled("id:live-copy-playback-url"));
  const firstCopy = app.press("id:live-copy-room-url");
  await app.waitUntil(() => release !== undefined);
  expect(app.enabled("id:live-copy-room-url")).toBe(false);
  expect(app.enabled("id:live-copy-playback-url")).toBe(false);
  await app.press("id:live-copy-test-offline");
  await app.waitUntil(() => app.enabled("id:live-copy-room-url"));
  await app.press("id:live-copy-room-url");
  await app.waitFor(feedback);
  expect(app.accessibility(feedback)?.name).toBe("房间链接已复制");
  release!();
  await firstCopy;
  expect(app.accessibility(feedback)?.name).toBe("房间链接已复制");
}, 15_000);

test("复制反馈区分写入、请求、拒绝与剪贴板异常", async () => {
  expect(await feedbackForClipboardResult(async () => "written")).toBe(
    "房间链接已复制",
  );
  expect(await feedbackForClipboardResult(async () => "requested")).toBe(
    "复制请求已发送，请确认剪贴板内容",
  );
  expect(await feedbackForClipboardResult(async () => "failed")).toBe(
    "复制房间链接失败，请重试。",
  );
  expect(
    await feedbackForClipboardResult(async () => {
      throw new Error("clipboard unavailable");
    }),
  ).toBe("无法访问剪贴板，请重试。");
}, 15_000);

test("复制成功提示自动消失，失败提示可关闭", async () => {
  let fail = false;
  const app = await open("./LiveRoomCopyUrl.test-entry.tsx", {
    ...desktop,
    modules: {
      nsh: {
        "Clipboard.writeText": async () => {
          if (fail) throw new Error("clipboard unavailable");
          return "written";
        },
      },
    },
  });

  const feedback = "id:live-copy-room-url-feedback";
  await app.waitUntil(() => app.enabled("id:live-copy-room-url"));
  await app.press("id:live-copy-room-url");
  await app.waitFor(feedback);
  expect(app.accessibility(feedback)?.name).toBe("房间链接已复制");
  expect(app.shows(`${feedback}-dismiss`)).toBe(false);

  await app.clock!.runFor(3_000);
  expect(app.shows(feedback)).toBe(true);
  await app.waitFor(feedback, { state: "gone", timeout: 1_000 });

  fail = true;
  await app.press("id:live-copy-room-url");
  await app.waitFor(feedback);
  expect(app.accessibility(feedback)?.name).toBe("无法访问剪贴板，请重试。");
  await app.clock!.runFor(4_000);
  expect(app.shows(`${feedback}-dismiss`)).toBe(true);
  await app.press(`${feedback}-dismiss`);
  await app.waitFor(feedback, { state: "gone" });
}, 15_000);
