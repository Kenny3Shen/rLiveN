import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

const FIRST_PLAYBACK_TIMEOUT_MS = 30_000;
const DANMAKU_TIMEOUT_MS = 10_000;
const PAUSE_SETTLE_MS = 300;
const HOLD_MS = 1_000;

function playbackSeconds(app: App): number {
  const label = app.texts().find((text) => /^\d+\.\d{2} 秒$/.test(text));
  if (!label) {
    throw new Error(`找不到播放时间文本：${JSON.stringify(app.texts())}`);
  }
  return Number.parseFloat(label);
}

test("Windows 原生视频播放、暂停、弹幕显隐与跳转", async () => {
  const app = await open("./App.tsx", {
    network: "live",
    width: 960,
    height: 640,
  });

  await app.waitFor("text:播放中", { timeout: FIRST_PLAYBACK_TIMEOUT_MS });
  await app.waitFor("text:弹幕叠层测试", { timeout: DANMAKU_TIMEOUT_MS });

  await app.press("text:暂停");
  await app.waitFor("text:已暂停");
  await app.wait(PAUSE_SETTLE_MS);

  const firstFrame = await app.screenshot("windows-overlay.png");
  expect(firstFrame.length).toBeGreaterThan(0);

  const pausedSeconds = playbackSeconds(app);
  const pausedTexts = app.texts();
  const pausedLayout = app.layout("id:danmaku-0");
  expect(pausedSeconds).toBeGreaterThanOrEqual(0.4);
  expect(pausedLayout).not.toBeNull();
  expect(app.shows("id:danmaku-0")).toBe(true);

  await app.wait(HOLD_MS);
  expect(playbackSeconds(app)).toBe(pausedSeconds);
  expect(app.texts()).toEqual(pausedTexts);
  expect(app.layout("id:danmaku-0")).toEqual(pausedLayout);
  expect(app.shows("text:弹幕叠层测试")).toBe(true);

  await app.press("text:隐藏弹幕");
  await app.waitFor("text:显示弹幕");
  expect(app.shows("id:danmaku-overlay")).toBe(false);

  await app.press("text:显示弹幕");
  await app.waitFor("id:danmaku-overlay");
  expect(app.shows("id:danmaku-overlay")).toBe(true);
  expect(app.shows("id:danmaku-0")).toBe(true);

  expect(app.enabled("text:跳到 8 秒")).toBe(true);
  await app.press("text:跳到 8 秒");
  await app.waitFor("text:8.00 秒");
  expect(app.shows("id:danmaku-0")).toBe(false);
  expect(app.shows("text:弹幕叠层测试")).toBe(false);
  expect(app.shows("text:没有后台定时器，也没有 DOM")).toBe(true);

  await app.press("text:播放");
  await app.waitFor("text:播放中");
  await app.waitUntil(
    () => {
      const seconds = playbackSeconds(app);
      return seconds >= 8.35 && seconds < 11;
    },
    { timeout: DANMAKU_TIMEOUT_MS },
  );
}, 90_000);
