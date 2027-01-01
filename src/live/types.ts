import type * as Native from "rlive-native";
import type { SiteId } from "../shared/siteId";

export type {
  LiveCastDevice,
  LiveCastStatus,
  LiveCategory,
  LiveChatMessage,
  LiveDanmakuSendStatus,
  LiveRoomSource,
  LiveSubCategory,
} from "rlive-native";

export type LiveSiteId = SiteId;

export type LiveRoomTarget = {
  siteId: LiveSiteId;
  roomId: string;
  summary?: Pick<LiveRoomItem, "userName" | "userAvatar"> &
    Partial<Pick<LiveRoomItem, "title" | "online" | "liveStatus">>;
};

export type LiveCastTarget = LiveRoomTarget & {
  quality: string;
  sourceId: string;
};

export type LiveCastApi = Pick<Native.LiveCastModule, "searchDevices" | "status" | "stop"> & {
  cast: (location: string, target: LiveCastTarget) => Promise<Native.LiveCastStatus>;
};

export type LiveRoomItem = Native.LiveRoomItem & { liveStatus: boolean | null };

export type LiveRoomPage = Omit<Native.LiveRoomPage, "items"> & {
  items: LiveRoomItem[];
};

export type LiveChatState = "connecting" | "connected" | "reconnecting" | "closed";

export type LiveChatSnapshot = Native.LiveChatBatch & { state: LiveChatState };

export type LiveChatApi = Pick<Native.LiveChatModule, "start" | "stop"> & {
  poll: (sessionId: string, after: number) => LiveChatSnapshot;
};

export type DanmakuFavoritesApi = {
  list: (siteId: LiveSiteId) => Promise<{ content: string; addedAt: number }[]>;
  add: (siteId: LiveSiteId, content: string) => Promise<void>;
  remove: (siteId: LiveSiteId, content: string) => Promise<void>;
};

export type LiveDanmakuSendApi = {
  status: (siteId: LiveSiteId) => Promise<Native.LiveDanmakuSendStatus>;
  send: (
    siteId: LiveSiteId,
    roomId: string,
    message: string,
    roomTitle?: string | null,
    roomUserName?: string | null,
  ) => Promise<void>;
};

export type LiveDanmakuSendHistoryApi = {
  list: (siteId: LiveSiteId) => Promise<Native.DanmakuSendHistoryItem[]>;
  clear: (siteId: LiveSiteId) => Promise<void>;
};

export type LiveRoomSession = Omit<Native.LiveRoomSession, "canCopyPlaybackUrl"> & {
  room: LiveRoomItem;
  selectedQuality: string | null;
  selectedSourceId: string | null;
  playbackUrl: string | null;
  canCopyPlaybackUrl?: boolean;
};

export type LivePreparedRoom = Native.LivePreparedRoom & {
  room: LiveRoomItem;
  playbackToken: string | null;
};

export type LiveRoomPreviewApi = {
  enabled: () => Promise<boolean>;
  open: (siteId: LiveSiteId, roomId: string) => Promise<string | null>;
  close: (url: string) => void;
};

export type LiveApi = {
  liveStage?: (phase: string, elapsedMs: number, loadStartedAt: number) => void;
  browse: (siteId: LiveSiteId, keyword: string | null, page: number) => Promise<LiveRoomPage>;
  lookupRoom?: (target: LiveRoomTarget) => Promise<LiveRoomItem>;
  categories: (siteId: LiveSiteId) => Promise<Native.LiveCategory[]>;
  categoryRooms: (
    siteId: LiveSiteId,
    category: Native.LiveSubCategory,
    page: number,
  ) => Promise<LiveRoomPage>;
  openRoom: (
    target: LiveRoomTarget,
    quality: string | null,
    sourceId?: string | null,
    preferFmp4?: boolean,
    route?: Native.LivePlaybackRoute,
    sourceMenu?: Native.LiveRoomSource[],
  ) => Promise<LiveRoomSession>;
  closeRoom: (playbackUrl: string) => void;
  playbackLink?: (playbackUrl: string) => string | null;
  liveSegmentStartMs?: Native.LiveModule["liveSegmentStartMs"];
  liveRemuxTimeMs?: Native.LiveModule["liveRemuxTimeMs"];
  liveRemuxAheadMs?: Native.LiveModule["liveRemuxAheadMs"];
  closeRoomsForExit?: () => Promise<boolean>;
  /** 等待已登记的本机直播中继结束；未知或已移除的地址返回 false。 */
  waitForRoomEnd?: (playbackUrl: string) => Promise<boolean>;
  /** 直播浏览卡片的匿名单路预览；宿主不提供桥时保持未定义。 */
  roomPreview?: LiveRoomPreviewApi;
  cast?: LiveCastApi;
  recordWatch?: (siteId: LiveSiteId, room: LiveRoomItem) => Promise<void>;
  rememberSource?: (siteId: LiveSiteId, session: LiveRoomSession) => void;
  chat?: LiveChatApi;
  danmakuFavorites?: DanmakuFavoritesApi;
  danmakuSend?: LiveDanmakuSendApi;
  danmakuSendHistory?: LiveDanmakuSendHistoryApi;
  roomPreparation?: {
    prepare: (target: LiveRoomTarget, speculative?: boolean) => Promise<LivePreparedRoom>;
    play: (token: string, target: LiveRoomTarget, requireRelay?: boolean) => Promise<LiveRoomSession>;
    discard: (token: string) => void;
  };
};
