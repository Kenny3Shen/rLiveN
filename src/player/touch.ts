import { cleanup, type Point, type PressEvent } from "nsh";

const SWIPE_LOCK_DISTANCE = 12;
const SWIPE_COMMIT_DISTANCE = 48;
const SWIPE_FLING_VELOCITY = 550;
const SWIPE_MAX_SPAN_SECONDS = 120;
const SWIPE_MIN_WIDTH = 240;
const SWIPE_EDGE_GUTTER = 20;

export function isDoubleTap(first: Point, second: Point) {
  return Math.hypot(first.x - second.x, first.y - second.y) <= 32;
}

export function createStageTap(toggleControls: () => void, togglePlayback: () => void) {
  let pending: { press: PressEvent; timer: ReturnType<typeof setTimeout> } | null = null;
  function cancel() {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  }
  cleanup(cancel);
  return (press: PressEvent) => {
    if (!press.clickCount || press.clickCount > 2) return;
    const previous = pending?.press;
    cancel();
    if (previous && isDoubleTap(previous.position, press.position)) {
      togglePlayback();
      return;
    }
    if (previous) toggleControls();
    pending = { press, timer: setTimeout(() => {
      pending = null;
      toggleControls();
    }, 250) };
  };
}

export function touchSwipeTarget(options: {
  startPosition: number;
  duration: number;
  translationX: number;
  translationY: number;
  stageWidth: number;
  originX: number;
}): number | null {
  const { startPosition, duration, translationX, translationY, stageWidth, originX } = options;
  if (
    !Number.isFinite(startPosition) ||
    !Number.isFinite(duration) ||
    !Number.isFinite(translationX) ||
    !Number.isFinite(translationY) ||
    !Number.isFinite(stageWidth) ||
    !Number.isFinite(originX) ||
    duration <= 0 ||
    stageWidth <= 0 ||
    originX < SWIPE_EDGE_GUTTER ||
    originX > stageWidth - SWIPE_EDGE_GUTTER
  ) return null;

  const horizontal = Math.abs(translationX);
  if (horizontal < SWIPE_LOCK_DISTANCE || horizontal <= Math.abs(translationY) * 1.25) return null;

  const span = Math.min(duration, SWIPE_MAX_SPAN_SECONDS);
  const fullWidth = Math.max(stageWidth, SWIPE_MIN_WIDTH);
  const target = startPosition + translationX / fullWidth * span;
  return Math.max(0, Math.min(duration, target));
}

export function canCommitTouchSwipe(options: {
  translationX: number;
  translationY: number;
  velocityX: number;
}): boolean {
  const horizontal = Math.abs(options.translationX);
  if (horizontal < SWIPE_LOCK_DISTANCE || horizontal <= Math.abs(options.translationY) * 1.25) return false;
  return horizontal >= SWIPE_COMMIT_DISTANCE ||
    (horizontal >= SWIPE_LOCK_DISTANCE && Math.abs(options.velocityX) >= SWIPE_FLING_VELOCITY);
}
