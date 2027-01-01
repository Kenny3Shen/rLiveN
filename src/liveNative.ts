import {
  DanmakuFavorites,
  AppDiagnostics,
  History,
  Live,
  LiveCast,
  LiveChat,
  LiveDanmakuSend,
  Settings,
  type LivePreparedRoom as NativePreparedRoom,
  type LiveRoomItem as NativeRoomItem,
  type LiveRoomSession as NativeRoomSession,
} from "rlive-native";
import { diagnose } from "./diagnostics";
import type {
  LiveApi,
  LiveCategory,
  LiveChatState,
  LiveRoomItem,
  LiveRoomSession,
  LiveSiteId,
} from "./live/types";
import { normalizeLiveRoomError, normalizePublicRoomUrl } from "./live/liveModel";
import { readLivePlaybackLine, rememberLivePlaybackLine } from "./live/playbackLinePreference";

const CATEGORY_ALL_ID = "0";

/** 共享站点客户端支持用 id "0" + parentId 聚合父分区的平台。 */
const CATEGORY_ALL_SITES: ReadonlySet<LiveSiteId> = new Set([
  "twitch",
  "douyu",
  "huya",
  "bilibili",
]);

function toRoomItem(item: NativeRoomItem): LiveRoomItem {
  return {
    ...item,
    roomUrl: normalizePublicRoomUrl(item.roomUrl),
    liveStatus: item.liveStatus ?? null,
  };
}

function roomDetails(result: NativePreparedRoom | NativeRoomSession) {
  return {
    room: toRoomItem(result.room),
    roomUrl: normalizePublicRoomUrl(result.roomUrl),
    chatRoomId: result.chatRoomId?.trim() || null,
    liveStartedAt: result.liveStartedAt ?? null,
  };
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

function toRoomSession(result: NativeRoomSession): LiveRoomSession {
  return {
    ...result,
    ...roomDetails(result),
    selectedQuality: result.selectedQuality ?? null,
    selectedSourceId: result.selectedSourceId ?? null,
    playbackUrl: result.playbackUrl ?? null,
  };
}

function reportPlaybackReady(siteId: LiveSiteId, session: LiveRoomSession, startedAt: number) {
  if (!session.playbackUrl) return;
  let stage = "relay-ready";
  if (session.directProtocol === "hls") {
    stage = siteId !== "bilibili" ? "direct-hls-ready"
      : session.preferFmp4 ? "direct-hls-fmp4-ready" : "direct-hls-ts-ready";
  } else if (session.directProtocol === "flv") {
    stage = siteId === "bilibili" ? "direct-flv-ready" : "direct-live-flv-ready";
  }
  void AppDiagnostics.liveStage(stage, Date.now() - startedAt);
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
  async openRoom(target, quality, sourceId, preferFmp4, route, sourceMenu) {
    const startedAt = Date.now();
    void AppDiagnostics.liveStage("prepare-start", 0);
    let session: LiveRoomSession;
    try {
      session = toRoomSession(
        await diagnose("live-source", Live.openRoom(
          target.siteId, target.roomId, quality, sourceId ?? null, preferFmp4, route, sourceMenu,
        ).catch((error) => { throw normalizeLiveRoomError(error); })),
      );
    } catch (error) {
      void AppDiagnostics.liveStage("request-failed", Date.now() - startedAt);
      throw error;
    }
    reportPlaybackReady(target.siteId, session, startedAt);
    return session;
  },
  roomPreparation: {
    async prepare(target, speculative) {
      const startedAt = Date.now();
      if (!speculative) void AppDiagnostics.liveStage("prepare-start", 0);
      const operation = Live.prepareRoom(target.siteId, target.roomId);
      let result: NativePreparedRoom;
      try {
        result = await (speculative ? operation : diagnose("live-room", operation));
      } catch (error) {
        if (!speculative) void AppDiagnostics.liveStage("request-failed", Date.now() - startedAt);
        throw error;
      }
      if (!speculative) void AppDiagnostics.liveStage("room-ready", Date.now() - startedAt);
      return { ...roomDetails(result), playbackToken: result.playbackToken ?? null };
    },
    async play(playbackToken, target, requireRelay) {
      const startedAt = Date.now();
      const preference = await readLivePlaybackLine(target);
      let session: LiveRoomSession;
      try {
        session = toRoomSession(await diagnose("live-source", Live.playPreparedRoom(
          playbackToken,
          preference?.sourceId ?? null,
          preference ? Math.min(preference.index, 0xffff_ffff) : null,
          requireRelay,
        )));
      } catch (error) {
        void AppDiagnostics.liveStage("request-failed", Date.now() - startedAt);
        throw error;
      }
      reportPlaybackReady(target.siteId, session, startedAt);
      return session;
    },
    discard: Live.discardPreparedRoom,
  },
  closeRoom: Live.closeRoom,
  liveStage: (phase, elapsedMs, loadStartedAt) =>
    AppDiagnostics.liveStage(phase, Math.max(0, Math.round(elapsedMs)), loadStartedAt),
  playbackLink: Live.playbackLink,
  liveSegmentStartMs: Live.liveSegmentStartMs,
  liveRemuxTimeMs: Live.liveRemuxTimeMs,
  liveRemuxAheadMs: Live.liveRemuxAheadMs,
  closeRoomsForExit: Live.closeRoomsForExit,
  waitForRoomEnd: Live.waitForRoomEnd,
  roomPreview: {
    enabled: Settings.getRoomCardPreviewEnabled,
    open: (siteId, roomId) => diagnose("live-source", Live.openRoomPreview(siteId, roomId)),
    close: Live.closeRoom,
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
    searchDevices: LiveCast.searchDevices,
    cast: (location, target) =>
      LiveCast.cast(location, target.siteId, target.roomId, target.quality, target.sourceId),
    status: LiveCast.status,
    stop: LiveCast.stop,
  },
  danmakuFavorites: DanmakuFavorites,
  danmakuSendHistory: {
    list: History.danmakuSendHistoryList,
    clear: History.danmakuSendHistoryClear,
  },
  danmakuSend: LiveDanmakuSend,
  chat: {
    start: LiveChat.start,
    poll: (sessionId, after) => {
      const batch = LiveChat.poll(sessionId, after);
      return {
        state: normalizeLiveChatState(batch.state),
        error: batch.error ?? null,
        messages: batch.messages,
      };
    },
    stop: LiveChat.stop,
  },
};
