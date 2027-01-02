import { expect, open, test } from "nsh/test";
import type { DownloadStartInput } from "../downloads";
import type { VideoDubbingPreferences } from "rlive-native";

const dubbingDefaults: VideoDubbingPreferences = {
  model: "qwen3-tts-0.6b", provider: "auto",
  voiceClone: false, voice: "serena", volume: 100, originalVolume: 20, autoTranslate: true,
};

const modules = {
  "rlive-native": {
    "Settings.getBlockedVideoAuthors": async () => [],
    "Settings.getVideoDubbingPreferences": async () => dubbingDefaults,
    "Video.detail": async (_kind: string, id: string) => ({
      id, kind: "ugc", siteId: "bilibili", title: "竖屏测试视频", cover: "", author: "测试作者", duration: 120,
      description: "",
      parts: [{ id: "1", cid: 1, title: "正片", duration: 120 }],
      related: [],
      descriptionSpans: [],
    }),
    "Video.open": async () => ({ sessionId: "test", url: "https://example.test/test.mp4", qualities: [], quality: "0" }),
    "VideoDownloads.start": async (request: DownloadStartInput) => ({
      id: "download-test", kind: request.kind, contentId: request.contentId, partId: request.partId,
      title: request.title, cover: "", author: "测试作者", duration: 120, quality: request.quality, qualityLabel: "平台默认",
      status: "queued", downloadedBytes: 0, totalBytes: 0, createdAt: 1, watchProgress: 0, watchDuration: 120,
    }),
    "ImageCache.source": async (url: string) => url,
    "Video.close": () => undefined,
    "Video.playerMeta": async () => ({ subtitles: [], chapters: [] }),
    "Video.danmaku": async () => ({ items: [] }),
    "Video.comments": async () => ({ items: [], hasMore: false }),
    "Video.sidebarStats": async () => ({}),
    "VideoLibrary.videoHistoryGet": async () => null,
    "VideoLibrary.videoFavoriteList": async () => [],
    "VideoLibrary.videoFavoriteSet": async () => undefined,
    "VideoLibrary.videoFavoriteGroups": async () => [],
  },
};

const COMMENTS = {
  items: [{
    id: "comment-1",
    author: "评论用户",
    content: "一级评论",
    createdAt: 0,
    likeCount: 0,
    isUploader: false,
    likedByUp: false,
    pictures: [] as string[],
    replies: [{
      id: "reply-1",
      author: "回复用户",
      content: "二级回复",
      createdAt: 0,
      likeCount: 0,
      isUploader: false,
      likedByUp: false,
      pictures: [] as string[],
      replies: [],
      replyCount: 0,
    }],
    replyCount: 1,
  }],
  hasMore: false,
  total: 1,
  nextPage: null,
};

test("手机竖滑调亮度与音量不唤醒控制栏，横滑、取消和锁定不串手势", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 360, height: 780, clock: {}, reducedMotion: true,
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "DeviceLevels.read": { brightness: 40, volume: 60, brightnessWritable: true },
      "DeviceLevels.setBrightness": 62,
      "DeviceLevels.setVolume": 33,
    } },
  });
  const target = "id:video-touch-surface";
  const video = "id:seekable-video";
  const expectControls = (opacity: number) => {
    expect(app.viewStyle("id:seekable-player-hud")?.effectiveOpacity).toBe(opacity);
    expect(app.viewStyle("id:seekable-player-controls")?.effectiveOpacity).toBe(opacity);
  };
  await app.waitFor(video);
  await app.nativeEvent(video, "load", { duration: 120, size: { width: 1280, height: 720 } });
  await app.nativeEvent(video, "progress", { currentTime: 0, duration: 120 });
  await app.nativeEvent(video, "progress", { currentTime: 1, duration: 120 });
  const favorite = app.layout("id:video-favorite-toggle")!;
  const settings = app.layout("id:seekable-player-playback-settings")!;
  expect(app.layout("label:看短视频")!.x - favorite.x - favorite.width).toBe(2);
  expect(app.layout("id:video-captions-toggle")!.x - settings.x - settings.width).toBe(0);
  await app.clock!.fastForward(2_100);
  expectControls(0);
  await app.touch([{ id: 1, actions: [
    { type: "down", target, position: { x: 90, y: 120 } },
    { type: "move", position: { x: 89, y: 90 } },
    { type: "move", position: { x: 230, y: 80 } },
  ] }]);
  await app.waitFor("亮度 62%");
  expectControls(0);
  await app.touch([{ id: 1, actions: [{ type: "up" }] }]);
  expectControls(0);
  await app.touch([{ id: 2, actions: [
    { type: "down", target, position: { x: 270, y: 60 } },
    { type: "move", position: { x: 268, y: 110 } },
    { type: "up" },
  ] }]);
  await app.waitFor("媒体音量 33%");
  expectControls(0);
  await app.touch([{ id: 3, actions: [
    { type: "down", target, position: { x: 70, y: 120 } },
    { type: "move", position: { x: 115, y: 120 } },
    { type: "move", position: { x: 100, y: 45 } },
    { type: "cancel" },
  ] }]);
  expect(app.shows("亮度 62%")).toBe(false);
  expectControls(1);
  await app.press("id:video-sidebar-toggle");
  await app.press("id:seekable-player-lock");
  await app.drag(target, { x: 0, y: 80 });
  expect(app.shows("媒体音量 33%")).toBe(false);
});

test("自动亮度下左侧竖滑无需系统写权限，退到后台释放窗口亮度", async () => {
  const writes: (number | null)[] = [];
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 360, height: 780, clock: {}, reducedMotion: true,
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "DeviceLevels.read": { brightness: 40, volume: 60, automaticBrightness: true, brightnessWritable: false },
      "DeviceLevels.setWindowBrightness": (value: number | null) => { writes.push(value); },
    } },
  });
  await app.waitFor("id:seekable-video");
  await app.touch([{ id: 1, actions: [
    { type: "down", target: "id:video-touch-surface", position: { x: 70, y: 120 } },
    { type: "move", position: { x: 70, y: 80 } },
    { type: "up" },
  ] }]);
  await app.waitFor("亮度 62%");
  expect(app.dialogs()).toHaveLength(0);
  await app.setLifecycle("inactive");
  expect(writes).toEqual([62]);
  await app.setLifecycle("background");
  expect(writes).toEqual([62, null]);
});

test("旧宿主没有 DeviceLevels 时仍可打开播放器，竖滑不会请求系统权限或报错", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 360, height: 780, clock: {}, reducedMotion: true,
    modules: { "rlive-native": { ...modules["rlive-native"], DeviceLevels: null } },
  });
  await app.waitFor("id:seekable-video");
  await app.touch([{ id: 1, actions: [
    { type: "down", target: "id:video-touch-surface", position: { x: 70, y: 120 } },
    { type: "move", position: { x: 70, y: 80 } },
    { type: "up" },
  ] }]);
  expect(app.dialogs()).toHaveLength(0);
  expect(app.shows("无法读取系统亮度或媒体音量，请重试。")).toBe(false);
  await app.press("id:video-sidebar-toggle");
  await app.waitFor("id:seekable-player-lock");
});

test("未授权时左滑区每次手势只确认一次，取消不打开授权页", async () => {
  let requests = 0;
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 360, height: 780, clock: {}, reducedMotion: true,
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "DeviceLevels.read": { brightness: 40, volume: 60, brightnessWritable: false },
      "DeviceLevels.requestBrightnessAccess": async () => { requests++; return true; },
    } },
  });
  await app.waitFor("id:seekable-video");
  const swipe = () => app.touch([{ id: 1, actions: [
    { type: "down", target: "id:video-touch-surface", position: { x: 70, y: 120 } },
    { type: "move", position: { x: 70, y: 100 } },
    { type: "move", position: { x: 70, y: 80 } },
    { type: "up" },
  ] }]);
  await swipe();
  expect(app.dialogs().length).toBe(1);
  expect(requests).toBe(0);
  app.onDialog(() => "去设置");
  await swipe();
  await app.waitUntil(() => requests === 1);
});

