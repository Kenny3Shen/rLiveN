import { cleanup, effect, lifecycle, platform, untracked } from "nsh";
import { currentWindow } from "nsh/desktop";
import { DisplayPower } from "rlive-native";

function createPowerRequest(apply: (active: boolean) => boolean) {
  const holders = new Set<symbol>();
  let requested: boolean | null = null;
  return (token: symbol, held: boolean) => {
    if (held) holders.add(token);
    else holders.delete(token);
    const active = holders.size > 0;
    if (requested === active) return;
    try {
      requested = apply(active) ? active : null;
    } catch {
      requested = null;
    }
  };
}

const setAwake = createPowerRequest((active) => DisplayPower.setAwake(active));
const setPlaybackPerformance = createPowerRequest((active) => DisplayPower.setPlaybackPerformance(active));

/**
 * 视频播放期间保留解码调度与计时精度，可见时同时保持亮屏。
 */
export function holdDisplayAwake(active: () => boolean, onResume?: () => void) {
  const win = currentWindow();
  const token = Symbol("video-playback");
  let wasVisible: boolean | null = null;

  effect(() => {
    const playing = active();
    const state = win.state();
    const visible = platform.desktop
      ? state !== null && state.visible && !state.minimized
      : lifecycle() === "active";
    const resumed = wasVisible === false && visible;
    wasVisible = visible;
    if (resumed && onResume) untracked(onResume);
    setPlaybackPerformance(token, playing);
    setAwake(token, playing && visible);
  });

  cleanup(() => {
    setAwake(token, false);
    setPlaybackPerformance(token, false);
  });
}
