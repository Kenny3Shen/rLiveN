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