test("相关视频右键屏蔽 UP 主只更新推荐，不切换当前播放", async () => {
  const opened: string[] = [];
  const card = { kind: "ugc", id: "BV1", siteId: "bilibili", title: "当前播放", author: "作者", authorId: "42", duration: 60, cover: "" };
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 1280, height: 720, clock: {}, reducedMotion: true,
    host: { params: { catalog: true } },
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Settings.getVideoRecommendApi": async () => "app",
      "Settings.setVideoAuthorBlocked": async (platform: string, authorId: string, name: string) => [{ platform, authorId, name }],
      "Video.browse": async () => ({ items: [card], hasMore: false }),
      "Video.detail": async () => ({
        ...card, description: "", parts: [{ id: "1", cid: 1, title: "正片", duration: 60 }],
        related: [{ ...card, id: "BV2", title: "同作者推荐", playCount: 876 }, { ...card, id: "BV3", title: "其他推荐", authorId: "23" }],
      }),
      "Video.open": async (_kind: string, id: string) => {
        opened.push(id);
        return { sessionId: id, url: "https://example.test/test.mp4", qualities: [], quality: "0" };
      },
    } },
  });
  await app.waitFor("label:打开 当前播放");
  await app.press("label:打开 当前播放");
  await app.waitFor("label:打开 同作者推荐");
  expect(app.shows("label:打开 同作者推荐 >> text:876")).toBe(true);
  expect(app.accessibility("label:打开 同作者推荐")?.description).toContain("876 次播放");
  await app.rightClick("label:打开 同作者推荐");
  await app.press("text:屏蔽此 UP 主");
  await app.waitFor("label:打开 同作者推荐", { state: "gone" });
  expect(app.shows("label:打开 其他推荐")).toBe(true);
  expect(app.shows("id:seekable-video")).toBe(true);
  expect(opened).toEqual(["BV1"]);
});

test("手机点播搜索与分类栏同高同位置，筛选同排，粘贴作品链接直接播放", async () => {
  const searches: string[] = [];
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 360, height: 780, fontScale: 1.3, reducedMotion: true, clock: {},
    storage: { video_search_history: '["动画"]' },
    host: { params: { catalog: true } },
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Settings.getVideoRecommendApi": async () => "app",
      "Video.searchSuggestions": async () => [],
      "Video.searchZones": async () => [{ id: "3", label: "音乐" }],
      "Video.browse": async (_site: string, section: string, keyword: string) => {
        if (section === "search") searches.push(keyword);
        return { items: [{ id: "1", kind: "ugc", siteId: "bilibili", title: "动画短片", cover: "", author: "作者", duration: 30 }], hasMore: false };
      },
    } },
  });
  const category = app.layout("id:video-category-bar")!;
  const chip = app.layout("id:video-section-bilibili-recommend")!;
  await app.press("id:video-search-open");
  const input = "id:video-search-input";
  const toggle = "id:video-search-filter-toggle";
  expect(app.shows(toggle)).toBe(false);
  await app.setKeyboardHeight(300);
  await app.waitFor("id:video-search-history");
  expect(app.layout("id:video-search-history")!.y).toBeGreaterThanOrEqual(category.y + category.height);
  await app.setViewport(780, 420);
  await app.waitFor("id:video-search-history", { state: "gone" });
  expect(app.shows("id:video-search-hint")).toBe(false);
  expect(app.shows(input)).toBe(true);
  await app.setViewport(360, 780);
  await app.waitFor("id:video-search-history");
  await app.press("label:复用最近搜索 动画");
  await app.setKeyboardHeight(0);
  await app.waitFor("id:video-search-history", { state: "gone" });
  expect(app.value(input)).toBe("动画");
  await app.waitFor(toggle);
  await app.waitFor("id:video-cards");
  expect(app.layout("id:video-cards")!.y).toBeGreaterThanOrEqual(category.y + category.height + 8);
  expect(app.layout("id:video-search-bar")).toMatchObject({ height: category.height, y: category.y });
  for (const control of ["id:video-search-frame", "id:video-search-clear", "id:video-search-submit", toggle]) {
    expect(app.layout(control)).toMatchObject({ height: chip.height, y: chip.y, clipped: false });
  }
  const frame = app.layout("id:video-search-frame")!;
  expect(frame.x + frame.width).toBeLessThanOrEqual(app.layout(toggle)!.x);
  expect(app.layout(toggle)!.x + app.layout(toggle)!.width).toBe(category.width - frame.x);
  await app.touch([{ id: 1, actions: [{ type: "down", target: input }, { type: "up" }] }]);
  await app.clock!.fastForward(400);
  expect(app.shows("id:video-search-suggestions")).toBe(false);
  await app.press(toggle);
  await app.waitFor("id:video-search-filters");
  const first = app.layout("label:综合排序")!;
  const last = app.layout("label:评论最多")!;
  expect(first.height).toBeGreaterThanOrEqual(48);
  expect(last.y).toBeGreaterThanOrEqual(first.y + first.height);
  expect(last.x + last.width).toBeLessThanOrEqual(344);
  for (const label of ["按时长筛选", "按分区筛选", "按发布时间筛选"]) {
    const field = app.layout("label:" + label)!;
    expect(field.height).toBeGreaterThanOrEqual(48);
    expect(field.x).toBe(first.x);
    expect(field.y).toBeGreaterThanOrEqual(last.y + last.height);
  }
  await app.setViewport(320, 780);
  expect(app.layout("label:最新发布")!.y).toBeGreaterThan(app.layout("label:综合排序")!.y);
  await app.setViewport(360, 780);
  await app.press("label:最新发布");
  await app.press("label:按分区筛选");
  await app.press("role:option[音乐]");
  await app.press("id:video-search-filter-done");
  await app.waitFor("label:视频筛选，已选 2 项");
  expect(searches).toEqual(["动画", "动画", "动画"]);
  await app.press("id:video-search-clear");
  const link = "https://www.bilibili.com/video/BV1GJ411x7h7";
  await app.paste(input, { text: link });
  expect(app.shows("id:video-search-direct-open")).toBe(false);
  await app.waitFor("id:video-playback");
  await app.back();
  await app.waitFor(input);
  await app.clock!.fastForward(1000);
  expect(app.value(input)).toBe(link);
  expect(app.shows("id:video-playback")).toBe(false);
  expect(app.storage().video_search_history).toBe('["动画"]');
});

test("手机大字号视频卡片的长短标题共用两行高度，署名对齐", async () => {
  let release!: () => void;
  const loading = new Promise<void>((resolve) => { release = resolve; });
  const card = { kind: "ugc", id: "BV1", siteId: "bilibili", title: "示例", author: "作者甲", duration: 60, cover: "" };
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 360, height: 780, fontScale: 1.5, reducedMotion: true,
    host: { params: { catalog: true } },
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Settings.getVideoRecommendApi": async () => "app",
      "Video.browse": () => loading.then(() => ({
        items: [{ ...card, duration: 3661, playCount: 12345 }, { ...card, id: "BV2", title: "长标题".repeat(12), author: "作者乙" }], hasMore: false,
      })),
    } },
  });
  await app.waitFor("id:video-cards-loading-card-0");
  const skeleton = app.layout("id:video-cards-loading-card-0");
  release();
  await app.waitFor("text:作者乙");
  expect(app.layout("label:打开 示例")).toEqual(skeleton);
  expect(app.spanStyle("text:示例")).toMatchObject({ fontSize: 19.5, fontWeight: 500 });
  expect(app.layout("text:示例")!.height).toBe(54);
  expect(app.spanStyle("text:作者甲").fontSize).toBe(18);
  expect(app.layout("text:作者甲")!.y).toBe(app.layout("text:作者乙")!.y);
  const views = app.layout("text:1.2万")!;
  const duration = app.layout("text:1:01:01")!;
  expect(views.y).toBe(duration.y);
  expect(views.x + views.width).toBeLessThan(duration.x);
  expect(app.accessibility("label:打开 示例")?.description).toBe("12345 次播放，时长 1:01:01");
});

