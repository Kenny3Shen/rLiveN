import { batch, cleanup, computed, linkedSignal, resource, signal } from "nsh";
import type { AnchorFollowApi } from "../follow/types";
import { errorMessage } from "./liveModel";
import type { LiveRoomItem, LiveRoomTarget, LiveSiteId } from "./types";

export function createLiveRoomFollowSession(options: {
  api?: AnchorFollowApi;
  siteId: () => LiveSiteId;
  room: () => LiveRoomItem | null;
  beforeDialog: () => void;
}) {
  const { api } = options;
  const target = computed<LiveRoomTarget | null>((previous) => {
    const room = options.room();
    if (!api || !room) return null;
    const siteId = options.siteId();
    if (previous?.siteId === siteId && previous.roomId === room.roomId) return previous;
    return { siteId, roomId: room.roomId };
  });
  const status = resource(target, async (room) => {
    const items = await api!.list();
    const followed = items.some((item) => item.siteId === room.siteId && item.roomId === room.roomId);
    return { room, followed };
  });
  const checking = () => target() !== null && status.loading();
  const followed = () => {
    const value = status();
    return value && value.room === target() && status.state() === "ready" ? value.followed : null;
  };
  const dialog = linkedSignal<"add" | "remove" | null>(() => { target(); return null; });
  const pending = linkedSignal(() => { target(); return false; });
  const saveError = linkedSignal<string | null>(() => { target(); return null; });
  const revision = signal(0);
  let disposed = false;
  cleanup(() => { disposed = true; });

  function error() {
    if (target() && status.state() === "errored") {
      return `关注状态读取失败：${errorMessage(status.error(), "请稍后重试。")}`;
    }
    return saveError();
  }

  function refresh() {
    if (disposed || !target() || pending()) return;
    saveError.set(null);
    status.refetch();
  }

  function press() {
    if (disposed || !target() || pending() || checking()) return;
    const current = followed();
    if (current === null) return refresh();
    options.beforeDialog();
    saveError.set(null);
    dialog.set(current ? "remove" : "add");
  }

  function cancel() {
    if (disposed || pending()) return;
    saveError.set(null);
    dialog.set(null);
  }

  async function confirm(groupId: string | null) {
    const room = target();
    const detail = options.room();
    const action = dialog();
    if (disposed || !api || !room || !detail || !action || pending()) return;
    pending.set(true);
    saveError.set(null);
    try {
      if (action === "remove") {
        await api.remove(room.siteId, room.roomId);
      } else {
        await api.add(room.siteId, room.roomId, detail.userName, detail.userAvatar, groupId);
      }
      if (disposed) return;
      batch(() => {
        revision.update((value) => value + 1);
        const current = target();
        if (current === room) {
          status.mutate({ room, followed: action === "add" });
          dialog.set(null);
          pending.set(false);
        } else if (current?.siteId === room.siteId && current.roomId === room.roomId) {
          refresh();
        }
      });
    } catch (cause) {
      if (disposed || target() !== room) return;
      batch(() => {
        saveError.set(`关注状态保存失败：${errorMessage(cause, "请稍后重试。")}`);
        pending.set(false);
      });
    }
  }

  return {
    followed,
    checking,
    error,
    dialog: () => dialog(),
    pending: () => pending(),
    revision: () => revision(),
    refresh,
    press,
    cancel,
    confirm,
  };
}
