import { expect, open, test, type App } from "nsh/test";
import { createIptvPlaybackSession } from "./iptvPlaybackSession";
import { directMediaProtocol } from "./playback";

test("Windows 直链识别原流，其他平台只放行 HLS 与 MP4", () => {
  for (const [path, protocol] of [
    ["live.FLV?key=value", "flv"],
    ["live?type=flv", "flv"],
    ["live.ts", "mpeg_ts"],
    ["live.m2ts", "mpeg_ts"],
    ["live?format=mpegts", "mpeg_ts"],
    ["movie.m4v", "native"],
    ["movie.webm", "native"],
    ["movie.mov", "native"],
    ["movie.mkv", "native"],
  ] as const) {
    const url = "https://example.test/" + path;
    expect(directMediaProtocol(url, true)).toBe(protocol);
    expect(directMediaProtocol(url, false)).toBe(null);
  }
  for (const windows of [true, false]) {
    expect(directMediaProtocol("http://example.test/live", windows)).toBe("hls");
    expect(directMediaProtocol("https://example.test/test.m3u8", windows)).toBe("hls");
    expect(directMediaProtocol("http://example.test/movie.mp4", windows)).toBe("native");
    expect(directMediaProtocol("https://example.test/list.mpd", windows)).toBe(null);
    expect(directMediaProtocol("file:///video.flv", windows)).toBe(null);
  }
});

test("IPTV 后端失败立即释放中继且不自动重连，仍可手动重试", async () => {
  const url = "https://example.test/live.ts";
  const closed: string[] = [];
  const playback = createIptvPlaybackSession({
    channel: () => ({ id: "news", name: "新闻", group: "新闻", logo: null, url, protocol: "mpeg_ts", headers: {} }),
    preview: () => ({ open: async () => url, close: (local) => { closed.push(local); } }),
    playable: () => true,
    autoReconnect: () => true,
    onMediaProgress: () => {},
  });
  await Promise.resolve();
  const first = playback.media()!;
  first.onError("MPV_BACKEND");
  expect(playback.status()).toBe("error");
  expect(playback.mediaIssue()).toBe("backend");
  expect(playback.reconnectAttempt()).toBe(0);
  expect(closed).toEqual([url]);
  playback.retry();
  await Promise.resolve();
  expect(playback.media()!.id).not.toBe(first.id);
  first.onError("MPV_BACKEND");
  expect(playback.status()).toBe("connecting");
  expect(closed).toEqual([url]);
});

test("IPTV 首个非零位置、停顿和暂停不算起播，重试重新确认时钟", async () => {
  const url = "https://example.com/news.m3u8";
  const playback = createIptvPlaybackSession({
    channel: () => ({ id: "news", name: "新闻", group: "新闻", logo: null, url, protocol: "hls", headers: {} }),
    preview: () => ({ open: async () => url, close: () => {} }),
    playable: () => true,
    autoReconnect: () => false,
    onMediaProgress: () => {},
  });
  await Promise.resolve();
  const first = playback.media()!;
  first.onLoad();
  const tick = (currentTime: number) => first.onProgress({ currentTime, duration: 0 });
  tick(12);
  tick(12);
  tick(10);
  expect(playback.status()).toBe("ready");
  playback.togglePause();
  tick(11);
  expect(playback.started()).toBe(false);
  playback.togglePause();
  tick(11.25);
  expect(playback.status()).toBe("playing");
  playback.retry();
  await Promise.resolve();
  const next = playback.media()!;
  next.onLoad();
  tick(14);
  next.onProgress({ currentTime: 15, duration: 0 });
  expect(playback.status()).toBe("ready");
  next.onProgress({ currentTime: 15.25, duration: 0 });
  expect(playback.status()).toBe("playing");
});

