import { expect, open, test, type App, type OpenOptions } from "nsh/test";
import { iptvUrlFingerprint } from "../features/iptv/playlistSource";

function settingsModule(disabledSiteIds: () => Promise<string[]>) {
  return {
    "rlive-native": {
      "Settings.getDisabledSiteIds": disabledSiteIds,
    },
  };
}

async function openPage(
  disabledSiteIds: () => Promise<string[]> = async () => [],
  options: Pick<OpenOptions, "width" | "height" | "colorScheme" | "reducedMotion" | "host"> = {},
) {
  return open("./FollowPage.test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
    modules: settingsModule(disabledSiteIds),
    ...options,
  });
}

test("首次进入读取已保存状态，手动刷新失败时保留关注", async () => {
  const app = await openPage(undefined, { host: { params: { checkLiveStatus: true } } });
  await app.waitFor("id:iptv-follow-list");
  expect(app.texts().join("\n")).not.toContain("refreshStatuses:");

  await app.press("id:follow-tab-anchors");
  const status = "id:anchor-follow-live-status:twitch:alpha";
  function cardPrecedes(first: string, second: string) {
    const firstBounds = app.layout(`id:anchor-follow-card:${first}`);
    const secondBounds = app.layout(`id:anchor-follow-card:${second}`);
    return !!firstBounds && !!secondBounds && (
      firstBounds.y < secondBounds.y ||
      (firstBounds.y === secondBounds.y && firstBounds.x < secondBounds.x)
    );
  }
  await app.waitFor(status);
  const anchorCard = "id:anchor-follow-card:twitch:alpha";
  expect(app.spanStyle(`${anchorCard} >> text:主播甲`)).toMatchObject({ fontSize: 14, fontWeight: 500 });
  expect(app.spanStyle(`${anchorCard} >> text:Twitch alpha`)).toMatchObject({ fontSize: 12, fontWeight: 400 });
  expect(app.spanStyle(`${anchorCard} >> text:未开播`)).toMatchObject({ fontSize: 12, fontWeight: 500 });
  expect(app.spanStyle(`${anchorCard} >> text:常看`)).toMatchObject({ fontSize: 12, fontWeight: 500 });
  expect(app.accessibility(status)?.name).toBe("未开播");
  expect(cardPrecedes("douyin:123456", "twitch:alpha")).toBe(true);
  expect(app.texts().join("\n")).not.toContain("refreshStatuses:");
  expect(app.shows("id:anchor-follow-refresh-statuses")).toBe(false);
  expect(app.shows("id:anchor-follow-reload")).toBe(false);

  await app.keyboard.press("f5");
  await app.waitUntil(() => app.accessibility(status)?.name === "直播中");
  const duration = "id:anchor-follow-live-duration:twitch:alpha";
  await app.waitFor(duration);
  expect(app.spanStyle(`${anchorCard} >> text:1 小时 30 分钟`)).toMatchObject({ fontSize: 12, fontWeight: 500 });
  expect(app.texts().join("\n")).toContain("1 小时 30 分钟");
  const statusBounds = app.layout(status);
  const durationBounds = app.layout(duration);
  const cardBounds = app.layout("id:anchor-follow-card:twitch:alpha");
  if (!statusBounds || !durationBounds || !cardBounds) throw new Error("开播时长未布局");
  expect(durationBounds.y).toBe(statusBounds.y);
  expect(durationBounds.height).toBe(20);
  expect(cardBounds.y + cardBounds.height - durationBounds.y - durationBounds.height).toBe(12);
  expect(cardPrecedes("twitch:alpha", "huya:beta")).toBe(true);
  expect(cardPrecedes("douyin:123456", "huya:beta")).toBe(true);
  expect(cardPrecedes("huya:beta", "acfun:23682490")).toBe(true);
  expect(app.texts().join("\n")).toContain("refreshStatuses:1 || list:6");

  await app.keyboard.press("f5");
  await app.waitFor("text:刷新开播状态失败：模拟网络失败");
  expect(app.accessibility(status)?.name).toBe("直播中");
  expect(app.shows("id:anchor-follow-open:huya:beta")).toBe(true);
}, 15_000);

