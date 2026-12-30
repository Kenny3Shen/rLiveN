import { platform, signal, Storage } from "nsh";
import type { Backdrop } from "nsh/desktop";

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

export async function initializeWindowBackdrop() {
  if (platform.os !== "windows") return;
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
