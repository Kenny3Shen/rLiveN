import { expect, test } from "nsh/test";
import { createRecordedDanmakuClock, type RecordedDanmakuClockSample } from "./recordedDanmakuClock";

function sample(
  mediaTime: number,
  playing = true,
  rate = 1,
  reducedMotion = false,
): RecordedDanmakuClockSample {
  return { mediaTime, playing, rate, reducedMotion, seekRevision: 0 };
}

test("更新结果暴露原生动画的锚点、起点与 500ms 投影", () => {
  const clock = createRecordedDanmakuClock();
  expect(clock.update(sample(10), 0)).toEqual({
    kind: "ramp",
    anchor: true,
    fromMs: 10_000,
    targetMs: 10_500,
    durationMs: 500,
  });

  expect(clock.update(sample(10.24), 280)).toEqual({
    kind: "ramp",
    anchor: false,
    fromMs: 10_280,
    targetMs: 10_740,
    durationMs: 500,
  });

  expect(clock.projectedMs()).toBe(10_740);
});

test("跳转返回锚点，暂停和迟到采样不重启动画", () => {
  const clock = createRecordedDanmakuClock();
  clock.update(sample(10), 0);
  clock.update(sample(10.5), 500);

  expect(clock.update(sample(10.5, false), 750)).toEqual({
    kind: "hold",
    positionMs: 10_750,
  });
  expect(clock.update(sample(10.5), 800)).toBeUndefined();

  expect(clock.update({ ...sample(5), seekRevision: 1 }, 900)).toEqual({
    kind: "ramp",
    anchor: true,
    fromMs: 5_000,
    targetMs: 5_500,
    durationMs: 500,
  });
});

test("减少动态效果只返回真实采样位置", () => {
  const clock = createRecordedDanmakuClock();
  expect(clock.update(sample(10, true, 1, true), 0)).toEqual({
    kind: "hold",
    positionMs: 10_000,
  });
  expect(clock.update(sample(10.25, true, 1, true), 280)).toEqual({
    kind: "hold",
    positionMs: 10_250,
  });
  expect(clock.positionAt(540)).toBe(10_250);
});

test("稀疏进度采样不会把已外推的飘屏时钟拉回", () => {
  const clock = createRecordedDanmakuClock();
  clock.update(sample(10, false), 0);
  clock.update(sample(10), 0);
  expect(clock.positionAt(250)).toBe(10_250);

  clock.update(sample(10.24), 280);
  expect(clock.positionAt(280)).toBe(10_280);
  expect(clock.positionAt(540)).toBeGreaterThan(10_280);
  clock.update(sample(10.24), 540);
  expect(clock.positionAt(540)).toBeGreaterThan(10_280);
});

test("暂停冻结在画面对时，恢复后等待媒体继续推进", () => {
  const clock = createRecordedDanmakuClock();
  clock.update(sample(10), 0);
  clock.update(sample(10.5), 500);

  clock.update(sample(10.5, false), 750);
  const frozen = clock.positionAt(750);
  expect(frozen).toBe(10_750);
  expect(clock.positionAt(1_500)).toBe(frozen);
  clock.update(sample(10.5), 1_600);
  expect(clock.positionAt(1_700)).toBe(frozen);
  clock.update(sample(10.75), 2_100);
  expect(clock.positionAt(2_100)).toBe(frozen);
  expect(clock.positionAt(2_300)).toBeGreaterThan(frozen);
});

test("跳转重新锚定，倍速改变从当前画面对时继续推进", () => {
  const clock = createRecordedDanmakuClock();
  clock.update(sample(10), 0);
  clock.update(sample(10.25), 250);
  expect(clock.positionAt(250)).toBe(10_250);

  clock.update(sample(10.25, true, 2), 250);
  expect(clock.positionAt(250)).toBe(10_250);
  expect(clock.positionAt(750)).toBe(11_250);

  clock.update(sample(40), 800);
  expect(clock.positionAt(800)).toBe(40_000);
  clock.update(sample(5), 900);
  expect(clock.positionAt(900)).toBe(5_000);
});

test("暂停和播放中短距离回拖立即对齐，普通迟到采样不回退", () => {
  const clock = createRecordedDanmakuClock();
  clock.update(sample(10), 0);
  clock.update(sample(9.9), 150);
  expect(clock.positionAt(150)).toBe(10_150);
  clock.update({ ...sample(9.9), seekRevision: 1 }, 150);
  expect(clock.positionAt(150)).toBe(9_900);
  clock.update({ ...sample(9.8, false), seekRevision: 2 }, 200);
  expect(clock.positionAt(800)).toBe(9_800);
});

test("减少动态效果时只按真实采样跳转", () => {
  const clock = createRecordedDanmakuClock();
  clock.update(sample(10, true, 1, true), 0);
  expect(clock.positionAt(250)).toBe(10_000);
  clock.update(sample(10.25, true, 1, true), 280);
  expect(clock.positionAt(540)).toBe(10_250);
});