test("主播关注空态保留 F5 刷新入口", async () => {
  const app = await openPage(async () => ["huya"], {
    host: { params: { checkLiveStatus: true } },
  });
  await app.press("id:follow-tab-anchors");
  await app.waitFor("id:anchor-follow-list");
  await app.press("id:anchor-follow-group-filter-option:game");
  await app.waitFor("id:anchor-follow-filter-empty");
  expect(app.shows("id:anchor-follow-reload")).toBe(false);

  await app.keyboard.press("f5");
  await app.waitUntil(() => app.texts().join("\n").includes("refreshStatuses:1"));
  expect(app.shows("id:anchor-follow-filter-empty")).toBe(true);
}, 15_000);

test("主播取消关注需确认，取消和 Escape 不写入", async () => {
  const app = await openPage();

  await app.press("id:follow-tab-anchors");
  await app.waitFor("id:anchor-follow-remove:bilibili:legacy");
  const texts = () => app.texts().join("\n");

  await app.press("id:anchor-follow-remove:bilibili:legacy");
  await app.waitFor("id:anchor-follow-remove-dialog");
  expect(texts()).toContain("旧版主播");
  expect(texts()).not.toContain("remove:bilibili:legacy");

  await app.press("id:anchor-follow-remove-dialog-cancel");
  await app.waitUntil(() => !app.shows("id:anchor-follow-remove-dialog"));
  expect(app.shows("id:anchor-follow-open:bilibili:legacy")).toBe(true);
  expect(texts()).not.toContain("remove:bilibili:legacy");

  await app.press("id:anchor-follow-remove:bilibili:legacy");
  await app.waitFor("id:anchor-follow-remove-dialog");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:anchor-follow-remove-dialog"));
  expect(app.shows("id:anchor-follow-open:bilibili:legacy")).toBe(true);
  expect(texts()).not.toContain("remove:bilibili:legacy");
}, 15_000);

test("IPTV 关注列表与播放器取消关注均需确认", async () => {
  const app = await openPage();
  const channelID = `chinese:${iptvUrlFingerprint("https://example.invalid/sample.m3u8")}`;
  const card = `id:iptv-follow-card:${channelID}`;
  const remove = `id:iptv-follow-remove:${channelID}`;

  await app.waitFor(card);
  await app.press(remove);
  await app.waitFor("id:iptv-follow-remove-dialog");
  expect(app.texts().join("\n")).toContain("测试频道");
  expect(app.shows(card)).toBe(true);

  await app.press("id:iptv-follow-remove-dialog-cancel");
  await app.waitUntil(() => !app.shows("id:iptv-follow-remove-dialog"));
  expect(app.shows(card)).toBe(true);

  await app.press(remove);
  await app.waitFor("id:iptv-follow-remove-dialog");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:iptv-follow-remove-dialog"));
  expect(app.shows(card)).toBe(true);

  await app.press(`id:iptv-follow-open:${channelID}`);
  await app.waitFor("id:iptv-player-favorite");
  await app.press("id:iptv-player-favorite");
  await app.waitFor("id:iptv-follow-remove-dialog");
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  await app.waitUntil(() =>
    !app.shows("id:iptv-follow-remove-dialog") &&
    !app.shows("id:iptv-player-favorite") &&
    app.shows("id:iptv-follow-empty")
  );
  expect(app.shows(card)).toBe(false);
}, 15_000);

