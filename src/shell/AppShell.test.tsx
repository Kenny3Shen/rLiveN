import { expect, open, test } from "nsh/test";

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
  expect(app.texts()).toContain("iptv");
  expect(app.accessibility("id:nav-follow")?.selected).toBe(true);

  await app.press("id:follow-test-select-anchors");
  await app.waitFor("text:anchors");

  await app.press("id:follow-test-open-room");
  await app.waitFor("id:live-page");
  expect(app.texts()).toContain("twitch:alpha");
  expect(app.accessibility("id:nav-live")?.selected).toBe(true);

  await app.press("id:live-back");
  await app.waitFor("id:follow-page");
  expect(app.texts()).toContain("anchors");
  expect(app.accessibility("id:nav-follow")?.selected).toBe(true);
}, 15_000);
