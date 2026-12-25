import { signal, Storage } from "nsh";

const STORAGE_KEY = "rlive-player-volume";
const MIN_VOLUME = 0;
const MAX_VOLUME = 100;
const DEFAULT_VOLUME = 80;

type PlayerAudioMemory = {
  volume: number;
  muted: boolean;
};

const volume = signal(DEFAULT_VOLUME);
const lastAudibleVolume = signal(DEFAULT_VOLUME);
const muted = signal(false);

let initialized = false;
let generation = 0;
let pendingWrite: PlayerAudioMemory | null = null;
let writing = false;

function normalizeRuntimeVolume(value: number): number {
  if (!Number.isFinite(value)) return MIN_VOLUME;
  return Math.min(MAX_VOLUME, Math.max(MIN_VOLUME, Math.round(value)));
}

function normalizeStoredVolume(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_VOLUME;
  return Math.min(MAX_VOLUME, Math.max(MIN_VOLUME, Math.round(value)));
}

function parseMemory(raw: string | null): PlayerAudioMemory | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Partial<PlayerAudioMemory>;
    const volume = normalizeStoredVolume(record.volume);
    if (volume === MIN_VOLUME) return { volume: DEFAULT_VOLUME, muted: true };
    return { volume, muted: record.muted === true };
  } catch {
    return null;
  }
}

function applyMemory(memory: PlayerAudioMemory) {
  volume.set(memory.volume);
  lastAudibleVolume.set(memory.volume);
  muted.set(memory.muted);
}

async function readPreference() {
  const readGeneration = generation;
  let raw: string | null;
  try {
    raw = await Storage.getItem(STORAGE_KEY);
  } catch {
    return;
  }
  if (generation !== readGeneration) return;
  applyMemory(parseMemory(raw) ?? { volume: DEFAULT_VOLUME, muted: false });
}

async function flushWrites() {
  while (pendingWrite !== null) {
    const memory = pendingWrite;
    pendingWrite = null;
    await Storage.setItem(STORAGE_KEY, JSON.stringify(memory)).catch(() => {});
  }
  writing = false;
}

function persistPreference() {
  pendingWrite = { volume: lastAudibleVolume(), muted: muted() };
  if (writing) return;
  writing = true;
  void flushWrites();
}

function markChanged() {
  initialized = true;
  generation += 1;
  persistPreference();
}

export function initializePlayerAudioPreference() {
  if (initialized) return;
  initialized = true;
  if (generation !== 0) return;
  void readPreference();
}

export function playerAudioMuted(): boolean {
  return muted();
}

export function playerAudioVolume(): number {
  return playerAudioVolumePercent() / MAX_VOLUME;
}

export function playerAudioVolumePercent(): number {
  return muted() ? MIN_VOLUME : volume();
}

export function playerAudioRestoreVolumePercent(): number {
  return lastAudibleVolume() > MIN_VOLUME ? lastAudibleVolume() : DEFAULT_VOLUME;
}

export function setPlayerAudioVolume(value: number) {
  const next = normalizeRuntimeVolume(value);
  volume.set(next);
  if (next === MIN_VOLUME) {
    muted.set(true);
  } else {
    lastAudibleVolume.set(next);
    muted.set(false);
  }
  markChanged();
}

export function preparePlayerAudioForSystemVolume() {
  if (!muted() && volume() === MAX_VOLUME) return;
  volume.set(MAX_VOLUME);
  lastAudibleVolume.set(MAX_VOLUME);
  muted.set(false);
  markChanged();
}

export function togglePlayerAudioMute() {
  if (muted() || volume() <= MIN_VOLUME) {
    const restored = playerAudioRestoreVolumePercent();
    volume.set(restored);
    lastAudibleVolume.set(restored);
    muted.set(false);
  } else {
    lastAudibleVolume.set(volume());
    muted.set(true);
  }
  markChanged();
}