test("从 IPTV 切到主播页时列出旧版已知平台，并只允许支持平台进房", async () => {
  const app = await openPage();

  await app.waitFor("id:iptv-follow-page");
  expect(app.accessibility("id:follow-tab-iptv")?.selected).toBe(true);
  expect(app.accessibility("id:follow-tab-anchors")?.selected).toBe(false);

  await app.press("id:follow-tab-anchors");
  await app.waitFor("id:anchor-follow-page");
  expect(app.shows("id:iptv-follow-page")).toBe(false);
  expect(app.accessibility("id:follow-tab-anchors")?.selected).toBe(true);
  expect(app.shows("id:anchor-follow-list")).toBe(true);
  expect(app.accessibility("id:anchor-follow-group-badge:twitch:alpha")?.name).toBe("常看");
  expect(app.accessibility("id:anchor-follow-group-badge:huya:beta")?.name).toBe("游戏");
  expect(app.shows("id:anchor-follow-open:mystery:ghost")).toBe(false);

  expect(app.enabled("id:anchor-follow-open:twitch:alpha")).toBe(true);
  expect(app.enabled("id:anchor-follow-open:acfun:23682490")).toBe(true);
  expect(app.enabled("id:anchor-follow-open:bilibili:legacy")).toBe(true);
  expect(app.enabled("id:anchor-follow-open:douyin:123456")).toBe(true);
  expect(app.enabled("id:anchor-follow-remove:bilibili:legacy")).toBe(true);

  await app.press("id:anchor-follow-open:bilibili:legacy");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("opened=bilibili:legacy"),
  );

  await app.press("id:anchor-follow-open:acfun:23682490");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("opened=acfun:23682490"),
  );

  await app.press("id:anchor-follow-open:douyin:123456");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("opened=douyin:123456"),
  );

  await app.press("id:anchor-follow-open:twitch:alpha");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("opened=twitch:alpha"),
  );

  await app.press("id:anchor-follow-remove:bilibili:legacy");
  await app.waitFor("id:anchor-follow-remove-dialog");
  expect(app.texts().join("\n")).toContain("旧版主播");
  expect(app.texts().join("\n")).not.toContain("remove:bilibili:legacy");
  await app.press("id:anchor-follow-remove-dialog-confirm");
  await app.waitFor("text:已取消关注 旧版主播");
  await app.waitUntil(() => !app.shows("id:anchor-follow-open:bilibili:legacy"));
  expect(app.shows("id:anchor-follow-open:bilibili:legacy")).toBe(false);
  expect(app.texts().join("\n")).toContain("remove:bilibili:legacy");
}, 15_000);

test("停用平台的主播从列表和计数中隐藏，关注记录与标签保持不变", async () => {
  const app = await openPage(async () => ["huya"]);

  await app.press("id:follow-tab-anchors");
  await app.waitFor("id:anchor-follow-list");
  expect(app.shows("id:anchor-follow-open:huya:beta")).toBe(false);
  expect(app.shows("id:anchor-follow-open:twitch:alpha")).toBe(true);
  expect(app.shows("id:anchor-follow-open:bilibili:legacy")).toBe(true);
  expect(app.shows("id:anchor-follow-open:mystery:ghost")).toBe(false);

  let texts = app.texts().join("\n");
  expect(app.accessibility("id:anchor-follow-group-filter-option:__all__")?.name).toBe("全部关注 4");
  expect(texts).not.toContain("remove:");
  expect(texts).not.toContain("setTags:");

  await app.press("id:anchor-follow-group-filter-option:game");
  await app.waitFor("id:anchor-follow-filter-empty");
  expect(app.shows("id:anchor-follow-open:huya:beta")).toBe(false);

  await app.press("id:anchor-follow-group-filter-option:__all__");
  await app.waitFor("id:anchor-follow-list");
  await app.press("id:anchor-follow-manage-groups");
  await app.waitFor("id:anchor-follow-group-dialog");
  texts = app.texts().join("\n");
  expect(texts).toContain("游戏");
  expect(texts).toContain("1 位主播");
}, 15_000);

test("全部关注都来自停用或未知平台时显示空态且不改记录", async () => {
  const app = await openPage(
    async () => ["twitch", "huya", "acfun", "bilibili", "douyin", "youtube"],
  );

  await app.press("id:follow-tab-anchors");
  await app.waitFor("id:anchor-follow-hidden-empty");
  expect(app.accessibility("id:anchor-follow-group-filter-option:__all__")?.name).toBe("全部关注 0");
  expect(app.shows("id:anchor-follow-open:twitch:alpha")).toBe(false);
  expect(app.shows("id:anchor-follow-open:mystery:ghost")).toBe(false);
  expect(app.texts().join("\n")).not.toContain("remove:");
  expect(app.texts().join("\n")).not.toContain("setTags:");
}, 15_000);

