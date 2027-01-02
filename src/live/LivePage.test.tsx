import { expect, open, test } from "nsh/test";
import type { LiveSitePreferences } from "rlive-native";

const ALL_SITE_IDS = [
  "bilibili",
  "douyu",
  "huya",
  "douyin",
  "twitch",
  "youtube",
  "acfun",
];

function preferences(
  defaultSite: string,
  disabledSiteIds: string[],
): LiveSitePreferences {
  return { defaultSite, disabledSiteIds };
}

function settingsModule(read: () => Promise<LiveSitePreferences>, write: (siteId: string) => Promise<void> = async () => {}) {
  return {
    "rlive-native": {
      "Settings.getLiveSitePreferences": read,
      "Settings.setDefaultLiveSite": write,
      "ImageCache.source": async (url: string) => url,
    },
  };
}

async function openPage(
  modules: ReturnType<typeof settingsModule>,
  params?: Record<string, unknown>,
) {
  return open("./LivePage.test-entry.tsx", {
    modules,
    host: params === undefined ? undefined : { params },
    clock: {},
    platform: "windows",
    width: 1200,
    height: 800,
  });
}

async function openMobilePage(
  modules: ReturnType<typeof settingsModule>,
  params?: Record<string, unknown>,
) {
  return open("./LivePage.test-entry.tsx", {
    modules,
    host: params === undefined ? undefined : { params },
    clock: {},
    platform: "android",
    width: 411,
    height: 891,
  });
}

test("手机直播骨架在横竖屏保持实际卡片尺寸", async () => {
  const app = await openMobilePage(settingsModule(async () => preferences("bilibili", [])), { browseDelay: 2_000 });
  const skeleton = "id:live-browse-loading-card-0";
  const card = "id:live-room-card-bilibili-bilibili-1";
  await app.waitFor(skeleton);
  await app.setViewport(360, 780);
  const portrait = app.layout(skeleton);
  await app.setViewport(780, 360);
  const landscape = app.layout(skeleton);
  await app.clock!.fastForward(2_000);
  await app.waitFor(card);
  expect(app.layout(card)).toEqual(landscape);
  await app.setViewport(360, 780);
  expect(app.layout(card)).toEqual(portrait);
});

test("启动缓存先展示并与推荐请求并行，分类在列表出现后加载", async () => {
  const app = await openPage(
    settingsModule(async () => preferences("bilibili", [])),
    { cachedStartup: true, cacheDelay: 100, browseDelay: 1_000 },
  );
  const calls = () => app.texts().join("\n");

  await app.waitUntil(() => calls().includes("browse:bilibili::1"));
  expect(calls()).not.toContain("categories:bilibili");
  await app.clock!.fastForward(100);
  await app.waitFor("id:live-room-card-bilibili-cached");
  expect(app.shows("id:live-browse-loading")).toBe(false);
  await app.waitUntil(() => calls().includes("categories:bilibili"));

  await app.clock!.fastForward(1_000);
  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  expect(app.shows("id:live-room-card-bilibili-cached")).toBe(false);
}, 15_000);

test("启动缓存刷新失败时保留列表并可重试", async () => {
  const app = await openPage(
    settingsModule(async () => preferences("bilibili", [])),
    { cachedStartup: true, cacheDelay: 50, browseDelay: 100, failBrowseOnce: true },
  );
  const calls = () => app.texts().join("\n");

  await app.waitUntil(() => calls().includes("browse:bilibili::1"));
  await app.clock!.fastForward(50);
  await app.waitFor("id:live-room-card-bilibili-cached");
  await app.clock!.fastForward(50);
  await app.waitFor("id:live-browse-warning");
  expect(app.shows("id:live-room-card-bilibili-cached")).toBe(true);
  expect(calls()).toContain("推荐刷新失败");

  await app.press("id:live-browse-warning-retry");
  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  await app.waitFor("id:live-browse-warning", { state: "gone" });
}, 15_000);

test("推荐网络先完成时丢弃晚到的启动缓存", async () => {
  const app = await openPage(
    settingsModule(async () => preferences("bilibili", [])),
    { cachedStartup: true, cacheDelay: 200 },
  );

  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  await app.clock!.fastForward(200);
  await app.waitUntil(() => app.texts().join("\n").includes("browse:bilibili::1"));
  expect(app.shows("id:live-room-card-bilibili-cached")).toBe(false);
  expect(app.shows("id:live-room-card-bilibili-bilibili-1")).toBe(true);
}, 15_000);

test("推荐未完成时分类由有限延迟兜底加载", async () => {
  const app = await openPage(
    settingsModule(async () => preferences("bilibili", [])),
    { browseDelay: 2_000 },
  );
  const calls = () => app.texts().join("\n");

  await app.waitUntil(() => calls().includes("browse:bilibili::1"));
  expect(calls()).not.toContain("categories:bilibili");
  await app.clock!.fastForward(499);
  expect(calls()).not.toContain("categories:bilibili");
  await app.clock!.fastForward(1);
  await app.waitUntil(() => calls().includes("categories:bilibili"));
  expect(app.shows("id:live-browse-loading")).toBe(true);
}, 15_000);

test("分类在长会话中按需复查，加载期间保留已有目录", async () => {
  const app = await openPage(
    settingsModule(async () => preferences("bilibili", [])),
    { categoriesDelay: 5_000 },
  );
  const calls = () => app.texts().join("\n");
  const categoryCalls = () => calls().match(/categories:bilibili/g)?.length ?? 0;

  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  await app.clock!.fastForward(50);
  await app.waitUntil(() => categoryCalls() === 1);
  await app.clock!.fastForward(5_000);
  await app.waitFor("id:live-category-open");
  expect(categoryCalls()).toBe(1);

  await app.clock!.fastForward(30 * 60_000);
  await app.keyboard.press("f5");
  await app.waitUntil(() => calls().match(/browse:bilibili::1/g)?.length === 2);
  expect(categoryCalls()).toBe(1);

  await app.clock!.fastForward(31 * 60_000);
  await app.press("id:live-category-open");
  await app.waitUntil(() => categoryCalls() === 2);
  await app.waitFor("id:live-catalog-option-game-strategy");
  await app.clock!.fastForward(5_000);
  await app.press("id:live-catalog-option-game-strategy");
  await app.waitFor("id:live-category-catalog", { state: "gone" });

  await app.clock!.fastForward(60_000);
  await app.press("id:live-category-open");
  await app.waitFor("id:live-category-catalog-list");
  expect(categoryCalls()).toBe(2);
}, 15_000);

