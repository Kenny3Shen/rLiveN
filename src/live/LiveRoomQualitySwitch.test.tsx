import { expect, open, test } from "nsh/test";

const OLD_PLAYBACK_URL = "https://example.com/live-old.m3u8";
const NEW_PLAYBACK_URL = "https://example.com/live-new.m3u8";

test("播放设置读出协议，切线失败保留原流，重试按线路 ID 选中同一项", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { sourceSwitch: true } },
    platform: "windows",
    width: 960,
    height: 600,
    reducedMotion: true,
  });
  const trigger = "id:live-playback-settings";
  const flv = "role:menuitemradio[FLV 直连]";
  const fmp4 = "role:menuitemradio[线路1 HLS fMP4]";
  const ts = "role:menuitemradio[线路2 HLS TS]";
  const callLog = () => app.texts().join("\n");
  await app.waitFor("id:live-native-video");
  await app.press(trigger);
  await app.waitFor("id:live-line-options");
  const badgeCenters = () => ["HLS TS", "HLS fMP4", "FLV"].map((text) => {
    const badge = app.layout("text:" + text);
    expect(badge?.clipped).toBe(false);
    return badge!.x + badge!.width / 2;
  });
  const centers = badgeCenters();
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(1);
  expect(app.accessibility(flv)?.checked).toBe("true");
  expect(app.accessibility(ts)?.checked).toBe("false");
  expect(app.layout(flv)!.y).toBeLessThan(app.layout(fmp4)!.y);
  expect(app.layout(fmp4)!.y).toBeLessThan(app.layout(ts)!.y);
  await app.press(fmp4);
  await app.waitFor("id:live-source-retry");
  expect(callLog()).toContain("线路切换失败，仍使用原线路。该线路已不可用，请重新打开直播间");
  expect(callLog()).not.toContain(`close:${OLD_PLAYBACK_URL}`);
  await app.press(trigger);
  await app.waitFor(flv);
  expect(app.accessibility(flv)?.checked).toBe("true");
  await app.keyboard.press("escape");
  await app.waitFor(flv, { state: "gone" });
  await app.press("id:live-source-retry");
  await app.waitUntil(() => callLog().includes(`close:${OLD_PLAYBACK_URL}`));
  expect(callLog().split("source:fmp4")).toHaveLength(3);
  expect(app.shows("id:live-source-error")).toBe(false);
  await app.press(trigger);
  await app.waitFor(fmp4);
  expect(app.accessibility(fmp4)?.checked).toBe("true");
  await app.setColorScheme("dark");
  expect(badgeCenters()).toEqual(centers);
}, 15_000);

test("抖音 HLS 与 FLV 直连按显示协议排序，往返切线仍传原 ID", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { sourceSite: "douyin" } },
    platform: "windows", width: 960, height: 600, reducedMotion: true,
  });
  const trigger = "id:live-playback-settings";
  const flv = "role:menuitemradio[FLV 直连]";
  const hls = "role:menuitemradio[线路1 HLS]";
  await app.waitFor("id:live-native-video");
  await app.press(trigger);
  await app.waitFor(hls);
  expect(app.layout(flv)!.y).toBeLessThan(app.layout(hls)!.y);
  expect(app.accessibility(hls)?.checked).toBe("true");
  for (const [item, id] of [[flv, "flv"], [hls, "hls"]]) {
    await app.press(item);
    await app.waitUntil(() => app.texts().join("\n").includes("source:" + id));
    await app.waitFor(item, { state: "gone" });
    await app.press(trigger);
    await app.waitFor(item);
    expect(app.accessibility(item)?.checked).toBe("true");
  }
}, 15_000);

test("虎牙 FLV 中继线路按原顺序编号，不标为直连", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { sourceSite: "huya" } },
    platform: "windows", width: 960, height: 600, reducedMotion: true,
  });
  await app.waitFor("id:live-native-video");
  await app.press("id:live-playback-settings");
  const first = "role:menuitemradio[线路1 FLV]";
  const second = "role:menuitemradio[线路2 FLV]";
  await app.waitFor(second);
  expect(app.layout(first)!.y).toBeLessThan(app.layout(second)!.y);
  expect(app.accessibility(first)?.checked).toBe("true");
  expect(app.shows("role:menuitemradio[FLV 直连]")).toBe(false);
  await app.press(second);
  await app.waitUntil(() => app.texts().join("\n").includes("source:cdn-a"));
}, 15_000);

test("画质切换返回空会话时保留原流，重试成功后才释放旧中继", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });
  const callLog = () => app.texts().join("\n");
  await app.waitFor("id:live-native-video");
  expect(callLog()).toContain("open:initial:1");

  await app.hover("id:live-playback-settings");
  await app.waitFor("id:live-quality-options");
  await app.hover("role:menuitemradio[720p]");
  expect(app.shows("id:live-quality-options")).toBe(true);
  expect(app.accessibility("role:menuitemradio[720p]")?.checked).toBe("true");
  await app.press("role:menuitemradio[1080p]");
  await app.waitFor("id:live-quality-options", { state: "gone" });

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

test("画质请求未完成时离房，迟到的新中继立即释放且不恢复播放", async () => {
  const app = await open("./LiveRoomAccessibility.test-entry.tsx", {
    host: { params: { holdSwitch: true } },
    platform: "windows",
    width: 1200,
    height: 800,
    clock: {},
  });
  const callLog = () => app.texts().join("\n");
  await app.waitFor("id:live-native-video");

  await app.hover("id:live-playback-settings");
  await app.waitFor("id:live-quality-options");
  await app.press("role:menuitemradio[1080p]");
  await app.waitUntil(() => app.enabled("id:live-release-quality-open"));
  expect(callLog()).toContain("open:1080p:2");
  await app.waitFor("id:live-quality-options", { state: "gone" });
  expect(app.enabled("id:live-playback-settings")).toBe(false);

  await app.press("id:live-back");
  await app.waitUntil(() => callLog().includes(`close:${OLD_PLAYBACK_URL}`));
  expect(app.shows("id:live-native-video")).toBe(false);
  expect(callLog()).not.toContain(`close:${NEW_PLAYBACK_URL}`);

  await app.press("id:live-release-quality-open");
  await app.waitUntil(() => callLog().includes(`close:${NEW_PLAYBACK_URL}`));
  expect(callLog().split(`close:${OLD_PLAYBACK_URL}`)).toHaveLength(2);
  expect(callLog().split(`close:${NEW_PLAYBACK_URL}`)).toHaveLength(2);
  expect(app.shows("id:live-native-video")).toBe(false);
  expect(app.shows("id:live-room-loading")).toBe(false);
}, 15_000);
