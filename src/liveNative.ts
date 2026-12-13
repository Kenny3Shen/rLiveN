import { cleanup, effect, signal } from "nsh";
import * as rliveNative from "rlive-native";
import type { AnchorFollowLiveStarted, LiveRoomItem as NativeRoomItem } from "rlive-native";
import { diagnose } from "./diagnostics";
import { isNativeAnchorSite } from "./follow/anchorFollowModel";
import type { AnchorFollowApi, AnchorFollowStatusRefresh } from "./follow/types";
import type {
  LiveApi,
  LiveCategory,
  LiveChatState,
  LiveRoomItem,
  LiveRoomSession,
  LiveSiteId,
} from "./live/types";
import { normalizePublicRoomUrl } from "./live/liveModel";
import { readLivePlaybackLine, rememberLivePlaybackLine } from "./live/playbackLinePreference";

const {
  AnchorFollows,
  DanmakuFavorites,
  History,
  Live,
  LiveCast,
  LiveChat,
  LiveDanmakuSend,
  Settings,
} = rliveNative;

const CATEGORY_ALL_ID = "0";
const FOLLOW_REFRESH_INTERVAL_MS = 120_000;

/** 共享站点客户端支持用 id "0" + parentId 聚合父分区的平台。 */
const CATEGORY_ALL_SITES: ReadonlySet<LiveSiteId> = new Set([
  "twitch",
  "douyu",
  "huya",
  "bilibili",
]);

export function isNativeLiveSite(siteId: string): siteId is LiveSiteId {
  return isNativeAnchorSite(siteId);
}

function toRoomItem(item: NativeRoomItem): LiveRoomItem {
  return {
    ...item,
    roomUrl: normalizePublicRoomUrl(item.roomUrl),
    liveStatus: item.liveStatus ?? null,
  };
}

function normalizeChatRoomId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

function normalizeLiveChatState(value: string): LiveChatState {
  switch (value) {
    case "connecting":
    case "connected":
    case "reconnecting":
    case "closed":
      return value;
    default:
      return "closed";
  }
}

function toRoomSession(result: Awaited<ReturnType<typeof Live.openRoom>>): LiveRoomSession {
  return {
    room: toRoomItem(result.room),
    roomUrl: "roomUrl" in result ? normalizePublicRoomUrl(result.roomUrl) : null,
    chatRoomId: normalizeChatRoomId((result as { chatRoomId?: unknown }).chatRoomId),
    liveStartedAt: result.liveStartedAt ?? null,
    qualities: result.qualities,
    selectedQuality: result.selectedQuality ?? null,
    sources: result.sources,
    selectedSourceId: result.selectedSourceId ?? null,
    playbackUrl: result.playbackUrl ?? null,
    canCopyPlaybackUrl: result.canCopyPlaybackUrl,
  };
}

function withCategoryAllEntries(siteId: LiveSiteId, categories: LiveCategory[]): LiveCategory[] {
  if (!CATEGORY_ALL_SITES.has(siteId) || categories.length <= 1) return categories;
  let entries: LiveCategory[] | null = null;
  for (let index = 0; index < categories.length; index += 1) {
    const parent = categories[index];
    if (parent.children.some((child) => child.id === CATEGORY_ALL_ID)) continue;
    entries ??= categories.slice();
    entries[index] = {
      ...parent,
      children: [
        { id: CATEGORY_ALL_ID, name: `全部${parent.name}`, parentId: parent.id },
        ...parent.children,
      ],
    };
  }
  return entries ?? categories;
}

