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

test("手机常驻搜索与分组面板组合筛选，关闭后保留筛选并可清除", async () => {
  const app = await openMobilePage();
  await app.waitFor("text:体育直播");
  expect(app.spanStyle("id:iptv-channel-card-news >> text:新闻直播")).toMatchObject({ fontSize: 13, fontWeight: 500 });
  expect(app.spanStyle("id:iptv-channel-card-news >> text:HLS")).toMatchObject({ fontSize: 12 });
  await app.type("id:iptv-search", "直播");
  await app.press("id:iptv-filters-toggle");
  await app.waitFor("id:iptv-group-list");
  await app.press("label:体育 1");
  await app.press("id:collection-filters-done");
  await waitForGone(app, "id:iptv-group-list");
  expect(app.shows("text:新闻直播")).toBe(false);
  expect(app.shows("text:体育直播")).toBe(true);
  expect(app.value("id:iptv-search")).toBe("直播");
  await app.press("id:iptv-filters-toggle");
  await app.press("id:iptv-clear-filters");
  await app.back();
  await app.waitFor("text:新闻直播");
  expect(app.value("id:iptv-search")).toBe("");
}, 15_000);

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

test("保存自定义列表后显式选源，清除正在看的地址后返回中文频道", async () => {
  const app = await openPage();
  const calls = () => app.texts().join("\n");
  await app.waitFor("id:iptv-source-custom");
  expect(calls()).not.toContain("load:https://example.test/first.m3u");

  await app.press("id:iptv-edit-custom-source");
  await app.waitFor("id:iptv-custom-source-url");
  expect(app.value("id:iptv-custom-source-url")).toBe("https://example.test/first.m3u");
  await app.clear("id:iptv-custom-source-url");
  await app.type("id:iptv-custom-source-url", "file:///tmp/list.m3u");
  await app.press("role:button[保存地址]");
  await app.waitFor("text:请输入 HTTP 或 HTTPS 地址");
  expect(calls()).not.toContain("save:");

  await app.clear("id:iptv-custom-source-url");
  await app.type("id:iptv-custom-source-url", "https://example.test/updated.m3u");
  expect(app.value("id:iptv-custom-source-url")).toBe("https://example.test/updated.m3u");
  await app.press("role:button[保存地址]");
  await app.waitFor("text:自定义地址已保存");
  expect(calls()).toContain("save:https://example.test/updated.m3u");
  expect(calls()).not.toContain("load:https://example.test/updated.m3u");

  await app.press("id:iptv-source-custom");
  await app.waitUntil(() => calls().includes("load:https://example.test/updated.m3u"));
  expect(app.accessibility("id:iptv-source-custom")?.selected).toBe(true);

  await app.press("id:iptv-edit-custom-source");
  await app.press("role:button[清除地址]");
  await app.waitFor("text:自定义地址已清除");
  await waitForGone(app, "id:iptv-source-custom");
  expect(calls()).toContain("save:null");
  expect(app.accessibility("id:iptv-source-chinese")?.selected).toBe(true);
}, 15_000);

test("自定义地址保存失败时保留原地址，不提示成功", async () => {
  const app = await openPage();
  await app.waitFor("id:iptv-source-custom");
  await app.press("role:button[模拟保存失败]");
  await app.press("id:iptv-edit-custom-source");
  await app.press("role:button[清除地址]");
  await app.waitFor("text:保存失败，请确认本机数据库可写后重试");
  expect(app.value("id:iptv-custom-source-url")).toBe("https://example.test/first.m3u");
  await app.keyboard.press("escape");
  await waitForGone(app, "id:iptv-custom-source-url");
  expect(app.shows("id:iptv-source-custom")).toBe(true);
  expect(app.shows("text:自定义地址已清除")).toBe(false);
}, 15_000);