test("手机直播搜索和两项筛选同排且与分类栏等高，最近搜索可直接操作", async () => {
  const app = await open("./LivePage.test-entry.tsx", {
    modules: settingsModule(async () => preferences("bilibili", [])),
    storage: { live_search_history: '["原神","英雄联盟"]' },
    keyboardHeight: 300,
    clock: {},
    reducedMotion: true,
    platform: "android",
    width: 360,
    height: 891,
  });

  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  const category = app.layout("id:live-category-bar")!;
  const chip = app.layout("id:live-category-recommend")!;
  await app.press("id:live-search-open");
  await app.waitFor("id:live-search-history");

  const search = app.layout("role:search[直播搜索]")!;
  const history = app.layout("id:live-search-history")!;
  expect(search.x).toBeGreaterThanOrEqual(0);
  expect(search.x + search.width).toBeLessThanOrEqual(360);
  expect(search).toMatchObject({ y: category.y, height: category.height });
  expect(history.y).toBeGreaterThanOrEqual(search.y + search.height);
  expect(Math.abs(history.width - search.width)).toBeLessThanOrEqual(2);

  const reuse = app.layout("label:复用最近搜索 原神")!;
  const remove = app.layout("label:删除最近搜索 原神")!;
  expect(app.layout("label:清空最近搜索")).toMatchObject({ x: remove.x, width: 48, height: 48 });
  expect(reuse.height).toBeGreaterThanOrEqual(48);
  expect(remove).toMatchObject({ width: 48, height: 48 });
  expect(reuse.x + reuse.width).toBeLessThanOrEqual(remove.x);
  expect(app.spanStyle("label:复用最近搜索 原神 >> text:原神").fontSize).toBe(16);

  app.onDialog(() => null);
  await app.press("label:清空最近搜索");
  expect(app.dialogs()[0]).toMatchObject({ title: "清空最近搜索？", buttons: ["取消", "清空"] });
  await app.waitFor("id:live-search-history");
  expect(app.storage().live_search_history).toBe('["原神","英雄联盟"]');
  await app.press("label:删除最近搜索 英雄联盟");
  await app.waitFor("label:复用最近搜索 英雄联盟", { state: "gone" });
  expect(app.shows("label:复用最近搜索 原神")).toBe(true);

  await app.press("label:复用最近搜索 原神");
  await app.waitFor("id:live-search-history", { state: "gone" });
  await app.waitUntil(() => app.texts().join("\n").includes("browse:bilibili:原神:1"));
  expect(app.value("id:live-search-input")).toBe("原神");
  await app.setKeyboardHeight(0);
  await app.waitFor("id:live-room-list");
  expect(app.layout("id:live-room-list")!.y).toBeGreaterThanOrEqual(search.y + search.height + 8);

  const scope = app.layout("id:live-search-scope")!;
  const status = app.layout("id:live-search-status-filter")!;
  const clear = app.layout("id:live-search-clear")!;
  const submit = app.layout("id:live-search-submit")!;
  const field = app.layout("id:live-search-frame")!;
  const row = app.layout("role:search[直播搜索]")!;
  expect(app.shows("id:live-direct-submit")).toBe(false);
  for (const control of [field, scope, status, clear, submit]) {
    expect(control).toMatchObject({ y: row.y + chip.y - category.y, height: chip.height });
  }
  expect(app.layout("id:live-search-input")!.width).toBeGreaterThan(80);
  expect(field.x + field.width).toBeLessThanOrEqual(scope.x);
  expect(scope.x + scope.width).toBeLessThanOrEqual(status.x);
  expect(status.x + status.width).toBeLessThanOrEqual(search.x + search.width);
  expect(clear.x + clear.width).toBeLessThanOrEqual(submit.x);
  expect(submit.x + submit.width).toBeLessThanOrEqual(field.x + field.width);

  await app.press("id:live-search-scope");
  await app.waitFor("role:option[主播]");
  expect(app.layout("role:option[主播]")!.height).toBeGreaterThanOrEqual(48);
  expect(app.spanStyle("role:option[主播] >> text:主播").fontSize).toBe(16);
  await app.press("role:option[主播]");
  await app.waitFor("role:option[主播]", { state: "gone" });
  await app.press("id:live-search-status-filter");
  await app.press("role:option[未开播]");
  await app.waitFor("role:option[未开播]", { state: "gone" });
  expect(app.shows("label:搜索范围，当前 主播")).toBe(true);
  expect(app.shows("label:直播状态筛选，当前 未开播")).toBe(true);
  expect(app.shows("id:live-search-scope >> text:主播")).toBe(true);
  expect(app.shows("id:live-search-status-filter >> text:未开播")).toBe(true);
  expect(app.layout("role:search[直播搜索]")).toMatchObject({ height: category.height, width: search.width });
}, 15_000);

test("桌面搜索结果与搜索栏保持间距", async () => {
  const app = await openPage(settingsModule(async () => preferences("bilibili", [])), { hot: true });
  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  await app.press("id:live-search-open");
  await app.type("id:live-search-input", "游戏");
  await app.press("id:live-search-submit");
  await app.waitUntil(() => app.texts().join("\n").includes("browse:bilibili:游戏:1"));

  const search = app.layout("role:search[直播搜索]")!;
  const results = app.layout("id:live-room-list")!;
  expect(results.y - (search.y + search.height)).toBeGreaterThanOrEqual(12);
}, 15_000);

test("手机长按房间打开操作菜单，不进入播放器", async () => {
  const app = await openMobilePage(settingsModule(async () => preferences("bilibili", [])));
  const card = "id:live-room-card-bilibili-bilibili-1";
  await app.waitFor(card);
  await app.longPress(card);
  await app.waitFor("text:复制房间号");
  await app.press("text:复制房间号");
  await app.waitFor("text:复制房间号请求已发送，请确认剪贴板内容。");
  expect(app.shows(card)).toBe(true);
  expect(app.shows("id:live-room")).toBe(false);
}, 15_000);

test("Android 直播主页明暗切换时与外壳使用相同底色", async () => {
  const app = await openMobilePage(settingsModule(async () => preferences("bilibili", [])), { followSystemTheme: true });
  await app.waitFor("id:live-browse-page");
  const background = (id: string) => app.viewStyle(`id:${id}`)?.backgroundColor;
  await app.setColorScheme("light");
  const light = background("live-test-shell");
  expect(background("live-browse-page")).toBe(light);
  await app.setColorScheme("dark");
  const dark = background("live-test-shell");
  expect(dark).not.toBe(light);
  expect(background("live-browse-page")).toBe(dark);
});

test("手机窄屏保留两列、两行标题和独立的触屏入口", async () => {
  const app = await openMobilePage(settingsModule(async () => preferences("bilibili", [])));
  await app.setViewport(360, 780);
  const card = "id:live-room-card-bilibili-bilibili-1";
  await app.waitFor(card);
  expect(app.layout(card)!.width).toBeGreaterThan(150);
  expect(app.layout(card)!.width).toBeLessThan(165);
  expect(app.spanStyle("id:live-category-recommend >> text:推荐").fontSize).toBe(14);
  expect(app.layout(card + " >> text:B站 直播 1")!.height).toBe(36);
  expect(app.spanStyle(card + " >> text:B站 直播 1")).toMatchObject({ fontSize: 13, fontWeight: 500, lineHeight: 17.875 });
  expect(app.spanStyle(card + " >> text:B站 主播")).toMatchObject({ fontSize: 12, fontWeight: 400, lineHeight: 16 });
  expect(app.layout("id:live-category-bar")!.height).toBe(40);
  expect(app.layout("id:live-category-recommend")!.height).toBe(32);
  expect(app.layout("id:live-category-recommend")!.width).toBeLessThan(80);
  expect(app.layout("id:live-category-open")).toMatchObject({ width: 40, height: 40 });
  expect(app.layout("id:live-search-open")).toMatchObject({ width: 48, height: 48 });
  await app.press("id:live-search-open");
  expect(app.layout("id:live-search-back")).toMatchObject({ width: 48, height: 48 });
});

