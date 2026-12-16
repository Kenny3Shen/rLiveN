import type { WheelEvent } from "nsh";
import { expect, test } from "nsh/test";
import { createWheelRefresh } from "./RefreshList";

function wheel(y: number, deltaMode: WheelEvent["deltaMode"] = "lines", x = 0): WheelEvent {
  return {
    delta: { x, y }, deltaMode,
    position: { x: 0, y: 0 }, pagePosition: { x: 0, y: 0 },
    modifiers: { control: false, shift: false, alt: false, platform: false, altGraph: false },
  };
}

test("滚到顶部的连续上滚不刷新，停顿后上滚一格只刷新一次", () => {
  const refresh = createWheelRefresh();
  expect(refresh(wheel(-3), false, 0)).toBe(false);
  expect(refresh(wheel(-3), true, 100)).toBe(false);
  expect(refresh(wheel(-3), true, 350)).toBe(true);
  expect(refresh(wheel(-3), true, 420)).toBe(false);
  expect(refresh(wheel(-3), true, 630)).toBe(true);
});

test("顶部下滚、横滚和组合键滚动不刷新", () => {
  const refresh = createWheelRefresh();
  expect(refresh(wheel(3), true, 0)).toBe(false);
  expect(refresh(wheel(-1, "lines", 3), true, 300)).toBe(false);
  for (const modifier of ["control", "shift", "alt", "platform"] as const) {
    const event = wheel(-3);
    event.modifiers[modifier] = true;
    expect(createWheelRefresh()(event, true, 0)).toBe(false);
  }
});

test("高精度滚轮只累计同一次上滚，刷新后忽略惯性", () => {
  const refresh = createWheelRefresh();
  expect(refresh(wheel(-30, "points"), true, 0)).toBe(false);
  expect(refresh(wheel(-20, "points"), true, 300)).toBe(false);
  expect(refresh(wheel(-20, "points"), true, 320)).toBe(true);
  expect(refresh(wheel(-50, "points"), true, 340)).toBe(false);
});