test("平台偏好读取失败时回退全部平台并可重试，IPTV 不受缺库影响", async () => {
  let attempts = 0;
  const app = await openPage(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("database_missing");
    return ["huya"];
  });

  await app.waitFor("id:iptv-follow-list");
  expect(attempts).toBe(0);

  await app.press("id:follow-tab-anchors");
  await app.waitFor("id:anchor-follow-list");
  expect(app.shows("id:anchor-follow-open:huya:beta")).toBe(true);
  expect(app.shows("id:anchor-follow-preferences-error")).toBe(true);
  expect(app.texts().join("\n")).not.toContain("remove:");
  expect(attempts).toBe(1);

  await app.press("id:anchor-follow-preferences-retry");
  await app.waitUntil(() => !app.shows("id:anchor-follow-open:huya:beta"));
  await app.waitFor("id:anchor-follow-list");
  expect(app.shows("id:anchor-follow-preferences-error")).toBe(false);
  expect(app.texts().join("\n")).not.toContain("remove:");
  expect(attempts).toBe(2);
}, 15_000);

test("IPTV 关注卡片沿用主播卡片字号和字重", async () => {
  const app = await openPage();
  const channelID = `chinese:${iptvUrlFingerprint("https://example.invalid/sample.m3u8")}`;
  const card = `id:iptv-follow-card:${channelID}`;

  await app.waitFor(card);
  expect(app.spanStyle(`${card} >> text:测试频道`)).toMatchObject({ fontSize: 14, fontWeight: 500 });
  expect(app.spanStyle(`${card} >> text:中文频道`)).toMatchObject({ fontSize: 12, fontWeight: 400 });
  expect(app.spanStyle(`${card} >> text:测试分类`)).toMatchObject({ fontSize: 12, fontWeight: 500 });
  expect(app.spanStyle(`${card} >> text:未分组`)).toMatchObject({ fontSize: 12, fontWeight: 500 });
}, 15_000);

test("手机关注卡片使用紧凑主行并随系统字号增高", async () => {
  const app = await open("./FollowPage.test-entry.tsx", {
    platform: "android",
    width: 360,
    height: 800,
    fontScale: 2,
    reducedMotion: true,
    modules: settingsModule(async () => []),
  });
  const channelID = `chinese:${iptvUrlFingerprint("https://example.invalid/sample.m3u8")}`;
  const iptvCard = `id:iptv-follow-card:${channelID}`;

  await app.waitFor(iptvCard);
  expect(app.spanStyle(`${iptvCard} >> text:测试频道`)).toMatchObject({ fontSize: 26, fontWeight: 500, lineHeight: 35.75 });
  expect(app.spanStyle(`${iptvCard} >> text:中文频道`)).toMatchObject({ fontSize: 24, fontWeight: 400, lineHeight: 32 });
  const iptvBounds = app.layout(iptvCard)!;
  const iptvTitle = app.layout(`${iptvCard} >> text:测试频道`)!;
  expect(iptvBounds.height).toBeGreaterThan(96);
  expect(iptvTitle.y).toBeGreaterThanOrEqual(iptvBounds.y);
  expect(iptvTitle.y + iptvTitle.height).toBeLessThanOrEqual(iptvBounds.y + iptvBounds.height);

  await app.press("id:follow-tab-anchors");
  const anchorCard = "id:anchor-follow-card:twitch:alpha";
  await app.waitFor(anchorCard);
  expect(app.spanStyle(`${anchorCard} >> text:主播甲`)).toMatchObject({ fontSize: 26, fontWeight: 500 });
  expect(app.layout(anchorCard)!.height).toBeGreaterThan(96);
}, 15_000);

async function verifyCardHover(app: App, kind: "anchor" | "iptv", itemID: string, moveID: string) {
  const card = `id:${kind}-follow-card:${itemID}`;
  const open = `id:${kind}-follow-open:${itemID}`;
  const remove = `id:${kind}-follow-remove:${itemID}`;
  await app.waitFor(open);
  const bounds = app.layout(card);
  if (!bounds) throw new Error("关注卡片未布局");
  expect(bounds.height).toBe(96);
  expect(app.layout(open)).toEqual(bounds);
  expect(app.layout(remove)).toMatchObject({
    x: bounds.x + bounds.width - 40,
    y: bounds.y + 20,
    width: 28,
    height: 28,
  });
  expect(app.layout(moveID)).toMatchObject({ y: bounds.y + 62, height: 24 });

  const rest = app.viewStyle(card)?.backgroundColor;
  const openBackground = app.viewStyle(open)?.backgroundColor;
  const removeBackground = app.viewStyle(remove)?.backgroundColor;
  await app.hover(open);
  const hovered = app.viewStyle(card)?.backgroundColor;
  expect(hovered).not.toBe(rest);
  expect(app.viewStyle(open)?.backgroundColor).toBe(openBackground);
  expect(app.viewStyle(remove)?.backgroundColor).toBe(removeBackground);

  await app.hover(remove);
  expect(app.viewStyle(card)?.backgroundColor).toBe(hovered);
  expect(app.viewStyle(open)?.backgroundColor).toBe(openBackground);
  expect(app.viewStyle(remove)?.backgroundColor).not.toBe(removeBackground);
  expect(app.layout(open)).toEqual(bounds);

  await app.hover(`id:follow-tab-${kind === "anchor" ? "anchors" : "iptv"}`);
  expect(app.viewStyle(card)?.backgroundColor).toBe(rest);
  return { open, remove, bounds };
}