test("手机滚动条只出现在正文列表", async () => {
  const app = await openMobilePage(
    settingsModule(async () => preferences("bilibili", [])),
    { infinite: true },
  );
  await app.waitFor("id:live-room-list");
  const categoryBar = app.layout("id:live-category-bar")!;
  const list = app.layout("id:live-room-list")!;
  const scrollbar = app.layout("label:直播列表滚动条")!;
  expect(list.y).toBeGreaterThanOrEqual(categoryBar.y + categoryBar.height);
  expect(scrollbar.y).toBeGreaterThanOrEqual(list.y - 1);
  expect(scrollbar.y + scrollbar.height).toBeLessThanOrEqual(list.y + list.height + 1);
  expect(Math.abs(scrollbar.x + scrollbar.width - (list.x + list.width))).toBeLessThanOrEqual(1);
});

test("手机横屏键盘弹出时保留搜索动作，收起后恢复平台栏和输入", async () => {
  const app = await open("./LivePage.test-entry.tsx", {
    modules: settingsModule(async () => preferences("bilibili", [])),
    platform: "android", width: 780, height: 360, fontScale: 1.3, reducedMotion: true,
  });
  await app.waitFor("id:live-search-open");
  await app.press("id:live-search-open");
  await app.setKeyboardHeight(240);
  await app.type("id:live-search-input", "游戏");
  const field = app.layout("id:live-search-input")!;
  expect(app.shows("id:live-site-bilibili")).toBe(false);
  for (const action of ["live-search-back", "live-search-submit", "live-search-scope", "live-search-status-filter"]) {
    const bounds = app.layout("id:" + action)!;
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(120);
    expect(bounds.y).toBeLessThan(field.y + field.height);
  }
  await app.setKeyboardHeight(0);
  await app.waitFor("id:live-site-bilibili");
  expect(app.value("id:live-search-input")).toBe("游戏");
  await app.setViewport(320, 780);
  const row = app.layout("id:live-search-frame")!;
  expect(app.layout("id:live-search-input")!.width).toBeGreaterThanOrEqual(48);
  for (const id of ["live-search-scope", "live-search-status-filter"]) {
    const bounds = app.layout("id:" + id)!;
    expect(bounds).toMatchObject({ y: row.y, height: 32, clipped: false });
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
  }
});

test("手机横屏搜索显示自动续载尾部，竖屏保持列表滚动", async () => {
  const app = await openMobilePage(settingsModule(async () => preferences("bilibili", [])), { infinite: true });
  await app.setViewport(780, 360);
  await app.waitFor("id:live-search-open");
  await app.press("id:live-search-open");
  await app.type("id:live-search-input", "游戏");
  await app.press("id:live-search-submit");
  await app.waitFor("id:live-room-list");
  expect(app.texts()).toContain("继续滚动加载更多直播");
  await app.setViewport(360, 780);
  expect(app.shows("id:live-search-page-prev")).toBe(false);
});

test("手机大字号分类目录按可用宽度重排，旋转后同组可显示更多列", async () => {
  const app = await open("./LivePage.test-entry.tsx", {
    modules: settingsModule(async () => preferences("bilibili", [])),
    host: { params: { categoryNames: Array.from({ length: 42 }, (_, index) => "游戏分类" + index) } },
    platform: "android", width: 360, height: 780, fontScale: 1.3, reducedMotion: true,
  });
  await app.waitFor("id:live-category-open");
  await app.press("id:live-category-open");
  const first = "id:live-catalog-option-game-1";
  const fourth = "id:live-catalog-option-game-4";
  await app.waitFor(fourth);
  expect(app.layout("id:live-category-close")).toMatchObject({ width: 48, height: 48 });
  expect(app.layout(fourth)!.y).toBeGreaterThan(app.layout(first)!.y);
  await app.setViewport(780, 360);
  await app.waitUntil(() => app.layout(fourth)?.y === app.layout(first)?.y);
  expect(app.layout(fourth)!.x).toBeGreaterThan(app.layout(first)!.x);
});

test("手机关闭分类面板保留推荐，选择分类后收起面板并更新列表", async () => {
  const app = await openMobilePage(settingsModule(async () => preferences("bilibili", [])));
  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  await app.press("id:live-category-open");
  await app.waitFor("id:live-category-close");
  await app.press("id:live-category-close");
  await app.waitFor("id:live-category-catalog", { state: "gone" });
  expect(app.shows("id:live-room-card-bilibili-bilibili-1")).toBe(true);
  await app.press("id:live-category-open");
  await app.waitFor("id:live-catalog-option-game-strategy");
  expect(app.texts().join("\n").match(/categories:bilibili/g)).toHaveLength(1);
  await app.press("id:live-catalog-option-game-strategy");
  await app.waitFor("id:live-category-catalog", { state: "gone" });
  await app.waitUntil(() => app.texts().join("\n").includes("category:bilibili:strategy:1"));
}, 15_000);

test("手机结果区横滑切换启用平台，首尾不循环", async () => {
  const app = await openMobilePage(settingsModule(async () =>
    preferences("bilibili", ALL_SITE_IDS.filter((site) => site !== "bilibili" && site !== "douyu")),
  ));
  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  await app.waitFor("id:live-swipe-area");

  await app.dragAndHold("id:live-swipe-area", { x: -36, y: 0 });
  expect(app.layout("id:live-swipe-preview-douyu")).not.toBeNull();
  expect(app.enabled("id:live-swipe-preview-douyu")).toBe(false);
  expect(app.accessibility("id:live-site-bilibili")?.selected).toBe(true);
  await app.wait(150);
  await app.drop();
  await app.waitUntil(() => app.layout("id:live-swipe-preview-douyu") === null);
  expect(app.texts().join("\n")).not.toContain("browse:douyu::1");
  expect(app.dialogs().length).toBe(0);

  await app.drag("id:live-swipe-area", { x: -160, y: 0 });
  await app.waitFor("id:live-room-card-douyu-douyu-1");
  expect(app.accessibility("id:live-site-douyu")?.selected).toBe(true);

  await app.drag("id:live-swipe-area", { x: -160, y: 0 });
  await app.waitUntil(() => app.layout("id:live-room-card-bilibili-bilibili-1") === null);
  expect(app.accessibility("id:live-site-douyu")?.selected).toBe(true);
  expect(app.accessibility("id:live-site-bilibili")?.selected).toBe(false);

  await app.drag("id:live-swipe-area", { x: 0, y: -120 });
  await app.wait(100);
  expect(app.accessibility("id:live-site-douyu")?.selected).toBe(true);

  await app.dragAndHold("id:live-swipe-area", { x: 280, y: 0 });
  expect(app.layout("id:live-room-card-bilibili-bilibili-1")).not.toBeNull();
  expect(app.enabled("id:live-room-card-bilibili-bilibili-1")).toBe(false);
  expect(app.accessibility("id:live-site-douyu")?.selected).toBe(true);
  await app.drop();
  await app.waitUntil(() => app.accessibility("id:live-site-bilibili")?.selected === true);
  expect(app.enabled("id:live-room-card-bilibili-bilibili-1")).toBe(true);
}, 20_000);