test("视频卡片长按只开菜单，文章链接与编号保留平台前缀", async () => {
  const cardData = { kind: "ugc", id: "BV1GJ411x7h7", siteId: "bilibili", title: "示例视频", author: "示例作者", duration: 60, playCount: 270, cover: "" };
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 360, height: 720, clock: {}, reducedMotion: true,
    host: { params: { catalog: true } },
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Settings.getVideoRecommendApi": async () => "app",
      "Video.browse": async (site: string, section: string) => {
        if (site === "bilibili") return { items: [cardData], hasMore: false };
        const article = section === "article";
        return { items: [{ ...cardData, siteId: site, kind: article ? "acfun-article" : "acfun", id: "789", title: article ? "示例文章" : "A 站视频" }], hasMore: false };
      },
    } },
  });
  const card = "label:打开 示例视频";
  await app.waitFor(card);
  expect(app.spanStyle(card + " >> text:1:00").fontSize).toBe(11);
  expect(app.spanStyle(card + " >> text:270").fontSize).toBe(11);
  await app.longPress(card);
  await app.waitFor("text:复制视频链接");
  await app.press("text:复制视频链接");
  expect(app.clipboard()).toBe("https://www.bilibili.com/video/BV1GJ411x7h7");
  expect(app.shows(card)).toBe(true);
  await app.press("id:video-site-acfun");
  await app.waitFor("label:打开 A 站视频");
  await app.longPress("label:打开 A 站视频");
  await app.press("text:复制视频链接");
  expect(app.clipboard()).toBe("https://www.acfun.cn/v/ac789");
  await app.press("id:video-section-acfun-article");
  const article = "label:打开 示例文章";
  await app.waitFor(article);
  expect(app.shows(article + " >> text:270")).toBe(false);
  await app.longPress(article);
  await app.waitFor("text:复制文章编号");
  expect(app.shows("text:收藏视频")).toBe(false);
  await app.press("text:复制文章编号");
  expect(app.clipboard()).toBe("aa789");
  await app.longPress(article);
  await app.press("text:复制文章链接");
  expect(app.clipboard()).toBe("https://www.acfun.cn/a/aa789");
  await app.failOpenUrls("https://www.acfun.cn/*");
  await app.longPress(article);
  await app.press("text:在浏览器中打开");
  await app.waitFor("text:无法在浏览器中打开，请稍后重试。");
  expect(app.shows(article)).toBe(true);
}, 15_000);

test("手机从加载或播放状态返回时撤销原生实例，迟到的取流结果只关闭会话", async () => {
  const card = { kind: "ugc", siteId: "bilibili", id: "BV1test", title: "返回测试", author: "作者", cover: "", duration: 120 };
  const closed: string[] = [];
  const stopped: number[] = [];
  let release: (() => void) | undefined;
  let requests = 0;
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 360, height: 780, clock: {},
    host: { params: { catalog: true } },
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Settings.getVideoRecommendApi": async () => "app",
      "Video.browse": async () => ({ items: [card], hasMore: false }),
      "Video.open": async () => {
        const id = String(++requests);
        if (id === "1") await new Promise<void>((resolve) => { release = resolve; });
        return { ...await modules["rlive-native"]["Video.open"](), sessionId: id };
      },
      "Video.close": (id: string) => { closed.push(id); },
      "Video.stopPlayer": (id: number) => { stopped.push(id); },
    } },
  });
  const target = "label:打开 返回测试";
  const video = "id:seekable-video";
  await app.waitFor(target);
  const firstOpen = app.press(target);
  await app.waitUntil(() => Boolean(release));
  await app.back();
  await app.waitFor(target);
  release!();
  await firstOpen;
  await app.waitUntil(() => closed.length === 1);
  expect(app.shows(video)).toBe(false);
  expect(stopped).toEqual([]);

  const mounted: number[] = [];
  for (const playing of [false, true]) {
    await app.press(target);
    await app.waitFor(video);
    const { playerId } = app.nativeProps(video)!.props as { playerId: number };
    mounted.push(playerId);
    if (playing) {
      await app.nativeEvent(video, "load", { duration: 120, size: { width: 1280, height: 720 } });
      await app.nativeEvent(video, "progress", { currentTime: 0, duration: 120 });
      await app.nativeEvent(video, "progress", { currentTime: 1, duration: 120 });
    }
    await app.back();
    await app.waitFor(target);
    expect(stopped).toEqual(mounted);
    expect(app.shows(video)).toBe(false);
  }
  expect(mounted[0]).not.toBe(mounted[1]);
  expect(closed).toEqual(["1", "2", "3"]);
}, 15_000);

test("短视频按请求顺序播放，评论从底部展开，详情返回保留当前条目", async () => {
  const requests: unknown[][] = [];
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 360, height: 780, clock: {}, reducedMotion: true,
    host: { params: { catalog: true } },
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Settings.getVideoRecommendApi": async () => "app",
      "Video.browse": async () => ({ items: [], hasMore: false }),
      "Video.shorts": async (...args: unknown[]) => {
        requests.push(args);
        return { items: [3, 1, 2].map((cid) => ({
          id: `BV${cid}`, kind: "ugc", siteId: "bilibili", title: `推荐片${cid}`, cid: 1, aid: `${cid}`,
          author: "作者", authorId: "100", duration: 60, cover: "", playCount: 80,
          orientation: cid === 3 ? "landscape" : "portrait",
        })), hasMore: false };
      },
      "Video.open": async (_kind: string, id: string) => ({ sessionId: id, url: `https://example.test/${id}.mp4` }),
      "VideoLibrary.videoFollowList": async () => [],
      "VideoLibrary.videoFollowGroupList": async () => [],
      "LiveDanmakuSend.status": async () => ({ available: false }),
    } },
  });
  const entry = "id:video-shorts-open";
  await app.waitFor(entry);
  expect(app.layout(entry)!.width).toBeGreaterThanOrEqual(48);
  expect(app.layout("id:video-site-acfun")!.x + app.layout("id:video-site-acfun")!.width).toBeLessThanOrEqual(app.layout(entry)!.x);
  await app.press("id:video-site-acfun");
  expect(app.shows(entry)).toBe(false);
  await app.press("id:video-site-bilibili");
  await app.press(entry);
  await app.waitFor("推荐片3");
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every((args) => args.length === 3)).toBe(true);
  expect(app.shows("id:shorts-portrait")).toBe(false);
  expect(app.shows("id:shorts-mixed")).toBe(false);
  expect(app.layout("id:shorts-action-rail")!.y).toBeGreaterThanOrEqual(64);
  expect(app.layout("id:shorts-info")!.y + app.layout("id:shorts-info")!.height).toBeLessThanOrEqual(app.layout("id:shorts-bottom-bar")!.y);
  await app.drag("id:shorts-gestures", { x: 0, y: -100 });
  await app.waitFor("推荐片1");
  await app.drag("id:shorts-gestures", { x: 0, y: -100 });
  await app.waitFor("推荐片2");
  await app.press("id:shorts-comment-button");
  await app.waitFor("id:video-comments");
  expect(app.layout("id:shorts-comments")!.width).toBeGreaterThan(340);
  expect(app.layout("id:seekable-video")!.width).toBe(360);
  await app.back();
  await app.waitFor("id:shorts-comments", { state: "gone" });
  await app.press("id:shorts-detail-button");
  await app.waitUntil(() => app.enabled("label:看短视频"));
  await app.press("label:看短视频");
  await app.waitFor("推荐片2");
  await app.setViewport(780, 360);
  expect(app.layout("id:shorts-action-rail")!.y).toBeGreaterThanOrEqual(64);
  await app.back();
  await app.waitFor(entry);
}, 15_000);

test("短视频评论楼层通过系统返回先回一级再关闭面板", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 360, height: 780, clock: {}, reducedMotion: true,
    host: { params: { catalog: true } },
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Settings.getVideoRecommendApi": async () => "app",
      "Video.browse": async () => ({ items: [], hasMore: false }),
      "Video.shorts": async () => ({
        items: [{
          id: "BV1", kind: "ugc", siteId: "bilibili", title: "推荐片1", cid: 1, aid: "1",
          author: "作者", authorId: "100", duration: 60, cover: "", playCount: 80,
        }],
        hasMore: false,
      }),
      "Video.open": async () => ({ sessionId: "short", url: "https://example.test/short.mp4" }),
      "Video.comments": async () => COMMENTS,
      "Video.commentReplies": async () => ({ items: COMMENTS.items[0].replies, hasMore: false, total: 1, nextPage: null }),
      "VideoLibrary.videoFollowList": async () => [],
      "VideoLibrary.videoFollowGroupList": async () => [],
      "LiveDanmakuSend.status": async () => ({ available: false }),
    } },
  });
  await app.waitFor("id:video-shorts-open");
  await app.press("id:video-shorts-open");
  await app.waitFor("推荐片1");
  await app.press("id:shorts-comment-button");
  await app.waitFor("id:video-comment-content-comment-1");
  await app.press("label:查看全部 1 条回复");
  await app.waitFor("id:video-comment-content-reply-1");

  await app.back();

  await app.waitFor("id:video-comment-reply-preview-reply-1");
  expect(app.shows("id:shorts-comments")).toBe(true);
  await app.back();
  await app.waitFor("id:shorts-comments", { state: "gone" });
}, 15_000);

