import { cleanup, effect } from "nsh";
import { currentWindow } from "nsh/desktop";
import { DisplayPower } from "rlive-native";

const holders = new Set<symbol>();
let requested: boolean | null = null;

function applyDisplayAwake(awake: boolean) {
  if (requested === awake) return;
  try {
    requested = DisplayPower.setAwake(awake) ? awake : null;
  } catch {
    requested = null;
  }
}

function acquireDisplayAwake(token: symbol) {
  holders.add(token);
  applyDisplayAwake(true);
}

function releaseDisplayAwake(token: symbol) {
  if (!holders.delete(token)) return;
  if (holders.size === 0) applyDisplayAwake(false);
}

/**
 * 在当前组件作用域内持有亮屏。
 *
 * 播放器只负责给出播放条件；窗口隐藏或最小化时这里会自动释放，重新可见
 * 后再申请。多个播放器共用同一份申请状态，首个持有者申请，最后一个释放，
 * 因此任一侧销毁都不会提前关闭仍在使用中的亮屏。
 */
export function holdDisplayAwake(active: () => boolean) {
  const win = currentWindow();
  const token = Symbol("display-awake");
  let held = false;

  effect(() => {
    const state = win.state();
    const shouldHold = active() && state !== null && state.visible && !state.minimized;
    if (shouldHold === held) return;
    held = shouldHold;
    if (shouldHold) acquireDisplayAwake(token);
    else releaseDisplayAwake(token);
  });

  cleanup(() => {
    if (!held) return;
    held = false;
    releaseDisplayAwake(token);
  });
}