test("进房加载期间顶部不显示标题和直播间信息，加载完成后显示平台资料", async () => {
  const app = await openPage(settingsModule(async () => preferences("bilibili", [])), {
    hot: true, openDelay: 3000,
  });
  const hud = "id:live-player-hud";
  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  await app.press("id:live-room-card-bilibili-bilibili-1");
  await app.waitFor("id:live-room-loading");
  expect(app.shows("id:live-room-title")).toBe(false);
  expect(app.texts()).not.toContain("B站 直播 1");
  expect(app.shows(hud + " >> text:B站 主播")).toBe(false);
  expect(app.shows(hud + " >> label:B站房间号：bilibili-1")).toBe(false);
  expect(app.shows(hud + " >> label:当前热度：1.2万 人观看")).toBe(false);
  expect(app.enabled("id:live-room-more-actions")).toBe(false);
  await app.clock!.fastForward(3000);
  expect(app.texts()).toContain("B站 房间 bilibili-1");
  expect(app.shows(hud + " >> text:B站 主播")).toBe(true);
  expect(app.shows(hud + " >> label:B站房间号：bilibili-1")).toBe(true);
  expect(app.shows(hud + " >> label:当前热度：1.2万 人观看")).toBe(false);
});

test("大厅只显示启用平台，初始请求与进房都使用启用站点", async () => {
  let settingsReads = 0;
  const app = await openPage(
    settingsModule(async () => {
      settingsReads += 1;
      return preferences("douyu", ["twitch", "huya", "acfun"]);
    }),
  );

  await app.waitFor("id:live-room-card-douyu-douyu-1");
  expect(app.shows("id:live-site-twitch")).toBe(false);
  expect(app.shows("id:live-site-huya")).toBe(false);
  expect(app.shows("id:live-site-acfun")).toBe(false);
  expect(app.shows("id:live-site-youtube")).toBe(true);
  expect(app.shows("id:live-site-douyu")).toBe(true);
  expect(app.accessibility("id:live-site-douyu")?.selected).toBe(true);

  let calls = app.texts().join("\n");
  expect(calls).toContain("browse:douyu:");
  expect(settingsReads).toBe(1);
  expect(calls).not.toContain("browse:twitch:");
  expect(calls).not.toContain("browse:huya:");
  expect(calls).not.toContain("browse:acfun:");

  await app.press("id:live-site-youtube");
  await app.waitFor("id:live-room-card-youtube-youtube-1");
  expect(app.accessibility("id:live-site-youtube")?.selected).toBe(true);
  calls = app.texts().join("\n");
  expect(calls).toContain("browse:youtube:");
  expect(settingsReads).toBe(1);

  await app.press("id:live-room-card-youtube-youtube-1");
  await app.waitFor("id:live-room");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("open:youtube:youtube-1"),
  );
}, 15_000);

test("直播卡片悬停或聚焦时预取，离开、右键和进房时取消", async () => {
  const app = await openPage(
    settingsModule(async () =>
      preferences("bilibili", [
        "douyu",
        "huya",
        "douyin",
        "twitch",
        "youtube",
        "acfun",
      ]),
    ),
    { hot: true, prefetch: true },
  );
  const card = "id:live-room-card-bilibili-bilibili-1";
  const calls = () => app.texts().join("\n");
  const count = (event: string) => calls().split(event).length - 1;
  const scheduleEvent = "prefetch:schedule:bilibili:bilibili-1";
  const cancelEvent = "prefetch:cancel:bilibili:bilibili-1";

  await app.waitFor(card);
  for (let step = 0; step < 40 && count(scheduleEvent) === 0; step++) {
    await app.keyboard.press("tab");
  }
  expect(count(scheduleEvent)).toBeGreaterThan(0);
  await app.keyboard.press("tab");
  await app.waitUntil(() => count(cancelEvent) > 0);

  const hoveredSchedules = count(scheduleEvent);
  await app.hover(card);
  await app.waitUntil(() => count(scheduleEvent) > hoveredSchedules);
  const hoveredCancels = count(cancelEvent);
  await app.hover("id:live-search-open");
  await app.waitUntil(() => count(cancelEvent) > hoveredCancels);

  const menuSchedules = count(scheduleEvent);
  await app.hover(card);
  await app.waitUntil(() => count(scheduleEvent) > menuSchedules);
  const menuCancels = count(cancelEvent);
  await app.rightClick(card);
  await app.waitUntil(() => count(cancelEvent) > menuCancels);
  await app.waitFor("text:复制房间号");
  await app.keyboard.press("escape");
  await app.waitFor("text:复制房间号", { state: "gone" });
  await app.hover("id:live-search-open");

  const pressedSchedules = count(scheduleEvent);
  await app.hover(card);
  await app.waitUntil(() => count(scheduleEvent) > pressedSchedules);
  const backgroundCancel = "prefetch:cancel:*";
  const pressedCancels = count(backgroundCancel);
  await app.press(card);
  await app.waitUntil(() => calls().includes("open:bilibili:bilibili-1"));
  expect(calls()).toContain("prefetch:retain:bilibili:bilibili-1");
  await app.waitUntil(() => count(backgroundCancel) > pressedCancels);
  const events = calls();
  expect(events.indexOf("prefetch:retain:bilibili:bilibili-1")).toBeLessThan(
    events.lastIndexOf(backgroundCancel),
  );
}, 20_000);

