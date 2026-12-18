import type { DanmakuSendHistoryItem, HistoryItem, VideoHistoryItem } from "rlive-native";
import type { ResourceState } from "nsh";
import { isSiteId, LIVE_SITE_IDS, siteLabel } from "../shared/siteId";

export type { DanmakuSendHistoryItem, HistoryItem, VideoHistoryItem } from "rlive-native";
export {
  enabledSiteIds,
  LIVE_SITE_IDS,
  normalizeDisabledSiteIds,
  siteLabel,
} from "../shared/siteId";

export type HistoryView = "watch" | "video" | "danmaku";

export type HistoryPlatformFilter = "all" | string;

export type HistoryDatePreset = "all" | "today" | "yesterday" | "7d" | "30d";

export type HistoryDayRange = { from: string; to: string };
export type HistoryDateFilter = HistoryDatePreset | HistoryDayRange;

export type HistoryPageState = {
  view: HistoryView;
  keyword: string;
  dateFilter: HistoryDateFilter;
  platform: HistoryPlatformFilter;
  watchScroll?: HistoryWatchScroll | null;
  videoScroll?: HistoryWatchScroll | null;
};

export type HistoryWatchScroll = {
  key: string;
  index: number;
  offset: number;
};

export type VideoHistoryKind = VideoHistoryItem["kind"];

export type HistoryDateGroup<T> = {
  key: string;
  label: string;
  items: T[];
};

export type TimelineRow<T> =
  | { kind: "heading"; key: string; label: string }
  | { kind: "item"; key: string; item: T };

export function historyWatchScroll(
  rows: readonly { key: string }[],
  position: { index: number; offset: number } | null | undefined,
): HistoryWatchScroll | null {
  if (!position || !Number.isFinite(position.index) || !Number.isFinite(position.offset)) {
    return null;
  }
  const index = Math.max(0, Math.trunc(position.index));
  const row = rows[index];
  return row ? { key: row.key, index, offset: position.offset } : null;
}

export function resolveHistoryWatchScroll(
  rows: readonly { key: string }[],
  scroll: HistoryWatchScroll | null | undefined,
): { index: number; offset: number } | null {
  if (!scroll || !Number.isFinite(scroll.offset) || rows.length === 0) return null;
  const keyedIndex = rows.findIndex((row) => row.key === scroll.key);
  if (keyedIndex >= 0) return { index: keyedIndex, offset: scroll.offset };
  if (!Number.isFinite(scroll.index)) return null;
  const fallbackIndex = Math.trunc(scroll.index);
  return fallbackIndex >= 0 && fallbackIndex < rows.length
    ? { index: fallbackIndex, offset: scroll.offset }
    : null;
}

export type SiteOption = {
  value: string;
  title: string;
};

export const VIEW_LABELS: Record<HistoryView, string> = {
  watch: "观看历史",
  video: "视频历史",
  danmaku: "弹幕历史",
};

export const DATE_OPTIONS: { value: HistoryDatePreset; title: string }[] = [
  { value: "all", title: "全部时间" },
  { value: "today", title: "今天" },
  { value: "yesterday", title: "昨天" },
  { value: "7d", title: "近 7 天" },
  { value: "30d", title: "近 30 天" },
];

const DAY_MS = 86_400_000;

export const DANMAKU_CARD_ESTIMATE = 170;

export function platformOptionsForSites(siteIds: readonly string[]): SiteOption[] {
  return [
    { value: "all", title: "全部平台" },
    ...siteIds.map((siteId) => ({ value: siteId, title: siteLabel(siteId) })),
  ];
}

export function historyViewLoading(
  preferencesLoading: boolean,
  historyState: ResourceState,
  hasHistory: boolean,
): boolean {
  return (
    (preferencesLoading && historyState !== "errored") ||
    ((historyState === "pending" || historyState === "unresolved") && !hasHistory)
  );
}

export function videoSiteId(item: VideoHistoryItem): string {
  if (item.kind === "acfun") return "acfun";
  if (item.kind === "ugc" || item.kind === "pgc") return "bilibili";
  return item.kind;
}

export function historyDateWindow(
  filter: HistoryDateFilter,
  now: number,
): { from: number; to: number } | null {
  if (typeof filter !== "string") {
    const from = new Date(`${filter.from}T00:00:00`).getTime();
    const last = new Date(`${filter.to}T00:00:00`).getTime();
    if (!(from <= last)) return null;
    return { from, to: shiftLocalDay(last, 1) };
  }

  const today = startOfLocalDay(now);
  switch (filter) {
    case "all":
      return null;
    case "today":
      return { from: today, to: shiftLocalDay(today, 1) };
    case "yesterday":
      return { from: shiftLocalDay(today, -1), to: today };
    case "7d":
      return { from: shiftLocalDay(today, -6), to: shiftLocalDay(today, 1) };
    case "30d":
      return { from: shiftLocalDay(today, -29), to: shiftLocalDay(today, 1) };
  }
}