test("下载当前集每次默认同时缓存弹幕，可关闭并只提交本次选择", async () => {
  const choices: boolean[] = [];
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 960, height: 600, clock: {}, reducedMotion: true,
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "VideoDownloads.start": async (request: DownloadStartInput) => {
        choices.push(request.cacheDanmaku);
        return modules["rlive-native"]["VideoDownloads.start"](request);
      },
    } },
  });
  const trigger = "id:video-download-current";
  const toggle = "label:同时缓存弹幕";
  await app.waitUntil(() => app.enabled(trigger));
  await app.press(trigger);
  await app.waitFor(toggle);
  expect(app.accessibility(toggle)?.checked).toBe("true");
  await app.press(toggle);
  expect(app.accessibility(toggle)?.checked).toBe("false");
  await app.press("id:download-dialog-confirm");
  await app.waitFor(toggle, { state: "gone" });
  await app.press(trigger);
  await app.waitFor(toggle);
  expect(app.accessibility(toggle)?.checked).toBe("true");
  await app.press("id:download-dialog-confirm");
  await app.waitFor(toggle, { state: "gone" });
  expect(choices).toEqual([false, true]);
});

test("手机播放操作从底部打开，返回不离开播放器，横屏选择设置后只留详情抽屉", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 360, height: 780, clock: {}, modules, reducedMotion: true,
  });
  const trigger = "id:video-more-actions";
  const panel = "id:video-more-actions-menu";
  await app.waitUntil(() => app.enabled(trigger));
  await app.press(trigger);
  await app.waitFor(panel);
  expect(app.layout(panel)!.y).toBeGreaterThan(390);
  expect(app.layout(panel)!.width).toBeGreaterThan(300);
  expect(app.shows("id:video-more-download")).toBe(true);
  await app.press("id:video-more-download");
  await app.waitFor("id:download-dialog");
  await app.press("id:download-dialog-confirm");
  await app.waitFor("已加入下载队列，可到关注页查看。");
  await app.back();
  await app.waitFor(panel, { state: "gone" });
  await app.press(trigger);
  await app.press("label:关闭播放操作");
  await app.waitFor(panel, { state: "gone" });
  await app.setViewport(780, 360);
  await app.press(trigger);
  await app.press("id:video-more-danmaku-settings");
  await app.waitFor(panel, { state: "gone" });
  await app.waitFor("id:video-sidebar-close");
  expect(app.accessibility("id:video-sidebar-settings")?.selected).toBe(true);
  await app.back();
  await app.waitFor("id:video-sidebar-close", { state: "gone" });
  expect(app.shows("id:seekable-player")).toBe(true);
}, 15_000);

test("触屏播放设置使用宽菜单，切换倍速后关闭并保留选择", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "ios", width: 390, height: 844, clock: {}, modules, colorScheme: "light",
    safeArea: { top: 40, bottom: 32, left: 0, right: 0 },
  });
  const trigger = "id:seekable-player-playback-settings";
  const option = "role:menuitemradio[1.5 倍]";
  await app.waitUntil(() => app.enabled(trigger));
  await app.press(trigger);
  await app.waitFor(option);
  expect(app.layout("id:seekable-player-rate-options")!.width).toBeGreaterThan(320);
  expect(app.layout(option)!.height).toBeGreaterThanOrEqual(48);
  await app.press(option);
  await app.waitFor(option, { state: "gone" });
  await app.press(trigger);
  await app.waitFor(option);
  expect(app.accessibility(option)?.checked).toBe("true");
  expect(app.shows("id:video-dubbing-language")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitFor(option, { state: "gone" });
}, 15_000);

test("Windows 无字幕时禁用平台字幕按钮，播放设置不再列出配音", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 1280, height: 720, clock: {}, modules, colorScheme: "dark", reducedMotion: true,
  });
  const trigger = "id:seekable-player-playback-settings";
  await app.waitUntil(() => app.enabled(trigger));
  await app.waitFor("id:video-captions-toggle");
  expect(app.enabled("id:video-captions-toggle")).toBe(false);
  await app.press(trigger);
  await app.waitFor("循环播放");
  expect(app.shows("AI 配音")).toBe(false);
  expect(app.shows("id:video-dubbing-language")).toBe(false);
}, 15_000);

const captionTrigger = "id:video-captions-toggle";
const captionOff = "id:video-captions-off";
const primarySelect = "role:combobox[主字幕]";
const dubbingSelect = "role:combobox[配音语言]";
const secondarySelect = "role:combobox[副字幕]";
const chineseOption = "role:option[简体中文]";
const englishOption = "role:option[English]";
const secondaryOff = "role:option[关闭副字幕]";
const translateEnglish = "role:option[Google 翻译为英语]";
const primaryCaption = "id:video-caption-primary";
const secondaryCaption = "id:video-caption-secondary";
const chineseTrack = { lan: "zh-CN", label: "简体中文", url: "https://example.test/zh.vtt" };
const englishTrack = { lan: "en", label: "English", url: "https://example.test/en.vtt" };
const chineseVtt = "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n主字幕";

test("Windows 点播字幕、播放设置和章节支持悬停打开", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 1280, height: 720, clock: {}, reducedMotion: true,
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Video.playerMeta": async () => ({ subtitles: [chineseTrack, englishTrack], chapters: [{ startTime: 0, endTime: 60, title: "第一章" }] }),
      "Video.subtitle": async () => chineseVtt,
    } },
  });
  await app.waitUntil(() => app.enabled(captionTrigger));
  await app.hover(captionTrigger);
  await app.waitFor(primarySelect);
  expect(app.shows(secondarySelect)).toBe(true);
  expect(app.shows("双语字幕")).toBe(false);
  expect(app.shows(chineseOption)).toBe(false);
  await app.hover(primarySelect);
  await app.wait(300);
  expect(app.shows(primarySelect)).toBe(true);
  await app.press(primarySelect);
  await app.hover(chineseOption);
  await app.wait(300);
  expect(app.shows(chineseOption)).toBe(true);
  await app.press(chineseOption);
  await app.wait(350);
  expect(app.shows(chineseOption)).toBe(false);
  expect(app.enabled(secondarySelect)).toBe(true);
  await app.hover(secondarySelect);
  await app.press(secondarySelect);
  await app.hover(englishOption);
  await app.press(englishOption);
  await app.wait(350);
  expect(app.shows(englishOption)).toBe(false);
  expect(app.shows(secondarySelect)).toBe(true);
  await app.hover(secondarySelect);
  await app.hover("id:seekable-player-playback-settings");
  await app.waitFor("循环播放");
  await app.waitFor(captionOff, { state: "gone" });
  expect(app.shows(primarySelect)).toBe(false);
  await app.hover("id:video-chapters-toggle");
  await app.waitFor("id:video-chapters-list");
  await app.waitFor("循环播放", { state: "gone" });
}, 15_000);

