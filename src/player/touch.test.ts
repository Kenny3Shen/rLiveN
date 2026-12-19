import { expect, test } from "nsh/test";
import { canCommitTouchSwipe, isDoubleTap, touchSwipeTarget } from "./touch";

test("双击允许落点小幅偏移，远处第二次点按不切换播放", () => {
  const first = { x: 120, y: 200 };
  expect(isDoubleTap(first, { x: 128, y: 190 })).toBe(true);
  expect(isDoubleTap(first, { x: 210, y: 200 })).toBe(false);
});

test("横向滑动按画面宽度换算目标时间并限制在一百二十秒内", () => {
  const base = {
    startPosition: 50,
    duration: 600,
    translationY: 0,
    stageWidth: 360,
    originX: 180,
  };
  expect(touchSwipeTarget({ ...base, translationX: 180 })).toBe(110);
  expect(touchSwipeTarget({ ...base, translationX: -180 })).toBe(0);
  expect(touchSwipeTarget({ ...base, duration: 60, translationX: 180 })).toBe(60);
  expect(touchSwipeTarget({ ...base, duration: 60, translationX: -180 })).toBe(20);
});

test("滑动跳转拒绝短拖、纵向、边缘和无效时长", () => {
  const base = {
    startPosition: 50,
    duration: 600,
    translationX: 60,
    translationY: 0,
    stageWidth: 360,
    originX: 180,
  };
  expect(touchSwipeTarget({ ...base, translationX: 11 })).toBeNull();
  expect(touchSwipeTarget({ ...base, translationY: 60 })).toBeNull();
  expect(touchSwipeTarget({ ...base, originX: 12 })).toBeNull();
  expect(touchSwipeTarget({ ...base, originX: 350 })).toBeNull();
  expect(touchSwipeTarget({ ...base, duration: 0 })).toBeNull();
  expect(touchSwipeTarget({ ...base, stageWidth: NaN })).toBeNull();
  expect(touchSwipeTarget({ ...base, originX: NaN })).toBeNull();
});

test("滑动松手需达到距离或快速滑动阈值", () => {
  expect(canCommitTouchSwipe({ translationX: 47, translationY: 0, velocityX: 0 })).toBe(false);
  expect(canCommitTouchSwipe({ translationX: 48, translationY: 0, velocityX: 0 })).toBe(true);
  expect(canCommitTouchSwipe({ translationX: 24, translationY: 0, velocityX: 550 })).toBe(true);
  expect(canCommitTouchSwipe({ translationX: 24, translationY: 20, velocityX: 900 })).toBe(false);
});