export function localIsoDay(timestamp: number): string {
  const date = new Date(timestamp);
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function historyDateFilterLabel(filter: HistoryDateFilter): string {
  if (typeof filter === "string") {
    return DATE_OPTIONS.find((option) => option.value === filter)?.title ?? "全部时间";
  }
  return filter.from === filter.to ? filter.from : `${filter.from} 至 ${filter.to}`;
}

export function startOfLocalDay(timestamp: number): number {
  const date = new Date(timestamp);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function shiftLocalDay(timestamp: number, days: number): number {
  const date = new Date(timestamp);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
}

function dateKey(timestamp: number, fallback: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return `invalid:${fallback}`;
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function dateLabel(timestamp: number, today: number, yesterday: number): string {
  const day = startOfLocalDay(timestamp);
  if (day === today) return "今天";
  if (day === yesterday) return "昨天";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "未知日期";
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

function matchesKeyword(fields: readonly (string | undefined)[], keyword: string): boolean {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return true;
  return fields.some((field) => !!field && field.toLowerCase().includes(needle));
}

export type HistoryFilterOptions<T> = {
  keyword: string;
  dateFilter: HistoryDateFilter;
  platform: HistoryPlatformFilter;
  visibleSiteIds?: readonly string[];
  getTimestamp: (item: T) => number;
  getSearchFields: (item: T) => readonly (string | undefined)[];
  getSiteId: (item: T) => string;
  now?: number;
};

export function filterHistoryItems<T>(
  items: readonly T[],
  {
    keyword,
    dateFilter,
    platform,
    visibleSiteIds,
    getTimestamp,
    getSearchFields,
    getSiteId,
    now = Date.now(),
  }: HistoryFilterOptions<T>,
): T[] {
  const window = historyDateWindow(dateFilter, now);
  return items.filter((item) => {
    const siteId = getSiteId(item);
    if (visibleSiteIds !== undefined && !visibleSiteIds.includes(siteId)) return false;
    if (platform !== "all" && siteId !== platform) return false;
    if (!matchesKeyword(getSearchFields(item), keyword)) return false;
    if (!window) return true;
    const timestamp = getTimestamp(item);
    return Number.isFinite(timestamp) && timestamp >= window.from && timestamp < window.to;
  });
}

export function groupHistoryByDate<T>(
  items: readonly T[],
  getTimestamp: (item: T) => number,
  now = Date.now(),
): HistoryDateGroup<T>[] {
  const sorted = items
    .map((item, originalIndex) => ({ item, originalIndex, timestamp: getTimestamp(item) }))
    .sort((left, right) => {
      const leftValid = Number.isFinite(left.timestamp);
      const rightValid = Number.isFinite(right.timestamp);
      if (leftValid !== rightValid) return leftValid ? -1 : 1;
      return right.timestamp - left.timestamp || left.originalIndex - right.originalIndex;
    });

  const today = startOfLocalDay(now);
  const yesterday = shiftLocalDay(today, -1);
  const groups = new Map<string, HistoryDateGroup<T>>();

  for (const { item, originalIndex, timestamp } of sorted) {
    const key = dateKey(timestamp, originalIndex);
    const group = groups.get(key) ?? {
      key,
      label: dateLabel(timestamp, today, yesterday),
      items: [],
    };
    group.items.push(item);
    groups.set(key, group);
  }

  return [...groups.values()];
}

export function buildTimelineRows<T>(
  groups: readonly HistoryDateGroup<T>[],
  itemKey: (item: T) => string,
): TimelineRow<T>[] {
  const rows: TimelineRow<T>[] = [];
  const occurrences = new Map<string, number>();

  for (const group of groups) {
    rows.push({ kind: "heading", key: `date:${group.key}`, label: group.label });
    for (const item of group.items) {
      const base = itemKey(item);
      const seen = occurrences.get(base) ?? 0;
      occurrences.set(base, seen + 1);
      rows.push({
        kind: "item",
        key: seen === 0 ? base : `${base}#${seen}`,
        item,
      });
    }
  }

  return rows;
}

export function buildHistoryTimeline<T>(
  items: readonly T[],
  options: HistoryFilterOptions<T> & { itemKey: (item: T) => string },
): TimelineRow<T>[] {
  return buildTimelineRows(
    groupHistoryByDate(
      filterHistoryItems(items, options),
      options.getTimestamp,
      options.now,
    ),
    options.itemKey,
  );
}

export function siteOptions<T>(items: readonly T[], getSiteId: (item: T) => string): SiteOption[] {
  const present = new Set(items.map(getSiteId));
  const ordered = LIVE_SITE_IDS.filter((siteId) => present.has(siteId));
  const extra = [...present]
    .filter((siteId) => !isSiteId(siteId))
    .sort((left, right) => siteLabel(left).localeCompare(siteLabel(right), "zh-CN"));

  return [
    { value: "all", title: "全部平台" },
    ...ordered.map((siteId) => ({ value: siteId, title: siteLabel(siteId) })),
    ...extra.map((siteId) => ({ value: siteId, title: siteLabel(siteId) })),
  ];
}

export function watchItemKey(item: HistoryItem): string {
  return `watch:${item.siteId}:${item.roomId}`;
}

export function videoItemKey(item: VideoHistoryItem): string {
  return `video:${item.kind}:${item.oid}`;
}

export function danmakuItemKey(item: DanmakuSendHistoryItem): string {
  return `danmaku:${item.siteId}:${item.sentAt}:${item.roomId}:${item.content.length}`;
}

export function formatRelativeTime(timestamp: number, now = Date.now()): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "时间未知";

  const elapsed = now - timestamp;
  if (elapsed >= 0 && elapsed < 60_000) return "刚刚";
  if (elapsed >= 0 && elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)} 分钟前`;
  if (elapsed >= 0 && elapsed < DAY_MS) return `${Math.floor(elapsed / 3_600_000)} 小时前`;

  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  return `${date.getMonth() + 1}月${date.getDate()}日 ${hour}:${minute}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const remainder = total % 60;
  const tail = `${minutes}:${String(remainder).padStart(2, "0")}`;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : tail;
}

export function progressPercent(progress: number, duration: number): number {
  if (!Number.isFinite(progress) || !Number.isFinite(duration) || duration <= 0) return 0;
  return Math.min(100, Math.max(0, (progress / duration) * 100));
}