test("Windows 字幕默认关闭，主副字幕独立选择并优先使用人工副轨", async () => {
  const loaded: string[] = [];
  const japaneseTrack = { lan: "ja", label: "日语", url: "https://example.test/ja.vtt" };
  const traditionalTrack = { lan: "zh-TW", label: "繁体中文", url: "https://example.test/zh-tw.vtt" };
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 1280, height: 720, clock: {}, reducedMotion: true,
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Video.playerMeta": async () => ({ subtitles: [chineseTrack, { lan: "ai-en", label: "自动英语", url: "https://example.test/ai.vtt" }, englishTrack, japaneseTrack, traditionalTrack], chapters: [] }),
      "Video.subtitle": async (url: string) => {
        loaded.push(url);
        return url === chineseTrack.url ? chineseVtt : "WEBVTT\n\n00:00:02.000 --> 00:00:06.000\nEnglish line";
      },
    } },
  });
  await app.waitUntil(() => app.enabled(captionTrigger));
  await app.press(captionTrigger);
  expect(app.accessibility(captionOff)?.selected).toBe(true);
  expect(app.shows("简体中文")).toBe(false);
  expect(app.shows(primarySelect)).toBe(true);
  expect(app.enabled(secondarySelect)).toBe(false);
  expect(loaded).toEqual([]);
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  await app.waitFor(chineseOption);
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.enabled(secondarySelect));
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  await app.waitFor(englishOption);
  expect(app.shows(chineseOption)).toBe(false);
  expect(app.shows("role:option[繁体中文]")).toBe(true);
  expect(app.shows("role:option[日语]")).toBe(true);
  expect(app.shows(translateEnglish)).toBe(false);
  await app.press(englishOption);
  await app.waitUntil(() => loaded.length === 2);
  expect(loaded).toEqual([chineseTrack.url, englishTrack.url]);
  await app.press(secondarySelect);
  expect(app.accessibility(englishOption)?.selected).toBe(true);
  await app.press(secondaryOff);
  await app.press(secondarySelect);
  expect(app.accessibility(secondaryOff)?.selected).toBe(true);
  await app.press("role:option[日语]");
  await app.waitUntil(() => loaded.includes(japaneseTrack.url));
  await app.press(primarySelect);
  await app.press(englishOption);
  await app.press(secondarySelect);
  expect(app.accessibility(secondaryOff)?.selected).toBe(true);
  await app.press("role:option[繁体中文]");
  await app.waitUntil(() => loaded.includes(traditionalTrack.url));
  await app.press(primarySelect);
  expect(app.accessibility(englishOption)?.selected).toBe(true);
  await app.press(englishOption);
  await app.press(secondarySelect);
  expect(app.accessibility("role:option[繁体中文]")?.selected).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor(secondaryOff, { state: "gone" });
  expect(app.shows(secondarySelect)).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor(secondarySelect, { state: "gone" });
  await app.keyboard.press("enter");
  await app.waitFor(captionOff);
  await app.press(captionOff);
  await app.press(captionTrigger);
  expect(app.accessibility(captionOff)?.selected).toBe(true);
  expect(app.enabled(secondarySelect)).toBe(false);
}, 15_000);

test("Windows 双语字幕分别按播放时钟显示，跳转时隐藏", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 1280, height: 720, reducedMotion: true,
    host: { params: { captionClock: true } },
  });
  expect(app.shows(primaryCaption)).toBe(false);
  expect(app.shows(secondaryCaption)).toBe(false);
  await app.press("开始播放");
  await app.waitFor(primaryCaption);
  expect(app.shows(secondaryCaption)).toBe(false);
  await app.press("推进至两轨重叠");
  await app.waitFor(secondaryCaption);
  expect(app.layout(primaryCaption)!.y).toBeLessThan(app.layout(secondaryCaption)!.y);
  await app.press("推进至主字幕结束");
  await app.waitFor(primaryCaption, { state: "gone" });
  expect(app.shows(secondaryCaption)).toBe(true);
  await app.press("开始跳转");
  await app.waitFor(secondaryCaption, { state: "gone" });
}, 15_000);

test("Windows 双语字幕明确选择才翻译，失败保留主字幕选项并可重试，关闭后忽略失败", async () => {
  const requests: unknown[] = [];
  let fail: ((reason: Error) => void) | undefined;
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 1280, height: 720, clock: {}, reducedMotion: true,
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Video.playerMeta": async () => ({ subtitles: [chineseTrack], chapters: [] }),
      "Video.subtitle": async () => chineseVtt,
      "LiveCaptions.translateBatch": async (texts: string[], from: string, to: string) => {
        requests.push({ texts, from, to });
        if (requests.length === 1) throw new Error("测试翻译失败");
        if (requests.length === 2) return ["Translated line"];
        return new Promise<string[]>((_, reject) => { fail = reject; });
      },
    } },
  });
  await app.waitUntil(() => app.enabled(captionTrigger));
  await app.press(captionTrigger);
  await app.press(primarySelect);
  await app.press(chineseOption);
  await app.press(secondarySelect);
  await app.waitFor(translateEnglish);
  expect(requests).toEqual([]);
  await app.press(translateEnglish);
  await app.waitFor("无法翻译副字幕");
  expect(requests).toEqual([{ texts: ["主字幕"], from: "auto", to: "en" }]);
  expect(app.shows("简体中文")).toBe(true);
  await app.press("重试加载副字幕");
  await app.waitUntil(() => requests.length === 2);
  await app.waitFor("id:video-caption-notice", { state: "gone" });
  await app.press(captionTrigger);
  await app.press(secondarySelect);
  await app.press(secondaryOff);
  await app.press(secondarySelect);
  await app.press(translateEnglish);
  await app.waitFor("正在翻译副字幕");
  await app.waitUntil(() => fail !== undefined);
  await app.press(captionOff);
  fail?.(new Error("关闭后的翻译失败"));
  await app.waitFor("id:video-caption-notice", { state: "gone" });
  await app.press(captionTrigger);
  expect(app.shows(secondarySelect)).toBe(true);
  expect(app.enabled(secondarySelect)).toBe(false);
  expect(app.shows("id:video-caption-notice")).toBe(false);
}, 15_000);

test("Windows 可按字幕切换十种配音语言，模型加载提示独立于菜单", async () => {
  const selected: string[] = [];
  const disposed: string[] = [];
  const loadingMessage = "正在加载 Qwen3-TTS 模型…";
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 1280, height: 720, clock: {}, reducedMotion: true,
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Video.playerMeta": async () => ({ subtitles: [{ lan: "en", label: "English", url: "https://example.test/en.vtt" }], chapters: [] }),
      "Video.subtitle": async () => "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello",
      "VideoDubbing.selectTrack": (target: string, tracks: { url: string; lan: string }[]) => {
        selected.push(target);
        return { url: tracks[0].url, source: "en" };
      },
      "VideoDubbing.create": "dub-1",
      "VideoDubbing.update": { speaking: false, message: loadingMessage, failed: false },
      "VideoDubbing.dispose": (id: string) => { disposed.push(id); },
    } },
  });
  const trigger = "id:video-captions-toggle";
  await app.waitUntil(() => app.enabled(trigger));
  await app.press(trigger);
  await app.waitUntil(() => app.enabled("id:video-dubbing-language"));
  expect(app.shows("AI 配音")).toBe(true);
  expect(app.shows("优先朗读目标语言字幕；缺少时会把字幕文本发送给 Google 翻译。首次使用需下载约 1.33 GB 模型。")).toBe(false);
  const language = app.layout(dubbingSelect)!;
  expect(language.y).toBeGreaterThan(app.layout(secondarySelect)!.y);
  expect(language.y + language.height).toBeLessThan(720);
  await app.press(dubbingSelect);
  for (const title of ["关闭配音", "中文", "英语", "日语", "韩语", "德语", "法语", "俄语", "葡萄牙语", "西班牙语", "意大利语"]) {
    expect(app.shows(`role:option[${title}]`)).toBe(true);
  }
  await app.keyboard.press("escape");
  await app.waitFor("role:option[中文]", { state: "gone" });
  await app.press(dubbingSelect);
  await app.press("role:option[中文]");
  await app.waitUntil(() => selected.length === 1);
  expect(selected).toEqual(["zh"]);
  await app.waitFor("id:video-dubbing-language", { state: "gone" });
  await app.waitFor("id:video-dubbing-notice");
  expect(app.texts()).toContain(loadingMessage);
  const notice = app.layout("id:video-dubbing-notice")!;
  const stage = app.layout("id:seekable-player")!;
  expect(notice.x + notice.width).toBeLessThan(stage.x + stage.width);
  expect(notice.y).toBeGreaterThan(stage.y);
  await app.press(trigger);
  await app.waitFor(dubbingSelect);
  expect(app.layout(dubbingSelect)!.y).toBe(language.y);
  expect(app.texts().filter((text) => text === loadingMessage)).toEqual([loadingMessage]);
  expect(app.accessibility(captionOff)?.selected).toBe(true);
  await app.press(dubbingSelect);
  expect(app.accessibility("role:option[中文]")?.selected).toBe(true);
  await app.press("role:option[日语]");
  await app.waitUntil(() => selected.length === 2);
  expect(selected).toEqual(["zh", "ja"]);
  expect(disposed).toEqual(["dub-1"]);
  await app.waitFor("id:video-dubbing-notice");
  expect(app.texts()).toContain(loadingMessage);
  await app.press(trigger);
  await app.press(dubbingSelect);
  await app.press("role:option[关闭配音]");
  await app.waitUntil(() => disposed.length === 2);
  await app.waitFor("id:video-dubbing-notice", { state: "gone" });
}, 15_000);

