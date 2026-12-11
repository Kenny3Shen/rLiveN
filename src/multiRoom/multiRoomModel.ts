import type { ViewStyle } from "nsh";
import type { LiveRoomItem, LiveSiteId } from "../live/types";

export const MULTI_ROOM_MAX_SLOTS = 6;
export const MULTI_ROOM_MAIN_SLOT = 0;
export const MULTI_ROOM_LAYOUT_OPTIONS = [2, 4, 6] as const;
export const MULTI_ROOM_FOUR_LAYOUT_OPTIONS = ["main-left", "equal"] as const;

export type MultiRoomLayout = (typeof MULTI_ROOM_LAYOUT_OPTIONS)[number];
export type MultiRoomFourLayout = (typeof MULTI_ROOM_FOUR_LAYOUT_OPTIONS)[number];

export type MultiRoomEntry = {
  key: string;
  siteId: LiveSiteId;
  roomId: string;
  title: string;
  userName: string;
  cover: string;
  volume: number;
  muted: boolean;
};

export type MultiRoomSlot = MultiRoomEntry | null;

export type MultiRoomCandidate = {
  siteId: LiveSiteId;
  roomId: string;
  title?: string;
  userName?: string;
  cover?: string;
};

export type MultiRoomAddResult = "added" | "exists" | "full";

export type MultiRoomVisibleSlot =
  | { kind: "room"; slotIndex: number; room: MultiRoomEntry }
  | { kind: "empty"; slotIndex: number };

export type MultiRoomSwapTarget = {
  slotIndex: number;
  label: string;
  main: boolean;
};

export type MultiRoomPersistedState = {
  slots: MultiRoomSlot[];
  layout: MultiRoomLayout;
  fourLayout: MultiRoomFourLayout;
  energySaving: boolean;
};

export function multiRoomKey(siteId: string, roomId: string): string {
  return `${siteId}\u0000${roomId}`;
}

export function emptyMultiRoomSlots(): MultiRoomSlot[] {
  return Array.from<MultiRoomSlot>({ length: MULTI_ROOM_MAX_SLOTS }).fill(null);
}

export function normalizeMultiRoomLayout(value: unknown): MultiRoomLayout {
  return MULTI_ROOM_LAYOUT_OPTIONS.includes(value as MultiRoomLayout)
    ? (value as MultiRoomLayout)
    : 6;
}

export function normalizeMultiRoomFourLayout(value: unknown): MultiRoomFourLayout {
  return MULTI_ROOM_FOUR_LAYOUT_OPTIONS.includes(value as MultiRoomFourLayout)
    ? (value as MultiRoomFourLayout)
    : "main-left";
}

export function normalizeMultiRoomVolume(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 80;
  return Math.min(100, Math.max(0, Math.round(value)));
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim() : fallback;
}

function isSiteId(value: unknown): value is LiveSiteId {
  return (
    value === "twitch" ||
    value === "youtube" ||
    value === "douyu" ||
    value === "huya" ||
    value === "acfun" ||
    value === "bilibili" ||
    value === "douyin"
  );
}

export function createMultiRoomEntry(
  candidate: MultiRoomCandidate,
  primary: boolean,
): MultiRoomEntry {
  const userName = text(candidate.userName) || "未知主播";
  const title = text(candidate.title) || userName || "直播间";
  return {
    key: multiRoomKey(candidate.siteId, candidate.roomId),
    siteId: candidate.siteId,
    roomId: candidate.roomId,
    title,
    userName,
    cover: text(candidate.cover),
    volume: primary ? 80 : 0,
    muted: !primary,
  };
}

export function multiRoomRoomCount(slots: readonly MultiRoomSlot[]): number {
  return slots.filter((room): room is MultiRoomEntry => room != null).length;
}

/** 主画面保持有声，其余画面静音；主画面沿用原音量。 */
export function normalizeMultiRoomAudioRoles(
  slots: readonly MultiRoomSlot[],
): MultiRoomSlot[] {
  return slots.map((room, index) => {
    if (!room) return null;
    if (index === MULTI_ROOM_MAIN_SLOT) {
      return {
        ...room,
        volume: room.volume > 0 ? room.volume : 80,
        muted: false,
      };
    }
    return room.muted ? room : { ...room, muted: true };
  });
}

export function multiRoomEntryTitle(entry: MultiRoomEntry): string {
  return entry.title.trim() || entry.userName.trim() || entry.roomId;
}

/** Keeps occupied slots in order and fills the front of the grid. */
export function compactMultiRoomSlots(
  slots: readonly MultiRoomSlot[],
): MultiRoomSlot[] {
  const seen = new Set<string>();
  const occupied: MultiRoomEntry[] = [];
  for (const room of slots) {
    if (!room || seen.has(room.key)) continue;
    seen.add(room.key);
    occupied.push(room);
  }
  const next = emptyMultiRoomSlots();
  occupied.slice(0, MULTI_ROOM_MAX_SLOTS).forEach((room, index) => {
    next[index] = room;
  });
  return next;
}

