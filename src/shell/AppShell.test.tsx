import { expect, open, test } from "nsh/test";
import { visibleMobileTabs } from "./mobileTabs";
import { indicatorCountLabel } from "../ui/IndicatorBadge";

test("移动端避开刘海和侧边栏，键盘替代底部导航且不叠加手势区", async () => {
  const app = await open("./AppShell.test-entry.tsx", {
    platform: "android",
    width: 412,
    height: 850,
    safeArea: { top: 36, left: 14, right: 8, bottom: 24 },
  });
  await app.waitFor("id:live-route");
  expect(app.layout("id:live-route")).toMatchObject({ x: 14, y: 36, width: 390 });
  const height = app.layout("id:live-route")?.height;
  await app.setKeyboardHeight(300);
  expect(app.layout("id:live-route")).toMatchObject({ height: 514 });
  await app.setKeyboardHeight(0);
  expect(app.layout("id:live-route")?.height).toBe(height);
});

test("从主播关注进房后，live-back 返回原来的主播列表", async () => {
  const app = await open("./AppShell.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 720,
    modules: {
      "rlive-native": {
        "Settings.getTheme": async () => "system",
        "Settings.setTheme": async () => undefined,
      },
    },
  });

  await app.press("id:nav-follow");
  await app.waitFor("id:follow-page");
  await app.waitFor("text:anchors");
  expect(app.accessibility("id:nav-follow")?.selected).toBe(true);

  await app.press("id:follow-test-open-room");
  await app.waitFor("id:live-page");
  expect(app.texts()).toContain("twitch:alpha");
  expect(app.accessibility("id:nav-live")?.selected).toBe(true);

  await app.press("id:live-back");
  await app.waitFor("id:follow-page");
  expect(app.texts()).toContain("anchors");
  expect(app.accessibility("id:nav-follow")?.selected).toBe(true);
}, 15_000);

test("移动端视频和 IPTV 入口按各自设置显示，其他页签顺序不变", () => {
  const titles = (video: boolean, iptv: boolean) => visibleMobileTabs(video, iptv).map((tab) => tab.title);
  expect(titles(true, true)).toEqual(["直播", "关注", "视频", "IPTV", "设置"]);
  expect(titles(false, true)).toEqual(["直播", "关注", "IPTV", "设置"]);
  expect(titles(true, false)).toEqual(["直播", "关注", "视频", "设置"]);
  expect(titles(false, false)).toEqual(["直播", "关注", "设置"]);
});

test("桌面侧栏显示任务数字角标与更新圆点，任务结束后清除", async () => {
  const app = await open("./AppShell.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 720,
    host: { params: { recordingCount: 2, downloadCount: 1, updateAvailable: true } },
  });
  await app.waitFor("id:live-route");
  expect(app.shows("id:nav-follow-badge")).toBe(true);
  expect(app.shows("id:nav-settings-badge-dot")).toBe(true);
  expect(app.shows("id:nav-update-badge-dot")).toBe(true);
  expect(app.accessibility("id:nav-follow")?.description).toBe("3 个进行中任务");
  expect(app.accessibility("id:nav-settings")?.description).toBe("发现新版本");

  await app.press("id:nav-follow");
  await app.waitFor("text:anchors");
  await app.press("id:follow-test-clear-tasks");
  await app.waitUntil(() => !app.shows("id:nav-follow-badge"));
});

test("仅录制任务活跃时从其他页面进入关注直达录制页签，已在关注页不自动跳转", async () => {
  const app = await open("./AppShell.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 720,
    host: { params: { recordingCount: 2 } },
  });
  await app.waitFor("id:live-route");
  await app.press("id:nav-follow");
  await app.waitFor("text:recording");

  await app.press("id:follow-test-select-anchors");
  await app.waitFor("text:anchors");
  await app.press("id:nav-follow");
  await app.wait(50);
  expect(app.texts()).toContain("anchors");
});

test("仅 IPTV 录制时直达频道录制，直播与 IPTV 同时录制时保持原分类", async () => {
  for (const recordingCount of [0, 1]) {
    const app = await open("./AppShell.test-entry.tsx", {
      platform: "windows", width: 960, height: 600,
      host: { params: { recordingCount, iptvRecordingCount: 2 } },
    });
    await app.press("id:nav-follow");
    await app.waitFor(recordingCount ? "text:anchors" : "text:iptv-recording");
  }
});

test("Cookie 失效与更新并存时设置入口一并描述两项提醒", async () => {
  const app = await open("./AppShell.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 720,
    host: {
      params: { updateAvailable: true, expiredCookieDescription: "Cookie 已失效：哔哩哔哩" },
    },
  });
  await app.waitFor("id:live-route");
  expect(app.shows("id:nav-settings-badge-dot")).toBe(true);
  expect(app.accessibility("id:nav-update")?.description).toBe("发现新版本");
  expect(app.accessibility("id:nav-settings")?.description)
    .toBe("发现新版本；Cookie 已失效：哔哩哔哩");
});

test("仅下载任务活跃时从其他页面进入关注直达下载页签", async () => {
  const app = await open("./AppShell.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 720,
    host: { params: { downloadCount: 3 } },
  });
  await app.waitFor("id:live-route");
  await app.press("id:nav-follow");
  await app.waitFor("text:downloads");
});

test("录制与下载同时活跃时从其他页面进入关注保留原页签", async () => {
  const app = await open("./AppShell.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 720,
    host: { params: { recordingCount: 1, downloadCount: 2 } },
  });
  await app.waitFor("id:live-route");
  await app.press("id:nav-follow");
  await app.waitFor("text:anchors");
});

test("任务计数徽标超过 99 显示 99+", () => {
  expect(indicatorCountLabel(1)).toBe("1");
  expect(indicatorCountLabel(99)).toBe("99");
  expect(indicatorCountLabel(100)).toBe("99+");
});
