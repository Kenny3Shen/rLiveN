export const PLAYBACK_LINE_STORAGE_KEY = "rlive-playback-line-preferences";
const MAX_PLAYBACK_LINE_PREFERENCES = 100;

export type PlaybackLinePreference = {
  roomKey: string;
  sourceId: string | null;
  index: number;
  updatedAt: number;
};

function isPreference(entry: unknown): entry is PlaybackLinePreference {
  if (!entry || typeof entry !== "object") return false;
  const record = entry as PlaybackLinePreference;
  return (
    typeof record.roomKey === "string" &&
    (record.sourceId === null || typeof record.sourceId === "string") &&
    Number.isInteger(record.index) &&
    record.index >= 0 &&
    Number.isFinite(record.updatedAt)
  );
}

function parsePreferences(raw: string | null): PlaybackLinePreference[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter(isPreference).slice(0, MAX_PLAYBACK_LINE_PREFERENCES)
      : [];
  } catch {
    return [];
  }
}

export function playbackLinePreferenceRoomKey(
  siteId: string | undefined,
  roomId: string | undefined,
): string | null {
  const normalizedRoomId = roomId?.trim();
  return siteId && normalizedRoomId ? JSON.stringify([siteId, normalizedRoomId]) : null;
}

export function findPlaybackLinePreference(
  raw: string | null,
  roomKey: string,
): PlaybackLinePreference | null {
  return parsePreferences(raw).find((entry) => entry.roomKey === roomKey) ?? null;
}

export function serializePlaybackLinePreference(
  raw: string | null,
  preference: PlaybackLinePreference,
): string {
  const previous = parsePreferences(raw).filter((entry) => entry.roomKey !== preference.roomKey);
  return JSON.stringify([preference, ...previous].slice(0, MAX_PLAYBACK_LINE_PREFERENCES));
}
