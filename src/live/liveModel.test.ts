import { expect, test } from "nsh/test";
import { isNativeAnchorSite } from "../follow/anchorFollowModel";
import { LIVE_SITE_IDS } from "../shared/siteId";
import {
  LIVE_SITE_OPTIONS,
  createLiveMediaClock,
  enabledLiveSiteOptions,
  initialBrowseBySite,
  isHistoryDatabaseMissingError,
  isLiveSiteEnabled,
  liveCategoryChips,
  liveSiteCapabilities,
  livePlayerAccessibilityLabel,
  nextLiveMediaPosition,
  parseDirectTarget,
  parseRoomLink,
  resolveInitialLiveSiteId,
  searchInputPlaceholder,
} from "./liveModel";

test("起播需要媒体时钟实际前进，首个位置、重复、回退和无效值均不算推进", () => {
  const clock = createLiveMediaClock(false);
  expect(clock.canReconnect()).toBe(false);
  for (const position of [42, 42, 2, -1, Number.NaN, Number.POSITIVE_INFINITY, 2]) {
    expect(clock.advance(position)).toBe(false);
    expect(clock.canReconnect()).toBe(false);
  }
  expect(clock.advance(2.25)).toBe(true);
  expect(clock.canReconnect()).toBe(true);
  clock.reset();
  expect(clock.advance(99)).toBe(false);
  expect(clock.canReconnect()).toBe(false);
});

test("自动重连后只累计正向媒体进度，满五秒才允许再次自动重连", () => {
  const clock = createLiveMediaClock(true);
  expect(clock.advance(100)).toBe(false);
  expect(clock.advance(104)).toBe(true);
  expect(clock.advance(1)).toBe(false);
  expect(clock.advance(1.75)).toBe(true);
  expect(clock.canReconnect()).toBe(false);
  expect(clock.advance(2)).toBe(true);
  expect(clock.canReconnect()).toBe(true);
  clock.reset();
  clock.advance(10);
  clock.advance(11);
  expect(clock.canReconnect()).toBe(false);
});

test("原生直播平台出现在大厅选项与独立状态中", () => {
  expect(LIVE_SITE_OPTIONS).toEqual([
    { id: "twitch", label: "Twitch" },
    { id: "youtube", label: "YouTube" },
    { id: "douyu", label: "斗鱼" },
    { id: "huya", label: "虎牙" },
    { id: "douyin", label: "抖音" },
    { id: "acfun", label: "AcFun" },
    { id: "bilibili", label: "B站" },
  ]);
  expect(searchInputPlaceholder("acfun")).toBe(
    "搜索直播，或输入房间号或直播链接",
  );
  expect(searchInputPlaceholder("bilibili")).toBe(
    "搜索直播，或输入房间号或 live.bilibili.com 链接",
  );
  expect(searchInputPlaceholder("douyin")).toBe(
    "输入数字房号或 live.douyin.com 直播间链接",
  );
  expect(liveSiteCapabilities("douyin")).toEqual({
    keywordSearch: false,
    categories: false,
    pagination: false,
  });
  expect(liveSiteCapabilities("bilibili")).toEqual({
    keywordSearch: true,
    categories: true,
    pagination: true,
  });

  const browse = initialBrowseBySite();
  for (const site of ["acfun", "bilibili", "douyin"] as const) {
    expect(browse[site]).toMatchObject({ keyword: null, page: 1, rooms: [], status: "idle" });
  }

  browse.acfun.page = 2;
  expect(initialBrowseBySite().acfun.page).toBe(1);

  // 历史与主播关注复用同一个原生站点边界。
  expect(isNativeAnchorSite("acfun")).toBe(true);
  expect(isNativeAnchorSite("bilibili")).toBe(true);
  expect(isNativeAnchorSite("douyin")).toBe(true);
});

