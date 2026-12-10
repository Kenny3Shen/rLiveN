import { cleanup, computed, effect, Notifications, resource, signal } from "nsh";
import type { NotificationPermission } from "nsh";
import { currentWindow } from "nsh/desktop";
import { AnchorFollows, Settings, type AnchorFollowLiveStarted } from "rlive-native";
import type { LiveRoomTarget } from "../live/types";
import { isNativeAnchorSite } from "./anchorFollowModel";

type Permission = NotificationPermission | "loading" | "error";
type SettingState = "loading" | "ready" | "error";
type Failure = { kind: "permission" | "save"; message: string };

export type LiveStartNotice = {
  id: string;
  title: string;
  target: LiveRoomTarget;
};

const POLL_INTERVAL_MS = 60_000;
const PERMISSION_ERROR: Partial<Record<Permission, string>> = {
  denied: "请在 Windows 通知设置中允许 rLive 发送通知。",
  default: "尚未授予系统通知权限，请重试。",
  unavailable: "当前系统无法显示 rLive 通知。",
  error: "无法读取系统通知权限，请检查 Windows 通知设置后重试。",
};

export function createLiveStartNotifications(options: {
  show: (notice: LiveStartNotice) => void;
  dismissAll: () => void;
}) {
  const setting = resource(() => Settings.getLiveStartNotificationsEnabled());
  const permission = signal<Permission>("loading");
  const pending = signal(false);
  const failure = signal<Failure | null>(null);
  const followStatusRevision = signal(0);
  const enabled = computed(() => setting() === true);
  const state = computed<SettingState>(() => {
    if (setting.state() === "errored") return "error";
    return setting.loading() || setting() === undefined ? "loading" : "ready";
  });

  let disposed = false;
  let permissionRevision = 0;
  let permissionRequested = false;

  cleanup(() => {
    disposed = true;
  });

  function reload() {
    if (!pending() && !setting.loading()) setting.refetch();
  }

  async function checkPermission(request: boolean): Promise<Permission> {
    permissionRequested = true;
    const revision = ++permissionRevision;
    let result: Permission;
    try {
      result = await (request ? Notifications.requestPermission() : Notifications.permission());
    } catch {
      result = "error";
    }
    if (!disposed && revision === permissionRevision) {
      permission.set(result);
      if (result === "granted" && failure()?.kind === "permission") failure.set(null);
    }
    return result;
  }

  function refreshPermission() {
    if (!pending()) void checkPermission(false);
  }

  cleanup(
    currentWindow().on("focusChange", ({ focused }) => {
      if (focused && permissionRequested) refreshPermission();
    }),
  );

  async function saveOrAuthorize(next: boolean | null) {
    if (pending() || state() !== "ready" || next === enabled()) return;
    pending.set(true);
    failure.set(null);
    try {
      if (next !== false) {
        const result = await checkPermission(true);
        if (disposed) return;
        if (result !== "granted") {
          failure.set({
            kind: "permission",
            message: PERMISSION_ERROR[result] ?? "系统通知权限不可用。",
          });
          return;
        }
      }
      if (next !== null) {
        await Settings.setLiveStartNotificationsEnabled(next);
        if (!disposed) setting.mutate(next);
      }
    } catch {
      if (!disposed) failure.set({ kind: "save", message: "开播通知设置保存失败，请重试。" });
    } finally {
      if (!disposed) pending.set(false);
    }
  }

  function publish(started: readonly AnchorFollowLiveStarted[]) {
    if (disposed || !enabled()) return;
    for (const entry of started) {
      if (!isNativeAnchorSite(entry.siteId) || !entry.roomId) continue;
      const id = `live-start:${entry.siteId}:${entry.roomId}`;
      const title = `${entry.userName.trim() || `房间 ${entry.roomId}`} 开播了`;
      options.show({ id, title, target: { siteId: entry.siteId, roomId: entry.roomId } });
      void Notifications.show({
        id,
        title,
        body: "你关注的主播正在直播，返回 rLive 即可观看。",
      }).catch(() => {});
    }
  }

  effect(() => {
    if (!enabled()) {
      options.dismissAll();
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function poll() {
      const startedAt = Date.now();
      try {
        const result = await AnchorFollows.pollLiveStarts().catch(() => null);
        if (cancelled || !result) return;
        if (result.refreshed > 0) followStatusRevision.update((revision) => revision + 1);
        publish(result.started);
      } finally {
        if (!cancelled) {
          timer = setTimeout(poll, Math.max(0, POLL_INTERVAL_MS - (Date.now() - startedAt)));
        }
      }
    }

    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  });

  return {
    state,
    enabled,
    permission,
    pending,
    error: () => failure()?.message ?? null,
    reload,
    refreshPermission,
    publish,
    followStatusRevision,
    setEnabled: (next: boolean) => void saveOrAuthorize(next),
    requestPermission: () => void saveOrAuthorize(null),
  };
}
