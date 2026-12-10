import { expect, open, test } from "nsh/test";

const OLD_PLAYBACK_URL = "https://example.com/live-old.m3u8";
const NEW_PLAYBACK_URL = "https://example.com/live-new.m3u8";

test("画质切换返回空会话时保留原流，重试成功后才释放旧中继", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });
  const callLog = () => app.texts().join("\n");
  const playbackSettingsOpen = () =>
    app.shows("id:live-quality-select") || app.shows("id:live-source-select");
  const openPlaybackSettings = async () => {
    if (!playbackSettingsOpen()) {
      await app.press("id:live-playback-settings");
    }
    await app.waitFor("id:live-quality-select");
  };
  const closePlaybackSettings = async () => {
    if (!playbackSettingsOpen()) return;
    await app.press("id:live-playback-settings");
    await app.waitUntil(() => !playbackSettingsOpen());
  };

  await app.waitFor("id:live-native-video");
  expect(callLog()).toContain("open:initial:1");

  await openPlaybackSettings();
  await app.press("label:选择 Twitch 直播画质");
  await app.waitFor("role:option[1080p]");
  await app.press("role:option[1080p]");
  await closePlaybackSettings();

  await app.waitFor("id:live-quality-error");
  await app.waitFor("id:live-quality-retry");
  expect(callLog()).toContain("open:1080p:2");
  expect(app.shows("id:live-native-video")).toBe(true);
  expect(app.shows("id:live-room-offline")).toBe(false);
  expect(callLog()).toContain("画质切换失败");

  await app.wait(100);
  expect(callLog()).not.toContain(`close:${OLD_PLAYBACK_URL}`);
  expect(callLog()).not.toContain(`close:${NEW_PLAYBACK_URL}`);

  await app.press("id:live-quality-retry");
  await app.waitUntil(() => callLog().includes("open:1080p:3"));
  await app.waitUntil(() => callLog().includes(`close:${OLD_PLAYBACK_URL}`));
  await app.waitUntil(() => !app.shows("id:live-quality-error"));

  const retried = callLog();
  expect(retried.indexOf(`close:${OLD_PLAYBACK_URL}`)).toBeGreaterThan(
    retried.indexOf("open:1080p:3"),
  );
  expect(retried).not.toContain(`close:${NEW_PLAYBACK_URL}`);
  expect(app.shows("id:live-native-video")).toBe(true);
  expect(app.shows("id:live-room-offline")).toBe(false);

  await app.press("id:live-back");
  await app.waitUntil(() => callLog().includes(`close:${NEW_PLAYBACK_URL}`));
}, 15_000);