test("关注卡片共用悬停轮廓与稳定热区，辅助动作不打开卡片", async () => {
  const channelID = `chinese:${iptvUrlFingerprint("https://example.invalid/sample.m3u8")}`;
  for (const options of [
    { width: 1280, height: 720, colorScheme: "light" },
    { width: 960, height: 600, colorScheme: "dark", reducedMotion: true },
  ] as const) {
    const app = await openPage(undefined, options);
    const iptvMove = `id:iptv-follow-move:${channelID}`;
    const iptv = await verifyCardHover(app, "iptv", channelID, iptvMove);
    await app.press(iptvMove);
    await app.press("role:option[常看频道]");
    await app.waitFor("text:已移至常看频道");
    await app.press(iptv.remove);
    await app.waitFor("id:iptv-follow-remove-dialog");
    await app.press("id:iptv-follow-remove-dialog-confirm");
    await app.waitFor(iptv.open, { state: "gone" });
    expect(app.shows("id:follow-tab-iptv")).toBe(true);

    await app.press("id:follow-test-hold-next-list");
    await app.press("id:follow-tab-anchors");
    await app.waitFor("id:anchor-follow-loading");
    const loadingTop = app.layout("id:anchor-follow-loading")?.y;
    await app.press("id:follow-test-release-list");
    const anchor = await verifyCardHover(app, "anchor", "twitch:alpha", "id:anchor-follow-group-select:twitch:alpha");
    expect(anchor.bounds.y).toBe(loadingTop);
    expect(anchor.bounds.y).toBe(iptv.bounds.y);
    await app.press(anchor.open, { position: { x: 7, y: 80 } });
    expect(app.texts().join("\n")).toContain("opened=twitch:alpha");
  }
}, 15_000);

test("关注页只为在播卡片预取，移开、滚动、换列表或离开页面取消", async () => {
  const app = await openPage(undefined, {
    height: 600,
    host: { params: { manyLive: true } },
  });

  await app.press("id:follow-tab-anchors");
  await app.waitFor("id:anchor-follow-live-status:twitch:alpha");
  const texts = () => app.texts().join("\n");
  const count = (text: string) => texts().split(text).length - 1;
  const card = "id:anchor-follow-open:twitch:alpha";
  const schedule = "prefetch.schedule:twitch:alpha";
  const cancel = "prefetch.cancel:twitch:alpha";

  await app.hover(card);
  await app.waitUntil(() => count(schedule) === 1);
  await app.hover("id:follow-tab-anchors");
  await app.waitUntil(() => count(cancel) === 1);

  await app.hover("id:anchor-follow-open:huya:beta");
  expect(texts()).not.toContain("prefetch.schedule:huya:beta");

  await app.hover(card);
  await app.waitUntil(() => count(schedule) === 2);
  const listCancels = count("prefetch.cancel:*");
  await app.press("id:anchor-follow-group-filter-option:game");
  await app.waitUntil(() => count("prefetch.cancel:*") > listCancels);

  await app.press("id:anchor-follow-group-filter-option:__all__");
  await app.waitFor("id:anchor-follow-open:twitch:alpha");
  await app.hover(card);
  await app.waitUntil(() => count(schedule) === 3);
  const scrollCancels = count("prefetch.cancel:*");
  await app.scroll("id:anchor-follow-list", 120);
  await app.waitUntil(() => count("prefetch.cancel:*") > scrollCancels);
}, 15_000);

