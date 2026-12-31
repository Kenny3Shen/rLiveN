import { platform, setTheme, signal, Storage } from "nsh";
import type { Backdrop } from "nsh/desktop";
import theme from "../../theme.json";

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

function applyWindowBackground(option: WindowBackground) {
  const material = option.backdrop !== "none";
  if (material !== hasWindowBackdrop()) {
    const { light, dark } = theme.cssVars;
    setTheme(material ? {
      cssVars: { ...theme.cssVars, light: materialPalette(light), dark: materialPalette(dark) },
    } : null);
  }
  selected.set(option);
}

export async function initializeWindowBackdrop() {
  if (platform.os !== "windows") return;
  const saved = await Storage.getItem(storageKey).catch(() => null);
  if (revision === 0) applyWindowBackground(windowBackgrounds.find(option => option.value === saved) ?? windowBackgrounds[0]);
}

export async function setWindowBackground(option: WindowBackground) {
  const current = ++revision;
  applyWindowBackground(option);
  writeFailed.set(false);
  try {
    await Storage.setItem(storageKey, option.value);
  } catch {
    if (current === revision) writeFailed.set(true);
  }
}
