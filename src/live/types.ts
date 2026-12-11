export type LiveSiteId = "twitch" | "youtube" | "douyu" | "huya" | "acfun" | "bilibili" | "douyin";

export type LiveRoomTarget = {
  siteId: LiveSiteId;
  roomId: string;
};

export type LiveCastTarget = LiveRoomTarget & {
  quality: string;
  sourceId: string;
};

export type LiveCastDevice = {
  usn: string;
  name: string;
  location: string;
};

export type LiveCastStatus = {
  deviceName: string;
  title: string;
};

export type LiveCastApi = {
  searchDevices: () => Promise<LiveCastDevice[]>;
  cast: (location: string, target: LiveCastTarget) => Promise<LiveCastStatus>;
  status: () => Promise<LiveCastStatus | null>;
  stop: () => Promise<void>;
};

export type LiveRoomItem = {
  roomId: string;
  roomUrl?: string | null;
  title: string;
  userName: string;
  userAvatar?: string | null;
  cover: string;
  online: number;
  liveStatus: boolean | null;
};

export type LiveRoomPage = {
  items: LiveRoomItem[];
  hasMore: boolean;
};

/**
 * 平台二级分类。
 *
 * 与旧版一致，`liveNative` 适配层会为共享客户端支持聚合的多父分区平台补上
 * 「全部X」条目：`id` 固定为 "0"，`parentId` 指向父分区。UI 只消费返回的
 * `children`，不重复合成。
 */
export type LiveSubCategory = {
  id: string;
  name: string;
  parentId: string;
  pic?: string | null;
};

export type LiveCategory = {
  id: string;
  name: string;
  children: LiveSubCategory[];
};

export type LiveRoomSource = {
  id: string;
  label: string;
};

export type LiveChatState = "connecting" | "connected" | "reconnecting" | "closed";

export type LiveChatMessage = import("rlive-native").LiveChatMessage;

export type LiveChatSnapshot = {
  state: LiveChatState;
  error?: string | null;
  messages: LiveChatMessage[];
};

export type LiveChatApi = {
  start: (siteId: string, roomId: string, publicRoomId?: string) => Promise<string>;
  poll: (sessionId: string, after: number) => LiveChatSnapshot;
  stop: (sessionId: string) => void;
};

export type DanmakuFavoritesApi = {
  list: (siteId: LiveSiteId) => Promise<{ content: string; addedAt: number }[]>;
  add: (siteId: LiveSiteId, content: string) => Promise<void>;
  remove: (siteId: LiveSiteId, content: string) => Promise<void>;
};

export type LiveDanmakuSendStatus = {
  available: boolean;
  message: string;
};

export type LiveDanmakuSendApi = {
  status: (siteId: LiveSiteId) => Promise<LiveDanmakuSendStatus>;
  send: (
    siteId: LiveSiteId,
    roomId: string,
    message: string,
    roomTitle?: string | null,
    roomUserName?: string | null,
  ) => Promise<void>;
};

export type LiveDanmakuSendHistoryApi = {
  list: (
    siteId: LiveSiteId,
  ) => Promise<import("rlive-native").DanmakuSendHistoryItem[]>;
  clear: (siteId: LiveSiteId) => Promise<void>;
};

export type LiveRoomSession = {
  room: LiveRoomItem;
  roomUrl?: string | null;
  /** 平台专用弹幕房间号；Twitch 为 login，YouTube 为当前直播视频 ID。 */
  chatRoomId?: string | null;
  /** 当前直播场次开始的 Unix 毫秒时间戳；未开播或平台未提供时为 null。 */
  liveStartedAt?: number | null;
  qualities: string[];
  selectedQuality: string | null;
  sources: LiveRoomSource[];
  selectedSourceId: string | null;
  playbackUrl: string | null;
  canCopyPlaybackUrl?: boolean;
};

export type LivePreparedRoom = {
  room: LiveRoomItem;
  roomUrl?: string | null;
  chatRoomId?: string | null;
  /** 当前直播场次开始的 Unix 毫秒时间戳；未开播或平台未提供时为 null。 */
  liveStartedAt?: number | null;
  playbackToken: string | null;
};

export type LiveRoomPreviewApi = {
  enabled: () => Promise<boolean>;
  open: (siteId: LiveSiteId, roomId: string) => Promise<string | null>;
  close: (url: string) => void;
};

export type LiveApi = {
  browse: (siteId: LiveSiteId, keyword: string | null, page: number) => Promise<LiveRoomPage>;
  lookupRoom?: (target: LiveRoomTarget) => Promise<LiveRoomItem>;
  categories: (siteId: LiveSiteId) => Promise<LiveCategory[]>;
  categoryRooms: (
    siteId: LiveSiteId,
    category: LiveSubCategory,
    page: number,
  ) => Promise<LiveRoomPage>;
  openRoom: (
    target: LiveRoomTarget,
    quality: string | null,
    sourceId?: string | null,
  ) => Promise<LiveRoomSession>;
  closeRoom: (playbackUrl: string) => void;
  playbackLink?: (playbackUrl: string) => string | null;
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
    play: (token: string, target: LiveRoomTarget) => Promise<LiveRoomSession>;
    discard: (token: string) => void;
  };
};
