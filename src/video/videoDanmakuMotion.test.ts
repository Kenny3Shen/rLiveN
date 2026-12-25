import { expect, test } from "nsh/test";
import type { VideoDanmakuItem } from "rlive-native";
import { createVideoDanmakuClock, planVideoDanmakuRamp } from "./videoDanmakuClock";
import { createVideoDanmakuTimeline } from "./videoDanmakuTimeline";

const playing = { position: 10, duration: 720, rate: 1, advanced: true, running: true, seeking: false };

test("Windows 的稀疏采样只改变原生动画目标，不把在途弹幕拉回采样位置", () => {
  const update = createVideoDanmakuClock();
  const first = update(playing, false, 0);
  if (first?.kind !== "follow") throw new Error("首次推进应启动动画");
  expect(first.anchorMs).toBe(10_000);
  const firstRamp = planVideoDanmakuRamp(first, 10_000, 0);
  expect(firstRamp).toEqual({ targetMs: 10_500, durationMs: 500 });

  const second = update({ ...playing, position: 10.24 }, false, 280);
  if (second?.kind !== "follow") throw new Error("新采样应续跑");
  expect(second.anchorMs).toBeUndefined();
  const secondRamp = planVideoDanmakuRamp(second, 10_290, 290);
  expect(secondRamp).toEqual({ targetMs: 10_740, durationMs: 490 });
  expect(update({ ...playing, position: 10.24 }, false, 540)).toBeUndefined();
  expect(update({ ...playing, position: 10.2 }, false, 650)).toBeUndefined();
  expect(planVideoDanmakuRamp(second, 10_740, 781)).toBeNull();
});

test("暂停或缓冲冻结，恢复必须等媒体时间重新推进；倍速不重设位置", () => {
  const update = createVideoDanmakuClock();
  update(playing, false, 0);
  const fast = update({ ...playing, rate: 2 }, false, 100);
  if (fast?.kind !== "follow") throw new Error("倍速改变应重新计算动画速度");
  expect(fast.anchorMs).toBeUndefined();
  expect(planVideoDanmakuRamp(fast, 10_100, 100)).toEqual({ targetMs: 10_900, durationMs: 400 });

  expect(update({ ...playing, rate: 2, running: false }, false, 150)).toEqual({ kind: "freeze" });
  expect(update({ ...playing, rate: 2 }, false, 1_200)).toBeUndefined();
  expect(update({ ...playing, rate: 0.5 }, false, 1_210)).toBeUndefined();
  const resumed = update({ ...playing, position: 10.25, rate: 0.5 }, false, 1_350);
  if (resumed?.kind !== "follow") throw new Error("恢复后应跟随新采样");
  expect(resumed.anchorMs).toBeUndefined();
  expect(planVideoDanmakuRamp(resumed, 10_180, 1_350)).toEqual({ targetMs: 10_500, durationMs: 500 });
});

test("跳转重新锚定，静态弹幕仅随媒体采样刷新，结束清屏", () => {
  const update = createVideoDanmakuClock();
  update(playing, false, 0);
  expect(update({ ...playing, seeking: true, running: false }, false, 100)).toEqual({ kind: "clear" });
  const seeked = { ...playing, position: 6 };
  expect(update(seeked, false, 200)).toMatchObject({ kind: "follow", anchorMs: 6_000 });
  expect(update(seeked, true, 210)).toEqual({ kind: "snap", positionMs: 6_000, reset: true });
  expect(update({ ...seeked, position: 6.25 }, true, 450)).toEqual({ kind: "snap", positionMs: 6_250, reset: false });
  expect(update({ ...seeked, position: 6.5, running: false }, true, 500)).toBeUndefined();
  expect(update({ ...seeked, position: seeked.duration }, true, 600)).toEqual({ kind: "clear" });
});

test("片尾截短外推距离而不减速，已领先于目标时不回退", () => {
  const update = createVideoDanmakuClock();
  const last = update({ ...playing, position: 19.75, duration: 20, rate: 2 }, false, 0);
  if (last?.kind !== "follow") throw new Error("片尾仍应跟随字面媒体时间");
  expect(planVideoDanmakuRamp(last, 19_750, 0)).toEqual({ targetMs: 20_000, durationMs: 125 });
  expect(planVideoDanmakuRamp(last, 20_025, 250)).toBeNull();
});

