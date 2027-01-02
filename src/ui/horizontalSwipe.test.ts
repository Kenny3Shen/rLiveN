import { expect, test } from "nsh/test";
import { adjacentSwipeIndex, horizontalSwipeAllowedStart, horizontalSwipeStep, singleSwipePointer, swipeTranslation } from "./horizontalSwipe";

test("只有单指或单支笔能提交翻页，第二指加入后取消", () => {
  expect(singleSwipePointer("touch", 1)).toBe(true);
  expect(singleSwipePointer("pen", 1)).toBe(true);
  expect(singleSwipePointer("touch", 2)).toBe(false);
  expect(singleSwipePointer("mouse", 1)).toBe(false);
});

test("相邻页按面板实际宽度跟手，首尾只允许带阻尼的短距离拖动", () => {
  const width = 360;
  const middle = swipeTranslation(width, 1, 3);
  expect(middle.outputRange).toEqual(middle.inputRange);
  const first = swipeTranslation(width, 0, 3);
  const last = swipeTranslation(width, 2, 3);
  expect(first.outputRange[0]).toBe(-width);
  expect(last.outputRange[4]).toBe(width);
  expect(first.outputRange[4]).toBeGreaterThan(0);
  expect(first.outputRange[4]).toBeLessThan(width / 4);
  expect(last.outputRange[0]).toBe(-first.outputRange[4]);
  expect(first.outputRange[3]).toBeGreaterThan(first.outputRange[4] / 3);
});

test("横滑按方向返回相邻页，短拖和斜向移动不切换", () => {
  const base = { dx: -60, dy: 0, velocityX: 0, surfaceWidth: 411 };
  expect(horizontalSwipeStep(base)).toBe(1);
  expect(horizontalSwipeStep({ ...base, dx: 60 })).toBe(-1);
  expect(horizontalSwipeStep({ ...base, dx: -40 })).toBeNull();
  expect(horizontalSwipeStep({ ...base, dy: 60 })).toBeNull();
  expect(horizontalSwipeStep({ ...base, dx: 0, dy: -120 })).toBeNull();
  expect(horizontalSwipeStep({ ...base, surfaceWidth: 0 })).toBeNull();
});

test("快速轻扫无需滑满阈值，但反向甩回或速度不足时不切换", () => {
  const base = { dx: -24, dy: 0, velocityX: -600, surfaceWidth: 411 };
  expect(horizontalSwipeStep(base)).toBe(1);
  expect(horizontalSwipeStep({ ...base, velocityX: 900 })).toBeNull();
  expect(horizontalSwipeStep({ ...base, dx: -80, velocityX: 700 })).toBeNull();
  expect(horizontalSwipeStep({ ...base, velocityX: -320 })).toBeNull();
});

test("滑动只切换相邻项且首尾不循环", () => {
  expect(adjacentSwipeIndex(0, 2, 1)).toBe(1);
  expect(adjacentSwipeIndex(1, 2, -1)).toBe(0);
  expect(adjacentSwipeIndex(1, 2, 1)).toBeNull();
  expect(adjacentSwipeIndex(0, 2, -1)).toBeNull();
  expect(adjacentSwipeIndex(0, 1, 1)).toBeNull();
  expect(adjacentSwipeIndex(-1, 2, 1)).toBeNull();
});

test("屏幕左右边缘内开始的手势让给系统返回", () => {
  expect(horizontalSwipeAllowedStart({ originX: 24, surfaceWidth: 411 })).toBe(false);
  expect(horizontalSwipeAllowedStart({ originX: 25, surfaceWidth: 411 })).toBe(true);
  expect(horizontalSwipeAllowedStart({ originX: 386, surfaceWidth: 411 })).toBe(true);
  expect(horizontalSwipeAllowedStart({ originX: 387, surfaceWidth: 411 })).toBe(false);
  expect(horizontalSwipeAllowedStart({ originX: 55, surfaceWidth: 411, leftGutter: 55 })).toBe(false);
  expect(horizontalSwipeAllowedStart({ originX: 56, surfaceWidth: 411, leftGutter: 55 })).toBe(true);
  expect(horizontalSwipeAllowedStart({ originX: 30, surfaceWidth: 0 })).toBe(false);
});