test("直播悬停预览与封面对齐，首帧和媒体时钟推进都确认后才露出画面", async () => {
  const app = await openPage(settingsModule(async () => preferences("bilibili", [])), { preview: true });
  const first = "id:live-room-cover-bilibili-bilibili-1";
  const second = "id:live-room-cover-bilibili-bilibili-2";
  const video = "id:live-room-preview-video";
  const loading = "id:live-room-preview-loading";
  const poster = (room: number) => app.viewStyle(`id:live-room-poster-bilibili-bilibili-${room}`)?.opacity;
  const progress = (currentTime: number) => app.nativeEvent(video, "progress", { currentTime, duration: 0 });

  await app.waitFor(first);
  await app.hover(first);
  await app.clock!.fastForward(300);
  expect(app.layout(loading)).toBeNull();
  await app.waitFor(loading);
  expect(app.layout(video)).toBeNull();
  const cover = app.layout(first)!;
  const spinner = app.layout(loading)!;
  expect(Math.abs(spinner.x + spinner.width / 2 - cover.x - cover.width / 2)).toBeLessThan(1);
  expect(Math.abs(spinner.y + spinner.height / 2 - cover.y - cover.height / 2)).toBeLessThan(1);
  await app.waitFor(video);
  expect(app.layout(video)).toEqual(app.layout(first));
  expect(app.viewStyle(video)?.cornerRadii).toEqual(app.viewStyle(first)?.cornerRadii);
  expect(app.viewStyle(video)?.effectiveOpacity).toBe(1);
  expect(poster(1)).toBe(1);
  await app.nativeEvent(video, "load", { duration: 0, size: { width: 1280, height: 720 } });
  await app.nativeEvent(video, "firstFrame", {});
  await progress(5);
  await progress(5);
  expect(app.shows(loading)).toBe(true);
  expect(poster(1)).toBe(1);
  await progress(5.25);
  expect(app.layout(loading)).toBeNull();
  expect(poster(1)).toBe(0);

  await app.hover(second);
  expect(poster(1)).toBe(1);
  expect(app.layout(video)).toBeNull();
  await app.waitFor(video);
  expect(app.layout(video)).toEqual(app.layout(second));
  expect(app.texts().join("\n")).toContain("close:preview:bilibili-1");
  await progress(0);
  await progress(0.25);
  expect(poster(2)).toBe(1);
  expect(app.shows(loading)).toBe(true);
  await app.nativeEvent(video, "firstFrame", {});
  expect(app.layout(loading)).toBeNull();
  expect(poster(2)).toBe(0);

  await app.clock!.fastForward(12_001);
  expect(app.layout(video)).toBeNull();
  expect(poster(2)).toBe(1);
  expect(app.texts().join("\n")).toContain("close:preview:bilibili-2");

  await app.hover(first);
  await app.waitFor(loading);
  await app.hover("id:live-search-open");
  expect(app.layout(loading)).toBeNull();
  await app.clock!.fastForward(500);
  expect(app.layout(video)).toBeNull();
}, 15_000);

test("桌面 Escape 先关闭房间操作，再返回原搜索页和直播列表", async () => {
  const app = await openPage(settingsModule(async () => preferences("bilibili", [])));
  await app.waitFor("id:live-search-open");
  await app.press("id:live-search-open");
  await app.type("id:live-search-input", "测试");
  await app.press("id:live-search-submit");
  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  await app.press("id:live-room-card-bilibili-bilibili-1");
  await app.waitUntil(() => app.enabled("id:live-room-more-actions"));
  await app.press("id:live-room-more-actions");
  await app.waitFor("id:live-room-more-actions-menu");
  await app.keyboard.press("escape");
  await app.waitFor("id:live-room-more-actions-menu", { state: "gone" });
  expect(app.shows("id:live-room-page")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:live-search-input");
  expect(app.value("id:live-search-input")).toBe("测试");
  await app.keyboard.press("escape");
  await app.waitFor("id:live-search-open");
}, 15_000);

test("直播栈保留滚动位置，后台不响应刷新，系统返回后恢复刷新", async () => {
  const app = await openPage(settingsModule(async () => preferences("bilibili", [])), { infinite: true });
  const calls = () => app.texts().join("\n").split("browse:bilibili::1").length - 1;
  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  await app.scroll("id:live-room-list", 620);
  const card = "id:live-room-card-bilibili-bilibili-21";
  await app.waitFor(card);
  const before = app.layout(card)!;
  await app.press(card);
  await app.waitFor("id:live-room-page");
  await app.keyboard.press("f5");
  expect(calls()).toBe(1);
  await app.back();
  await app.waitFor(card);
  expect(app.layout(card)?.y).toBe(before.y);
  expect(app.shows("id:live-room-page")).toBe(false);
  expect(calls()).toBe(1);
  await app.keyboard.press("f5");
  await app.waitUntil(() => calls() === 2);
});

test("直播结果滚动时取消预取", async () => {
  const app = await openPage(
    settingsModule(async () =>
      preferences("bilibili", [
        "douyu",
        "huya",
        "douyin",
        "twitch",
        "youtube",
        "acfun",
      ]),
    ),
    { hot: true, infinite: true, prefetch: true },
  );
  const card = "id:live-room-card-bilibili-bilibili-1";
  const calls = () => app.texts().join("\n");

  await app.waitFor(card);
  await app.hover(card);
  await app.waitUntil(() =>
    calls().includes("prefetch:schedule:bilibili:bilibili-1"),
  );
  await app.scroll("id:live-room-list", 200);
  await app.waitUntil(() => calls().includes("prefetch:cancel:*"));
}, 15_000);

test("Twitch 和 YouTube 直播封面通过原生代理客户端请求", async () => {
  const cover = "https://i.ytimg.com/vi/example/hqdefault.jpg";
  const requests: string[] = [];
  const modules = settingsModule(async () => preferences("twitch", []));
  const app = await openPage({
    "rlive-native": {
      ...modules["rlive-native"],
      "ImageCache.source": async (url: string) => {
        requests.push(url);
        return url;
      },
    },
  }, { cover });

  await app.waitUntil(() => requests.includes(cover));
  requests.length = 0;
  await app.press("id:live-site-youtube");
  await app.waitFor("id:live-room-card-youtube-youtube-1");
  await app.waitUntil(() => requests.includes(cover));
});

test("Twitch 长分类名撑开整个标签，悬停和键盘切换时相邻标签不重叠", async () => {
  const categoryNames = [
    "Grand Theft Auto V", "World of Warcraft", "League of Legends", "Counter-Strike 2",
    "Tom Clancy's Rainbow Six Siege", "Escape from Tarkov", "The Legend of Zelda: Tears of the Kingdom",
  ];
  const app = await open("./LivePage.test-entry.tsx", {
    modules: settingsModule(async () => preferences("twitch", [])),
    host: { params: { categoryNames } },
    platform: "windows",
    width: 960,
    height: 600,
  });
  const first = "id:live-category-chip-game-1";
  const second = "id:live-category-chip-game-2";
  const last = `id:live-category-chip-game-${categoryNames.length}`;
  await app.waitFor(first);
  const chip = app.layout(first)!;
  const bar = app.layout("id:live-category-bar")!;
  expect(bar.height).toBe(40);
  expect(chip.height).toBe(28);
  expect(chip.y - bar.y).toBe(6);
  expect(app.layout("id:live-room-list")!.y - bar.y - bar.height).toBe(12);
  const next = app.layout(second)!;
  const label = app.layout(`${first}-label`)!;
  expect(label.x).toBeGreaterThan(chip.x);
  expect(label.x + label.width).toBeLessThan(chip.x + chip.width);
  expect(chip.width).toBeGreaterThan(app.layout("id:live-category-recommend")!.width);
  expect(chip.x + chip.width).toBeLessThan(next.x);
  expect(app.layout(last)?.clipped).toBe(true);
  await app.hover(first);
  expect(app.layout(first)).toEqual(chip);
  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("right");
  await app.waitUntil(() => app.accessibility(first)?.selected === true);
  await app.keyboard.press("end");
  await app.waitUntil(() => app.accessibility(last)?.selected === true);
  expect(app.layout(last)?.clipped).toBe(false);
});

test("仅启用 B站时可直接浏览、搜索、分类并用房间链接进房", async () => {
  const app = await openPage(
    settingsModule(async () =>
      preferences("bilibili", [
        "douyu",
        "huya",
        "douyin",
        "twitch",
        "youtube",
        "acfun",
      ]),
    ),
    { hot: true },
  );

  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  const titleStyle = app.spanStyle("id:live-room-card-bilibili-bilibili-1 >> text:B站 直播 1");
  expect(titleStyle.fontSize).toBe(13);
  expect(titleStyle.fontWeight).toBe(500);
  expect(titleStyle.lineHeight).toBe(17.875);
  expect(titleStyle.fontFamily).toBe(
    "Geist, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', ui-sans-serif, system-ui, sans-serif",
  );
  expect(app.texts()).toContain("1.2万");
  expect(app.spanStyle("id:live-room-audience-bilibili-bilibili-1 >> text:1.2万").fontSize).toBe(12);
  expect(app.spanStyle("id:live-room-card-bilibili-bilibili-1 >> text:B站 主播").lineHeight).toBe(16);
  expect(app.texts()).not.toContain("1.2万 人观看");
  expect(app.accessibility("id:live-room-card-bilibili-bilibili-1")?.name).toContain("热度 1.2万");
  expect(app.shows("id:live-site-bilibili")).toBe(true);
  expect(app.texts().join("\n")).toContain("browse:bilibili::1");
  expect(app.shows("id:live-search-input")).toBe(false);

  await app.press("id:live-search-open");
  await app.waitFor("id:live-search-input");
  await app.type("id:live-search-input", "原神");
  await app.press("id:live-search-submit");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("browse:bilibili:原神:1"),
  );

  await app.press("id:live-search-back");
  await app.waitFor("id:live-category-chip-game-0");
  await app.keyboard.press("tab");
  await app.keyboard.press("right");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("category:bilibili:0:1"),
  );
  expect(app.accessibility("id:live-category-chip-game-0")?.selected).toBe(true);
  expect(app.shows("id:live-category-open >> text:全部分类")).toBe(true);
  await app.press("id:live-category-open");
  await app.waitFor("id:live-category-catalog");
  const strategy = "id:live-catalog-option-game-strategy";
  const picture = "id:live-catalog-image-game-strategy";
  await app.waitFor(picture);
  const bounds = app.layout(strategy);
  expect(app.layout(picture)?.width).toBe(40);
  expect(app.shows("id:live-catalog-icon-game-strategy")).toBe(false);
  expect(app.layout("id:live-catalog-icon-game-0")?.width).toBe(20);
  await app.failImages("https://example.test/category.png");
  await app.waitFor(picture, { state: "gone" });
  expect(app.layout("id:live-catalog-icon-game-strategy")?.width).toBe(20);
  expect(app.layout(strategy)).toEqual(bounds);
  await app.press("id:live-catalog-option-game-strategy");
  await app.waitUntil(() => app.texts().join("\n").includes("category:bilibili:strategy:1"));
  expect(app.accessibility("id:live-category-chip-game-strategy")?.selected).toBe(true);

  await app.press("id:live-category-recommend");
  await app.press("id:live-search-open");
  await app.waitFor("id:live-search-input");
  await app.clear("id:live-search-input");
  await app.type(
    "id:live-search-input",
    "https://live.bilibili.com/23058?from=share",
  );
  await app.waitFor("id:live-room");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("open:bilibili:23058"),
  );

  await app.press("id:live-back");
  await app.waitFor("id:live-search-input");
  await app.clear("id:live-search-input");
  await app.type("id:live-search-input", "https://example.com/live/23058");
  await app.submit("id:live-search-input");
  await app.waitFor("id:live-direct-error");
  const calls = app.texts().join("\n");
  expect(calls).toContain("请输入受支持的直播间链接。");
  expect(calls).not.toContain("open:bilibili:https");
}, 20_000);

