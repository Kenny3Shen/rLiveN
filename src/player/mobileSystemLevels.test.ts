import { expect, test } from "nsh/test";
import { createMobileSystemLevels } from "./mobileSystemLevels";

test("首个事件读取系统值，音量保留硬件档位取整后的实际值", () => {
  let level = 45;
  const levels = createMobileSystemLevels({
    supported: true,
    adapter: {
      read: () => ({ brightness: 64, volume: level, brightnessWritable: false }),
      setBrightness: () => { throw new Error("不应修改亮度"); },
      setVolume: (percent) => level = Math.round(percent / 10) * 10,
      requestBrightnessAccess: () => false,
    },
  });
  const result = levels.adjust("volume", 12, true);
  expect(result).toEqual({ ok: true, side: "volume", value: 60, issue: null, message: null });
});

test("未授予修改设置权限时返回权限状态，不写系统值也不自动打开授权页", () => {
  let requests = 0;
  let writes = 0;
  const levels = createMobileSystemLevels({
    supported: true,
    adapter: {
      read: () => ({ brightness: 50, volume: 30, brightnessWritable: false }),
      setBrightness: () => { writes += 1; return 50; },
      setVolume: () => 30,
      requestBrightnessAccess: () => { requests += 1; return true; },
    },
  });
  const first = levels.adjust("brightness", 2, true);
  const next = levels.adjust("brightness", 2, false);
  expect(first.ok).toBe(false);
  expect(first.issue).toBe("permission");
  expect(next.issue).toBe("permission");
  expect(writes).toBe(0);
  expect(requests).toBe(0);
});

test("连续小步滑动累计音量目标，不被离散档位吞掉", () => {
  const writes: number[] = [];
  let reads = 0;
  const levels = createMobileSystemLevels({
    supported: true,
    adapter: {
      read: () => { reads += 1; return { brightness: 40, volume: 53, brightnessWritable: true }; },
      setBrightness: () => 40,
      setVolume: (percent) => {
        writes.push(percent);
        return Math.round(percent / 10) * 10;
      },
      requestBrightnessAccess: () => false,
    },
  });
  expect(levels.adjust("volume", 1, true).value).toBe(50);
  expect(levels.adjust("volume", 1, false).value).toBe(60);
  expect(levels.adjust("volume", 1, false).value).toBe(60);
  expect(writes).toEqual([54, 55, 56]);
  expect(reads).toBe(1);
});

test("授予权限后按累计目标写入系统亮度", () => {
  let level = 40;
  let reads = 0;
  const writes: number[] = [];
  const levels = createMobileSystemLevels({
    supported: true,
    adapter: {
      read: () => { reads += 1; return { brightness: level, volume: 30, brightnessWritable: true }; },
      setBrightness: (percent) => {
        writes.push(percent);
        level = Math.min(100, Math.max(0, percent));
        return level;
      },
      setVolume: () => 30,
      requestBrightnessAccess: () => false,
    },
  });
  expect(levels.adjust("brightness", 5, true).ok).toBe(true);
  expect(levels.adjust("brightness", 5, false).ok).toBe(true);
  expect(levels.adjust("brightness", 5, false).ok).toBe(true);
  expect(writes).toEqual([45, 50, 55]);
  expect(reads).toBe(1);
});

test("自动亮度跨手势沿用窗口值，恢复后重新读取系统，切为手动时释放窗口", () => {
  let automatic = true;
  const windowWrites: (number | null)[] = [];
  const systemWrites: number[] = [];
  const levels = createMobileSystemLevels({
    supported: true,
    adapter: {
      read: () => ({ brightness: 40, automaticBrightness: automatic, volume: 30, brightnessWritable: true }),
      setBrightness: (percent) => { systemWrites.push(percent); return percent; },
      setWindowBrightness: (percent) => { windowWrites.push(percent); },
      setVolume: (percent) => percent,
      requestBrightnessAccess: () => false,
    },
  });
  expect(levels.adjust("brightness", 20, true).value).toBe(60);
  levels.adjust("volume", 5, true);
  expect(levels.adjust("brightness", -10, true).value).toBe(50);
  expect(levels.adjust("brightness", -80, false).value).toBe(1);
  levels.releaseBrightness();
  levels.releaseBrightness();
  expect(levels.adjust("brightness", 5, true).value).toBe(45);
  automatic = false;
  expect(levels.adjust("brightness", -5, true).value).toBe(35);
  expect(windowWrites).toEqual([60, 50, 1, null, 45, null]);
  expect(systemWrites).toEqual([35]);
});

test("不支持的平台不调用系统接口", () => {
  let calls = 0;
  const levels = createMobileSystemLevels({
    supported: false,
    adapter: {
      read: () => { calls += 1; return { brightness: 50, volume: 50, brightnessWritable: true }; },
      setBrightness: () => { calls += 1; return 50; },
      setVolume: () => { calls += 1; return 50; },
      requestBrightnessAccess: () => { calls += 1; return true; },
    },
  });
  const result = levels.adjust("volume", 5, true);
  expect(result.ok).toBe(false);
  expect(calls).toBe(0);
});