test("载入真实列表、搜索过滤，并把检测请求与结果交给页面", async () => {
  const app = await openPage();

  await app.waitFor("text:新闻直播");
  expect(app.shows("text:5 个可原生播放")).toBe(true);
  expect(app.shows("text:1 个频道需要请求头")).toBe(true);
  expect(app.shows("text:体育直播")).toBe(true);
  expect(app.shows("text:带请求头的直播")).toBe(true);
  expect(app.texts().join("\n")).toContain(
    "load:https://iptv-org.github.io/iptv/languages/zho.m3u",
  );

  await app.type("id:iptv-search", "体育");
  await app.waitFor("text:体育直播");
  await waitForGone(app, "text:新闻直播");

  await app.press("label:清除搜索");
  await app.waitFor("text:新闻直播");
  await app.press("id:iptv-check");
  await app.waitFor("text:已检测 5 个频道");
  await app.waitFor("text:不可用：HTTP 404");

  const calls = app.texts().join("\n");
  expect(calls).toContain(
    "check:https://example.com/headed.m3u8|headers=User-Agent=NativeTest/1.0,Referer=https://example.com/portal",
  );

  await app.press("role:button[新闻 2]");
  await waitForGone(app, "text:体育直播");
  expect(app.accessibility("role:button[新闻 2]")?.selected).toBe(true);
  expect(app.shows("text:带请求头的直播")).toBe(true);

  await app.press("id:iptv-availability-filter");
  await app.press("不可用");
  await app.waitFor("id:iptv-empty");
  await app.press("id:iptv-clear-filters");
  await app.waitFor("text:体育直播");
  expect(app.accessibility("role:button[全部频道 5]")?.selected).toBe(true);
}, 15_000);

test("手动刷新播放列表传入强制刷新标记", async () => {
  const app = await openPage();
  const calls = () => app.texts().join("\n");

  await app.waitFor("text:新闻直播");
  expect(calls()).not.toContain("|refresh");

  await app.keyboard.press("f5");
  await app.waitUntil(() =>
    calls().includes("load:https://iptv-org.github.io/iptv/languages/zho.m3u|refresh"),
  );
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
  await app.press("id:iptv-cancel-test-unmount");
  await waitForGone(app, "id:iptv-page");
  await app.press("id:iptv-cancel-test-release-batch");
  await app.waitFor("id:iptv-cancel-test-first-batch-finished");

  const calls = app.texts().join("\n");
  expect(calls).toContain("batch:24");
  expect(calls).not.toContain("batch:6");
}, 15_000);

test("播放列表网络失败时仍可浏览已关注快照并打开频道", async () => {
  const app = await open("./IptvPage.playlist-error-test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });

  await app.waitFor("id:iptv-load-error");
  expect(app.shows("id:iptv-browse-favorites")).toBe(true);

  await app.press("id:iptv-browse-favorites");
  await app.waitFor("id:iptv-channel-favorite-news");
  expect(app.texts().join("\n")).toContain("已关注快照频道");

  await app.press("id:iptv-channel-favorite-news");
  await app.waitFor("id:iptv-player");
  expect(app.shows("text:已关注快照频道")).toBe(true);
}, 15_000);

test("关注数据库缺失不阻塞全部频道，并在已关注中给出可重试错误", async () => {
  const app = await open("./IptvPage.missing-db-test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });

  await app.waitFor("text:新闻直播");
  await app.waitFor("id:iptv-favorites-warning");
  expect(app.texts().join("\n")).toContain("本机关注数据库尚未就绪，仍可浏览全部频道。");
  expect(app.shows("id:iptv-channel-news")).toBe(true);

  await app.press("id:iptv-browse-favorites");
  await app.waitFor("id:iptv-favorites-error");
  expect(app.shows("id:iptv-favorites-retry")).toBe(true);

  await app.press("id:iptv-browse-all");
  await app.waitFor("id:iptv-channel-news");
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

  await app.press("id:iptv-browse-favorites");
  await app.waitFor("id:iptv-channel-news");
  await app.press("id:iptv-favorite-toggle-news");
  await app.waitFor("id:iptv-favorites-empty");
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

  for (const [width, height, columns] of [[1200, 800, 3], [1920, 600, 5], [960, 600, 2]]) {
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

  await app.press("id:iptv-browse-favorites");
  await app.waitFor("id:iptv-channel-mainland-news");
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
  await app.press("id:iptv-browse-favorites");
  await app.waitFor("id:iptv-channel-sports");

  await app.keyboard.press("f5");
  expect(app.shows("id:iptv-channel-sports")).toBe(true);

  await app.press("id:iptv-favorites-test-release-add");
  await app.waitFor("id:iptv-favorites-test-add-finished");
  await app.waitFor("id:iptv-channel-sports");
  expect(app.shows("id:iptv-channel-news")).toBe(true);
}, 15_000);