test("桌面窗口放大和还原后分类栏与直播卡片铺满浏览区", async () => {
  const app = await openPage(settingsModule(async () => preferences("bilibili", [])), { infinite: true });
  await app.waitFor("id:live-category-bar");
  for (const [width, height, columns] of [[1200, 800, 5], [1920, 1080, 6], [960, 600, 4]]) {
    await app.setViewport(width, height);
    const card = `id:live-room-card-bilibili-bilibili-${columns}`;
    await app.waitFor(card);
    const page = app.layout("id:live-browse")!;
    const list = app.layout("id:live-room-list")!;
    const rightmost = app.layout(card)!;
    const rightEdge = page.x + page.width;
    expect(app.layout("id:live-category-bar")).toMatchObject({ x: page.x, width: page.width });
    expect(list.x - page.x).toBe(20);
    expect(list.x + list.width).toBe(rightEdge);
    expect(Math.abs(rightEdge - rightmost.x - rightmost.width - 30)).toBeLessThanOrEqual(1);
  }
});

test("推荐滚到末尾自动追加，切分类后续载失败可重试，刷新从首屏开始", async () => {
  const app = await openPage(settingsModule(async () => preferences("bilibili", [])), { infinite: true });
  const calls = () => app.texts().join("\n");

  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  const page = app.layout("id:live-browse")!;
  const list = app.layout("id:live-room-list")!;
  const scrollbar = app.layout("label:直播列表滚动条")!;
  const rightmost = app.layout("id:live-room-card-bilibili-bilibili-5")!;
  expect(Math.abs(list.x + list.width - (page.x + page.width))).toBeLessThanOrEqual(1);
  expect(Math.abs(scrollbar.x + scrollbar.width - (list.x + list.width))).toBeLessThanOrEqual(1);
  expect(rightmost.x + rightmost.width).toBeLessThanOrEqual(scrollbar.x);
  expect(app.shows("id:live-search-page-next")).toBe(false);
  expect(calls()).not.toContain("browse:bilibili::2");
  await app.scroll("id:live-room-list", 2500);
  await app.waitUntil(() => calls().includes("browse:bilibili::2"));
  await app.waitFor("id:live-room-card-bilibili-bilibili-61");
  await app.scroll("id:live-room-list", 2500);
  await app.waitFor("没有更多直播");
  expect(calls().match(/browse:bilibili::2/g)).toHaveLength(1);
  expect(calls()).not.toContain("browse:bilibili::3");
  await app.scroll("id:live-room-list", -5000);
  await app.waitFor("id:live-room-card-bilibili-bilibili-1");

  await app.press("id:live-category-chip-game-0");
  await app.waitUntil(() => calls().includes("category:bilibili:0:1"));
  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  await app.scroll("id:live-room-list", 2500);
  await app.waitFor("id:live-feed-retry");
  expect(calls().match(/category:bilibili:0:2/g)).toHaveLength(1);
  await app.press("id:live-feed-retry");
  await app.waitFor("id:live-room-card-bilibili-bilibili-61");
  expect(calls().match(/category:bilibili:0:2/g)).toHaveLength(2);

  expect(app.shows("id:live-refresh")).toBe(false);
  await app.keyboard.press("f5");
  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  expect(calls().match(/category:bilibili:0:1/g)).toHaveLength(2);
}, 20_000);

