import { cleanup, effect, lifecycle, platform, untracked } from "nsh";
import { currentWindow } from "nsh/desktop";
import { DisplayPower } from "rlive-native";

function createPowerRequest(apply: (active: boolean) => boolean | Promise<boolean>) {
  const holders = new Set<symbol>();
  let requested: boolean | null = null;
  let revision = 0;
  return async (token: symbol, held: boolean) => {
    if (held) holders.add(token);
    else holders.delete(token);
    const active = holders.size > 0;
    if (requested === active) return;
    const request = ++revision;
    requested = active;
    let applied: boolean;
    try {
      applied = await apply(active);
    } catch {
      applied = false;
    }
    if (!applied && request === revision) requested = null;
  };
}

const setAwake = createPowerRequest((active) => DisplayPower.setAwake(active));
const setPlaybackPerformance = platform.os === "windows"
  ? createPowerRequest((active) => DisplayPower.setPlaybackPerformance(active))
  : null;

/**
 * 视频播放期间保留解码调度与计时精度，可见时同时保持亮屏。
 */
export function holdDisplayAwake(active: () => boolean, onResume?: () => void) {
  const win = platform.desktop ? currentWindow() : null;
  const token = Symbol("video-playback");
  let wasVisible: boolean | null = null;

  effect(() => {
    const playing = active();
    const state = win?.state();
    const visible = win ? !!state?.visible && !state.minimized : lifecycle() !== "background";
    const resumed = wasVisible === false && visible;
    wasVisible = visible;
    if (resumed && platform.os !== "windows" && platform.os !== "android" && onResume) untracked(onResume);
    setPlaybackPerformance?.(token, playing);
    setAwake(token, playing && visible);
  });

  cleanup(() => {
    setAwake(token, false);
    setPlaybackPerformance?.(token, false);
  });
}
