import { setColorScheme, signal } from "nsh";
import { Settings } from "rlive-native";
import type { StartupRead } from "./startupPreferences";

export type ThemePreference = "system" | "light" | "dark";

export const themePreference = signal<ThemePreference>("system");
export const themeWriteFailed = signal(false);

let initialized = false;
let generation = 0;
let pendingWrite: ThemePreference | null = null;
let writing = false;

export function normalizeThemePreference(value: string): ThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}

function applyThemePreference(preference: ThemePreference) {
  themePreference.set(preference);
  setColorScheme(preference);
}

export function initializeThemePreference(startup?: StartupRead) {
  if (initialized) return;
  initialized = true;
  if (generation !== 0) return;

  void readThemePreference(true, startup);
}

export function reloadThemePreference() {
  initialized = true;
  generation += 1;
  return readThemePreference(false);
}

async function readThemePreference(fallbackToSystem: boolean, startup?: StartupRead): Promise<boolean> {
  const readGeneration = generation;
  try {
    const saved = (startup && (await startup)?.theme) ?? await Settings.getTheme();
    if (generation !== readGeneration) return true;
    applyThemePreference(normalizeThemePreference(saved));
    themeWriteFailed.set(false);
    return true;
  } catch {
    if (generation !== readGeneration) return true;
    if (fallbackToSystem) applyThemePreference("system");
    return false;
  }
}

async function flushWrites() {
  while (pendingWrite !== null) {
    const preference = pendingWrite;
    pendingWrite = null;
    try {
      await Settings.setTheme(preference);
      themeWriteFailed.set(false);
    } catch {
      themeWriteFailed.set(true);
    }
  }
  writing = false;
}

function persistTheme(preference: ThemePreference) {
  pendingWrite = preference;
  if (writing) return;
  writing = true;
  void flushWrites();
}

export function setThemePreference(preference: ThemePreference) {
  const next = normalizeThemePreference(preference);
  generation += 1;
  applyThemePreference(next);
  persistTheme(next);
}
