import { accentColor, platform, signal, Storage, token } from "nsh";
import theme from "../../theme.json";
import { relativeLuminance } from "../shared/color";

const colors = theme.cssVars.theme;
export const accentPresets = [
  { label: "蓝色", color: colors["accent-preset-blue"] },
  { label: "紫色", color: colors["accent-preset-purple"] },
  { label: "粉色", color: colors["accent-preset-pink"] },
  { label: "红色", color: colors["accent-preset-red"] },
  { label: "橙色", color: colors["accent-preset-orange"] },
  { label: "金色", color: colors["accent-preset-gold"] },
  { label: "绿色", color: colors["accent-preset-green"] },
  { label: "青色", color: colors["accent-preset-cyan"] },
  { label: "灰色", color: colors["accent-preset-gray"] },
] as const;

const storageKey = "appearance.accentColor";
const selected = signal("default");
const writeFailed = signal(false);
let revision = 0;

export const systemAccentAvailable = () => platform.os === "windows" || (platform.os === "android" && accentColor() !== null);
export const accentPreference = () => selected() === "system" && !systemAccentAvailable() ? "default" : selected();
export const accentWriteFailed = () => writeFailed();

export function normalizeAccentHex(value: string): string | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
  return match ? "#" + match[1].toUpperCase() : null;
}

function normalizePreference(value: string) {
  if (value === "windows" && platform.os === "windows") return value;
  if (value === "system" && platform.os === "android") return value;
  return normalizeAccentHex(value) ?? "default";
}

export function resolvedAccentColor() {
  const value = selected();
  if (value === "windows" || value === "system") return normalizeAccentHex(accentColor() ?? "");
  return value === "default" ? null : value;
}

export function currentAccentColor() {
  return resolvedAccentColor() ?? token("primary").slice(0, 7).toUpperCase();
}

export async function initializeAccentPreference() {
  const saved = await Storage.getItem(storageKey).catch(() => null);
  if (revision === 0) selected.set(normalizePreference(saved ?? ""));
}

export async function setAccentPreference(value: string) {
  const current = ++revision;
  const next = normalizePreference(value);
  selected.set(next);
  writeFailed.set(false);
  try {
    await Storage.setItem(storageKey, next);
  } catch {
    if (current === revision) writeFailed.set(true);
  }
}

function readableAccent(color: string, dark: boolean) {
  const luminance = relativeLuminance(color);
  const target = dark ? Math.max(0.36, Math.min(0.72, luminance)) : Math.max(0.04, Math.min(0.14, luminance));
  if (luminance === target) return color;
  const lighten = luminance < target;
  const weight = lighten ? (1 - target) / (1 - luminance) : target / luminance;
  return `color-mix(in srgb-linear, ${color} ${(weight * 100).toFixed(2)}%, ${lighten ? "white" : "black"})`;
}

export function accentPalette(color: string, dark: boolean) {
  const selection = "color-mix(in oklab, var(--primary) 18%, var(--background))";
  return {
    primary: readableAccent(color, dark),
    "primary-hover": "color-mix(in oklab, var(--primary) 88%, var(--foreground))",
    "primary-pressed": "color-mix(in oklab, var(--primary) 76%, var(--foreground))",
    "control-active": "var(--primary)",
    "control-active-foreground": "var(--primary-foreground)",
    "control-range": "var(--primary)",
    selection,
    "material-selection": `color-mix(in srgb, ${selection} 82%, transparent)`,
    "selection-foreground": "color-mix(in oklab, var(--primary) 74%, var(--foreground))",
  };
}
