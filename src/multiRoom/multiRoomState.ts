import {
  batch,
  cleanup,
  effect,
  keymap,
  signal,
  Storage,
} from "nsh";
import type { LiveRoomItem } from "../live/types";
import {
  compactMultiRoomSlots,
  createMultiRoomEntry,
  emptyMultiRoomSlots,
  findMultiRoomEmptySlot,
  multiRoomRoomCount,
  multiRoomKey,
  normalizeMultiRoomAudioRoles,
  normalizeMultiRoomFourLayout,
  normalizeMultiRoomLayout,
  normalizeMultiRoomSlots,
  normalizeMultiRoomVolume,
  parseMultiRoomPersistedState,
  serializeMultiRoomState,
  swapMultiRoomSlots,
  type MultiRoomAddResult,
  type MultiRoomCandidate,
  type MultiRoomFourLayout,
  type MultiRoomLayout,
  type MultiRoomSlot,
} from "./multiRoomModel";

const STORAGE_KEY = "rlive-multi-room-v3";
const SAVE_DELAY_MS = 300;

export function createMultiRoomState(
  onWindowFillChange?: (full: boolean) => void,
) {
  const slots = signal<MultiRoomSlot[]>(emptyMultiRoomSlots());
  const layout = signal<MultiRoomLayout>(6);
  const fourLayout = signal<MultiRoomFourLayout>("main-left");
  const energySaving = signal(false);
  const syncEpoch = signal(0);
  const startedKeys = signal<ReadonlySet<string>>(new Set());
  const pickerOpen = signal(false);
  const clearOpen = signal(false);
  const filledKey = signal<string | null>(null);

  const roomCount = () => multiRoomRoomCount(slots());
  const startedCount = () => startedKeys().size;
  const filled = () => filledKey() !== null;
  const isStarted = (key: string) => startedKeys().has(key);

  let hydrated = false;
  let disposed = false;
  let saveTimer: number | undefined;

  function clearSaveTimer() {
    if (saveTimer === undefined) return;
    clearTimeout(saveTimer);
    saveTimer = undefined;
  }

  function saveNow() {
    if (!hydrated) return;
    const value = serializeMultiRoomState({
      slots: slots(),
      layout: layout(),
      fourLayout: fourLayout(),
      energySaving: energySaving(),
    });
    void Storage.setItem(STORAGE_KEY, value).catch(() => {});
  }

  effect(() => {
    void (async () => {
      const raw = await Storage.getItem(STORAGE_KEY).catch(() => null);
      if (disposed) return;
      const restored = parseMultiRoomPersistedState(raw);
      if (restored) {
        batch(() => {
          slots.set(normalizeMultiRoomSlots(restored.slots));
          layout.set(normalizeMultiRoomLayout(restored.layout));
          fourLayout.set(normalizeMultiRoomFourLayout(restored.fourLayout));
          energySaving.set(restored.energySaving === true);
          hydrated = true;
        });
      } else {
        hydrated = true;
      }
    })();
  });

  effect(() => {
    const snapshot = {
      slots: slots(),
      layout: layout(),
      fourLayout: fourLayout(),
      energySaving: energySaving(),
    };
    void snapshot;
    if (!hydrated || disposed) return;
    clearSaveTimer();
    saveTimer = setTimeout(saveNow, SAVE_DELAY_MS);
  });

  effect(() => {
    if (!filled() || pickerOpen() || clearOpen()) return;
    return keymap.bind(
      "escape",
      () => setFill(null),
      { when: "notEditing" },
    );
  });

  cleanup(() => {
    if (saveTimer !== undefined) {
      clearSaveTimer();
      saveNow();
    }
    disposed = true;
    onWindowFillChange?.(false);
  });

  function addRoom(candidate: MultiRoomCandidate): MultiRoomAddResult {
    const current = slots();
    if (
      current.some(
        (room) => room?.key === multiRoomKey(candidate.siteId, candidate.roomId),
      )
    ) {
      return "exists";
    }
    const targetIndex = findMultiRoomEmptySlot(current, layout());
    if (targetIndex < 0) return "full";
    const next = current.slice();
    next[targetIndex] = createMultiRoomEntry(candidate, targetIndex === 0);
    slots.set(next);
    return "added";
  }

  function removeRoom(key: string) {
    const current = slots();
    const index = current.findIndex((room) => room?.key === key);
    if (index < 0) return;
    const next = current.slice();
    next[index] = null;
    const compacted = compactMultiRoomSlots(next);
    batch(() => {
      slots.set(
        index === 0 ? normalizeMultiRoomAudioRoles(compacted) : compacted,
      );
      startedKeys.update((keys) => {
        if (!keys.has(key)) return keys;
        const copy = new Set(keys);
        copy.delete(key);
        return copy;
      });
      if (filledKey() === key) setFill(null);
    });
  }

  function swapRooms(sourceIndex: number, targetIndex: number) {
    slots.set(swapMultiRoomSlots(slots(), sourceIndex, targetIndex));
  }

  function updateAudio(key: string, volume: number, muted: boolean) {
    const normalized = normalizeMultiRoomVolume(volume);
    const nextMuted = muted || normalized === 0;
    const current = slots();
    const index = current.findIndex((room) => room?.key === key);
    const room = current[index];
    if (!room || (room.volume === normalized && room.muted === nextMuted)) return;
    const next = current.slice();
    next[index] = { ...room, volume: normalized, muted: nextMuted };
    slots.set(next);
  }

  function updateMetadata(key: string, room: LiveRoomItem) {
    const title = room.title.trim();
    const userName = room.userName.trim();
    const cover = room.cover.trim();
    const current = slots();
    const index = current.findIndex((entry) => entry?.key === key);
    const entry = current[index];
    if (!entry) return;
    const nextTitle = title || entry.title;
    const nextUserName = userName || entry.userName;
    const nextCover = cover || entry.cover;
    if (
      entry.title === nextTitle &&
      entry.userName === nextUserName &&
      entry.cover === nextCover
    ) return;
    const next = current.slice();
    next[index] = {
      ...entry,
      title: nextTitle,
      userName: nextUserName,
      cover: nextCover,
    };
    slots.set(next);
  }

  function setLayout(next: MultiRoomLayout): boolean {
    const normalized = normalizeMultiRoomLayout(next);
    const current = slots();
    if (multiRoomRoomCount(current) > normalized) return false;
    const compacted = compactMultiRoomSlots(current);
    const mainChanged = compacted[0]?.key !== current[0]?.key;
    batch(() => {
      layout.set(normalized);
      slots.set(mainChanged ? normalizeMultiRoomAudioRoles(compacted) : compacted);
    });
    return true;
  }

  function setFourLayout(next: MultiRoomFourLayout) {
    fourLayout.set(normalizeMultiRoomFourLayout(next));
  }

  function setEnergySaving(enabled: boolean) {
    energySaving.set(enabled);
  }

  function setStarted(key: string, started: boolean) {
    startedKeys.update((keys) => {
      if (keys.has(key) === started) return keys;
      const copy = new Set(keys);
      if (started) copy.add(key);
      else copy.delete(key);
      return copy;
    });
  }

  function syncStart() {
    if (roomCount() < 2) return;
    batch(() => {
      startedKeys.set(new Set());
      syncEpoch.update((epoch) => epoch + 1);
    });
  }

  function setFill(key: string | null) {
    if (key !== null) {
      const main = slots()[0];
      if (!main || main.key !== key) return;
    }
    const wasFilled = filled();
    filledKey.set(key);
    if (wasFilled !== filled()) onWindowFillChange?.(filled());
  }

  function toggleFill(key: string) {
    setFill(filledKey() === key ? null : key);
  }

  function clear() {
    batch(() => {
      slots.set(emptyMultiRoomSlots());
      startedKeys.set(new Set());
      setFill(null);
    });
  }

  return {
    slots,
    layout,
    fourLayout,
    energySaving,
    syncEpoch,
    pickerOpen,
    clearOpen,
    filledKey,
    roomCount,
    startedCount,
    filled,
    isStarted,
    addRoom,
    removeRoom,
    swapRooms,
    updateAudio,
    updateMetadata,
    setLayout,
    setFourLayout,
    setEnergySaving,
    setStarted,
    syncStart,
    setFill,
    toggleFill,
    clear,
  };
}

export type MultiRoomState = ReturnType<typeof createMultiRoomState>;