test("大厅与关注支持同一组平台，失效默认值按共享顺序而非大厅顺序兜底", () => {
  expect(LIVE_SITE_OPTIONS.map(({ id }) => id).sort()).toEqual([...LIVE_SITE_IDS].sort());
  expect(LIVE_SITE_IDS.every(isNativeAnchorSite)).toBe(true);
  expect(isNativeAnchorSite("unknown")).toBe(false);
  const disabledSiteIds = ["bilibili"];
  expect(enabledLiveSiteOptions(disabledSiteIds)[0].id).toBe("twitch");
  expect(resolveInitialLiveSiteId({ defaultSite: "unknown", disabledSiteIds })).toBe("douyu");
  expect(resolveInitialLiveSiteId({ defaultSite: "bilibili", disabledSiteIds })).toBe("douyu");
  expect(resolveInitialLiveSiteId({ defaultSite: "huya", disabledSiteIds })).toBe("huya");
});

test("分类横栏显示聚合项并保留从目录选中的子分类", () => {
  const strategy = { id: "1", name: "策略", parentId: "game" };
  const games = { id: "game", name: "游戏", children: [{ id: "0", name: "全部游戏", parentId: "game" }, strategy] };
  const music = { id: "music", name: "音乐", children: [{ id: "0", name: "全部音乐", parentId: "music" }] };
  const multi = liveCategoryChips([games, music], strategy);
  expect(multi.chips.map((chip) => chip.label)).toEqual(["游戏", "策略", "音乐"]);
  expect(multi.hasCatalog).toBe(true);
  expect(liveCategoryChips([{ ...games, children: [strategy] }], null)).toEqual({
    chips: [{ category: strategy, label: "策略" }], hasCatalog: false,
  });
});

test("停用列表按共享站点规则收窄原生平台", () => {
  expect(enabledLiveSiteOptions(null).map((option) => option.id)).toEqual([
    "twitch",
    "youtube",
    "douyu",
    "huya",
    "douyin",
    "acfun",
    "bilibili",
  ]);
  expect(
    enabledLiveSiteOptions(["youtube", "unknown"]).map((option) => option.id),
  ).toEqual(["twitch", "douyu", "huya", "douyin", "acfun", "bilibili"]);
  expect(
    enabledLiveSiteOptions(["twitch", "huya", "acfun"]).map(
      (option) => option.id,
    ),
  ).toEqual(["youtube", "douyu", "douyin", "bilibili"]);
  expect(
    enabledLiveSiteOptions([
      "bilibili",
      "douyu",
      "huya",
      "douyin",
      "twitch",
      "youtube",
      "acfun",
    ]),
  ).toEqual([{ id: "bilibili", label: "B站" }]);
  expect(
    enabledLiveSiteOptions([
      "bilibili",
      "douyu",
      "huya",
      "twitch",
      "youtube",
      "acfun",
    ]),
  ).toEqual([{ id: "douyin", label: "抖音" }]);

  expect(isLiveSiteEnabled("twitch", ["twitch"])).toBe(false);
  expect(isLiveSiteEnabled("twitch", ["bilibili"])).toBe(true);
  expect(isLiveSiteEnabled("bilibili", ["bilibili"])).toBe(false);
  expect(isLiveSiteEnabled("douyin", ["douyin"])).toBe(false);
  expect(isLiveSiteEnabled("douyin", [])).toBe(true);
});

test("只把精确的 history_database_missing 视为首次使用", () => {
  expect(isHistoryDatabaseMissingError(new Error("history_database_missing"))).toBe(true);
  expect(
    isHistoryDatabaseMissingError(
      new Error("history_database_missing: 未找到 rLive 数据库"),
    ),
  ).toBe(true);
  expect(
    isHistoryDatabaseMissingError({
      code: "history_database_missing",
      message: "not found",
    }),
  ).toBe(true);

  expect(isHistoryDatabaseMissingError(new Error("database_missing"))).toBe(false);
  expect(
    isHistoryDatabaseMissingError(new Error("history_database_missing_extra")),
  ).toBe(false);
  expect(
    isHistoryDatabaseMissingError(new Error("settings_schema_unsupported")),
  ).toBe(false);
});

