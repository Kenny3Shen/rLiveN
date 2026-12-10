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