export const liveApi: LiveApi = {
  async browse(siteId, keyword, page) {
    const result = await diagnose("live-browse", Live.browse(siteId, page, keyword));
    return { items: result.items.map(toRoomItem), hasMore: result.hasMore };
  },
  async lookupRoom({ siteId, roomId }) {
    return toRoomItem(await Live.lookupRoom(siteId, roomId));
  },
  async categories(siteId) {
    const result = await diagnose("live-browse", Live.categories(siteId));
    return withCategoryAllEntries(siteId, result);
  },
  async categoryRooms(siteId, category, page) {
    const result = await diagnose("live-browse", Live.categoryRooms(siteId, category, page));
    return { items: result.items.map(toRoomItem), hasMore: result.hasMore };
  },
  async openRoom(target, quality, sourceId) {
    return toRoomSession(
      await diagnose("live-source", Live.openRoom(target.siteId, target.roomId, quality, sourceId ?? null)),
    );
  },
  roomPreparation: {
    async prepare(target, speculative) {
      const operation = Live.prepareRoom(target.siteId, target.roomId);
      const result = await (speculative ? operation : diagnose("live-room", operation));
      return {
        room: toRoomItem(result.room),
        roomUrl: normalizePublicRoomUrl(result.roomUrl),
        chatRoomId: normalizeChatRoomId(result.chatRoomId),
        liveStartedAt: result.liveStartedAt ?? null,
        playbackToken: result.playbackToken ?? null,
      };
    },
    async play(playbackToken, target) {
      const preference = await readLivePlaybackLine(target);
      return toRoomSession(await diagnose("live-source", Live.playPreparedRoom(
        playbackToken,
        preference?.sourceId ?? null,
        preference ? Math.min(preference.index, 0xffff_ffff) : null,
      )));
    },
    discard: (playbackToken) => Live.discardPreparedRoom(playbackToken),
  },
  closeRoom: (playbackUrl) => Live.closeRoom(playbackUrl),
  playbackLink: (playbackUrl) => Live.playbackLink(playbackUrl),
  closeRoomsForExit: () => Live.closeRoomsForExit(),
  waitForRoomEnd: (playbackUrl) => Live.waitForRoomEnd(playbackUrl),
  roomPreview: {
    enabled: () => Settings.getRoomCardPreviewEnabled(),
    open: (siteId, roomId) => diagnose("live-source", Live.openRoomPreview(siteId, roomId)),
    close: (url) => Live.closeRoom(url),
  },
  recordWatch: (siteId, room) =>
    History.historyAdd({
      siteId,
      roomId: room.roomId,
      title: room.title,
      userName: room.userName,
      cover: room.cover,
      watchedAt: Date.now(),
    }),
  rememberSource: rememberLivePlaybackLine,
  cast: {
    searchDevices: () => LiveCast.searchDevices(),
    cast: (location, target) =>
      LiveCast.cast(location, target.siteId, target.roomId, target.quality, target.sourceId),
    status: () => LiveCast.status(),
    stop: () => LiveCast.stop(),
  },
  danmakuFavorites: DanmakuFavorites,
  danmakuSendHistory: {
    list: (siteId) => History.danmakuSendHistoryList(siteId),
    clear: (siteId) => History.danmakuSendHistoryClear(siteId),
  },
  danmakuSend: {
    status: (siteId) => LiveDanmakuSend.status(siteId),
    send: (siteId, roomId, message, roomTitle, roomUserName) =>
      LiveDanmakuSend.send(siteId, roomId, message, roomTitle, roomUserName),
  },
  chat: {
    start: (siteId, roomId, publicRoomId) => LiveChat.start(siteId, roomId, publicRoomId),
    poll: (sessionId, after) => {
      const batch = LiveChat.poll(sessionId, after);
      return {
        state: normalizeLiveChatState(batch.state),
        error: batch.error ?? null,
        messages: batch.messages,
      };
    },
    stop: (sessionId) => LiveChat.stop(sessionId),
  },
};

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
      (await AnchorFollows.list()).map((item) => ({
        ...item,
        liveStatus: item.liveStatus ?? null,
      })),
    add: (siteId, roomId, userName, face, groupId) =>
      AnchorFollows.add(siteId, roomId, userName, face, groupId),
    remove: (siteId, roomId) => AnchorFollows.remove(siteId, roomId),
    listTags: () => AnchorFollows.listTags(),
    saveTag: (name, id) => AnchorFollows.saveTag(name, id),
    removeTag: (id) => AnchorFollows.removeTag(id),
    setTags: (siteId, roomId, tagIds) => AnchorFollows.setTags(siteId, roomId, tagIds),
    refreshStatuses,
    statusRevision,
  };
}
