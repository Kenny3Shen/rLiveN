import { Storage } from "nsh";
import {
  findPlaybackLinePreference,
  playbackLinePreferenceRoomKey,
  PLAYBACK_LINE_STORAGE_KEY,
  serializePlaybackLinePreference,
} from "../shared/playbackLinePreference";
import type { LiveRoomSession, LiveRoomTarget, LiveSiteId } from "./types";

let pendingWrite = Promise.resolve();

export async function readLivePlaybackLine(target: LiveRoomTarget) {
  const roomKey = playbackLinePreferenceRoomKey(target.siteId, target.roomId);
  if (!roomKey) return null;
  await pendingWrite;
  try {
    const raw = await Storage.getItem(PLAYBACK_LINE_STORAGE_KEY);
    return findPlaybackLinePreference(raw, roomKey);
  } catch {
    return null;
  }
}

export function rememberLivePlaybackLine(siteId: LiveSiteId, session: LiveRoomSession) {
  const roomKey = playbackLinePreferenceRoomKey(siteId, session.room.roomId);
  const sourceId = session.selectedSourceId;
  if (!roomKey || !sourceId) return;
  const index = session.sources.findIndex((source) => source.id === sourceId);
  if (index < 0) return;
  const preference = { roomKey, sourceId, index, updatedAt: Date.now() };
  pendingWrite = pendingWrite.then(async () => {
    const raw = await Storage.getItem(PLAYBACK_LINE_STORAGE_KEY);
    await Storage.setItem(PLAYBACK_LINE_STORAGE_KEY, serializePlaybackLinePreference(raw, preference));
  }).catch(() => undefined);
}
