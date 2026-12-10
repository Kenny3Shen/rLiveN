import type {
  LiveCategory,
  LiveRoomItem,
  LiveRoomTarget,
  LiveSiteId,
  LiveSubCategory,
} from "./types";
import type { LiveSitePreferences } from "rlive-native";
import type { SearchScope } from "../shared/liveSearch";
import {
  DEFAULT_SITE_ID,
  enabledSiteIds,
  LIVE_SITE_IDS,
} from "../shared/siteId";

export type LiveSiteOption = { id: LiveSiteId; label: string };

export const LIVE_SITE_OPTIONS: ReadonlyArray<LiveSiteOption> = [
  { id: "twitch", label: "Twitch" },
  { id: "youtube", label: "YouTube" },
  { id: "douyu", label: "斗鱼" },
  { id: "huya", label: "虎牙" },
  { id: "douyin", label: "抖音" },
  { id: "acfun", label: "AcFun" },
  { id: "bilibili", label: "B站" },
];

export const LIVE_SITE_LABELS: Record<LiveSiteId, string> = {
  twitch: "Twitch",
  youtube: "YouTube",
  douyu: "斗鱼",
  huya: "虎牙",
  douyin: "抖音",
  acfun: "AcFun",
  bilibili: "B站",
};

export const DEFAULT_LIVE_SITE_PREFERENCES: LiveSitePreferences = {
  defaultSite: DEFAULT_SITE_ID,
  disabledSiteIds: [],
};

const DIRECT_ROOM_HINT: Record<LiveSiteId, string> = {
  twitch: "频道名或直播链接",
  youtube: "视频 ID、@频道或直播链接",
  douyu: "房间号或直播链接",
  huya: "房间号或直播链接",
  douyin: "数字房号或 live.douyin.com 直播间链接",
  acfun: "房间号或直播链接",
  bilibili: "房间号或 live.bilibili.com 链接",
};

export function searchInputPlaceholder(siteId: LiveSiteId): string {
  if (siteId === "douyin") {
    return "输入数字房号或 live.douyin.com 直播间链接";
  }
  return `搜索直播，或输入${DIRECT_ROOM_HINT[siteId]}`;
}

export type LiveSiteCapabilities = {
  keywordSearch: boolean;
  categories: boolean;
  pagination: boolean;
};

/** 抖音仅提供公开推荐首屏、精确房间查找与 HLS，不提供搜索、分类或翻页。 */
export function liveSiteCapabilities(siteId: LiveSiteId): LiveSiteCapabilities {
  if (siteId === "douyin") {
    return { keywordSearch: false, categories: false, pagination: false };
  }
  return { keywordSearch: true, categories: true, pagination: true };
}

const NATIVE_LIVE_SITE_IDS = new Set<string>(
  LIVE_SITE_OPTIONS.map((option) => option.id),
);

function isNativeLiveSiteId(siteId: unknown): siteId is LiveSiteId {
  return typeof siteId === "string" && NATIVE_LIVE_SITE_IDS.has(siteId);
}

/** 只保留原生支持的平台，并按大厅既有顺序返回启用项。 */
export function enabledLiveSiteOptions(
  disabledSiteIds: unknown,
): LiveSiteOption[] {
  const enabled = new Set<string>(enabledSiteIds(disabledSiteIds));
  return LIVE_SITE_OPTIONS.filter((option) => enabled.has(option.id));
}

/** 按共享平台顺序返回首个已启用的原生平台。 */
export function firstEnabledLiveSiteId(
  disabledSiteIds: unknown,
): LiveSiteId | null {
  const enabled = new Set<string>(enabledSiteIds(disabledSiteIds));
  for (const siteId of LIVE_SITE_IDS) {
    if (enabled.has(siteId) && isNativeLiveSiteId(siteId)) return siteId;
  }
  return null;
}

/** 优先使用已启用且原生支持的默认平台，否则按共享顺序兜底。 */
export function resolveInitialLiveSiteId(
  preferences: LiveSitePreferences,
): LiveSiteId | null {
  const enabled = new Set<string>(enabledSiteIds(preferences.disabledSiteIds));
  if (
    isNativeLiveSiteId(preferences.defaultSite) &&
    enabled.has(preferences.defaultSite)
  ) {
    return preferences.defaultSite;
  }
  return firstEnabledLiveSiteId(preferences.disabledSiteIds);
}