export function normalizeMultiRoomSlots(raw: unknown): MultiRoomSlot[] {
  if (!Array.isArray(raw)) return emptyMultiRoomSlots();
  const rooms: MultiRoomEntry[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    if (!value || typeof value !== "object") continue;
    const record = value as Record<string, unknown>;
    const siteId = record.siteId ?? record.site_id;
    const roomId = record.roomId ?? record.room_id;
    if (!isSiteId(siteId) || typeof roomId !== "string" || !roomId.trim()) continue;
    const key = multiRoomKey(siteId, roomId.trim());
    if (seen.has(key)) continue;
    seen.add(key);
    const userName = text(record.userName ?? record.user_name) || "未知主播";
    rooms.push({
      key,
      siteId,
      roomId: roomId.trim(),
      title: text(record.title) || userName,
      userName,
      cover: text(record.cover),
      volume: normalizeMultiRoomVolume(record.volume),
      muted: record.muted === true,
    });
  }
  const next = emptyMultiRoomSlots();
  rooms.slice(0, MULTI_ROOM_MAX_SLOTS).forEach((room, index) => {
    next[index] = room;
  });
  return next;
}

export function parseMultiRoomPersistedState(
  raw: string | null,
): MultiRoomPersistedState | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    const slots = normalizeMultiRoomSlots(record.slots);
    const requestedLayout = normalizeMultiRoomLayout(record.layout);
    return {
      slots,
      layout:
        multiRoomRoomCount(slots) <= requestedLayout ? requestedLayout : 6,
      fourLayout: normalizeMultiRoomFourLayout(record.fourLayout),
      energySaving: record.energySaving === true,
    };
  } catch {
    return null;
  }
}

export function serializeMultiRoomState(state: MultiRoomPersistedState): string {
  return JSON.stringify(state);
}

export function findMultiRoomEmptySlot(
  slots: readonly MultiRoomSlot[],
  layout: MultiRoomLayout,
): number {
  return slots.slice(0, layout).findIndex((room) => room == null);
}

/** Moves to an empty slot, or swaps with an occupied one. */
export function swapMultiRoomSlots(
  slots: readonly MultiRoomSlot[],
  sourceIndex: number,
  targetIndex: number,
): MultiRoomSlot[] {
  const next = Array.from<MultiRoomSlot>({ length: MULTI_ROOM_MAX_SLOTS }).fill(null);
  for (let index = 0; index < MULTI_ROOM_MAX_SLOTS; index += 1) {
    next[index] = slots[index] ?? null;
  }
  if (
    !Number.isInteger(sourceIndex) ||
    !Number.isInteger(targetIndex) ||
    sourceIndex < 0 ||
    targetIndex < 0 ||
    sourceIndex >= MULTI_ROOM_MAX_SLOTS ||
    targetIndex >= MULTI_ROOM_MAX_SLOTS ||
    sourceIndex === targetIndex ||
    !next[sourceIndex]
  ) {
    return next;
  }

  if (next[targetIndex]) {
    [next[sourceIndex], next[targetIndex]] = [
      next[targetIndex],
      next[sourceIndex],
    ];
  } else if (sourceIndex === MULTI_ROOM_MAIN_SLOT) {
    const replacementIndex = next.findIndex(
      (room, index) =>
        index > MULTI_ROOM_MAIN_SLOT &&
        index !== targetIndex &&
        room != null,
    );
    if (replacementIndex < 0) return next;
    next[targetIndex] = next[sourceIndex];
    next[sourceIndex] = next[replacementIndex];
    next[replacementIndex] = null;
  } else {
    next[targetIndex] = next[sourceIndex];
    next[sourceIndex] = null;
  }
  return sourceIndex === MULTI_ROOM_MAIN_SLOT ||
    targetIndex === MULTI_ROOM_MAIN_SLOT
    ? normalizeMultiRoomAudioRoles(next)
    : next;
}

export function visibleMultiRoomSlots(
  slots: readonly MultiRoomSlot[],
  layout: MultiRoomLayout,
  filled: boolean,
): MultiRoomVisibleSlot[] {
  if (filled) {
    const room = slots[MULTI_ROOM_MAIN_SLOT];
    return room
      ? [{ kind: "room", slotIndex: MULTI_ROOM_MAIN_SLOT, room }]
      : [];
  }
  return Array.from({ length: layout }, (_, slotIndex) => {
    const room = slots[slotIndex];
    return room
      ? { kind: "room", slotIndex, room }
      : { kind: "empty", slotIndex };
  });
}

export function multiRoomSwapTargets(
  slots: readonly MultiRoomSlot[],
  layout: MultiRoomLayout,
  fourLayout: MultiRoomFourLayout,
  sourceIndex: number,
  filled: boolean,
): MultiRoomSwapTarget[] {
  if (filled) return [];
  const targets: MultiRoomSwapTarget[] = [];
  const occupiedCount = slots
    .slice(0, layout)
    .filter((room) => room != null).length;
  for (let slotIndex = 0; slotIndex < layout; slotIndex += 1) {
    if (slotIndex === sourceIndex) continue;
    const room = slots[slotIndex];
    if (
      room == null &&
      sourceIndex === MULTI_ROOM_MAIN_SLOT &&
      occupiedCount < 2
    ) {
      continue;
    }
    targets.push({
      slotIndex,
      label: room
        ? `${multiRoomSlotLabel(slotIndex, layout, fourLayout)}：${room.userName}`
        : `移到${multiRoomSlotLabel(slotIndex, layout, fourLayout)}`,
      main: slotIndex === MULTI_ROOM_MAIN_SLOT,
    });
  }
  return targets;
}

