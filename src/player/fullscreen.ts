import { cleanup, effect, keymap, platform, signal } from "nsh";
import { currentWindow } from "nsh/desktop";
import { DisplayPower } from "rlive-native";

type WindowedMode = "normal" | "maximized";
export type MobileFullscreenOrientation = "landscape" | "portrait";
export type MobileFullscreenMode = MobileFullscreenOrientation | "normal";

const mobileFullscreenHolders = new Map<symbol, () => MobileFullscreenOrientation>();
const mobileFullscreenCount = signal(0);
let appliedMobileMode: MobileFullscreenMode = "normal";

export function isPortraitMediaSize(
  size: { width: number; height: number } | null | undefined,
): boolean {
  if (!size) return false;
  return (
    Number.isFinite(size.width) &&
    Number.isFinite(size.height) &&
    size.width > 0 &&
    size.height > 0 &&
    size.height > size.width
  );
}

export function mobileFullscreenActive(): boolean {
  return !platform.desktop && mobileFullscreenCount() > 0;
}

function applyMobileFullscreenNative() {
  let next: MobileFullscreenMode = "normal";
  for (const getOrientation of mobileFullscreenHolders.values()) next = getOrientation();
  if (appliedMobileMode === next) return;
  appliedMobileMode = next;
  try {
    DisplayPower.setMobileFullscreen(next);
  } catch {
    // 测试环境中可能只模拟了部分原生模块。
  }
}

export function createPlayerFullscreen(options: {
  canEnter: () => boolean;
  popupOpen: () => boolean;
  onEscape?: () => void;
  canEscapeWindowed?: () => boolean;
  mobileOrientation?: () => MobileFullscreenOrientation;
}) {
  const window = currentWindow();
  const token = Symbol("player-fullscreen");
  const mobileFullScreen = signal(false);
  const windowMode = () => window.state()?.mode ?? null;
  const fullScreen = () => (platform.desktop ? windowMode() === "fullScreen" : mobileFullScreen());
  let lastWindowedMode: WindowedMode = windowMode() === "maximized" ? "maximized" : "normal";
  let request: { restoreMode: WindowedMode; entered: boolean } | null = null;

  const stopListening = window.on("modeChange", ({ mode }) => {
    if (mode === "fullScreen") {
      if (request) request.entered = true;
      return;
    }
    lastWindowedMode = mode;
    if (request?.entered) request = null;
  });

  function setMobileFullScreen(active: boolean) {
    if (mobileFullScreen() === active) return;
    mobileFullScreen.set(active);
    if (active) {
      mobileFullscreenHolders.set(token, () => options.mobileOrientation?.() ?? "landscape");
    } else {
      mobileFullscreenHolders.delete(token);
    }
    mobileFullscreenCount.set(mobileFullscreenHolders.size);
    applyMobileFullscreenNative();
  }

  if (!platform.desktop) {
    effect(() => {
      if (!mobileFullScreen()) return;
      options.mobileOrientation?.();
      applyMobileFullscreenNative();
    });
  }

  function restoreWindowMode(exitPlatformFullScreen = false) {
    if (!platform.desktop) {
      setMobileFullScreen(false);
      return;
    }
    const previousRequest = request;
    request = null;
    const mode = windowMode();
    if (mode === "fullScreen") {
      const restoreMode = previousRequest?.restoreMode ?? (exitPlatformFullScreen ? lastWindowedMode : null);
      if (restoreMode) window.setMode(restoreMode);
    } else if (previousRequest && !previousRequest.entered) {
      window.setMode(mode ?? previousRequest.restoreMode);
    }
  }

  function toggleFullScreen() {
    if (!platform.desktop) {
      if (mobileFullScreen()) {
        restoreWindowMode(true);
      } else if (options.canEnter()) {
        setMobileFullScreen(true);
      }
      return;
    }
    const mode = windowMode();
    if (mode === "fullScreen") {
      restoreWindowMode(true);
      return;
    }
    if (mode === null || !options.canEnter()) return;
    lastWindowedMode = mode;
    request = { restoreMode: mode, entered: false };
    window.setMode("fullScreen");
  }

  const handleWindowed = () => options.onEscape !== undefined && (options.canEscapeWindowed?.() ?? true);
  effect(() => {
    if (options.popupOpen() || (!fullScreen() && !handleWindowed())) return;
    return keymap.bind("escape", () => {
      if (options.popupOpen()) return;
      if (fullScreen()) restoreWindowMode(true);
      else if (handleWindowed()) options.onEscape?.();
    });
  });

  cleanup(() => {
    restoreWindowMode();
    stopListening();
  });
  return { windowMode, fullScreen, toggleFullScreen, restoreWindowMode };
}