test("Windows 侧栏配音切换模型、后端和当前音色时重建会话，混音不重建", async () => {
  let saved = { ...dubbingDefaults, autoTranslate: false, volume: 50 };
  const sessions: { voice: string; model: string; provider: string; playbackSession: string; position: number }[] = [];
  let disposals = 0;
  const volumes: number[] = [];
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 1280, height: 720, clock: {}, reducedMotion: true,
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Settings.getVideoDubbingPreferences": async () => saved,
      "Settings.setVideoDubbingPreferences": async (next: VideoDubbingPreferences) => saved = next,
      "Video.playerMeta": async () => ({ subtitles: [{ lan: "ai-en", label: "自动英语", url: "https://example.test/en.vtt" }], chapters: [] }),
      "Video.subtitle": async () => "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello",
      "VideoDubbing.selectTrack": { url: "https://example.test/en.vtt", source: "en" },
      "VideoDubbing.create": (
        _target: string,
        _source: string,
        _cues: unknown,
        voice: string,
        model: string,
        provider: string,
        playbackSession: string,
        position: number,
      ) => {
        sessions.push({ voice, model, provider, playbackSession, position });
        return "dub-" + sessions.length;
      },
      "VideoDubbing.update": (_id: string, _position: number, _running: boolean, _rate: number, volume: number) => {
        volumes.push(volume);
        return { speaking: false, message: "", failed: false };
      },
      "VideoDubbing.dispose": () => { disposals += 1; },
    } },
  });
  await app.waitUntil(() => app.enabled("id:video-captions-toggle"));
  await app.press("id:video-captions-toggle");
  await app.press(dubbingSelect);
  await app.press("role:option[中文]");
  await app.waitFor("没有目标语言字幕，请在设置中开启自动翻译字幕。");
  expect(sessions).toEqual([]);
  await app.press("id:video-sidebar-settings");
  await app.waitFor("id:settings-dubbing-translate");
  expect(app.accessibility("id:settings-dubbing-translate")?.checked).toBe("false");
  await app.press("id:settings-dubbing-translate");
  await app.waitUntil(() => sessions.length === 1);
  expect(sessions[0]).toEqual({ voice: "serena", model: "qwen3-tts-0.6b", provider: "auto", playbackSession: "", position: 0 });
  expect(volumes[0]).toBe(0.4);
  await app.drag("label:配音音量", { x: 130, y: 0 });
  await app.waitUntil(() => saved.volume === 100);
  await app.waitUntil(() => volumes.includes(0.8));
  await app.drag("label:朗读时原声音量", { x: -130, y: 0 });
  await app.waitUntil(() => saved.originalVolume === 0);
  expect(sessions.length).toBe(1);
  expect(disposals).toBe(0);
  await app.press("id:settings-dubbing-voice");
  await app.press("role:option[Aiden（男）]");
  await app.waitUntil(() => sessions.length === 2);
  expect(sessions[1]).toEqual({ ...sessions[0], voice: "aiden" });
  expect(app.shows("id:settings-dubbing-voice >> text:Aiden（男）")).toBe(true);
  expect(app.shows("id:settings-dubbing-model-row >> text:TTS模型")).toBe(true);
  await app.press("id:settings-dubbing-model");
  await app.press("text:Qwen3-TTS Base 1.7B");
  await app.waitUntil(() => sessions.length === 3);
  expect(sessions[2]).toEqual({ ...sessions[1], model: "qwen3-tts-1.7b" });
  await app.press("id:settings-dubbing-provider");
  await app.press("text:CUDA");
  await app.waitUntil(() => sessions.length === 4);
  expect(sessions[3]).toEqual({ ...sessions[2], provider: "cuda" });
  expect(disposals).toBe(3);
  await app.press("id:settings-dubbing-translate");
  await app.waitFor("没有目标语言字幕，请在设置中开启自动翻译字幕。");
  await app.press("id:video-captions-toggle");
  await app.press(dubbingSelect);
  await app.press("role:option[英语]");
  await app.waitUntil(() => sessions.length === 5);
  expect(sessions[4]).toEqual(sessions[3]);
  await app.press("id:settings-dubbing-clone");
  await app.waitUntil(() => sessions.length === 6);
  expect(sessions[5]).toEqual({ ...sessions[4], voice: "custom", playbackSession: "test" });
  await app.press("id:settings-dubbing-clone");
  await app.waitUntil(() => sessions.length === 7);
  expect(sessions[6]).toEqual(sessions[4]);
}, 15_000);

test("Windows 音色克隆等待播放会话就绪，按续播进度建立会话且更新不重建", async () => {
  const saved = { ...dubbingDefaults, autoTranslate: true, voiceClone: true };
  const sessions: { voice: string; playbackSession: string; position: number }[] = [];
  const updates: number[] = [];
  let disposals = 0;
  let finishOpen: ((video: { sessionId: string; url: string; qualities: { id: string; label: string; available: boolean }[]; quality: string }) => void) | undefined;
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 1280, height: 720, clock: {}, reducedMotion: true,
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Settings.getVideoDubbingPreferences": async () => saved,
      "VideoLibrary.videoHistoryGet": async () => ({
        kind: "ugc", oid: "BV1test", cid: 1, duration: 120, progress: 12,
        title: "竖屏测试视频", cover: "", author: "测试作者", partTitle: "正片",
        bvid: "BV1test", epId: "", aid: "", partId: "", watchedAt: 1,
      }),
      "Video.open": () => new Promise<{ sessionId: string; url: string; qualities: { id: string; label: string; available: boolean }[]; quality: string }>((resolve) => {
        finishOpen = resolve;
      }),
      "Video.playerMeta": async () => ({ subtitles: [{ lan: "ai-en", label: "自动英语", url: "https://example.test/en.vtt" }], chapters: [] }),
      "Video.subtitle": async () => "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello",
      "VideoDubbing.selectTrack": { url: "https://example.test/en.vtt", source: "en" },
      "VideoDubbing.create": (
        _target: string,
        _source: string,
        _cues: unknown,
        voice: string,
        _model: string,
        _provider: string,
        playbackSession: string,
        position: number,
      ) => {
        sessions.push({ voice, playbackSession, position });
        return "dub-" + sessions.length;
      },
      "VideoDubbing.update": (_id: string, position: number) => {
        updates.push(position);
        return { speaking: false, message: "", failed: false };
      },
      "VideoDubbing.dispose": () => { disposals += 1; },
    } },
  });
  await app.waitUntil(() => app.enabled("id:video-captions-toggle"));
  await app.press("id:video-captions-toggle");
  await app.press(dubbingSelect);
  await app.press("role:option[中文]");
  await app.waitFor("正在准备视频原声");
  expect(sessions).toEqual([]);
  await app.waitUntil(() => finishOpen !== undefined);
  finishOpen?.({
    sessionId: "video-session", url: "https://example.test/test.mp4",
    qualities: [{ id: "0", label: "平台默认", available: true }], quality: "0",
  });
  await app.waitUntil(() => sessions.length === 1);
  expect(sessions[0]).toEqual({ voice: "custom", playbackSession: "video-session", position: 12 });
  await app.waitFor("正在准备视频原声", { state: "gone" });

  await app.clock!.fastForward(250);
  await app.waitUntil(() => updates.length > 0);
  expect(sessions).toHaveLength(1);
  expect(disposals).toBe(0);
}, 15_000);

test("桌面播放操作锚定在顶部，Escape 只关闭浮层", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 1280, height: 720, clock: {}, modules, reducedMotion: true,
  });
  await app.waitUntil(() => app.enabled("id:video-more-actions"));
  await app.press("id:video-more-actions");
  await app.waitFor("id:video-more-download");
  expect(app.layout("id:video-more-actions-menu")!.y).toBeLessThan(360);
  await app.keyboard.press("escape");
  await app.waitFor("id:video-more-actions-menu", { state: "gone" });
  expect(app.shows("id:video-playback-actions")).toBe(true);
}, 15_000);

test("桌面播放器长按不触发轻点暂停", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 1280, height: 720, clock: {}, modules, reducedMotion: true,
  });
  await app.waitFor("id:seekable-player");
  await app.waitFor("label:暂停");
  await app.longPress("id:seekable-stage-gestures");
  expect(app.shows("label:暂停")).toBe(true);
  expect(app.shows("label:播放")).toBe(false);
}, 15_000);