test("直播间链接按完整域名和房间路径路由，不依赖当前页签", () => {
  for (const [link, siteId, roomId] of [
    ["live.bilibili.com/blanc/23058?from=share", "bilibili", "23058"],
    ["//live.douyin.com/123456#chat", "douyin", "123456"],
    ["https://www.douyu.com/123?from=share", "douyu", "123"],
    ["https://m.huya.com/room_123/", "huya", "room_123"],
    ["https://www.twitch.tv/example_1", "twitch", "example_1"],
    ["https://live.acfun.cn/live/123", "acfun", "https://live.acfun.cn/live/123"],
    ["https://youtu.be/abcDEFG_123", "youtube", "abcDEFG_123"],
    ["https://www.youtube.com/watch?v=abcDEFG_123&feature=share", "youtube", "abcDEFG_123"],
    ["https://www.youtube.com/@example/live", "youtube", "https://www.youtube.com/@example/live"],
  ]) {
    expect(parseRoomLink(link)).toEqual({ siteId, roomId });
  }
  for (const input of [
    "直播", "23058", "example_1", "https://", "https://www.douyu.com/",
    "https://live.bilibili.com.evil.test/1", "https://www.huya.com/123/extra",
    "https://www.twitch.tv:8080/example", "ftp://live.douyin.com/123",
    "https://www.youtube.com/watch?v=short", "https://live.acfun.cn/u/123",
  ]) {
    expect(parseRoomLink(input)).toBeNull();
  }
});

test("AcFun 短号与公开链接原样交给共享站点客户端解析", () => {
  for (const input of [
    "23682490",
    "https://live.acfun.cn/live/23682490",
    "https://live.acfun.cn/live/23682490?from=share#chat",
    "live.acfun.cn/live/23682490/",
  ]) {
    expect(parseDirectTarget("acfun", ` ${input} `)).toEqual({
      target: { siteId: "acfun", roomId: input },
      error: null,
    });
  }
});

test("B站直查只接受数字房间号或 live.bilibili.com 房间链接", () => {
  for (const [input, roomId] of [
    [" 23058 ", "23058"],
    ["https://live.bilibili.com/23058", "23058"],
    ["http://live.bilibili.com/23058/", "23058"],
    ["HTTPS://LIVE.BILIBILI.COM/23058?broadcast_type=0#chat", "23058"],
    ["live.bilibili.com/23058", "23058"],
    ["//live.bilibili.com/h5/23058", "23058"],
    ["https://live.bilibili.com/blanc/23058/", "23058"],
  ] as const) {
    expect(parseDirectTarget("bilibili", input)).toEqual({
      target: { siteId: "bilibili", roomId },
      error: null,
    });
  }

  for (const input of [
    "",
    "abc",
    "12 34",
    "https://example.com/live/23058",
    "https://www.bilibili.com/23058",
    "https://live.bilibili.com.evil.com/23058",
    "https://live.bilibili.com/h5/not-a-room",
    "https://live.bilibili.com/h5/23058/extra",
    "https://user:pass@live.bilibili.com/23058",
  ]) {
    expect(parseDirectTarget("bilibili", input).target).toBeNull();
  }
  expect(parseDirectTarget("bilibili", "")).toEqual({
    target: null,
    error: "B站：请输入房间号或 live.bilibili.com 链接。",
  });
  expect(parseDirectTarget("bilibili", "https://example.com/23058")).toEqual({
    target: null,
    error: "B站：只支持数字房间号或 live.bilibili.com 直播间链接。",
  });
});