test("列表续载时尾部转圈，不显示静态加载文案", async () => {
  const app = await openPage(
    settingsModule(async () => preferences("bilibili", [])),
    { infinite: true, appendDelay: 60_000 },
  );
  const calls = () => app.texts().join("\n");

  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  await app.scroll("id:live-room-list", 2500);
  await app.waitUntil(() => calls().includes("browse:bilibili::2"));
  await app.waitFor("id:live-feed-loading");
  expect(app.accessibility("id:live-feed-loading")?.role).toBe("progressbar");
  expect(app.accessibility("id:live-feed-loading")?.name).toBe("正在加载更多直播");
  expect(app.texts()).not.toContain("正在加载更多直播");
  await app.clock!.fastForward(60_000);
  await app.waitFor("id:live-room-card-bilibili-bilibili-61");
  await app.waitFor("id:live-feed-loading", { state: "gone" });
}, 15_000);

test("重试读取平台设置、分类横栏和全部分类时用转圈等待，不显示静态文案", async () => {
  let settingsReads = 0;
  let finishRead!: (value: LiveSitePreferences) => void;
  const app = await openPage(
    settingsModule(async () => {
      settingsReads += 1;
      if (settingsReads === 1) throw new Error("settings_unavailable");
      return new Promise<LiveSitePreferences>((resolve) => { finishRead = resolve; });
    }),
    { categoriesDelay: 5_000 },
  );
  const calls = () => app.texts().join("\n");

  await app.waitFor("id:live-sites-error");
  const retry = app.press("id:live-sites-retry");
  await app.waitUntil(() => settingsReads === 2);
  await app.waitFor("id:live-sites-loading");
  expect(app.accessibility("id:live-sites-loading")?.role).toBe("progressbar");
  expect(app.accessibility("id:live-sites-loading")?.name).toBe("正在读取直播平台设置");
  expect(app.texts()).not.toContain("正在读取直播平台设置");
  expect(app.texts()).not.toContain("请稍候。");
  expect(calls()).not.toContain("categories:");

  finishRead(preferences("bilibili", []));
  await retry;
  await app.waitUntil(() => calls().includes("categories:bilibili"));
  await app.waitFor("id:live-category-loading");
  expect(app.accessibility("id:live-category-loading")?.name).toBe("正在读取分类");
  expect(app.texts()).not.toContain("正在读取分类");

  await app.clock!.fastForward(5_000);
  await app.waitFor("id:live-category-open");
  await app.press("id:live-category-open");
  await app.waitFor("id:live-category-catalog-list");

  await app.press("id:live-site-douyu");
  await app.waitUntil(() => calls().includes("categories:douyu"));
  await app.waitFor("id:live-category-catalog-loading");
  expect(app.accessibility("id:live-category-catalog-loading")?.name).toBe("正在读取直播分类");
  expect(app.texts()).not.toContain("正在读取直播分类");

  await app.clock!.fastForward(5_000);
  await app.waitFor("id:live-category-catalog-list");
  await app.waitFor("id:live-catalog-option-game-strategy");
}, 15_000);

test("手机粘贴跨平台房间链接直接进房，返回不重复跳转，不写入最近搜索", async () => {
  const app = await openMobilePage(settingsModule(async () => preferences("huya", ["douyu"])));
  const input = "id:live-search-input";
  await app.press("id:live-search-open");
  await app.paste(input, { text: "https://www.douyu.com/123" });
  await app.waitFor("id:live-direct-error");
  expect(app.shows("id:live-room")).toBe(false);
  await app.clear(input);
  await app.type(input, "https://live.bilibili.com/");
  await app.clock!.fastForward(1000);
  expect(app.shows("id:live-direct-error")).toBe(false);
  await app.type(input, "23");
  await app.clear(input);
  await app.clock!.fastForward(1000);
  expect(app.shows("id:live-room")).toBe(false);
  const link = "https://live.bilibili.com/23058?from=share";
  await app.paste(input, { text: link });
  await app.waitFor("id:live-room");
  await app.waitUntil(() => app.texts().join("\n").includes("open:bilibili:23058"));
  await app.press("id:live-back");
  await app.waitFor(input);
  await app.clock!.fastForward(1000);
  expect(app.value(input)).toBe(link);
  expect(app.accessibility("id:live-site-huya")?.selected).toBe(true);
  expect(app.shows("id:live-room")).toBe(false);
  expect(app.texts().join("\n")).not.toContain("browse:huya:https");
  expect(app.storage().live_search_history).toBe(undefined);
  await app.clear(input);
  await app.type(input, "https://www.huya.com/234");
  await app.press("id:live-search-back");
  await app.clock!.fastForward(1000);
  expect(app.shows("id:live-search-open")).toBe(true);
});

test("链接按回车立即进房，返回后不会再次执行延迟跳转", async () => {
  const app = await openPage(settingsModule(async () => preferences("bilibili", [])));
  await app.press("id:live-search-open");
  await app.type("id:live-search-input", "https://www.douyu.com/123");
  await app.submit("id:live-search-input");
  await app.waitFor("id:live-room");
  await app.waitUntil(() => app.texts().join("\n").includes("open:douyu:123"));
  await app.press("id:live-back");
  await app.clock!.fastForward(1000);
  expect(app.shows("id:live-room")).toBe(false);
  expect(app.shows("id:live-search-input")).toBe(true);
});

test("仅启用抖音时显示公开推荐首屏，只提供房间直查", async () => {
  const app = await openPage(
    settingsModule(async () =>
      preferences(
        "douyin",
        ALL_SITE_IDS.filter((siteId) => siteId !== "douyin"),
      ),
    ),
  );

  await app.waitFor("id:live-room-card-douyin-douyin-1");
  expect(app.accessibility("id:live-site-douyin")?.selected).toBe(true);
  expect(app.texts().join("\n")).toContain("browse:douyin::1");
  await app.press("id:live-search-open");
  await app.waitFor("id:live-search-input");
  expect(app.shows("id:live-direct-submit")).toBe(false);
  expect(app.shows("id:live-search-scope")).toBe(false);
  expect(app.shows("id:live-category-bar")).toBe(false);
  expect(app.shows("id:live-search-page-prev")).toBe(false);
  expect(app.shows("id:live-search-page-next")).toBe(false);

  await app.type("id:live-search-input", "123456");
  await app.press("id:live-search-submit");
  await app.waitFor("id:live-room");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("open:douyin:123456"),
  );

  await app.press("id:live-back");
  await app.waitFor("id:live-search-input");
  await app.clear("id:live-search-input");
  await app.type(
    "id:live-search-input",
    "https://live.douyin.com/654321?from=share",
  );
  await app.waitFor("id:live-room");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("open:douyin:654321"),
  );
}, 15_000);