test("媒体流加载期间顶部 HUD 不显示视频标题", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 1280, height: 720, clock: {}, modules,
    reducedMotion: true,
  });
  await app.waitFor("id:seekable-player-hud");
  expect(app.shows("id:seekable-player-hud >> text:竖屏测试视频")).toBe(false);
}, 15_000);

test("手机竖屏把视频详情放在画面下方，旋转后收起并在返回时恢复", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 412, height: 850, clock: {}, modules,
  });
  await app.waitFor("id:seekable-player");
  await app.waitFor("id:video-playback-sidebar");
  const player = app.layout("id:seekable-player")!;
  const sidebar = app.layout("id:video-playback-sidebar")!;
  expect(sidebar.y).toBeGreaterThanOrEqual(player.y + player.height);
  expect(sidebar.width).toBe(412);
  expect(app.layout("id:video-playback-actions")).toBe(null);

  await app.setViewport(850, 412);
  await app.waitUntil(() => app.layout("id:video-playback-sidebar") === null);
  expect(app.layout("id:seekable-player")?.width).toBe(850);
  await app.press("id:video-sidebar-toggle");
  await app.waitFor("id:video-playback-sidebar");
  expect(app.layout("id:seekable-player")?.width).toBe(850);
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.layout("id:video-playback-sidebar") === null);

  await app.setViewport(412, 850);
  await app.waitFor("id:video-playback-sidebar");
  await app.press("id:video-sidebar-toggle");
  await app.waitUntil(() => app.layout("id:video-playback-sidebar") === null);
  expect(app.layout("id:seekable-player")?.height).toBe(850);
  await app.press("id:seekable-player-hud >> label:退出全屏");
  await app.waitFor("id:video-playback-sidebar");
  expect(app.layout("id:seekable-player")?.height).toBe(player.height);
  expect(app.shows("id:seekable-player")).toBe(true);
}, 15_000);

test("手机评论楼层通过系统返回回到一级评论", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 412, height: 850, clock: {}, reducedMotion: true,
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Video.comments": async () => COMMENTS,
      "Video.commentReplies": async () => ({ items: COMMENTS.items[0].replies, hasMore: false, total: 1, nextPage: null }),
    } },
  });
  await app.waitFor("id:video-sidebar-comments");
  await app.press("id:video-sidebar-comments");
  await app.waitFor("id:video-comment-content-comment-1");
  await app.press("label:查看全部 1 条回复");
  await app.waitFor("id:video-comment-content-reply-1");

  await app.back();

  await app.waitFor("id:video-comment-reply-preview-reply-1");
  expect(app.shows("id:video-comments")).toBe(true);
  expect(app.shows("id:video-comment-content-reply-1")).toBe(false);
}, 15_000);

test("手机默认收起选区和合集，点按后可以展开", async () => {
  const parts = [
    { id: "1", cid: 1, title: "第一集", duration: 120 },
    { id: "2", cid: 2, title: "第二集", duration: 120 },
  ];
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 412, height: 850, clock: {},
    modules: {
      ...modules,
      "rlive-native": {
        ...modules["rlive-native"],
        "Video.detail": async (_kind: string, id: string) => ({
          id, kind: "ugc", siteId: "bilibili", title: "多选集测试视频", cover: "", author: "测试作者", duration: 120,
          description: "", parts, related: [], descriptionSpans: [],
          collection: { title: "测试合集", parts: [{ ...parts[0], bvid: id }, { ...parts[1], bvid: id }] },
        }),
      },
    },
    reducedMotion: true,
  });
  await app.waitFor("id:seekable-player");
  expect(app.shows("id:video-parts-list")).toBe(false);
  expect(app.shows("id:video-collection-list")).toBe(false);
  await app.press("id:video-parts-toggle");
  await app.waitFor("id:video-parts-list");
  await app.press("id:video-collection-toggle");
  await app.waitFor("id:video-collection-list");
}, 15_000);

test("手机视频侧栏设置滑块只调数值，右滑正文返回弹幕", async () => {
  const appearance = { opacity: 0.8, area: 0.25, fontSize: 12, speed: 100, fontStroke: 1 };
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 412, height: 850, clock: {}, reducedMotion: true,
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Settings.getDanmakuAppearance": async () => appearance,
      "Settings.setDanmakuAppearance": async (opacity: number) => ({ ...appearance, opacity }),
    } },
  });
  await app.waitFor("id:video-sidebar-settings");
  await app.press("id:video-sidebar-settings");
  await app.waitFor("id:settings-danmaku-opacity");
  await app.drag("label:不透明度", { x: 120, y: 0 });
  await app.waitFor("id:settings-danmaku-opacity-value >> text:100%");
  expect(app.accessibility("id:video-sidebar-settings")?.selected).toBe(true);
  await app.drag("text:视频飘屏", { x: 120, y: 0 });
  await app.waitFor("id:video-danmaku-list");
  await app.drag("id:video-danmaku-list", { x: -120, y: 0 });
  await app.waitFor("id:settings-danmaku-appearance");
}, 15_000);

test("横屏详情覆盖画面，关闭键、右滑和系统返回逐层收起", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 850, height: 412, clock: {}, modules,
  });
  await app.waitFor("id:seekable-player");
  expect(app.layout("id:video-playback-sidebar")).toBe(null);
  expect(app.layout("id:video-sidebar-backdrop")).toBe(null);
  await app.press("id:video-sidebar-toggle");
  await app.waitFor("id:video-playback-sidebar");
  await app.waitFor("id:video-sidebar-backdrop");
  expect(app.layout("id:seekable-player")?.width).toBe(850);
  await app.dragAndHold("id:video-playback-sidebar", { x: 30, y: 0 });
  await app.drop();
  await app.waitFor("id:video-sidebar-close");
  await app.press("id:video-sidebar-settings");
  await app.drag("text:视频飘屏", { x: 120, y: 0 });
  await app.waitFor("id:video-danmaku-list");
  expect(app.shows("id:video-sidebar-backdrop")).toBe(true);
  await app.press("id:video-sidebar-related");
  await app.press("id:video-sidebar-close");
  await app.waitUntil(() => app.layout("id:video-playback-sidebar") === null);
  await app.waitUntil(() => app.layout("id:video-sidebar-backdrop") === null);
  expect(app.layout("id:seekable-player")?.width).toBe(850);

  await app.press("id:video-sidebar-toggle");
  await app.waitFor("id:video-playback-sidebar");
  await app.drag("id:video-playback-sidebar", { x: 240, y: 0 });
  await app.waitUntil(() => app.layout("id:video-playback-sidebar") === null);
  await app.waitUntil(() => app.layout("id:video-sidebar-backdrop") === null);
  await app.press("id:video-sidebar-toggle");
  await app.waitFor("id:video-playback-sidebar");
  await app.back();
  await app.waitUntil(() => app.layout("id:video-playback-sidebar") === null);
  expect(app.layout("id:seekable-player")?.width).toBe(850);
}, 15_000);

test("横屏抽屉退场中重新打开不被旧回调关闭，旋转不残留遮罩", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 850, height: 412, clock: {}, modules,
  });
  await app.waitFor("id:video-sidebar-toggle");
  await app.press("id:video-sidebar-toggle");
  await app.waitFor("id:video-sidebar-close");
  app.clock!.pause();
  await app.press("id:video-sidebar-close");
  await app.clock!.runFor(48);
  expect(app.layout("id:video-sidebar-backdrop")).not.toBe(null);
  await app.press("id:video-sidebar-toggle");
  await app.clock!.runFor(600);
  app.clock!.resume();
  expect(app.shows("id:video-sidebar-close")).toBe(true);
  await app.setViewport(412, 850);
  await app.waitFor("id:video-playback-sidebar");
  expect(app.layout("id:video-sidebar-backdrop")).toBe(null);
  await app.setViewport(850, 412);
  await app.waitFor("id:video-sidebar-backdrop");
  await app.press("id:video-sidebar-backdrop", { position: { x: 80, y: 100 } });
  await app.waitUntil(() => app.layout("id:video-sidebar-backdrop") === null);
}, 15_000);

