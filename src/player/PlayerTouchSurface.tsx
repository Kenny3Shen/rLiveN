import { cleanup, effect, lifecycle, platform, View, type PressEvent } from "nsh";
import { AlertDialog } from "../ui";
import { createMobileSystemLevels, type MobileSystemSide } from "./mobileSystemLevels";
import { preparePlayerAudioForSystemVolume } from "./playerAudioPreference";
import { PlayerTouchFeedback } from "./PlayerTouchFeedback";
import { canCommitTouchSwipe, touchSwipeTarget } from "./touch";
import { createPlayerTouchFeedback } from "./touchFeedback";

export function PlayerTouchSurface(props: {
  testID: string;
  feedbackTestID: string;
  feedback?: () => string | null;
  onPress: (event: PressEvent) => void;
  seek?: {
    enabled: () => boolean;
    position: () => number;
    duration: () => number;
    onPreview: (seconds: number | null) => void;
    onSeek: (seconds: number) => void;
  };
  canHold?: () => boolean;
  onHold?: (held: boolean) => void;
  onActivity?: () => void;
  locked?: () => boolean;
}) {
  const mobile = !platform.desktop;
  const levels = createMobileSystemLevels();
  const feedback = createPlayerTouchFeedback();
  let disposed = false;
  if (levels.supported) effect(() => {
    if (lifecycle() === "background") levels.releaseBrightness();
  });
  cleanup(() => {
    disposed = true;
    levels.releaseBrightness();
  });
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
  let adjustmentSide: MobileSystemSide | null = null;
  let lastAdjustmentY = 0;
  let systemVolumePrepared = false;

  async function requestBrightnessAccess() {
    try {
      const { action } = await AlertDialog.show({
        title: "允许调整系统亮度？",
        description: "请在系统设置中允许 rLiveN 修改系统设置，返回后重新滑动。亮度调整会影响其他应用。",
        actions: [
          { id: "cancel", label: "取消", role: "cancel" },
          { id: "settings", label: "去设置" },
        ],
      });
      if (disposed || action !== "settings" || await levels.requestBrightnessAccess()) return;
    } catch {}
    if (!disposed) feedback.flash("无法打开授权页，请在系统设置中允许修改系统设置。", 2500);
  }

  function adjust(pageY: number, first: boolean) {
    if (!adjustmentSide || lastAdjustmentY === pageY) return;
    const result = levels.adjust(adjustmentSide, (lastAdjustmentY - pageY) * 0.55, first);
    lastAdjustmentY = pageY;
    if (result.ok) {
      if (result.side === "volume" && !systemVolumePrepared) {
        preparePlayerAudioForSystemVolume();
        systemVolumePrepared = true;
      }
      feedback.flash(`${result.side === "brightness" ? "亮度" : "媒体音量"} ${result.value}%`, 900);
      return;
    }
    adjustmentSide = null;
    rejected = true;
    if (result.issue === "permission") void requestBrightnessAccess();
    else feedback.flash(result.message, 2500);
  }

  function targetFor(translationX: number, translationY: number): number | null {
    if (!props.seek?.enabled()) return null;
    return touchSwipeTarget({
      startPosition,
      duration: props.seek.duration(),
      translationX,
      translationY,
      stageWidth,
      originX,
    });
  }

  function cancel() {
    suppressPress = true;
    touchId = undefined;
    active = false;
    adjustmentSide = null;
    systemVolumePrepared = false;
    props.seek?.onPreview(null);
    if (held) props.onHold?.(false);
    held = false;
  }

  return (
    <>
    <View
      testID={props.testID}
      class="absolute inset-0"
      accessible={false}
      focusable={false}
      onLayout={({ bounds }) => { stageWidth = bounds.size.width; }}
      onTouchStart={(event) => {
        if (!mobile) return;
        cancel();
        feedback.dismiss();
        rejected = false;
        velocityX = 0;
        const touch = event.touches.length === 1 ? event.touches[0] : undefined;
        if (!touch || props.locked?.()) return;
        suppressPress = false;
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
        if (event.touches.length !== 1 || props.locked?.()) return cancel();
        const touch = event.touches.find((point) => point.identifier === touchId);
        if (!touch || rejected) return;
        if (adjustmentSide) return adjust(touch.pageY, false);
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
        if (!active) {
          if (horizontal < 12 && vertical < 12) return;
          if (held) props.onHold?.(false);
          held = false;
          if (vertical > horizontal * 1.25 && levels.supported && stageWidth > 0) {
            adjustmentSide = originX < stageWidth / 2 ? "brightness" : "volume";
            return adjust(touch.pageY, true);
          }
          if (horizontal <= vertical * 1.25 || edgeStart || !props.seek?.enabled()) {
            rejected = true;
            return;
          }
          active = true;
          startPosition = props.seek.position();
          props.onActivity?.();
        }
        props.seek?.onPreview(targetFor(translationX, translationY));
      }}
      onTouchEnd={(event) => {
        if (!mobile || touchId === undefined) return;
        const touch = event.changedTouches.find((point) => point.identifier === touchId);
        if (props.locked?.()) return cancel();
        if (touch) {
          if (adjustmentSide) adjust(touch.pageY, false);
          lastPageX = touch.pageX;
          lastPageY = touch.pageY;
          lastTimestamp = touch.timestamp;
        }
        const translationX = lastPageX - originPageX;
        const translationY = lastPageY - originPageY;
        let target: number | null = null;
        if (active && props.seek?.enabled() && canCommitTouchSwipe({
          translationX,
          translationY,
          velocityX,
        })) target = targetFor(translationX, translationY);
        const playbackGesture = active || held;
        active = false;
        adjustmentSide = null;
        systemVolumePrepared = false;
        props.seek?.onPreview(null);
        if (target !== null) props.seek?.onSeek(target);
        if (held) props.onHold?.(false);
        held = false;
        if (playbackGesture) props.onActivity?.();
        touchId = undefined;
      }}
      onTouchCancel={() => { if (mobile) cancel(); }}
      onLongPress={() => {
        if (!mobile || touchId === undefined || active || adjustmentSide || rejected || !props.canHold?.()) return;
        held = true;
        suppressPress = true;
        props.onHold?.(true);
      }}
      onPressUp={() => {
        if (held) props.onHold?.(false);
        held = false;
      }}
      onPress={(event) => {
        if (!held && !suppressPress) props.onPress(event);
      }}
    />
    <PlayerTouchFeedback testID={props.feedbackTestID} message={() => feedback.message() ?? props.feedback?.() ?? null} />
    </>
  );
}
