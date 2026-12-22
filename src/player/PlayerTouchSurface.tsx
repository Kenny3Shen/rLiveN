import { platform, View, type PressEvent } from "nsh";
import { canCommitTouchSwipe, touchSwipeTarget } from "./touch";

export function PlayerTouchSurface(props: {
  testID: string;
  onPress: (event: PressEvent) => void;
  canSeek: () => boolean;
  canHold: () => boolean;
  position: () => number;
  duration: () => number;
  onPreview: (seconds: number | null) => void;
  onSeek: (seconds: number) => void;
  onHold: (held: boolean) => void;
  onActivity?: () => void;
  onVerticalAdjust?: (side: "brightness" | "volume", delta: number) => void;
  locked?: () => boolean;
}) {
  const mobile = !platform.desktop;
  let stageWidth = 0;
  let originX = 0;
  let originPageX = 0;
  let originPageY = 0;
  let lastPageX = 0;
  let lastPageY = 0;
  let lastTimestamp = 0;
  let velocityX = 0;
  let touchId: number | undefined;
  let startPosition = 0;
  let edgeStart = false;
  let active = false;
  let rejected = false;
  let held = false;
  let suppressPress = false;
  let adjustmentSide: "brightness" | "volume" | null = null;
  let lastAdjustmentY = 0;

  function targetFor(translationX: number, translationY: number): number | null {
    if (!props.canSeek()) return null;
    return touchSwipeTarget({
      startPosition,
      duration: props.duration(),
      translationX,
      translationY,
      stageWidth,
      originX,
    });
  }

  function preview(translationX: number, translationY: number) {
    props.onPreview(targetFor(translationX, translationY));
  }

  return (
    <View
      testID={props.testID}
      class="absolute inset-0"
      accessible={false}
      focusable={false}
      onLayout={({ bounds }) => { stageWidth = bounds.size.width; }}
      onTouchStart={(event) => {
        if (!mobile) return;
        if (held) props.onHold(false);
        active = false;
        rejected = false;
        suppressPress = false;
        adjustmentSide = null;
        held = false;
        velocityX = 0;
        props.onPreview(null);
        const touch = event.touches.length === 1 ? event.touches[0] : undefined;
        if (props.locked?.()) {
          suppressPress = true;
          touchId = undefined;
          return;
        }
        if (!touch) {
          touchId = undefined;
          suppressPress = true;
          return;
        }
        touchId = touch.identifier;
        originX = touch.locationX;
        lastAdjustmentY = touch.pageY;
        originPageX = lastPageX = touch.pageX;
        originPageY = lastPageY = touch.pageY;
        lastTimestamp = touch.timestamp;
        edgeStart = stageWidth > 0 && (originX < 20 || originX > stageWidth - 20);
      }}
      onTouchMove={(event) => {
        if (!mobile || touchId === undefined) return;
        if (event.touches.length !== 1) {
          touchId = undefined;
          suppressPress = true;
          active = false;
          props.onPreview(null);
          props.onHold(false);
          return;
        }
        const touch = event.touches.find((point) => point.identifier === touchId);
        if (!touch) return;
        const elapsed = touch.timestamp - lastTimestamp;
        if (elapsed > 0) {
          velocityX = velocityX * 0.3 + (touch.pageX - lastPageX) / elapsed * 1_000 * 0.7;
        }
        lastPageX = touch.pageX;
        lastPageY = touch.pageY;
        lastTimestamp = touch.timestamp;
        const translationX = touch.pageX - originPageX;
        const translationY = touch.pageY - originPageY;
        const horizontal = Math.abs(translationX);
        const vertical = Math.abs(translationY);
        if (horizontal >= 12 || vertical >= 12) suppressPress = true;
        if (!active && !rejected) {
          if (horizontal < 12 && vertical < 12) return;
          if (held) props.onHold(false);
          held = false;
          if (vertical > horizontal * 1.25 && props.onVerticalAdjust && stageWidth > 0) {
            adjustmentSide = originX < stageWidth / 2 ? "brightness" : "volume";
            props.onActivity?.();
          } else if (horizontal <= vertical * 1.25 || edgeStart || !props.canSeek()) {
            rejected = true;
            return;
          } else {
            active = true;
            startPosition = props.position();
            props.onActivity?.();
          }
        }
        if (active) preview(translationX, translationY);
        if (adjustmentSide) {
          const delta = lastAdjustmentY - touch.pageY;
          lastAdjustmentY = touch.pageY;
          if (Math.abs(delta) >= 1) props.onVerticalAdjust?.(adjustmentSide, delta);
        }
      }}
      onTouchEnd={(event) => {
        if (!mobile || touchId === undefined) return;
        const touch = event.changedTouches.find((point) => point.identifier === touchId);
        if (touch) {
          lastPageX = touch.pageX;
          lastPageY = touch.pageY;
          lastTimestamp = touch.timestamp;
        }
        const translationX = lastPageX - originPageX;
        const translationY = lastPageY - originPageY;
        let target: number | null = null;
        if (active && props.canSeek() && canCommitTouchSwipe({
          translationX,
          translationY,
          velocityX,
        })) target = targetFor(translationX, translationY);
        const wasActive = active;
        active = false;
        props.onPreview(null);
        if (target !== null) props.onSeek(target);
        if (held) props.onHold(false);
        if (wasActive || suppressPress) props.onActivity?.();
        touchId = undefined;
      }}
      onTouchCancel={() => {
        if (!mobile) return;
        suppressPress = true;
        touchId = undefined;
        active = false;
        props.onPreview(null);
        props.onHold(false);
      }}
      onLongPress={() => {
        if (!mobile || touchId === undefined || active || rejected || !props.canHold()) return;
        held = true;
        suppressPress = true;
        props.onHold(true);
      }}
      onPressUp={() => {
        if (held) props.onHold(false);
      }}
      onPress={(event) => {
        if (!held && !suppressPress) props.onPress(event);
      }}
    />
  );
}