test("关注卡片键盘焦点开始预取，焦点离开卡片取消", async () => {
  const app = await openPage();

  await app.press("id:follow-tab-anchors");
  await app.waitFor("id:anchor-follow-live-status:twitch:alpha");
  const texts = () => app.texts().join("\n");
  for (let step = 0; step < 30 && !texts().includes("prefetch.schedule:twitch:alpha"); step++) {
    await app.keyboard.press("tab");
  }
  expect(texts()).toContain("prefetch.schedule:twitch:alpha");

  for (let step = 0; step < 6 && !texts().includes("prefetch.cancel:twitch:alpha"); step++) {
    await app.keyboard.press("tab");
  }
  expect(texts()).toContain("prefetch.cancel:twitch:alpha");
}, 15_000);

test("旧版多标签只显示首个仍存在的分组，筛选沿用全部分组和未分组", async () => {
  const app = await openPage();

  await app.press("id:follow-tab-anchors");
  await app.waitFor("id:anchor-follow-group-filter-option:favorite");
  await app.press("id:anchor-follow-group-filter-option:favorite");
  await app.waitUntil(() => !app.shows("id:anchor-follow-open:huya:beta"));
  expect(app.shows("id:anchor-follow-open:twitch:alpha")).toBe(true);
  expect(app.shows("id:anchor-follow-open:bilibili:legacy")).toBe(true);
  expect(app.shows("id:anchor-follow-open:acfun:23682490")).toBe(false);

  await app.press("id:anchor-follow-group-filter-option:__ungrouped__");
  await app.waitUntil(() => app.shows("id:anchor-follow-open:acfun:23682490"));
  expect(app.shows("id:anchor-follow-open:twitch:alpha")).toBe(false);
  expect(app.shows("id:anchor-follow-open:bilibili:legacy")).toBe(false);

  await app.press("id:anchor-follow-group-filter-option:__all__");
  await app.waitUntil(() => app.shows("id:anchor-follow-open:huya:beta"));
  expect(app.shows("id:anchor-follow-open:twitch:alpha")).toBe(true);
}, 15_000);

test("手机缺库时可从主播关注前往观看记录", async () => {
  const app = await open("./FollowPage.test-entry.tsx", {
    platform: "android", width: 360, height: 780, reducedMotion: true,
    modules: settingsModule(async () => []),
    host: { params: { missingDatabase: true } },
  });
  await app.press("id:follow-tab-anchors");
  await app.waitFor("text:前往观看记录");
  expect(app.layout("id:anchor-follow-open-history")!.height).toBeGreaterThanOrEqual(48);
  expect(app.texts().join(" ")).not.toContain("history_database_missing");
  await app.press("id:anchor-follow-open-history");
  await app.waitUntil(() => app.texts().join(" ").includes("open:history"));
});

test("手机关注页显示视频页签，并将筛选图标按钮放在顶部页签栏右侧", async () => {
  const app = await open("./FollowPage.test-entry.tsx", {
    platform: "android", width: 412, height: 850, reducedMotion: true,
    modules: settingsModule(async () => []),
  });
  await app.waitFor("id:follow-tab-video");
  await app.press("id:follow-tab-anchors");
  await app.waitFor("id:anchor-follow-open:twitch:alpha");
  expect(app.spanStyle("id:anchor-follow-card:twitch:alpha >> text:主播甲")).toMatchObject({ fontSize: 13, fontWeight: 500 });

  const tab = app.layout("id:follow-tab-anchors")!;
  const filterBtn = app.layout("id:collection-filters-toggle")!;
  expect(filterBtn).toMatchObject({ width: 48, height: 48 });
  expect(filterBtn.x + filterBtn.width).toBeGreaterThan(360);
  expect(Math.abs((filterBtn.y + filterBtn.height / 2) - (tab.y + tab.height / 2))).toBeLessThanOrEqual(2);
  expect(app.texts().join("\n")).not.toContain("筛选与分组");

  await app.press("id:collection-filters-toggle");
  await app.waitFor("id:anchor-follow-group-filter");
  await app.press("id:collection-filters-done");
  await app.waitUntil(() => !app.shows("id:anchor-follow-group-filter"));

  await app.press("id:follow-tab-video");
  await app.waitFor("id:follow-test-video-stub");
  expect(app.accessibility("id:follow-tab-video")?.selected).toBe(true);
}, 15_000);