test("搜索换站保留关键词，返回后复用独立的推荐列表", async () => {
  const app = await openPage(settingsModule(async () => preferences("bilibili", [])));

  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  await app.press("id:live-search-open");
  await app.type("id:live-search-input", "原神");
  await app.press("id:live-search-submit");
  await app.waitUntil(() => app.texts().join("\n").includes("browse:bilibili:原神:1"));

  await app.press("id:live-site-douyu");
  await app.waitUntil(() => app.texts().join("\n").includes("browse:douyu:原神:1"));
  expect(app.value("id:live-search-input")).toBe("原神");
  await app.press("id:live-search-back");
  await app.press("id:live-site-bilibili");
  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  expect(app.texts().join("\n").match(/browse:bilibili::1/g)).toHaveLength(1);
  expect(app.shows("id:live-search-input")).toBe(false);
}, 15_000);

test("用原生浮层重用、删除和清空最近搜索，改变范围立即重筛", async () => {
  const app = await open("./LivePage.test-entry.tsx", {
    modules: settingsModule(async () => preferences("bilibili", [])),
    storage: { live_search_history: '["直播","主播","体育"]' },
    clock: {},
    platform: "windows",
    width: 1200,
    height: 800,
  });
  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  await app.press("id:live-search-open");
  await app.waitFor("id:live-search-history");
  await app.keyboard.press("escape");
  await app.waitFor("id:live-search-history", { state: "gone" });
  expect(app.shows("id:live-search-input")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:live-search-open");
  await app.press("id:live-search-open");

  await app.press("label:删除最近搜索 体育");
  await app.waitFor("label:复用最近搜索 体育", { state: "gone" });
  await app.press("id:live-search-back");
  await app.keyboard.press("enter");
  await app.waitFor("id:live-search-history");
  await app.keyboard.press("down");
  expect(app.shows("id:live-search-history")).toBe(true);
  await app.keyboard.press("enter");
  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  await app.waitFor("id:live-search-history", { state: "gone" });
  expect(app.value("id:live-search-input")).toBe("直播");

  await app.press("id:live-search-scope");
  await app.press("主播");
  await app.waitFor("id:live-browse-empty");
  await app.press("id:live-browse-empty-clear");
  await app.waitFor("输入关键词开始搜索");
  expect(app.shows("id:live-search-input")).toBe(true);

  await app.press("id:live-search-back");
  await app.press("id:live-search-open");
  app.onDialog(() => "清空");
  await app.press("id:live-search-history-clear");
  await app.waitFor("id:live-search-history", { state: "gone" });
  expect(app.storage().live_search_history).toBe("[]");
}, 15_000);

test("平台设置读取失败可见且可重试，重试前不请求启用状态未知的平台", async () => {
  let attempts = 0;
  const app = await openPage(
    settingsModule(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("settings_unavailable");
      return preferences("youtube", ["twitch"]);
    }),
  );

  await app.waitFor("id:live-sites-error");
  expect(app.texts().join("\n")).toContain("无法读取直播平台设置");
  expect(app.texts().join("\n")).toContain("settings_unavailable");
  expect(app.shows("id:live-sites-retry")).toBe(true);
  expect(app.texts().join("\n")).not.toContain("browse:");

  await app.press("id:live-sites-retry");
  await app.waitFor("id:live-room-card-youtube-youtube-1");
  const calls = app.texts().join("\n");
  expect(calls).toContain("browse:youtube:");
  expect(calls).not.toContain("browse:twitch:");
}, 15_000);

test("默认平台不可用时按共享平台顺序选择首个原生支持站点", async () => {
  const app = await openPage(
    settingsModule(async () =>
      preferences("unsupported", ["douyu", "twitch"]),
    ),
  );

  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  expect(app.accessibility("id:live-site-bilibili")?.selected).toBe(true);
  expect(app.texts().join("\n")).toContain("browse:bilibili:");
}, 15_000);

test("外部进房期间不套用默认平台，返回后仍使用原大厅站点", async () => {
  const app = await openPage(
    settingsModule(async () => preferences("huya", [])),
    { externalRoom: true },
  );

  await app.waitFor("id:live-room");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("open:bilibili:external"),
  );
  expect(app.texts().join("\n")).not.toContain("browse:huya:");

  await app.press("id:live-back");
  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  expect(app.accessibility("id:live-site-bilibili")?.selected).toBe(true);
  expect(app.texts().join("\n")).toContain("browse:bilibili:");
  expect(app.texts().join("\n")).not.toContain("browse:huya:");
}, 15_000);

test("首次使用没有数据库时默认 B站且不显示设置错误", async () => {
  const writes: string[] = [];
  const app = await openPage(
    settingsModule(async () => {
      throw new Error("history_database_missing: 未找到 rLive 数据库");
    }, async (site) => { writes.push(site); }),
  );

  await app.waitFor("id:live-room-card-bilibili-bilibili-1");
  expect(app.shows("id:live-sites-error")).toBe(false);
  expect(app.texts().join("\n")).toContain("browse:bilibili:");
  await app.press("id:live-site-huya");
  await app.waitFor("id:live-room-card-huya-huya-1");
  expect(writes).toEqual([]);
}, 15_000);

test("保存默认平台失败仍可浏览，下一次选择仍会保存", async () => {
  const writes: string[] = [];
  const app = await openPage(settingsModule(async () => preferences("huya", []), async (site) => {
    writes.push(site);
    if (writes.length === 1) throw new Error("write failed");
  }));
  await app.waitFor("id:live-room-card-huya-huya-1");
  await app.press("id:live-site-douyu");
  await app.waitFor("text:默认平台未保存，本次切换仍然有效。");
  expect(app.shows("id:live-room-card-douyu-douyu-1")).toBe(true);
  await app.press("id:live-site-youtube");
  await app.waitUntil(() => writes.length === 2);
  expect(writes).toEqual(["douyu", "youtube"]);
  expect(app.shows("text:默认平台未保存，本次切换仍然有效。")).toBe(false);
}, 15_000);

test("连续切站按点击顺序保存，不保存初始选站", async () => {
  const writes: string[] = [];
  const app = await openPage(settingsModule(async () => preferences("huya", []), async (site) => {
    writes.push(site);
  }));
  await app.waitFor("id:live-room-card-huya-huya-1");
  await app.press("id:live-site-douyu");
  await app.press("id:live-site-youtube");
  await app.waitFor("id:live-room-card-youtube-youtube-1");
  await app.waitUntil(() => writes.length === 2);
  expect(writes).toEqual(["douyu", "youtube"]);
}, 15_000);
