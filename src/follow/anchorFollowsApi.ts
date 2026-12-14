import { cleanup, effect, signal } from "nsh";
import { AnchorFollows, type AnchorFollowLiveStarted } from "rlive-native";
import type { AnchorFollowApi, AnchorFollowStatusRefresh } from "./types";

const FOLLOW_REFRESH_INTERVAL_MS = 120_000;

export function createAnchorFollowsApi(notifications: {
  publish: (started: readonly AnchorFollowLiveStarted[]) => void;
}): AnchorFollowApi {
  const statusRevision = signal(0);
  let pending: Promise<AnchorFollowStatusRefresh> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  function poll() {
    void refreshStatuses().catch(() => {});
  }

  function refreshStatuses() {
    if (pending) return pending;
    clearTimeout(timer);
    pending = AnchorFollows.refreshStatuses().then((result) => {
      if (!disposed) {
        if (result.refreshed > 0) statusRevision.update((revision) => revision + 1);
        notifications.publish(result.started);
      }
      return result;
    }).finally(() => {
      pending = null;
      if (!disposed) timer = setTimeout(poll, FOLLOW_REFRESH_INTERVAL_MS);
    });
    return pending;
  }

  effect(poll);
  cleanup(() => {
    disposed = true;
    clearTimeout(timer);
  });

  return {
    list: async () =>
      (await AnchorFollows.list()).map((item) => ({ ...item, liveStatus: item.liveStatus ?? null })),
    add: AnchorFollows.add,
    remove: AnchorFollows.remove,
    listTags: AnchorFollows.listTags,
    saveTag: AnchorFollows.saveTag,
    removeTag: AnchorFollows.removeTag,
    setTags: AnchorFollows.setTags,
    refreshStatuses,
    statusRevision: () => statusRevision(),
  };
}