const geometry = { width: 640, height: 480, fontSize: 20, area: 0.25, speed: 100 };

function entry(id: string, progressMs: number, mode = 1): VideoDanmakuItem {
  return { id, progressMs, mode, fontSize: 20, color: 0xffffff, content: id, weight: 0, pool: 0 };
}

test("只测量当前窗口能排轨的弹幕，相同数据续跑不重复测量", () => {
  const from = 360_000;
  const layout = createVideoDanmakuTimeline(geometry, false, from);
  const entries = Array.from({ length: 10_000 }, (_, index) => entry(`弹幕 ${index}`, index * 100));
  const measured: number[] = [];
  const measure = (item: VideoDanmakuItem) => {
    measured.push(item.progressMs);
    return { text: item.content, width: 40 };
  };

  const first = layout(entries, from, from + 200, measure);
  expect(measured).toEqual([360_000, 360_100, 360_200]);
  const second = layout(entries, from + 150, from + 300, measure);
  expect(measured).toEqual([360_000, 360_100, 360_200, 360_300]);
  expect(second[0]).toBe(first[0]);
});

test("密集弹幕占满轨道后，不再同步测量同一时刻的候选", () => {
  const layout = createVideoDanmakuTimeline({ ...geometry, area: 0.1 }, false, 0);
  const entries = Array.from({ length: 1_000 }, (_, index) => entry(`弹幕 ${index}`, 100));
  let measurements = 0;
  const placements = layout(entries, 0, 500, (item) => {
    measurements += 1;
    return { text: item.content, width: 40 };
  });
  expect(placements.length).toBe(1);
  expect(measurements).toBe(1);
});

test("补载旧段和当前窗口新条目保留既有轨道，移除的条目不再绘制", () => {
  const layout = createVideoDanmakuTimeline(geometry, false, 0);
  const live = entry("在途", 100);
  const queued = entry("待出场", 300);
  const later = entry("后续", 900, 5);
  const measure = (item: VideoDanmakuItem) => ({ text: item.content, width: 40 });
  const first = layout([live, queued], 0, 500, measure);
  const fresh = entry("同窗口新增", 200);
  const second = layout([entry("旧段补回", 0), { ...live }, fresh, { ...queued }, later], 150, 1_000, measure);
  expect(second.find((placement) => placement.item.id === live.id)).toBe(first[0]);
  expect(second.find((placement) => placement.item.id === queued.id)).toBe(first[1]);
  expect(second.map((placement) => placement.item.id)).toContain(fresh.id);
  expect(second.map((placement) => placement.item.id)).toContain(later.id);
  expect(second.map((placement) => placement.item.id)).not.toContain("旧段补回");
  const filtered = layout([fresh, queued, later], 200, 1_000, measure);
  expect(filtered.map((placement) => placement.item.id)).not.toContain(live.id);
});

test("减少动态效果时，采样之间的弹幕也会静态显示并按媒体时间到期", () => {
  const layout = createVideoDanmakuTimeline(geometry, true, 0);
  const entries = [entry("两次采样之间", 100, 6)];
  const measure = (item: VideoDanmakuItem) => ({ text: item.content, width: 40 });
  expect(layout(entries, 0, 0, measure)).toEqual([]);
  expect(layout(entries, 250, 250, measure)[0]).toMatchObject({ direction: 0, endMs: 2_100 });
  expect(layout(entries, 2_100, 2_100, measure)).toEqual([]);
});

test("移动端不避开顶部控制栏，仅接受显式传入的安全区", () => {
  const measure = (item: VideoDanmakuItem) => ({ text: item.content, width: 40 });
  const first = entry("首条", 0, 6);
  const desktop = createVideoDanmakuTimeline(geometry, false, 0);
  const mobile = createVideoDanmakuTimeline({ ...geometry, topInset: 0 }, false, 0);
  const fullscreen = createVideoDanmakuTimeline({ ...geometry, topInset: 24 }, false, 0);
  expect(desktop([first], 0, 0, measure)[0]?.centerY).toBe(49.5);
  expect(mobile([first], 0, 0, measure)[0]?.centerY).toBe(13.5);
  expect(fullscreen([first], 0, 0, measure)[0]?.centerY).toBe(37.5);
});
