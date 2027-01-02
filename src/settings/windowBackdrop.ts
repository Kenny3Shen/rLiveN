import { effect, platform, setTheme, signal, Storage } from "nsh";
import type { Backdrop } from "nsh/desktop";
import theme from "../../theme.json";
import { isMobile } from "../shell/device";
import { accentPalette, initializeAccentPreference, resolvedAccentColor } from "./accentColor";

export const windowBackgrounds = [
  { value: "solid", label: "纯色", backdrop: "none" },
  { value: "mica", label: "Mica", backdrop: "window" },
  { value: "mica-alt", label: "Mica Alt", backdrop: "sidebar" },
  { value: "acrylic", label: "亚克力", backdrop: "popover" },
] as const satisfies readonly { value: string; label: string; backdrop: Backdrop }[];

type WindowBackground = typeof windowBackgrounds[number];
const storageKey = "appearance.windowBackground";
const selected = signal<WindowBackground>(windowBackgrounds[0]);
const writeFailed = signal(false);
let revision = 0;

export const windowBackdrop = () => selected().backdrop;
export const hasWindowBackdrop = () => windowBackdrop() !== "none";
export const backdropWriteFailed = () => writeFailed();

function materialPalette(palette: typeof theme.cssVars.light) {
  return {
    ...palette,
    field: palette["material-field"],
    input: palette["material-input"],
    popover: palette["material-popover"],
    "popup-border": palette["material-input"],
    overlay: palette["material-overlay"],
    muted: palette["material-muted"],
    secondary: palette["material-secondary"],
    card: palette["material-card"],
    "card-elevated": palette["material-card-elevated"],
    sidebar: palette["material-sidebar"],
    "sidebar-active": palette["material-sidebar-active"],
    selection: palette["material-selection"],
    "player-page": theme.cssVars.theme["material-clear"],
    "player-frame": theme.cssVars.theme["material-clear"],
  };
}

export function initializeWindowAppearance() {
  if (platform.os !== "windows" && !isMobile) return;
  let applied = false;
  effect(() => {
    const material = hasWindowBackdrop();
    const accent = resolvedAccentColor();
    if (!applied && !material && !accent) return;
    applied = material || accent !== null;
    function palette(mode: "light" | "dark") {
      const base = theme.cssVars[mode];
      const colors = accent ? { ...base, ...accentPalette(accent, mode === "dark") } : base;
      return material ? materialPalette(colors) : colors;
    }
    const appearance = applied ? {
      cssVars: { theme: theme.cssVars.theme, light: palette("light"), dark: palette("dark") },
    } : null;
    queueMicrotask(() => setTheme(appearance));
  });
  void initializeAccentPreference();
  if (platform.os === "windows") void initializeWindowBackdrop();
}

async function initializeWindowBackdrop() {
  const saved = await Storage.getItem(storageKey).catch(() => null);
  if (revision === 0) selected.set(windowBackgrounds.find(option => option.value === saved) ?? windowBackgrounds[0]);
}

export async function setWindowBackground(option: WindowBackground) {
  const current = ++revision;
  selected.set(option);
  writeFailed.set(false);
  try {
    await Storage.setItem(storageKey, option.value);
  } catch {
    if (current === revision) writeFailed.set(true);
  }
}
