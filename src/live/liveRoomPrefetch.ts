import { cleanup, effect } from "nsh";
import { targetKey } from "./liveModel";
import type { LiveApi, LivePreparedRoom, LiveRoomTarget } from "./types";

const PREFETCH_DELAY_MS = 150;
const PREFETCH_TTL_MS = 5_000;

type Candidate = {
  key: string;
  timer: ReturnType<typeof setTimeout>;
  promise?: Promise<LivePreparedRoom>;
  token?: string | null;
  retained: boolean;
  discarded: boolean;
};

export type LiveRoomPrefetch = {
  schedule: (target: LiveRoomTarget) => void;
  cancel: (target?: LiveRoomTarget) => void;
  retain: (target: LiveRoomTarget) => void;
  take: (target: LiveRoomTarget) => Promise<LivePreparedRoom> | undefined;
};

export function createLiveRoomPrefetch(
  preparation: LiveApi["roomPreparation"],
  enabled: () => boolean,
): LiveRoomPrefetch {
  let candidate: Candidate | undefined;

  function discardToken(token: string | null | undefined) {
    if (token == null) return;
    try {
      preparation?.discard(token);
    } catch {
      return;
    }
  }

  function discard() {
    const entry = candidate;
    if (!entry) return;
    candidate = undefined;
    clearTimeout(entry.timer);
    entry.discarded = true;
    discardToken(entry.token);
  }

  effect(() => {
    if (!enabled()) discard();
  });
  cleanup(discard);

  return {
    schedule(target) {
      if (!preparation || !enabled()) return;
      const key = targetKey(target);
      if (candidate?.key === key || candidate?.retained) return;
      discard();
      const entry: Candidate = {
        key,
        retained: false,
        discarded: false,
        timer: setTimeout(() => {
          if (candidate !== entry || !enabled()) return;
          entry.timer = setTimeout(discard, PREFETCH_TTL_MS);
          entry.promise = Promise.resolve().then(() => preparation.prepare(target, true));
          void entry.promise.then(
            (room) => {
              if (entry.discarded) discardToken(room.playbackToken);
              else entry.token = room.playbackToken;
            },
            () => { if (candidate === entry) discard(); },
          );
        }, PREFETCH_DELAY_MS),
      };
      candidate = entry;
    },
    cancel(target) {
      if (!candidate || candidate.retained) return;
      if (!target || candidate.key === targetKey(target)) discard();
    },
    retain(target) {
      if (!candidate) return;
      if (enabled() && candidate.key === targetKey(target) && candidate.promise) {
        candidate.retained = true;
      } else {
        discard();
      }
    },
    take(target) {
      const entry = candidate;
      if (!entry || entry.key !== targetKey(target)) return undefined;
      if (!enabled() || !entry.promise) {
        discard();
        return undefined;
      }
      candidate = undefined;
      clearTimeout(entry.timer);
      return entry.promise;
    },
  };
}