test("抖音直查只接受数字房号或 live.douyin.com 房间链接", () => {
  for (const [input, roomId] of [
    [" 123456 ", "123456"],
    ["https://live.douyin.com/123456", "123456"],
    ["http://live.douyin.com/123456/", "123456"],
    ["HTTPS://LIVE.DOUYIN.COM/123456?from=share#chat", "123456"],
    ["live.douyin.com/123456", "123456"],
    ["//live.douyin.com/123456", "123456"],
  ] as const) {
    expect(parseDirectTarget("douyin", input)).toEqual({
      target: { siteId: "douyin", roomId },
      error: null,
    });
  }

  for (const input of [
    "",
    "abc",
    "12 3456",
    "https://example.com/123456",
    "https://www.douyin.com/123456",
    "https://live.douyin.com.evil.com/123456",
    "https://live.douyin.com/123456/extra",
    "https://live.douyin.com/not-a-room",
    "https://user:pass@live.douyin.com/123456",
  ]) {
    expect(parseDirectTarget("douyin", input).target).toBeNull();
  }
  expect(parseDirectTarget("douyin", "")).toEqual({
    target: null,
    error: "抖音：请输入数字房号或 live.douyin.com 直播间链接。",
  });
  expect(parseDirectTarget("douyin", "https://example.com/123456")).toEqual({
    target: null,
    error: "抖音：只支持数字房号或 live.douyin.com 直播间链接。",
  });
});

test("通用直查只拦截空输入，其他平台保持原样", () => {
  expect(parseDirectTarget("acfun", "")).toEqual({
    target: null,
    error: "AcFun：请输入房间号或直播链接。",
  });

  expect(parseDirectTarget("twitch", "https://www.twitch.tv/alias")).toEqual({
    target: { siteId: "twitch", roomId: "https://www.twitch.tv/alias" },
    error: null,
  });

  // UI 不解析链接，也不把非直播域当成可信输入；原样交给 Rust 后由
  // parse_room_id 决定是否接受。
  expect(parseDirectTarget("acfun", "https://example.com/live/23682490")).toEqual({
    target: { siteId: "acfun", roomId: "https://example.com/live/23682490" },
    error: null,
  });
});

test("直播播放器位置标签只显示有效进度的整秒", () => {
  let position = nextLiveMediaPosition(null, "reset");
  expect(livePlayerAccessibilityLabel(position)).toBe(
    "直播播放器，等待播放位置",
  );

  position = nextLiveMediaPosition(position, { currentTime: 12.9 });
  expect(position).toBe(12);
  expect(livePlayerAccessibilityLabel(position)).toBe(
    "直播播放器，播放位置 12 秒",
  );

  position = nextLiveMediaPosition(position, { currentTime: 34.01 });
  expect(position).toBe(34);
  expect(livePlayerAccessibilityLabel(position)).toBe(
    "直播播放器，播放位置 34 秒",
  );
});

test("无效进度不覆盖位置，后跳 seek 使用新的媒体时间而不是累计值", () => {
  let position = nextLiveMediaPosition(null, { currentTime: 120.8 });
  expect(position).toBe(120);

  position = nextLiveMediaPosition(position, { currentTime: Number.NaN });
  position = nextLiveMediaPosition(position, { currentTime: Number.POSITIVE_INFINITY });
  position = nextLiveMediaPosition(position, { currentTime: -1 });
  expect(position).toBe(120);

  position = nextLiveMediaPosition(position, { currentTime: 8.4 });
  expect(position).toBe(8);
  expect(livePlayerAccessibilityLabel(position)).toBe(
    "直播播放器，播放位置 8 秒",
  );
});

test("重载、错误或换流重置后回到等待播放位置", () => {
  const position = nextLiveMediaPosition(null, { currentTime: 59.9 });
  expect(livePlayerAccessibilityLabel(position)).toBe(
    "直播播放器，播放位置 59 秒",
  );
  expect(
    livePlayerAccessibilityLabel(nextLiveMediaPosition(position, "reset")),
  ).toBe("直播播放器，等待播放位置");
});
