import { cleanup, effect, keymap, platform } from "nsh";
import { currentWindow } from "nsh/desktop";

type WindowedMode = "normal" | "maximized";

export function createPlayerFullscreen(options: {
  canEnter: () => boolean;
  popupOpen: () => boolean;
  onEscape?: () => void;
  canEscapeWindowed?: () => boolean;
}) {
  const window = currentWindow();
  const windowMode = () => window.state()?.mode ?? null;
  const fullScreen = () => platform.desktop && windowMode() === "fullScreen";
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

  function restoreWindowMode(exitPlatformFullScreen = false) {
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
    if (!platform.desktop) return;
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
