import { expect, open, test } from "nsh/test";
import { visibleMobileTabs } from "./mobileTabs";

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