test("视频首页不显示收藏入口，卡片收藏可重试并与播放页共享状态", async () => {
  const card = { kind: "ugc", siteId: "bilibili", id: "BV1test", title: "竖屏测试视频", author: "测试作者", cover: "", duration: 120 };
  const writes: boolean[] = [];
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 960, height: 600, clock: {}, reducedMotion: true,
    host: { params: { catalog: true } },
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Settings.getVideoRecommendApi": async () => "app",
      "Video.browse": async () => ({ items: [card], hasMore: false }),
      "VideoLibrary.videoFavoriteSet": async (_item: unknown, favorite: boolean) => {
        writes.push(favorite);
        if (writes.length === 1) throw new Error("写入失败");
      },
    } },
  });
  const target = "label:打开 竖屏测试视频";
  await app.waitFor(target);
  await app.rightClick(target);
  await app.press("text:收藏视频");
  await app.waitFor("id:video-favorite-error");
  await app.press("id:video-favorite-retry");
  await app.waitFor("text:已收藏到本机");
  expect(app.shows("id:video-playback")).toBe(false);
  expect(app.shows("id:video-favorites-open")).toBe(false);
  expect(app.shows("label:视频收藏")).toBe(false);
  await app.press(target);
  await app.waitFor("label:取消收藏");
  await app.press("role:button[返回]");
  await app.waitFor("id:video-catalog");
  await app.rightClick(target);
  await app.press("text:取消收藏");
  await app.waitFor("text:已取消收藏");
  expect(writes).toEqual([true, true, false]);
  await app.waitFor("id:video-favorite-success", { state: "gone" });
  await app.rightClick(target);
  await app.waitFor("text:收藏视频");
}, 15_000);

test("视频首页可将未收藏的视频直接收藏到自定义栏", async () => {
  const card = { kind: "ugc", siteId: "bilibili", id: "BV1study", title: "直接收藏测试", author: "测试作者", cover: "", duration: 120 };
  const writes: { item: { kind: string; id: string; title: string; groupId?: string }; favorite: boolean }[] = [];
  let moves = 0;
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 960, height: 600, clock: {}, reducedMotion: true,
    host: { params: { catalog: true } },
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "Video.browse": async () => ({ items: [card], hasMore: false }),
      "VideoLibrary.videoFavoriteGroups": async () => [{ id: "study", name: "学习" }],
      "VideoLibrary.videoFavoriteSet": async (
        item: { kind: string; id: string; title: string; groupId?: string },
        favorite: boolean,
      ) => { writes.push({ item, favorite }); },
      "VideoLibrary.videoFavoriteMove": async () => { moves++; },
    } },
  });
  const target = "label:打开 直接收藏测试";
  await app.waitFor(target);
  await app.rightClick(target);
  await app.press("id:video-favorite-choose");
  await app.press("id:video-favorite-target:study");
  await app.waitUntil(() => writes.length === 1);
  expect(writes[0].favorite).toBe(true);
  expect(writes[0].item).toMatchObject({ kind: "ugc", id: "BV1study", title: "直接收藏测试", groupId: "study" });
  expect(moves).toBe(0);
  expect(app.shows("id:video-catalog")).toBe(true);
  expect(app.shows("id:video-playback")).toBe(false);
}, 15_000);

test("手机点播可从顶部收藏和取消收藏，从更多操作切换仅播声音", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 360, height: 780, clock: {}, reducedMotion: true, modules,
  });
  const toggle = "id:seekable-player-hud >> id:video-favorite-toggle";
  const more = "id:video-more-actions";
  const audioOnly = "id:video-more-audio-only";
  const indicator = "id:seekable-audio-only-indicator";
  await app.waitUntil(() => app.enabled(toggle));
  expect(app.shows("id:video-audio-only")).toBe(false);
  await app.press(toggle);
  await app.waitFor("label:取消收藏");
  await app.press(toggle);
  await app.waitFor("label:收藏视频");
  await app.press(more);
  await app.waitFor(audioOnly);
  expect(app.enabled(audioOnly)).toBe(false);
  expect(app.shows("id:video-more-favorite")).toBe(false);
  await app.back();
  await app.waitFor(audioOnly, { state: "gone" });
  const video = "id:seekable-video";
  await app.waitFor(video);
  await app.nativeEvent(video, "load", { duration: 120, size: { width: 1280, height: 720 } });
  await app.nativeEvent(video, "progress", { currentTime: 0, duration: 120 });
  await app.nativeEvent(video, "progress", { currentTime: 1, duration: 120 });
  await app.press(more);
  await app.press("label:仅播声音");
  await app.waitFor(indicator);
  await app.press(more);
  await app.press("label:恢复画面");
  await app.waitFor(indicator, { state: "gone" });
});

test("播放页顶部控制栏与更多操作共用作品收藏状态，按作品身份保存", async () => {
  const saved: { item: { kind: string; id: string; title: string; duration: number }; favorite: boolean }[] = [];
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "windows", width: 1280, height: 720, clock: {}, reducedMotion: true,
    modules: { "rlive-native": {
      ...modules["rlive-native"],
      "VideoLibrary.videoFavoriteSet": async (item: { kind: string; id: string; title: string; duration: number }, favorite: boolean) => {
        saved.push({ item, favorite });
      },
    } },
  });
  const toggle = "id:seekable-player-hud >> id:video-favorite-toggle";
  await app.waitUntil(() => app.enabled(toggle));
  expect(app.shows("id:seekable-player-hud >> id:video-audio-only")).toBe(true);
  expect(app.shows("id:video-playback-actions >> id:video-favorite-toggle")).toBe(false);
  expect(app.shows("label:收藏视频")).toBe(true);
  await app.waitUntil(() => app.enabled("id:video-window-fill"));
  await app.press("id:video-window-fill");
  await app.waitFor("id:video-playback-actions", { state: "gone" });
  await app.press(toggle);
  await app.waitUntil(() => app.shows("label:取消收藏"));
  expect(saved).toHaveLength(1);
  expect(saved[0].favorite).toBe(true);
  expect(saved[0].item).toMatchObject({ kind: "ugc", id: "BV1test", title: "竖屏测试视频", author: "测试作者", duration: 120 });

  await app.waitUntil(() => app.enabled("id:video-more-actions"));
  await app.press("id:video-more-actions");
  await app.waitFor("id:video-more-favorite");
  await app.press("id:video-more-favorite");
  await app.waitFor("id:video-more-actions-menu", { state: "gone" });
  await app.waitUntil(() => saved.length === 2 && app.shows("label:收藏视频"));
  expect(saved[1].favorite).toBe(false);
  expect(saved[1].item.id).toBe("BV1test");
}, 15_000);

test("暂停时拖动进度条立即更新位置、拦截旧进度并在恢复播放后接管", async () => {
  const app = await open("./VideoPlayback.test-entry.tsx", {
    platform: "android", width: 360, height: 780, clock: {}, reducedMotion: true, modules,
  });
  const video = "id:seekable-video";
  await app.waitFor(video);
  await app.nativeEvent(video, "load", { duration: 120, size: { width: 1280, height: 720 } });
  await app.nativeEvent(video, "progress", { currentTime: 20, duration: 120 });
  await app.waitFor("label:暂停");
  await app.press("label:暂停");
  await app.waitFor("label:播放");
  const thumb = app.layout("role:adjustable[播放进度]")!;
  await app.touch([{ id: 1, actions: [
    { type: "down", target: "role:adjustable[播放进度]" },
    { type: "move", position: { x: thumb.width / 2 + 100, y: thumb.height / 2 } },
    { type: "up" },
  ] }]);
  const seeks = (app.nativeCommands(video) ?? []).filter(({ name }) => name === "seek");
  expect(seeks).toHaveLength(1);
  const target = seeks[0].args as number;
  expect(target).toBeGreaterThan(30);
  const position = () => Number(app.accessibility("role:adjustable[播放进度]")?.value);
  expect(position()).toBeCloseTo(target, 1);
  expect(app.shows("label:播放")).toBe(true);
  expect(app.shows("label:暂停")).toBe(false);

  await app.nativeEvent(video, "progress", { currentTime: 20, duration: 120 });
  expect(position()).toBeCloseTo(target, 1);
  await app.press("label:播放");
  await app.waitFor("label:暂停");
  const next = target + 0.8;
  await app.nativeEvent(video, "progress", { currentTime: next, duration: 120 });
  expect(position()).toBeCloseTo(next, 1);
});