for (const autoRecord of [false, true]) {
  test(`手机长按关注卡时自动录制${autoRecord ? "开启" : "关闭"}与开始录制左对齐`, async () => {
    const app = await open("./FollowPage.test-entry.tsx", {
      platform: "android", width: 412, height: 850, reducedMotion: true,
      host: { params: { autoRecord } },
      modules: {
        "rlive-native": {
          "Settings.getDisabledSiteIds": async () => [],
          "Recording.pollAutoTargets": async () => [],
        },
      },
    });
    await app.press("id:follow-tab-anchors");
    await app.waitFor("id:anchor-follow-open:twitch:alpha");
    await app.longPress("id:anchor-follow-open:twitch:alpha");
    await app.waitFor("id:anchor-action-自动录制");
    expect(app.accessibility("id:anchor-action-自动录制")?.checked).toBe(String(autoRecord));
    expect(app.layout("id:anchor-action-自动录制 >> text:自动录制")!.x)
      .toBe(app.layout("id:anchor-action-开始录制 >> text:开始录制")!.x);
  }, 15_000);
}

test("手机长按关注卡打开底部菜单，选择分组不进房", async () => {
  const app = await open("./FollowPage.test-entry.tsx", {
    platform: "android", width: 412, height: 850, reducedMotion: true,
    modules: settingsModule(async () => []),
  });
  await app.press("id:follow-tab-anchors");
  const card = "id:anchor-follow-open:twitch:alpha";
  await app.waitFor(card);
  await app.longPress(card);
  await app.waitFor("id:anchor-action-move");
  await app.press("id:anchor-action-move");
  await app.press("id:anchor-action-group-music");
  await app.waitFor("text:已将 主播甲 移至音乐");
  expect(app.shows(card)).toBe(true);
}, 15_000);

test("桌面右键关注卡打开统一菜单，选择分组不进房", async () => {
  const app = await openPage();
  await app.press("id:follow-tab-anchors");
  const card = "id:anchor-follow-open:twitch:alpha";
  await app.waitFor(card);
  await app.rightClick(card);
  await app.waitFor("id:anchor-action-move");
  await app.press("id:anchor-action-move");
  await app.press("id:anchor-action-group-music");
  await app.waitFor("text:已将 主播甲 移至音乐");
  expect(app.shows(card)).toBe(true);
}, 15_000);

test("移动主播写回单个分组，失败保留原分组并可刷新", async () => {
  const app = await openPage();

  await app.press("id:follow-tab-anchors");
  await app.waitFor("id:anchor-follow-group-select:twitch:alpha");

  await app.press("id:anchor-follow-group-select:twitch:alpha");
  await app.press("id:anchor-follow-group-move-option:twitch:alpha:music");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("setTags:twitch:alpha:music"),
  );
  await app.waitFor("text:已将 主播甲 移至音乐");
  expect(app.accessibility("id:anchor-follow-group-badge:twitch:alpha")?.name).toBe("音乐");

  await app.press("id:follow-test-fail-set-tags");
  await app.press("id:anchor-follow-group-select:twitch:alpha");
  await app.press("id:anchor-follow-group-move-option:twitch:alpha:game");
  await app.waitFor("text:移动分组失败：模拟标签写入失败");
  expect(app.accessibility("id:anchor-follow-group-badge:twitch:alpha")?.name).toBe("音乐");

  await app.press("id:follow-test-fail-list-tags");
  await app.keyboard.press("f5");
  await app.waitFor("text:刷新失败：模拟分组读取失败");
  expect(app.accessibility("id:anchor-follow-group-badge:twitch:alpha")?.name).toBe("音乐");
}, 15_000);

