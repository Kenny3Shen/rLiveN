import type { PointerType } from "nsh";

export type HorizontalSwipeStep = -1 | 1;

const SWIPE_LOCK_DISTANCE = 12;
const SWIPE_COMMIT_DISTANCE = 48;
const SWIPE_COMMIT_PROGRESS = 0.1;
const SWIPE_FLING_VELOCITY = 480;
const SWIPE_AXIS_RATIO = 1.25;
const SWIPE_EDGE_GUTTER = 24;

export const swipeActivation = { activeOffsetX: 14, failOffsetY: 12 } as const;

export function singleSwipePointer(type: PointerType, count: number) {
  return count === 1 && (type === "touch" || type === "pen");
}

export function swipeTranslation(width: number, index: number, count: number) {
  const resistance = Math.min(width * 0.16, 64);
  return {
    inputRange: [-width, -width / 3, 0, width / 3, width],
    outputRange: [
      ...(index < count - 1 ? [-width, -width / 3] : [-resistance, -resistance * 0.7]),
      0,
      ...(index > 0 ? [width / 3, width] : [resistance * 0.7, resistance]),
    ],
  };
}

export function horizontalSwipeStep(options: {
  dx: number;
  dy: number;
  velocityX: number;
  surfaceWidth: number;
}): HorizontalSwipeStep | null {
  const { dx, dy, velocityX, surfaceWidth } = options;
  if (![dx, dy, velocityX, surfaceWidth].every(Number.isFinite) || surfaceWidth <= 0) return null;
  const horizontal = Math.abs(dx);
  if (horizontal < SWIPE_LOCK_DISTANCE || horizontal <= Math.abs(dy) * SWIPE_AXIS_RATIO) return null;

  const direction = dx < 0 ? 1 : -1;
  const sameDirection = velocityX * dx > 0;
  if (Math.abs(velocityX) >= SWIPE_FLING_VELOCITY) {
    if (!sameDirection) return null;
  } else {
    const commitDistance = Math.max(SWIPE_COMMIT_DISTANCE, surfaceWidth * SWIPE_COMMIT_PROGRESS);
    if (horizontal < commitDistance) return null;
  }
  return direction;
}

export function horizontalSwipeAllowedStart(options: {
  originX: number;
  surfaceWidth: number;
  leftGutter?: number;
  rightGutter?: number;
}): boolean {
  const { originX, surfaceWidth } = options;
  if (!Number.isFinite(originX) || !Number.isFinite(surfaceWidth) || surfaceWidth <= 0) return false;
  const left = Math.max(SWIPE_EDGE_GUTTER, options.leftGutter ?? 0);
  const right = Math.max(SWIPE_EDGE_GUTTER, options.rightGutter ?? 0);
  return originX > left && originX < surfaceWidth - right;
}

export function adjacentSwipeIndex(index: number, count: number, step: HorizontalSwipeStep): number | null {
  if (!Number.isInteger(index) || !Number.isInteger(count) || index < 0 || index >= count) return null;
  const next = index + step;
  return next >= 0 && next < count ? next : null;
}
