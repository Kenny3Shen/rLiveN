import { expect, test } from "nsh/test";
import { adjacentSwipeIndex, horizontalSwipeAllowedStart, horizontalSwipeStep } from "./horizontalSwipe";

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