test("创建、重命名和删除分组不会取消关注，并清理旧标签引用", async () => {
  const app = await openPage();

  await app.press("id:follow-tab-anchors");
  await app.waitFor("id:anchor-follow-manage-groups");
  await app.press("id:anchor-follow-manage-groups");
  await app.waitFor("id:anchor-follow-group-dialog");

  await app.type("id:anchor-follow-group-name-input", "新分组");
  await app.press("id:anchor-follow-group-save");
  await app.waitFor("text:已创建分组“新分组”");
  await app.waitFor("id:anchor-follow-group-row:tag-1");

  await app.press("id:anchor-follow-group-rename:tag-1");
  await app.clear("id:anchor-follow-group-name-input");
  await app.type("id:anchor-follow-group-name-input", "改名分组");
  await app.press("id:anchor-follow-group-save");
  await app.waitFor("text:已重命名分组“改名分组”");

  await app.press("id:anchor-follow-group-delete:favorite");
  await app.waitFor("id:anchor-follow-group-delete-confirm");
  expect(app.texts().join("\n")).toContain("下一个仍存在的分组");
  expect(app.texts().join("\n")).toContain("不会被取消关注");
  await app.keyboard.press("escape");
  await app.waitFor("id:anchor-follow-group-delete-confirm", { state: "gone" });
  expect(app.shows("id:anchor-follow-group-dialog")).toBe(true);
  await app.press("id:anchor-follow-group-delete:favorite");
  await app.waitFor("id:anchor-follow-group-delete-confirm-action");
  await app.press("id:anchor-follow-group-delete-confirm-action");
  await app.waitFor("text:已删除分组“常看”，相关主播仍保持关注");

  await app.press("id:anchor-follow-group-dialog-done");
  await app.waitUntil(() => !app.shows("id:anchor-follow-group-dialog"));
  expect(app.shows("id:anchor-follow-open:twitch:alpha")).toBe(true);
  expect(app.shows("id:anchor-follow-open:bilibili:legacy")).toBe(true);
  expect(app.accessibility("id:anchor-follow-group-badge:twitch:alpha")?.name).toBe("音乐");
  expect(app.accessibility("id:anchor-follow-group-badge:bilibili:legacy")?.name).toBe(
    "未分组",
  );
  expect(app.texts().join("\n")).toContain("removeTag:favorite");
}, 15_000);

test("保存分组失败保留对话框和原分组", async () => {
  const app = await openPage();

  await app.press("id:follow-tab-anchors");
  await app.waitFor("id:anchor-follow-manage-groups");
  await app.press("id:follow-test-fail-save-tag");
  await app.press("id:anchor-follow-manage-groups");
  await app.waitFor("id:anchor-follow-group-dialog");
  await app.type("id:anchor-follow-group-name-input", "失败分组");
  await app.press("id:anchor-follow-group-save");
  await app.waitFor("text:保存分组失败：模拟保存失败");
  expect(app.shows("id:anchor-follow-group-row:favorite")).toBe(true);
  expect(app.shows("id:anchor-follow-group-dialog")).toBe(true);
}, 15_000);

test("取消关注期间返回的旧列表不会覆盖新状态", async () => {
  const app = await openPage();

  await app.press("id:follow-tab-anchors");
  await app.waitFor("id:anchor-follow-open:bilibili:legacy");

  await app.press("id:follow-test-hold-next-list");
  await app.keyboard.press("f5");
  await app.press("id:anchor-follow-remove:bilibili:legacy");
  await app.waitFor("id:anchor-follow-remove-dialog");
  await app.press("id:anchor-follow-remove-dialog-confirm");
  await app.waitFor("text:已取消关注 旧版主播");
  expect(app.shows("id:anchor-follow-open:bilibili:legacy")).toBe(false);

  await app.press("id:follow-test-release-list");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("list-released:6"),
  );
  expect(app.shows("id:anchor-follow-open:bilibili:legacy")).toBe(false);
}, 15_000);

test("取消关注失败会解除已被打断的刷新状态", async () => {
  const app = await openPage();

  await app.press("id:follow-tab-anchors");
  await app.waitFor("id:anchor-follow-open:bilibili:legacy");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("lists=1"),
  );

  await app.press("id:follow-test-hold-next-list");
  await app.keyboard.press("f5");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("lists=2"),
  );

  await app.press("id:follow-test-fail-remove");
  await app.press("id:anchor-follow-remove:bilibili:legacy");
  await app.waitFor("id:anchor-follow-remove-dialog");
  await app.press("id:anchor-follow-remove-dialog-confirm");
  await app.waitFor("text:取消关注失败：模拟取消失败");

  await app.keyboard.press("f5");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("lists=3"),
  );
}, 15_000);
