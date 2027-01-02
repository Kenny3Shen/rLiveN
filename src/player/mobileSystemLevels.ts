import { nativeModule, platform } from "nsh";
import type { DeviceLevelsModule } from "rlive-native";

export type MobileSystemSide = "brightness" | "volume";
export type MobileSystemIssue = "permission" | "read" | "brightness" | "volume" | "unsupported" | null;

export interface MobileSystemSnapshot {
  brightness: number;
  automaticBrightness?: boolean;
  volume: number;
  brightnessWritable: boolean;
}

export interface MobileSystemLevelsAdapter {
  read: () => MobileSystemSnapshot;
  setBrightness: (percent: number) => number;
  setWindowBrightness?: (percent: number | null) => void;
  setVolume: (percent: number) => number;
  requestBrightnessAccess: () => boolean | Promise<boolean>;
}

export type MobileSystemAdjustment =
  | { ok: true; side: MobileSystemSide; value: number; issue: null; message: null }
  | { ok: false; side: MobileSystemSide; value: null; issue: Exclude<MobileSystemIssue, null>; message: string };

export interface MobileSystemLevelsOptions {
  adapter?: MobileSystemLevelsAdapter;
  supported?: boolean;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * 为一次纵向手势创建 Android 系统亮度与媒体音量控制器。
 *
 * `first` 为 true 时重新读取系统值并把累计量重置为当前值；同一次手势的后续调用
 * 传入 false。累计量保留小数，避免音量硬件档位较粗时小步滑动原地不动。
 */
export function createMobileSystemLevels(options: MobileSystemLevelsOptions = {}) {
  const enabled = options.supported ?? platform.os === "android";
  const adapter = enabled
    ? options.adapter ?? nativeModule<{ DeviceLevels?: DeviceLevelsModule }>("rlive-native").DeviceLevels
    : undefined;
  const accumulated: Record<MobileSystemSide, number> = { brightness: 0, volume: 0 };
  const values: Record<MobileSystemSide, number> = { brightness: 0, volume: 0 };
  const lastTarget: Partial<Record<MobileSystemSide, number>> = {};
  let loaded = false;
  let brightnessWritable = false;
  let useWindow = false;
  let windowActive = false;

  function releaseBrightness() {
    if (!windowActive) return;
    adapter?.setWindowBrightness?.(null);
    windowActive = false;
  }

  function fail(
    side: MobileSystemSide,
    reason: Exclude<MobileSystemIssue, null>,
    message: string,
  ): MobileSystemAdjustment {
    return { ok: false, side, value: null, issue: reason, message };
  }

  function sync(side: MobileSystemSide, source: MobileSystemLevelsAdapter): MobileSystemAdjustment | null {
    try {
      const snapshot = source.read();
      useWindow = !!snapshot.automaticBrightness && !!source.setWindowBrightness;
      if (!useWindow) releaseBrightness();
      if (!windowActive) values.brightness = clampPercent(snapshot.brightness);
      values.volume = clampPercent(snapshot.volume);
      brightnessWritable = snapshot.brightnessWritable;
      loaded = true;
      return null;
    } catch {
      loaded = false;
      return fail(side, "read", "无法读取系统亮度或媒体音量，请重试。");
    }
  }

  function adjust(side: MobileSystemSide, deltaPercent: number, first: boolean): MobileSystemAdjustment {
    if (!adapter) return fail(side, "unsupported", "当前设备不支持修改系统亮度和音量。");
    if (first || !loaded) {
      const failure = sync(side, adapter);
      if (failure) return failure;
      accumulated[side] = values[side];
      lastTarget[side] = undefined;
    }
    const windowBrightness = side === "brightness" && useWindow;
    if (side === "brightness" && !windowBrightness && !brightnessWritable) {
      return fail(side, "permission", "需要允许 rLiveN 修改系统设置后才能调整亮度。");
    }

    const delta = Number.isFinite(deltaPercent) ? deltaPercent : 0;
    accumulated[side] = Math.max(windowBrightness ? 1 : 0, Math.min(100, accumulated[side] + delta));
    const target = Math.round(accumulated[side]);
    if (lastTarget[side] === target) {
      return { ok: true, side, value: values[side], issue: null, message: null };
    }
    try {
      let value: number;
      if (windowBrightness) {
        adapter.setWindowBrightness?.(target);
        windowActive = true;
        value = target;
      } else {
        value = clampPercent(side === "brightness" ? adapter.setBrightness(target) : adapter.setVolume(target));
      }
      values[side] = value;
      lastTarget[side] = target;
      return { ok: true, side, value, issue: null, message: null };
    } catch {
      return side === "brightness"
        ? fail(side, "brightness", "系统拒绝了亮度修改，请重新授予修改系统设置权限。")
        : fail(side, "volume", "系统拒绝了音量修改，请检查系统音量设置后重试。");
    }
  }

  return {
    supported: !!adapter,
    adjust,
    releaseBrightness,
    requestBrightnessAccess: () => adapter?.requestBrightnessAccess() ?? false,
  };
}
