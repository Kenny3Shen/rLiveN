import { expect, test } from "nsh/test";
import {
  buildTimelineRows,
  enabledSiteIds,
  filterHistoryItems,
  formatDuration,
  groupHistoryByDate,
  historyDateWindow,
  historyWatchScroll,
  historyViewLoading,
  LIVE_SITE_IDS,
  normalizeDisabledSiteIds,
  platformOptionsForSites,
  progressPercent,
  resolveHistoryWatchScroll,
  siteOptions,
  videoSiteId,
  type HistoryItem,
  type VideoHistoryItem,
} from "./historyModel";

const NOON = new Date(2026, 11, 7, 12, 0, 0).getTime();
const DAY = 86_400_000;

function live(siteId: string, roomId: string, watchedAt: number): HistoryItem {
  return {
    siteId,
    roomId,
    title: `房间 ${roomId}`,
    userName: "主播",
    cover: "",
    watchedAt,
  };
}

function video(kind: VideoHistoryItem["kind"], oid: string): VideoHistoryItem {
  return {
    kind,
    oid,
    title: "视频",
    cover: "",
    author: "作者",
    partTitle: "",
    bvid: oid,
    cid: 1,
    epId: "",
    aid: "",
    partId: "",
    progress: 10,
    duration: 100,
    watchedAt: NOON,
  };
}

test("日期窗口按本地自然日收窄，并保留关键词与平台过滤", () => {
  const items = [
    live("bilibili", "today", NOON),
    live("bilibili", "yesterday", NOON - DAY),
    live("huya", "old-but-matching", NOON - 3 * DAY),
    live("bilibili", "old", NOON - 40 * DAY),
  ];

  const filtered = filterHistoryItems(items, {
    keyword: "matching",
    dateFilter: "7d",
    platform: "all",
    getTimestamp: (item) => item.watchedAt,
    getSearchFields: (item) => [item.title, item.roomId],
    getSiteId: (item) => item.siteId,
    now: NOON,
  });

  expect(filtered.map((item) => item.roomId)).toEqual(["old-but-matching"]);

  const today = filterHistoryItems(items, {
    keyword: "",
    dateFilter: "today",
    platform: "bilibili",
    getTimestamp: (item) => item.watchedAt,
    getSearchFields: (item) => [item.title, item.roomId],
    getSiteId: (item) => item.siteId,
    now: NOON,
  });
  expect(today.map((item) => item.roomId)).toEqual(["today"]);
});

test("历史滚动锚点跟随原记录，并在记录缺失时回退原索引", () => {
  const rows = [{ key: "heading:new" }, { key: "room:new" }, { key: "room:kept" }, { key: "room:older" }];
  const saved = historyWatchScroll(rows, { index: 2, offset: 17 });
  expect(saved).toEqual({ key: "room:kept", index: 2, offset: 17 });
  expect(resolveHistoryWatchScroll(rows, saved)).toEqual({ index: 2, offset: 17 });
  expect(resolveHistoryWatchScroll(
    [{ key: "room:new" }, ...rows],
    saved,
  )).toEqual({ index: 3, offset: 17 });
  expect(resolveHistoryWatchScroll(rows, { ...saved!, key: "room:removed" })).toEqual({ index: 2, offset: 17 });
  expect(resolveHistoryWatchScroll([], saved)).toBe(null);
  expect(historyWatchScroll(rows, { index: 99, offset: 17 })).toBe(null);
});

test("自定义日期包含首尾两天，单日范围也以次日零点为上界", () => {
  expect(historyDateWindow({ from: "2026-11-30", to: "2026-12-02" }, NOON)).toEqual({
    from: new Date(2026, 10, 30).getTime(),
    to: new Date(2026, 11, 3).getTime(),
  });
  expect(historyDateWindow({ from: "2026-12-02", to: "2026-12-02" }, NOON)).toEqual({
    from: new Date(2026, 11, 2).getTime(),
    to: new Date(2026, 11, 3).getTime(),
  });
});