const MULTI_ROOM_SLOT_LABELS = [
  "主画面",
  "上方左侧",
  "上方中间",
  "上方右侧",
  "右侧中间",
  "右侧下方",
] as const;

const MULTI_ROOM_FOUR_SLOT_LABELS = [
  "主画面",
  "右侧上方",
  "右侧中间",
  "右侧下方",
] as const;

const MULTI_ROOM_FOUR_EQUAL_SLOT_LABELS = [
  "主画面",
  "右上画面",
  "左下画面",
  "右下画面",
] as const;

const MULTI_ROOM_TWO_SLOT_LABELS = ["主画面", "右侧画面"] as const;

function slotLabels(
  layout: MultiRoomLayout,
  fourLayout: MultiRoomFourLayout,
): readonly string[] {
  if (layout === 2) return MULTI_ROOM_TWO_SLOT_LABELS;
  if (layout === 4) {
    return fourLayout === "equal"
      ? MULTI_ROOM_FOUR_EQUAL_SLOT_LABELS
      : MULTI_ROOM_FOUR_SLOT_LABELS;
  }
  return MULTI_ROOM_SLOT_LABELS;
}

export function multiRoomSlotLabel(
  slotIndex: number,
  layout: MultiRoomLayout,
  fourLayout: MultiRoomFourLayout,
): string {
  return slotLabels(layout, fourLayout)[slotIndex] ?? `画面 ${slotIndex + 1}`;
}

export function multiRoomGridStyle(
  layout: MultiRoomLayout,
  fourLayout: MultiRoomFourLayout,
  filled: boolean,
): ViewStyle {
  if (filled) {
    return {
      display: "grid",
      flexBasis: 0,
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 0,
      minHeight: 0,
      gridTemplateColumns: "1fr",
      gridTemplateRows: "1fr",
    };
  }
  if (layout === 2) {
    return {
      display: "grid",
      flexBasis: 0,
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 0,
      minHeight: 0,
      gap: 1,
      gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
      gridTemplateRows: "minmax(0, 1fr)",
    };
  }
  if (layout === 4 && fourLayout === "equal") {
    return {
      display: "grid",
      flexBasis: 0,
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 0,
      minHeight: 0,
      gap: 1,
      gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
      gridTemplateRows: "repeat(2, minmax(0, 1fr))",
    };
  }
  return {
    display: "grid",
    flexBasis: 0,
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    minHeight: 0,
    gap: 1,
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gridTemplateRows: "repeat(3, minmax(0, 1fr))",
  };
}

export function multiRoomSlotStyle(
  slotIndex: number,
  layout: MultiRoomLayout,
  fourLayout: MultiRoomFourLayout,
  filled: boolean,
): ViewStyle {
  if (filled) {
    return { gridColumn: "1", gridRow: "1", minWidth: 0, minHeight: 0 };
  }
  if (layout === 2) {
    return {
      gridColumn: `${slotIndex + 1}`,
      gridRow: "1",
      minWidth: 0,
      minHeight: 0,
    };
  }
  if (layout === 4 && fourLayout === "equal") {
    return {
      gridColumn: `${(slotIndex % 2) + 1}`,
      gridRow: `${Math.floor(slotIndex / 2) + 1}`,
      minWidth: 0,
      minHeight: 0,
    };
  }
  if (layout === 4) {
    if (slotIndex === 0) {
      return {
        gridColumn: "1 / span 2",
        gridRow: "1 / span 3",
        minWidth: 0,
        minHeight: 0,
      };
    }
    return {
      gridColumn: "3",
      gridRow: `${slotIndex}`,
      minWidth: 0,
      minHeight: 0,
    };
  }
  const placements: ViewStyle[] = [
    {
      gridColumn: "1 / span 2",
      gridRow: "2 / span 2",
      minWidth: 0,
      minHeight: 0,
    },
    { gridColumn: "1", gridRow: "1", minWidth: 0, minHeight: 0 },
    { gridColumn: "2", gridRow: "1", minWidth: 0, minHeight: 0 },
    { gridColumn: "3", gridRow: "1", minWidth: 0, minHeight: 0 },
    { gridColumn: "3", gridRow: "2", minWidth: 0, minHeight: 0 },
    { gridColumn: "3", gridRow: "3", minWidth: 0, minHeight: 0 },
  ];
  return placements[slotIndex] ?? {};
}

export function liveRoomToCandidate(
  siteId: LiveSiteId,
  room: LiveRoomItem,
): MultiRoomCandidate {
  return {
    siteId,
    roomId: room.roomId,
    title: room.title,
    userName: room.userName,
    cover: room.cover,
  };
}

export function formatMediaClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00";
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = whole % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(rest)}`
    : `${pad(minutes)}:${pad(rest)}`;
}