async function openPage(): Promise<App> {
  return open("./IptvPage.test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });
}

async function openMobilePage(): Promise<App> {
  return open("./IptvPage.test-entry.tsx", {
    platform: "android",
    width: 411,
    height: 891,
  });
}

test("桌面 IPTV 顶部输入筛选状态，Escape 收起选项并保留原状态", async () => {
  const app = await openPage();
  await app.waitFor("id:iptv-channel-news");
  const input = "id:iptv-availability-filter-input";
  await app.waitFor(input);
  expect(app.shows("id:iptv-filters-toggle")).toBe(false);
  expect(app.shows("id:collection-filters-done")).toBe(false);
  const page = app.layout("id:iptv-page");
  const card = app.layout("id:iptv-channel-card-news");
  const groupTabs = app.layout("id:iptv-group-tabs");
  const filter = app.layout("id:iptv-availability-filter");
  if (!page || !card || !groupTabs || !filter) throw new Error("IPTV 顶部筛选布局不完整");
  expect(card.x - page.x).toBeLessThanOrEqual(25);
  expect(filter.y + filter.height).toBeLessThanOrEqual(groupTabs.y);

  await app.type(input, "不可");
  await app.waitFor("role:option[不可用]");
  expect(app.shows("role:option[网络可达]")).toBe(false);
  await app.keyboard.press("escape");
  await waitForGone(app, "role:option[不可用]");
  expect(app.value(input)).toBe("全部状态");
  expect(app.shows("id:iptv-channel-news")).toBe(true);
}, 15_000);

test("手机 IPTV 搜索隐藏分类栏，筛选按钮无底色，返回恢复浏览分组", async () => {
  const app = await open("./IptvPage.test-entry.tsx", {
    platform: "android", width: 360, height: 780, fontScale: 1.3, reducedMotion: true,
    storage: { iptv_search_history: '["直播","电影"]' },
  });
  await app.waitFor("text:体育直播");
  const input = "id:iptv-search-input";
  const filter = "id:iptv-availability-filter";
  const trigger = "id:iptv-availability-trigger";
  expect(app.shows(input)).toBe(false);
  await app.waitFor("id:iptv-group-tabs");
  const groupTabs = app.layout("id:iptv-group-tabs")!;
  const firstGroup = app.layout("id:iptv-group-all")!;
  expect(groupTabs.height).toBe(40);
  expect(firstGroup).toMatchObject({ x: groupTabs.x + 17, height: 32 });
  expect(app.shows(filter)).toBe(true);
  expect(app.viewStyle(trigger)!.backgroundColor).toBe(undefined);
  expect(app.shows("id:collection-filters-done")).toBe(false);
  await app.press(filter);
  await app.waitFor("text:不可用");
  expect(app.shows("id:collection-filters-done")).toBe(false);
  await app.keyboard.press("escape");
  await waitForGone(app, "text:不可用");
  await app.press("id:iptv-group-体育");
  await waitForGone(app, "id:iptv-channel-news");
  expect(app.accessibility("id:iptv-group-体育")?.selected).toBe(true);
  expect(app.shows("id:iptv-group-tabs")).toBe(true);
  expect(app.shows("id:iptv-group-体育")).toBe(true);
  expect(app.shows("id:iptv-edit-custom-source")).toBe(false);
  expect(app.shows("id:iptv-group-list")).toBe(false);
  expect(app.shows("id:iptv-browse-all")).toBe(false);
  expect(app.shows("id:iptv-browse-favorites")).toBe(false);
  await app.press("id:iptv-search-open");
  await app.waitFor("id:iptv-search-history");
  expect(app.shows("id:iptv-group-tabs")).toBe(false);
  expect(app.texts().join("")).toContain("隐藏底栏");
  await app.setKeyboardHeight(300);
  await app.setViewport(780, 420);
  await waitForGone(app, "id:iptv-search-history");
  await waitForGone(app, "id:iptv-group-tabs");
  expect(app.shows("id:iptv-search-hint")).toBe(false);
  expect(app.shows("id:iptv-search-back")).toBe(true);
  expect(app.shows(input)).toBe(true);
  await app.setViewport(360, 780);
  await app.setKeyboardHeight(0);
  await app.waitFor("id:iptv-search-history");
  expect(app.shows("id:iptv-group-tabs")).toBe(false);
  expect(app.shows(filter)).toBe(false);
  await app.press("label:删除最近搜索 电影");
  await waitForGone(app, "label:复用最近搜索 电影");
  await app.press("label:复用最近搜索 直播");
  await app.waitFor("id:iptv-channel-news");
  expect(app.shows("id:iptv-channel-movie")).toBe(false);
  expect(app.value(input)).toBe("直播");
  const row = app.layout("id:iptv-search-bar")!;
  const frame = app.layout("id:iptv-search-frame")!;
  expect(row.height).toBe(40);
  for (const control of ["id:iptv-search-frame", "id:iptv-search-clear", "id:iptv-search-submit", filter]) {
    expect(app.layout(control)).toMatchObject({ y: row.y + 4, height: 32, clipped: false });
  }
  expect(frame.x + frame.width).toBeLessThanOrEqual(app.layout(filter)!.x);
  expect(app.layout(filter)!.x + app.layout(filter)!.width).toBeLessThanOrEqual(360);

  expect(app.shows("id:iptv-group-tabs")).toBe(false);
  expect(app.viewStyle(trigger)!.backgroundColor).toBe(undefined);
  expect(app.shows("text:新闻直播")).toBe(true);
  expect(app.shows("text:体育直播")).toBe(true);
  expect(app.value(input)).toBe("直播");
  await app.press(filter);
  await app.waitFor("text:不可用");
  expect(app.shows("id:collection-filters-done")).toBe(false);
  await app.press("不可用");
  await app.waitFor("label:IPTV 筛选，当前 不可用");
  expect(app.viewStyle(trigger)!.backgroundColor).toBe(undefined);
  expect(app.shows("id:iptv-empty")).toBe(true);
  await app.press(filter);
  await app.press("全部状态");
  await app.waitFor("label:IPTV 筛选，当前 全部状态");
  await app.waitFor("text:体育直播");
  expect(app.shows("text:新闻直播")).toBe(true);
  expect(app.shows("id:iptv-channel-movie")).toBe(false);
  expect(app.value(input)).toBe("直播");

  await app.press("id:iptv-channel-news");
  await app.waitFor("id:iptv-player");
  await app.back();
  await app.waitFor(input);
  expect(app.shows("id:iptv-group-tabs")).toBe(false);
  expect(app.texts().join("")).toContain("隐藏底栏");
  expect(app.value(input)).toBe("直播");
  expect(app.shows("id:iptv-channel-movie")).toBe(false);
  await app.back();
  await app.waitFor("id:iptv-search-open");
  expect(app.shows("id:iptv-channel-movie")).toBe(false);
  expect(app.accessibility("id:iptv-group-体育")?.selected).toBe(true);
  expect(app.texts().join("")).not.toContain("隐藏底栏");
  expect(app.storage().iptv_search_history).toBe('["直播"]');
}, 15_000);

test("IPTV 分类标签按内容宽度排列且不重叠", async () => {
  const app = await openPage();
  await app.waitFor("id:iptv-group-Documentary");
  const labels = ["Documentary", "Entertainment", "Lifestyle"].map(
    (group) => app.layout(`id:iptv-group-${group}-label`)!,
  );
  for (let index = 1; index < labels.length; index++) {
    expect(labels[index].x).toBeGreaterThanOrEqual(labels[index - 1].x + labels[index - 1].width);
  }
  for (const group of ["Documentary", "Entertainment", "Lifestyle"]) {
    const tab = app.layout(`id:iptv-group-${group}`)!;
    const label = app.layout(`id:iptv-group-${group}-label`)!;
    expect(tab.x).toBeLessThanOrEqual(label.x);
    expect(tab.x + tab.width).toBeGreaterThanOrEqual(label.x + label.width);
  }
});

test("手机频道卡片使用紧凑主行并在大字号下扩展高度", async () => {
  const app = await open("./IptvPage.test-entry.tsx", {
    platform: "android",
    width: 360,
    height: 780,
    fontScale: 2.5,
    reducedMotion: true,
  });
  const card = "id:iptv-channel-card-news";
  await app.waitFor(card);
  expect(app.spanStyle(`${card} >> text:新闻直播`)).toMatchObject({ fontSize: 32.5, fontWeight: 500 });
  expect(app.spanStyle(`${card} >> text:HLS`)).toMatchObject({ fontSize: 30 });
  const bounds = app.layout(card)!;
  const title = app.layout(`${card} >> text:新闻直播`)!;
  expect(bounds.height).toBeGreaterThan(68);
  expect(title.y).toBeGreaterThanOrEqual(bounds.y);
  expect(title.y + title.height).toBeLessThanOrEqual(bounds.y + bounds.height);
}, 15_000);

test("手机字幕菜单优先处理返回，重新进频道后系统返回和 Escape 均可退出", async () => {
  const app = await openMobilePage();
  await app.waitFor("id:iptv-channel-news");
  expect(app.spanStyle("id:iptv-channel-card-news >> text:新闻直播")).toMatchObject({ fontSize: 13, fontWeight: 500 });
  expect(app.spanStyle("id:iptv-channel-card-news >> text:HLS")).toMatchObject({ fontSize: 12 });
  await app.press("id:iptv-channel-news");
  await app.waitFor("id:iptv-player-captions-toggle");
  await app.press("id:iptv-player-captions-toggle");
  await app.waitFor("id:iptv-player-captions-toggle-off");
  expect(app.layout("id:iptv-player-captions-toggle-off")!.width).toBeGreaterThan(320);
  await app.back();
  await waitForGone(app, "id:iptv-player-captions-toggle-off");
  expect(app.shows("id:iptv-player-back")).toBe(true);
  await app.back();
  await app.waitFor("id:iptv-channel-news");
  await app.press("id:iptv-channel-news");
  await app.waitFor("id:iptv-player-back");
  await app.keyboard.press("escape");
  await app.waitFor("id:iptv-channel-news");
}, 15_000);

test("手机频道结果区横滑切换频道源，首尾不循环", async () => {
  const app = await openMobilePage();
  const calls = () => app.texts().join("\n");
  await app.waitFor("text:新闻直播");
  await app.waitFor("id:iptv-channel-results");

  await app.dragAndHold("id:iptv-channel-results", { x: -160, y: 0 });
  const preview = app.layout("id:iptv-swipe-preview-mainland")!;
  const card = app.layout("id:iptv-channel-card-news")!;
  expect(preview.x + preview.width).toBe(card.x + card.width);
  await app.drop();
  await app.waitUntil(() => calls().includes("load:https://iptv-org.github.io/iptv/countries/cn.m3u"));
  expect(app.accessibility("id:iptv-source-mainland")?.selected).toBe(true);

  await app.drag("id:iptv-channel-results", { x: 160, y: 0 });
  await app.waitUntil(() => calls().includes("load:https://iptv-org.github.io/iptv/languages/zho.m3u"));
  expect(app.accessibility("id:iptv-source-chinese")?.selected).toBe(true);

  await app.drag("id:iptv-channel-results", { x: 160, y: 0 });
  await app.wait(100);
  expect(app.accessibility("id:iptv-source-chinese")?.selected).toBe(true);

  await app.drag("id:iptv-channel-results", { x: 0, y: -120 });
  await app.wait(100);
  expect(app.accessibility("id:iptv-source-chinese")?.selected).toBe(true);
}, 20_000);

async function waitForGone(app: App, selector: string) {
  await app.waitFor(selector, { state: "gone" });
}

test("设置更新或清除自定义源，按当前地址重载并在来源消失时回退", async () => {
  const app = await openPage();
  const calls = () => app.texts().join("\n");
  await app.waitFor("id:iptv-source-custom");
  expect(app.shows("id:iptv-edit-custom-source")).toBe(false);
  expect(calls()).not.toContain("load:https://example.test/first.m3u");
  expect(calls()).not.toContain("load:https://example.test/updated.m3u");

  await app.press("id:iptv-source-custom");
  await app.waitUntil(() => calls().includes("load:https://example.test/first.m3u"));
  await app.press("id:iptv-test-update-custom-source");
  expect(calls()).not.toContain("load:https://example.test/updated.m3u");
  await app.waitFor("text:新闻直播");
  expect(app.accessibility("id:iptv-source-chinese")?.selected).toBe(true);
  await app.press("id:iptv-source-custom");
  await app.waitUntil(() => calls().includes("load:https://example.test/updated.m3u"));
  expect(app.accessibility("id:iptv-source-custom")?.selected).toBe(true);
  expect(app.shows("text:新闻直播")).toBe(true);

  await app.press("id:iptv-test-clear-custom-source");
  await waitForGone(app, "id:iptv-source-custom");
  expect(app.accessibility("id:iptv-source-chinese")?.selected).toBe(true);
  await app.waitFor("text:新闻直播");
}, 15_000);

test("桌面 IPTV 搜索与浏览分别保存分组，仅提交后匹配，清空回到提示", async () => {
  const app = await openPage();
  const input = "id:iptv-search-input";
  await app.waitFor("id:iptv-channel-news");
  expect(app.shows(input)).toBe(false);
  await app.waitFor("id:iptv-group-tabs");
  await app.press("id:iptv-group-体育");
  await waitForGone(app, "id:iptv-channel-news");
  expect(app.accessibility("id:iptv-group-体育")?.selected).toBe(true);
  await app.press("id:iptv-search-open");
  await app.waitFor("id:iptv-search-hint");
  expect(app.shows("id:iptv-availability-filter")).toBe(false);
  expect(app.accessibility("id:iptv-group-all")?.selected).toBe(true);
  expect(app.accessibility("id:iptv-group-体育")?.selected).toBe(false);
  expect(app.shows("id:iptv-group-tabs")).toBe(true);
  const frame = "id:iptv-search-frame";
  const initial = app.layout(frame);
  expect(initial).toMatchObject({ width: 768, height: 32 });
  await app.type(input, "直播");
  const background = app.viewStyle(frame)?.backgroundColor;
  await app.setColorScheme("dark");
  expect(app.viewStyle(frame)?.backgroundColor).not.toBe(background);
  expect(app.layout(frame)).toEqual(initial);
  expect(app.value(input)).toBe("直播");
  expect(app.shows("id:iptv-channel-list")).toBe(false);
  await app.keyboard.press("enter");
  await app.waitFor("id:iptv-channel-news");
  await app.waitFor("id:iptv-availability-filter");
  expect(app.layout("id:iptv-availability-filter")!.y).toBeLessThan(app.layout("id:iptv-group-tabs")!.y);
  expect(app.shows("id:iptv-filters-toggle")).toBe(false);
  expect(app.shows("id:iptv-channel-headed")).toBe(true);
  expect(app.shows("id:iptv-channel-sports")).toBe(true);
  await app.press("id:iptv-group-新闻");
  await waitForGone(app, "id:iptv-channel-sports");
  expect(app.accessibility("id:iptv-group-新闻")?.selected).toBe(true);
  await app.press("id:iptv-check");
  await app.waitFor("text:已检测 2 个频道");
  await app.keyboard.press("escape");
  await waitForGone(app, "id:iptv-check-success");
  expect(app.shows(input)).toBe(true);
  expect(app.texts().join("")).not.toContain("check:https://example.com/sports.flv");
  await app.press("id:iptv-group-all");
  await app.waitFor("id:iptv-channel-sports");
  expect(app.accessibility("id:iptv-group-all")?.selected).toBe(true);
  expect(app.value(input)).toBe("直播");
  await app.press("id:iptv-group-新闻");
  await waitForGone(app, "id:iptv-channel-sports");
  await app.type(input, "更多");
  expect(app.shows("id:iptv-channel-news")).toBe(true);
  await app.press("id:iptv-search-clear");
  await app.waitFor("id:iptv-search-hint");
  expect(app.shows("id:iptv-availability-filter")).toBe(false);
  expect(app.shows("id:iptv-check")).toBe(false);
  expect(app.value(input)).toBe("");
  expect(app.shows("id:iptv-channel-list")).toBe(false);
  expect(app.accessibility("id:iptv-group-新闻")?.selected).toBe(true);
  await app.press("id:iptv-search-back");
  await app.waitFor("id:iptv-channel-sports");
  expect(app.shows("id:iptv-channel-news")).toBe(false);
  expect(app.accessibility("id:iptv-group-体育")?.selected).toBe(true);
  expect(app.storage().iptv_search_history).toBe('["直播"]');
  await app.press("id:iptv-search-open");
  await app.waitFor("id:iptv-search-history");
  expect(app.accessibility("id:iptv-group-新闻")?.selected).toBe(true);
  await app.keyboard.press("escape");
  await waitForGone(app, "id:iptv-search-history");
  expect(app.shows(input)).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:iptv-search-open");
}, 15_000);

test("IPTV 搜索切换来源保留已提交的关键词并更新频道", async () => {
  const app = await open("./IptvPage.favorites-test-entry.tsx", {
    platform: "windows", width: 1200, height: 800,
  });
  await app.waitFor("id:iptv-channel-news");
  await app.press("id:iptv-search-open");
  await app.type("id:iptv-search-input", "新闻");
  await app.press("id:iptv-search-submit");
  await app.waitFor("id:iptv-channel-news");
  expect(app.shows("id:iptv-channel-sports")).toBe(false);
  await app.press("id:iptv-source-mainland");
  await app.waitFor("id:iptv-channel-mainland-news");
  expect(app.value("id:iptv-search-input")).toBe("新闻");
  await app.press("id:iptv-source-custom");
  await app.waitFor("id:iptv-empty");
  await app.press("id:iptv-search-back");
  await app.waitFor("id:iptv-channel-custom-news");
}, 15_000);

test("载入真实列表，按分组和可用状态筛选，并把检测请求与结果交给页面", async () => {
  const app = await openPage();

  await app.waitFor("text:新闻直播");
  expect(app.shows("text:5 个可原生播放")).toBe(false);
  expect(app.shows("text:1 个频道需要请求头")).toBe(false);
  expect(app.shows("text:体育直播")).toBe(true);
  expect(app.shows("text:带请求头的直播")).toBe(true);
  expect(app.texts().join("\n")).toContain(
    "load:https://iptv-org.github.io/iptv/languages/zho.m3u",
  );

  const listTop = app.layout("id:iptv-channel-list")!.y;
  await app.press("id:iptv-check");
  await app.waitFor("id:iptv-check-success");
  expect(app.accessibility("id:iptv-check-success")).toMatchObject({ role: "status", label: "已检测 5 个频道" });
  expect(app.layout("id:iptv-channel-list")!.y).toBe(listTop);
  await app.press("id:iptv-check-dismiss");
  await waitForGone(app, "id:iptv-check-success");
  await app.waitFor("text:不可用：HTTP 404");

  const calls = app.texts().join("\n");
  expect(calls).toContain(
    "check:https://example.com/headed.m3u8|headers=User-Agent=NativeTest/1.0,Referer=https://example.com/portal",
  );

  await app.press("id:iptv-group-新闻");
  await waitForGone(app, "text:体育直播");
  expect(app.accessibility("id:iptv-group-新闻")?.selected).toBe(true);
  expect(app.shows("text:带请求头的直播")).toBe(true);

  await app.press("id:iptv-availability-trigger");
  await app.press("role:option[不可用]");
  await app.waitFor("id:iptv-empty");
  await app.press("id:iptv-availability-trigger");
  await app.press("role:option[全部状态]");
  await app.waitFor("text:新闻直播");
  expect(app.shows("text:体育直播")).toBe(false);
  expect(app.accessibility("id:iptv-group-新闻")?.selected).toBe(true);
  await app.press("id:iptv-group-all");
  await app.waitFor("text:体育直播");
  expect(app.accessibility("id:iptv-group-all")?.selected).toBe(true);
}, 15_000);

test("手动刷新播放列表传入强制刷新标记", async () => {
  const app = await openPage();
  const calls = () => app.texts().join("\n");

  await app.waitFor("text:新闻直播");
  await app.press("id:iptv-group-体育");
  await waitForGone(app, "text:新闻直播");
  expect(calls()).not.toContain("|refresh");

  await app.keyboard.press("f5");
  await app.waitUntil(() =>
    calls().includes("load:https://iptv-org.github.io/iptv/languages/zho.m3u|refresh"),
  );
  expect(app.accessibility("id:iptv-group-体育")?.selected).toBe(true);
  expect(app.shows("text:体育直播")).toBe(true);
  expect(app.shows("text:新闻直播")).toBe(false);
}, 15_000);

test("Android 的 FLV 和 M4V 仍显示暂不支持，且不挂载播放器", async () => {
  const app = await openMobilePage();

  await app.waitFor("text:体育直播");
  await app.press("id:iptv-channel-sports");
  await app.waitFor("id:iptv-player");
  expect(app.shows("text:此频道暂不支持原生播放")).toBe(true);
  expect(app.shows("id:iptv-native-video")).toBe(false);

  await app.press("id:iptv-player-back");
  await waitForGone(app, "id:iptv-player");

  await app.press("id:iptv-channel-m4v");
  await app.waitFor("id:iptv-player");
  expect(app.shows("text:此频道暂不支持原生播放")).toBe(true);
  expect(app.shows("id:iptv-native-video")).toBe(false);
}, 15_000);

test("HLS 与 MP4 进入独立播放页，返回或卸载页面后退出播放器", async () => {
  const app = await openPage();

  await app.waitFor("text:新闻直播");
  await app.press("id:iptv-channel-news");
  await app.waitFor("id:iptv-player");
  expect(app.shows("id:iptv-player")).toBe(true);
  expect(app.shows("id:iptv-player-stage")).toBe(true);

  await app.press("id:iptv-player-back");
  await waitForGone(app, "id:iptv-player");
  expect(app.shows("id:iptv-channel-news")).toBe(true);

  await app.press("id:iptv-channel-movie");
  await app.waitFor("id:iptv-player-stage");
  await app.press("id:iptv-player-back");
  await waitForGone(app, "id:iptv-player");

  await app.press("id:iptv-channel-headed");
  await app.waitFor("id:iptv-player-stage");
  await app.press("id:iptv-test-unmount");
  await waitForGone(app, "id:iptv-page");
  expect(app.shows("id:iptv-player")).toBe(false);
}, 30_000);

test("卸载页面会取消检测并阻止后续批次请求", async () => {
  const app = await open("./IptvPage.cancel-test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });

  await app.waitFor("text:批次频道 1");
  await app.press("id:iptv-check");
  await app.waitFor("id:iptv-cancel-test-first-batch");
  await app.waitFor("id:iptv-check-progress");
  expect(app.accessibility("id:iptv-check-progress")?.label).toContain("0/30");
  expect(app.shows("id:iptv-browse-status")).toBe(false);
  await app.press("id:iptv-cancel-test-unmount");
  await waitForGone(app, "id:iptv-page");
  expect(app.shows("id:iptv-check-progress")).toBe(false);
  await app.press("id:iptv-cancel-test-release-batch");
  await app.waitFor("id:iptv-cancel-test-first-batch-finished");

  const calls = app.texts().join("\n");
  expect(calls).toContain("batch:24");
  expect(calls).not.toContain("batch:6");
}, 15_000);

test("手机关闭检测进度 Toast 后仍继续检测并提示结果", async () => {
  const app = await open("./IptvPage.cancel-test-entry.tsx", {
    platform: "android", width: 411, height: 891, reducedMotion: true,
  });
  await app.waitFor("id:iptv-channel-list");
  await app.press("id:iptv-check");
  await app.waitFor("id:iptv-check-progress");
  await app.press("id:iptv-check-dismiss");
  await waitForGone(app, "id:iptv-check-progress");
  await app.press("id:iptv-cancel-test-release-batch");
  await app.waitFor("id:iptv-check-success");
  expect(app.accessibility("id:iptv-check-success")?.label).toBe("已检测 30 个频道");
});

test("播放列表网络失败时可重试，不以关注快照代替列表", async () => {
  const app = await open("./IptvPage.playlist-error-test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });

  await app.waitFor("id:iptv-load-error");
  expect(app.shows("id:iptv-browse-favorites")).toBe(false);
  await app.press("label:重试载入 IPTV 频道列表");
  await app.waitFor("id:iptv-load-error");
  expect(app.shows("id:iptv-channel-favorite-news")).toBe(false);
}, 15_000);

test("关注数据库缺失时可直接重试，不阻塞浏览频道", async () => {
  const app = await open("./IptvPage.missing-db-test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });

  await app.waitFor("text:新闻直播");
  await app.waitFor("id:iptv-favorites-warning");
  expect(app.texts().join("\n")).toContain("本机关注数据库尚未就绪，仍可浏览全部频道。");
  expect(app.shows("id:iptv-channel-news")).toBe(true);

  await app.press("id:iptv-favorites-retry");
  await app.waitFor("id:iptv-favorites-warning");
  expect(app.enabled("id:iptv-favorite-toggle-news")).toBe(false);
  expect(app.shows("id:iptv-channel-news")).toBe(true);
}, 15_000);

test("关注与取消关注使用当前来源，切换自定义源后互不混用", async () => {
  const app = await open("./IptvPage.favorites-test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });
  const calls = () => app.texts().join("\n");

  await app.waitFor("text:新闻直播");
  await app.waitUntil(() => app.enabled("id:iptv-favorite-toggle-news"));
  await app.press("id:iptv-favorite-toggle-news");
  await app.waitFor("label:取消关注 新闻直播");
  expect(calls()).toContain("add:chinese:https://example.com/news.m3u8");

  await app.press("id:iptv-source-custom");
  await app.waitFor("text:自定义频道");
  await app.waitUntil(() => app.enabled("id:iptv-favorite-toggle-custom-news"));
  expect(app.accessibility("id:iptv-favorite-toggle-custom-news")?.name).toBe("关注 自定义频道");
  await app.press("id:iptv-favorite-toggle-custom-news");
  await app.waitFor("label:取消关注 自定义频道");
  expect(calls()).toContain("add:custom:");

  await app.press("id:iptv-source-chinese");
  await app.waitFor("text:新闻直播");
  await app.waitUntil(() => app.enabled("id:iptv-favorite-toggle-news"));
  expect(app.accessibility("id:iptv-favorite-toggle-news")?.name).toBe("取消关注 新闻直播");

  await app.press("id:iptv-favorite-toggle-news");
  await app.waitFor("label:关注 新闻直播");
  expect(app.shows("id:iptv-channel-news")).toBe(true);
  expect(calls()).toContain("remove:chinese:https://example.com/news.m3u8");
}, 15_000);

for (const colorScheme of ["light", "dark"] as const) {
test(`IPTV 频道卡片整卡悬停，关注动作保留独立热区（${colorScheme}）`, async () => {
  const app = await open("./IptvPage.favorites-test-entry.tsx", {
    platform: "windows",
    colorScheme,
    width: 1200,
    height: 800,
  });

  await app.waitFor("text:新闻直播");
  await app.waitUntil(() => app.enabled("id:iptv-favorite-toggle-news"));
  const card = "id:iptv-channel-card-news";
  const openChannel = "id:iptv-channel-news";
  const favorite = "id:iptv-favorite-toggle-news";
  const bounds = app.layout(card);
  if (!bounds) throw new Error("IPTV 频道卡片未布局");
  expect(bounds.height).toBe(68);
  expect(app.spanStyle(`${card} >> text:新闻直播`)).toMatchObject({ fontSize: 14, fontWeight: 500 });
  expect(app.layout(openChannel)).toEqual(bounds);

  const rest = app.viewStyle(card)?.backgroundColor;
  const openBackground = app.viewStyle(openChannel)?.backgroundColor;
  expect(app.viewStyle(favorite)?.backgroundColor).toBe(undefined);
  await app.hover(openChannel);
  const hovered = app.viewStyle(card)?.backgroundColor;
  expect(hovered).not.toBe(rest);
  expect(app.viewStyle(openChannel)?.backgroundColor).toBe(openBackground);
  expect(app.viewStyle(favorite)?.backgroundColor).toBe(undefined);
  expect(app.viewStyle(favorite)?.opacity).toBe(1);
  expect(app.layout(card)).toEqual(bounds);

  await app.hover(favorite);
  expect(app.viewStyle(card)?.backgroundColor).toBe(hovered);
  expect(app.viewStyle(openChannel)?.backgroundColor).toBe(openBackground);
  expect(app.viewStyle(favorite)?.backgroundColor).toBe(undefined);
  expect(app.viewStyle(favorite)?.opacity).toBeLessThan(1);
  expect(app.layout(openChannel)).toEqual(bounds);

  await app.hover("id:iptv-source-mainland");
  expect(app.viewStyle(card)?.backgroundColor).toBe(rest);
}, 15_000);
}

test("IPTV 频道列表滚动条贴右缘并避让最右列卡片", async () => {
  const app = await open("./IptvPage.cancel-test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });

  for (const [width, height, columns] of [[1200, 800, 3], [1920, 600, 6], [960, 600, 3]]) {
    await app.setViewport(width, height);
    const card = `id:iptv-channel-card-batch-${columns}`;
    await app.waitFor(card);
    await app.hover(card);
    const page = app.layout("id:iptv-page");
    const list = app.layout("id:iptv-channel-list");
    const scrollbar = app.layout("label:IPTV 频道列表滚动条");
    const rightmost = app.layout(card);
    if (!page || !list || !scrollbar || !rightmost) throw new Error("IPTV 频道列表未完成布局");
    expect(Math.abs(list.x + list.width - (page.x + page.width))).toBeLessThanOrEqual(1);
    expect(Math.abs(scrollbar.x + scrollbar.width - (list.x + list.width))).toBeLessThanOrEqual(1);
    expect(scrollbar.x - rightmost.x - rightmost.width).toBeGreaterThanOrEqual(9);
    expect(scrollbar.x - rightmost.x - rightmost.width).toBeLessThanOrEqual(11);
  }
}, 15_000);

test("关注请求未完成时切换来源，旧失败结果不会覆盖新来源快照", async () => {
  const app = await open("./IptvPage.favorites-test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });

  await app.waitFor("text:新闻直播");
  await app.waitUntil(() => app.enabled("id:iptv-favorite-toggle-news"));
  await app.press("id:iptv-favorites-test-hold-add");
  await app.press("id:iptv-favorite-toggle-news");
  await app.waitFor("label:取消关注 新闻直播");

  await app.press("id:iptv-source-mainland");
  await app.waitFor("text:大陆新闻");
  await app.press("id:iptv-favorites-test-release-add");
  await app.waitFor("id:iptv-favorites-test-add-finished");

  await app.waitFor("label:取消关注 大陆新闻");
  expect(app.shows("id:iptv-channel-news")).toBe(false);
}, 15_000);

test("切回旧源和手动刷新都会等待该源未完成的关注写入", async () => {
  const app = await open("./IptvPage.favorites-test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });

  await app.waitFor("text:新闻直播");
  await app.waitUntil(() => app.enabled("id:iptv-favorite-toggle-news"));
  await app.press("id:iptv-favorites-test-hold-success");
  await app.press("id:iptv-favorite-toggle-news");
  await app.waitFor("label:取消关注 新闻直播");

  await app.press("id:iptv-source-mainland");
  await app.waitFor("text:大陆新闻");
  await app.press("id:iptv-source-chinese");
  await app.waitFor("text:新闻直播");
  expect(app.enabled("id:iptv-favorite-toggle-news")).toBe(false);

  await app.press("id:iptv-favorites-test-release-add");
  await app.waitFor("id:iptv-favorites-test-add-finished");
  await app.waitUntil(() => app.enabled("id:iptv-favorite-toggle-news"));
  expect(app.accessibility("id:iptv-favorite-toggle-news")?.name).toBe("取消关注 新闻直播");

  await app.press("id:iptv-favorites-test-hold-success");
  await app.press("id:iptv-favorite-toggle-sports");
  await app.waitFor("label:取消关注 体育直播");
  const listCount = () => app.texts("id:iptv-favorites-test-calls").join("").match(/list:chinese/g)?.length ?? 0;
  const before = listCount();

  await app.keyboard.press("f5");
  expect(listCount()).toBe(before);
  expect(app.shows("label:取消关注 体育直播")).toBe(true);

  await app.press("id:iptv-favorites-test-release-add");
  await app.waitFor("id:iptv-favorites-test-add-finished");
  await app.waitUntil(() => listCount() > before && app.enabled("id:iptv-favorite-toggle-sports"));
  expect(app.shows("label:取消关注 体育直播")).toBe(true);
  expect(app.shows("label:取消关注 新闻直播")).toBe(true);
  const afterWrite = listCount();
  await app.keyboard.press("f5");
  await app.waitUntil(() => listCount() > afterWrite);
}, 15_000);