test("按日分组、倒序排列并把标题与记录拍平成稳定行", () => {
  const items = [
    live("bilibili", "older", NOON - DAY),
    live("huya", "newer", NOON),
    live("douyu", "oldest", NOON - 3 * DAY),
  ];
  const groups = groupHistoryByDate(items, (item) => item.watchedAt, NOON);
  expect(groups.map((group) => group.label)).toEqual(["今天", "昨天", "2026年12月4日"]);

  const rows = buildTimelineRows(groups, (item) => `${item.siteId}:${item.roomId}`);
  expect(rows.map((row) => row.kind)).toEqual([
    "heading",
    "item",
    "heading",
    "item",
    "heading",
    "item",
  ]);
  expect(rows.filter((row) => row.kind === "item")[0]?.kind).toBe("item");
});

test("视频平台映射、时长与进度在边界值上稳定", () => {
  expect(videoSiteId(video("ugc", "BV1"))).toBe("bilibili");
  expect(videoSiteId(video("pgc", "ss1"))).toBe("bilibili");
  expect(videoSiteId(video("acfun", "ac1"))).toBe("acfun");

  expect(siteOptions([video("acfun", "ac1"), video("ugc", "BV1")], videoSiteId)).toEqual([
    { value: "all", title: "全部平台" },
    { value: "bilibili", title: "B站" },
    { value: "acfun", title: "AcFun" },
  ]);

  expect(formatDuration(0)).toBe("0:00");
  expect(formatDuration(65)).toBe("1:05");
  expect(formatDuration(3_661)).toBe("1:01:01");
  expect(progressPercent(25, 100)).toBe(25);
  expect(progressPercent(-1, 100)).toBe(0);
  expect(progressPercent(120, 100)).toBe(100);
  expect(progressPercent(10, 0)).toBe(0);
});

test("停用平台按旧版规则规范化并保持稳定顺序", () => {
  expect(enabledSiteIds(null)).toEqual([...LIVE_SITE_IDS]);
  expect(enabledSiteIds("douyu")).toEqual([...LIVE_SITE_IDS]);
  expect(enabledSiteIds(["youtube", "douyu", "unknown"])).toEqual(
    LIVE_SITE_IDS.filter((siteId) => siteId !== "douyu" && siteId !== "youtube"),
  );
  expect(normalizeDisabledSiteIds([...LIVE_SITE_IDS])).toEqual(
    LIVE_SITE_IDS.filter((siteId) => siteId !== "bilibili"),
  );
  expect(enabledSiteIds([...LIVE_SITE_IDS])).toEqual(["bilibili"]);

  expect(platformOptionsForSites(["bilibili", "acfun"])).toEqual([
    { value: "all", title: "全部平台" },
    { value: "bilibili", title: "B站" },
    { value: "acfun", title: "AcFun" },
  ]);
});

test("平台可见性只收窄筛选结果，不改动原始记录", () => {
  const items = [
    live("bilibili", "visible", NOON),
    live("huya", "hidden", NOON),
  ];
  const snapshot = items.map((item) => ({ ...item }));
  const visibleSiteIds = enabledSiteIds(["huya"]);

  const filtered = filterHistoryItems(items, {
    keyword: "",
    dateFilter: "all",
    platform: "all",
    visibleSiteIds,
    getTimestamp: (item) => item.watchedAt,
    getSearchFields: (item) => [item.title],
    getSiteId: (item) => item.siteId,
    now: NOON,
  });
  expect(filtered.map((item) => item.roomId)).toEqual(["visible"]);

  const hiddenPlatform = filterHistoryItems(items, {
    keyword: "",
    dateFilter: "all",
    platform: "huya",
    visibleSiteIds,
    getTimestamp: (item) => item.watchedAt,
    getSearchFields: (item) => [item.title],
    getSiteId: (item) => item.siteId,
    now: NOON,
  });
  expect(hiddenPlatform).toEqual([]);
  expect(items).toEqual(snapshot);
});

test("平台偏好读取期间先保持加载态，历史出错时仍优先暴露建库/重试", () => {
  expect(historyViewLoading(true, "ready", true)).toBe(true);
  expect(historyViewLoading(true, "pending", true)).toBe(true);
  expect(historyViewLoading(true, "refreshing", true)).toBe(true);
  expect(historyViewLoading(true, "errored", false)).toBe(false);
  expect(historyViewLoading(false, "ready", true)).toBe(false);
  expect(historyViewLoading(false, "pending", false)).toBe(true);
  expect(historyViewLoading(false, "pending", true)).toBe(false);
});