export function isLiveSiteEnabled(
  siteId: LiveSiteId,
  disabledSiteIds: unknown,
): boolean {
  return enabledLiveSiteOptions(disabledSiteIds).some(
    (option) => option.id === siteId,
  );
}

export type BrowseStatus = "idle" | "loading" | "ready" | "error";
export type LiveBrowseView = "browse" | "category";

export type BrowseSnapshot = {
  draft: string;
  draftScope: SearchScope;
  keyword: string | null;
  scope: SearchScope;
  page: number;
  rooms: LiveRoomItem[];
  hasMore: boolean;
  status: BrowseStatus;
  error: string | null;
  directError: string | null;
  loaded: boolean;
};

export type BrowseBySite = Record<LiveSiteId, BrowseSnapshot>;

export type CategorySnapshot = {
  categories: LiveCategory[];
  categoriesStatus: BrowseStatus;
  categoriesError: string | null;
  categoriesLoaded: boolean;
  parentId: string | null;
  childId: string | null;
  page: number;
  rooms: LiveRoomItem[];
  hasMore: boolean;
  status: BrowseStatus;
  error: string | null;
  loaded: boolean;
};

export type CategoryBySite = Record<LiveSiteId, CategorySnapshot>;

function emptyBrowse(): BrowseSnapshot {
  return {
    draft: "",
    draftScope: "all",
    keyword: null,
    scope: "all",
    page: 1,
    rooms: [],
    hasMore: false,
    status: "idle",
    error: null,
    directError: null,
    loaded: false,
  };
}

function emptyCategory(): CategorySnapshot {
  return {
    categories: [],
    categoriesStatus: "idle",
    categoriesError: null,
    categoriesLoaded: false,
    parentId: null,
    childId: null,
    page: 1,
    rooms: [],
    hasMore: false,
    status: "idle",
    error: null,
    loaded: false,
  };
}

export function initialBrowseBySite(): BrowseBySite {
  return {
    twitch: emptyBrowse(),
    youtube: emptyBrowse(),
    douyu: emptyBrowse(),
    huya: emptyBrowse(),
    douyin: emptyBrowse(),
    acfun: emptyBrowse(),
    bilibili: emptyBrowse(),
  };
}

export function initialCategoryBySite(): CategoryBySite {
  return {
    twitch: emptyCategory(),
    youtube: emptyCategory(),
    douyu: emptyCategory(),
    huya: emptyCategory(),
    douyin: emptyCategory(),
    acfun: emptyCategory(),
    bilibili: emptyCategory(),
  };
}

export function resolveCategorySelection(
  categories: LiveCategory[],
  parentId: string | null,
  childId: string | null,
): { parent: LiveCategory | null; child: LiveSubCategory | null } {
  const parent = categories.find((category) => category.id === parentId) ?? null;
  const child = parent?.children.find((item) => item.id === childId) ?? null;
  return { parent, child };
}

export function targetKey(target: LiveRoomTarget): string {
  return `${target.siteId}\u0000${target.roomId}`;
}

/** 只接受上游提供的 HTTP(S) 公开房间地址。 */
export function normalizePublicRoomUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? text : null;
  } catch {
    return null;
  }
}

export function roomKey(room: LiveRoomItem): string {
  return room.roomId;
}

export function coverKey(siteId: LiveSiteId, room: LiveRoomItem): string {
  return `${siteId}\u0000${room.roomId}`;
}

