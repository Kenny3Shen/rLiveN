import type { SiteId } from "./types/live";

export const SEARCH_SCOPES = [
  { value: "all", label: "全部" },
  { value: "user", label: "主播" },
  { value: "room", label: "房间号" },
  { value: "title", label: "标题" },
] as const;

export type SearchScope = (typeof SEARCH_SCOPES)[number]["value"];
export type SearchMatch = Exclude<SearchScope, "all"> | "related";

export const SEARCH_STATUS_FILTERS = [
  { value: "all", label: "全部" },
  { value: "live", label: "开播" },
  { value: "offline", label: "未开播" },
] as const;

export type SearchStatusFilter = (typeof SEARCH_STATUS_FILTERS)[number]["value"];

type LiveSearchFields = {
  siteId: SiteId;
  roomId: string;
  userName: string;
  title: string;
  liveStatus?: boolean | null;
};

const FIELD_ORDER = ["room", "user", "title"] as const;
const FIELD_KEYS = { room: "roomId", user: "userName", title: "title" } as const;

export function searchScopeLabel(scope: SearchScope): string {
  return SEARCH_SCOPES.find((item) => item.value === scope)?.label ?? "全部";
}

export function searchStatusFilterLabel(filter: SearchStatusFilter): string {
  return SEARCH_STATUS_FILTERS.find((item) => item.value === filter)?.label ?? "全部";
}

/**
 * 房间号直查的入口判定。除 YouTube 外沿用各平台现有的原样直查行为；
 * YouTube 只拦明显不是视频、频道或直播链接的普通搜索词，具体规范化与存在性
 * 校验仍由 Rust 站点适配器负责。
 */
export function isDirectRoomInput(siteId: SiteId, value: string): boolean {
  const input = value.trim();
  if (!input) return false;
  if (siteId !== "youtube") return true;

  return /^(?:[A-Za-z0-9_-]{11}|@[^\s/?#]{1,100}(?:\/live)?|\/?channel\/[A-Za-z0-9_-]{1,100}\/live|(?:https?:\/\/)?(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\/[^\s]+)$/i.test(
    input,
  );
}

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase();
}

export function searchMatch(room: LiveSearchFields, keyword: string): SearchMatch {
  const normalizedKeyword = normalize(keyword);
  if (!normalizedKeyword) return "related";

  return FIELD_ORDER.find((field) =>
    normalize(room[FIELD_KEYS[field]]).includes(normalizedKeyword),
  ) ?? "related";
}

function rank(room: LiveSearchFields, keyword: string, scope: SearchScope): number {
  const selected = scope === "all" ? FIELD_ORDER : [scope];
  for (let index = 0; index < selected.length; index += 1) {
    const normalizedValue = normalize(room[FIELD_KEYS[selected[index]]]);
    if (normalizedValue === keyword) return index * 2;
    if (normalizedValue.startsWith(keyword)) return index * 2 + 1;
  }

  return selected.length * 2;
}

/**
 * 让选择的字段显式生效、去除重复房间，并先按开播状态，再按匹配度排序。
 * 只有平台明确告知未开播时才降权。
 */
export function prepareSearchResults<Room>(
  rooms: readonly Room[],
  keyword: string,
  scope: SearchScope,
  fieldsFor: (room: Room) => LiveSearchFields,
  statusFilter: SearchStatusFilter = "all",
): Room[] {
  const normalizedKeyword = normalize(keyword);
  const seen = new Set<string>();
  const matches: { room: Room; statusRank: number; rank: number }[] = [];
  for (const room of rooms) {
    const fields = fieldsFor(room);
    const key = `${fields.siteId}:${fields.roomId}`;
    if (seen.has(key)) continue;
    if (statusFilter === "live" && fields.liveStatus !== true) continue;
    if (statusFilter === "offline" && fields.liveStatus !== false) continue;
    if (scope !== "all" && !normalize(fields[FIELD_KEYS[scope]]).includes(normalizedKeyword)) {
      continue;
    }
    seen.add(key);
    matches.push({
      room,
      statusRank: fields.liveStatus === true ? 0 : fields.liveStatus === null || fields.liveStatus === undefined ? 1 : 2,
      rank: rank(fields, normalizedKeyword, scope),
    });
  }

  return matches
    .sort((left, right) => left.statusRank - right.statusRank || left.rank - right.rank)
    .map(({ room }) => room);
}
