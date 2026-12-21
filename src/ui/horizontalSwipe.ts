import {
  PanResponder,
  platform,
  safeArea,
  windowSize,
  type PanActivation,
  type PanDirection,
  type TouchProps,
} from "nsh";

export type HorizontalSwipeStep = -1 | 1;

const SWIPE_LOCK_DISTANCE = 12;
const SWIPE_COMMIT_DISTANCE = 48;
const SWIPE_COMMIT_PROGRESS = 0.1;
const SWIPE_FLING_VELOCITY = 480;
const SWIPE_AXIS_RATIO = 1.25;
const SWIPE_EDGE_GUTTER = 24;
const SWIPE_ACTIVE_OFFSET = 18;
const SWIPE_FAIL_OFFSET_Y = 12;

export type HorizontalSwipeHandlers = TouchProps & {
  panActivation?: PanActivation;
};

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
  const left = Math.max(0, options.leftGutter ?? SWIPE_EDGE_GUTTER);
  const right = Math.max(0, options.rightGutter ?? SWIPE_EDGE_GUTTER);
  return originX > left && originX < surfaceWidth - right;
}

export function adjacentSwipeIndex(index: number, count: number, step: HorizontalSwipeStep): number | null {
  if (!Number.isInteger(index) || !Number.isInteger(count) || index < 0 || index >= count) return null;
  const next = index + step;
  return next >= 0 && next < count ? next : null;
}

export function createHorizontalSwipe(options: {
  enabled: () => boolean;
  count: () => number;
  index: () => number;
  onIndexChange: (index: number) => void;
  direction?: () => PanDirection | undefined;
}): Partial<HorizontalSwipeHandlers> {
  if (platform.desktop) return {};

  let originX: number | null = null;
  let originY: number | null = null;
  let granted = false;

  const responder = PanResponder.create({
    onPanResponderGrant: (_event, gesture) => {
      granted = false;
      if (
        originX === null ||
        originY === null ||
        gesture.numberActiveTouches !== 1 ||
        !options.enabled()
      ) return;
      const surfaceWidth = windowSize().width;
      const insets = safeArea();
      granted = horizontalSwipeAllowedStart({
        originX,
        surfaceWidth,
        leftGutter: Math.max(SWIPE_EDGE_GUTTER, insets.left + 8),
        rightGutter: Math.max(SWIPE_EDGE_GUTTER, insets.right + 8),
      });
    },
    onPanResponderRelease: (event, gesture) => {
      const allowed = granted;
      granted = false;
      if (
        !allowed ||
        originX === null ||
        originY === null ||
        !options.enabled()
      ) return;
      const step = horizontalSwipeStep({
        dx: event.pageX - originX,
        dy: event.pageY - originY,
        velocityX: gesture.vx,
        surfaceWidth: windowSize().width,
      });
      if (step === null) return;
      const allowedDirection = options.direction?.();
      if (allowedDirection === "left" && step !== 1) return;
      if (allowedDirection === "right" && step !== -1) return;
      const next = adjacentSwipeIndex(options.index(), options.count(), step);
      if (next !== null) options.onIndexChange(next);
    },
    onPanResponderTerminate: () => {
      granted = false;
      originX = null;
      originY = null;
    },
    onShouldBlockNativeResponder: () => granted,
  });

  const baseActivation: PanActivation = {
    activeOffsetX: SWIPE_ACTIVE_OFFSET,
    failOffsetY: SWIPE_FAIL_OFFSET_Y,
  };

  return {
    ...responder.panHandlers,
    get panActivation(): PanActivation | undefined {
      if (!options.enabled()) return undefined;
      const dir = options.direction?.();
      return dir ? { ...baseActivation, direction: dir } : baseActivation;
    },
    onTouchStartCapture: (event) => {
      granted = false;
      if (event.touches.length !== 1 || (event.pointerType !== "touch" && event.pointerType !== "pen")) {
        originX = null;
        originY = null;
        return;
      }
      originX = event.pageX;
      originY = event.pageY;
    },
  };
}
