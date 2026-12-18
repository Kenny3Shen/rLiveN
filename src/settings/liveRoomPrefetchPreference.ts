import { signal } from "nsh";
import { Settings } from "rlive-native";
import type { StartupRead } from "./startupPreferences";

export type LiveRoomPrefetchPreferenceState = "loading" | "ready" | "error";

const DEFAULT_ENABLED = true;

const enabled = signal(DEFAULT_ENABLED);
const loading = signal(true);
const loadError = signal<string | null>(null);
const saving = signal(false);
const saveError = signal<string | null>(null);

let initialized = false;
let confirmed = DEFAULT_ENABLED;
let desired = DEFAULT_ENABLED;
let failedTarget: boolean | null = null;
let readGeneration = 0;
let writing = false;

function state(): LiveRoomPrefetchPreferenceState {
  if (loading()) return "loading";
  return loadError() === null ? "ready" : "error";
}

async function loadPreference(startup?: StartupRead) {
  const generation = ++readGeneration;
  try {
    const saved = (startup && (await startup)?.liveRoomPrefetchEnabled) ?? await Settings.getLiveRoomPrefetchEnabled();
    if (generation !== readGeneration) return;
    confirmed = saved === true;
    desired = confirmed;
    failedTarget = null;
    saveError.set(null);
    enabled.set(confirmed);
  } catch {
    if (generation !== readGeneration) return;
    loadError.set("直播间预取设置读取失败，请重试。");
  } finally {
    if (generation === readGeneration) loading.set(false);
  }
}

async function flushWrites() {
  if (writing) return;
  writing = true;
  saving.set(true);
  try {
    while (desired !== confirmed) {
      const target = desired;
      try {
        confirmed = (await Settings.setLiveRoomPrefetchEnabled(target)) === true;
        if (desired !== target) continue;
        desired = confirmed;
        failedTarget = null;
        saveError.set(null);
        enabled.set(confirmed);
      } catch {
        if (desired !== target) continue;
        desired = confirmed;
        failedTarget = target;
        saveError.set("直播间预取设置保存失败，请重试。");
        enabled.set(confirmed);
      }
    }
  } finally {
    writing = false;
    saving.set(false);
  }
}

export function initializeLiveRoomPrefetchPreference(startup?: StartupRead) {
  if (initialized) return;
  initialized = true;
  void loadPreference(startup);
}

export function liveRoomPrefetchEnabled(): boolean {
  return state() === "ready" && enabled();
}

export function liveRoomPrefetchPreferenceState(): LiveRoomPrefetchPreferenceState {
  return state();
}

export function liveRoomPrefetchPreferenceSaving(): boolean {
  return saving();
}

export function liveRoomPrefetchPreferenceLoadError(): string | null {
  return loadError();
}

export function liveRoomPrefetchPreferenceSaveError(): string | null {
  return saveError();
}

export function reloadLiveRoomPrefetchPreference() {
  if (loading()) return;
  initialized = true;
  loading.set(true);
  loadError.set(null);
  void loadPreference();
}

export function retryLiveRoomPrefetchPreferenceSave() {
  const target = failedTarget;
  if (target === null || state() !== "ready" || writing) return;
  desired = target;
  failedTarget = null;
  saveError.set(null);
  enabled.set(target);
  void flushWrites();
}

export function setLiveRoomPrefetchEnabled(next: boolean) {
  if (state() !== "ready") return;
  const normalized = next === true;
  if (normalized === desired) return;
  desired = normalized;
  failedTarget = null;
  saveError.set(null);
  enabled.set(normalized);
  void flushWrites();
}