export function formatOnline(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count >= 10_000) {
    return `${(count / 10_000).toFixed(1).replace(/\.0$/, "")}万`;
  }
  if (count >= 1_000) {
    return `${(count / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  return String(Math.round(count));
}

export type LiveMediaPosition = number | null;

export function nextLiveMediaPosition(
  position: LiveMediaPosition,
  update: "reset" | { currentTime: number },
): LiveMediaPosition {
  if (update === "reset") return null;
  if (!Number.isFinite(update.currentTime) || update.currentTime < 0) {
    return position;
  }
  return Math.floor(update.currentTime);
}

export function livePlayerAccessibilityLabel(
  position: LiveMediaPosition,
): string {
  if (position === null) return "直播播放器，等待播放位置";
  return `直播播放器，播放位置 ${position} 秒`;
}

export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

const MISSING_HISTORY_DATABASE = "history_database_missing";

/** 首次使用尚无本机数据库时，平台设置沿用“全部启用”的默认值。 */
export function isHistoryDatabaseMissingError(error: unknown): boolean {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === MISSING_HISTORY_DATABASE
  ) {
    return true;
  }
  const message = errorMessage(error, "");
  return (
    message === MISSING_HISTORY_DATABASE ||
    message.startsWith(`${MISSING_HISTORY_DATABASE}:`)
  );
}

type DirectTargetResult = { target: LiveRoomTarget; error: null } | { target: null; error: string };

function directError(siteId: LiveSiteId, detail: string): DirectTargetResult {
  return {
    target: null,
    error: `${LIVE_SITE_LABELS[siteId]}：${detail}`,
  };
}

const BILIBILI_ROOM_HOST = "live.bilibili.com";
const BILIBILI_ROOM_PATH_PREFIXES = new Set(["h5", "blanc"]);
const DOUYIN_ROOM_HOST = "live.douyin.com";

/**
 * B站直查只接受数字房间号，或 live.bilibili.com 上的房间链接。
 *
 * 链接允许省略协议、使用 http/https 或协议相对写法，并忽略查询串和 fragment；
 * 但主机必须精确为 live.bilibili.com，路径必须落到一个纯数字房间号。这样既保留
 * 分享链接的常见形态，也不会把其他站点或任意文本当成 B站房间交给桥。
 */
function parseBilibiliRoomId(input: string): string | null {
  if (/^\d+$/.test(input)) return input;

  let candidate = input;
  if (input.startsWith("//")) candidate = `https:${input}`;
  else if (!/^[a-z][a-z\d+.-]*:/i.test(input)) candidate = `https://${input}`;

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.port) return null;
  if (url.hostname.toLowerCase() !== BILIBILI_ROOM_HOST) return null;

  const segments = url.pathname.split("/").filter(Boolean);
  let room: string | undefined;
  if (segments.length === 1) {
    room = segments[0];
  } else if (
    segments.length === 2 &&
    BILIBILI_ROOM_PATH_PREFIXES.has(segments[0].toLowerCase())
  ) {
    room = segments[1];
  }
  return room && /^\d+$/.test(room) ? room : null;
}

/**
 * 抖音直查只接受数字房号，或 live.douyin.com 上的公开房间链接。
 *
 * 协议、查询串和 fragment 按常见分享形态兼容；主机必须精确匹配，
 * 路径只能是一段数字房间号。
 */
function parseDouyinRoomId(input: string): string | null {
  if (/^\d+$/.test(input)) return input;

  let candidate = input;
  if (input.startsWith("//")) candidate = `https:${input}`;
  else if (!/^[a-z][a-z\d+.-]*:/i.test(input)) candidate = `https://${input}`;

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.port) return null;
  if (url.hostname.toLowerCase() !== DOUYIN_ROOM_HOST) return null;

  const segments = url.pathname.split("/").filter(Boolean);
  return segments.length === 1 && /^\d+$/.test(segments[0])
    ? segments[0]
    : null;
}

export function parseDirectTarget(siteId: LiveSiteId, input: string): DirectTargetResult {
  const value = input.trim();
  if (!value) {
    return directError(siteId, `请输入${DIRECT_ROOM_HINT[siteId]}。`);
  }
  if (siteId === "bilibili") {
    const roomId = parseBilibiliRoomId(value);
    return roomId
      ? { target: { siteId, roomId }, error: null }
      : directError(siteId, "只支持数字房间号或 live.bilibili.com 直播间链接。");
  }
  if (siteId === "douyin") {
    const roomId = parseDouyinRoomId(value);
    return roomId
      ? { target: { siteId, roomId }, error: null }
      : directError(siteId, "只支持数字房号或 live.douyin.com 直播间链接。");
  }
  return {
    target: { siteId, roomId: value },
    error: null,
  };
}
