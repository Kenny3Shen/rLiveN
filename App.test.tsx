import { expect, open, test } from "nsh/test";

const baseNativeModules = {
  "AnchorFollows.refreshStatuses": async () => ({ attempted: 0, refreshed: 0, started: [] }),
  "Settings.getLiveStartNotificationsEnabled": async () => false,
  "Settings.getIptvCustomM3uUrl": async () => null,
  "Settings.getProxySettings": async () => ({ mode: "auto", address: null }),
  "Settings.setProxySettings": async () => undefined,
  "Settings.getQualityLevel": async () => "high",
  "Settings.setQualityLevel": async (level: string) => level,
  "Settings.getLiveSitePreferences": async () => ({ defaultSite: "bilibili", disabledSiteIds: [] }),
  "Settings.getVideoEntryVisible": async () => true,
  "Live.browse": async () => ({ items: [], hasMore: false }),
  "Live.categories": async () => [],
  "Video.browse": async () => ({ items: [], hasMore: false }),
  "History.historyList": async () => [],
  "History.historyRemove": async () => undefined,
  "History.historyClear": async () => undefined,
  "History.videoHistoryList": async () => [],
  "History.videoHistoryRemove": async () => undefined,
  "History.videoHistoryClear": async () => undefined,
  "History.danmakuSendHistoryListAll": async () => [],
  "History.danmakuSendHistoryClearAll": async () => undefined,
};

test("启动自动检测主播状态，切页复用结果并在失败后定时重试", async () => {
  let checks = 0;
  let liveStatus = false;
  const app = await open("./App.tsx", {
    platform: "windows",
    clock: {},
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "AnchorFollows.list": async () => [{
          siteId: "bilibili", roomId: "123", userName: "测试主播", tagIds: [], liveStatus,
        }],
        "AnchorFollows.listTags": async () => [],
        "Settings.getDisabledSiteIds": async () => [],
        "AnchorFollows.refreshStatuses": async () => {
          checks++;
          if (checks === 2) throw new Error("模拟网络失败");
          liveStatus = checks === 1;
          return { attempted: 1, refreshed: 1, started: [] };
        },
      },
    },
  });

  const status = "id:anchor-follow-live-status:bilibili:123";
  await app.waitFor("id:live-route");
  await app.waitUntil(() => checks === 1);
  await app.press("id:nav-follow");
  await app.waitUntil(() => app.accessibility(status)?.name === "直播中");
  expect(checks).toBe(1);

  await app.press("id:nav-live");
  await app.press("id:nav-follow");
  await app.waitUntil(() => app.accessibility(status)?.name === "直播中");
  await app.clock!.fastForward(60_000);
  expect(checks).toBe(1);
  await app.clock!.fastForward(60_000);
  await app.waitUntil(() => checks === 2);
  expect(app.accessibility(status)?.name).toBe("直播中");
  await app.wait(100);
  await app.clock!.fastForward(120_000);
  await app.waitUntil(() => app.accessibility(status)?.name === "未开播");
  expect(checks).toBe(3);
}, 15_000);

test("Windows 外壳、设置入口与键盘焦点导航", async () => {
  let playlistRequests = 0;
  let favoriteRequests = 0;
  const app = await open("./App.tsx", {
    platform: "windows",
    width: 1280,
    height: 720,
    colorScheme: "dark",
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "AnchorFollows.list": async () => [],
        "AnchorFollows.listTags": async () => [],
        "Settings.getDisabledSiteIds": async () => [],
      },
      "rlive-iptv-native": {
        "Iptv.listFavoriteLibrary": async () => {
          favoriteRequests++;
          return { favorites: [], groups: [] };
        },
        "Iptv.loadPlaylist": async () => {
          playlistRequests++;
          return [];
        },
      },
    },
  });

  await app.waitFor("id:live-route");
  expect(app.layout("id:shell-titlebar")).toMatchObject({ height: 36 });
  expect(app.layout("id:app-sidebar")).toMatchObject({ width: 68 });
  expect(app.layout("id:shell-workspace")).toMatchObject({ height: 684 });
  expect(app.layout("id:live-route")).toMatchObject({ width: 1212, height: 684 });
  expect(app.shows("text:rLiveN")).toBe(true);
  expect(app.shows("id:live-page")).toBe(true);
  expect(app.shows("id:history-page")).toBe(false);
  expect(app.spanStyle("text:Twitch").fontFamily).toBe(
    "Geist, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', ui-sans-serif, system-ui, sans-serif",
  );

  expect(app.enabled("id:nav-history")).toBe(true);
  expect(app.enabled("id:nav-live")).toBe(true);
  expect(app.enabled("id:nav-settings")).toBe(true);
  expect(app.accessibility("id:nav-live")?.selected).toBe(true);
  expect(app.shows("id:iptv-page")).toBe(false);
  expect(playlistRequests).toBe(0);
  expect(favoriteRequests).toBe(0);

  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  await app.waitFor("id:anchor-follow-page");
  expect(app.accessibility("id:follow-tab-anchors")?.selected).toBe(true);
  expect(app.accessibility("id:nav-follow")?.selected).toBe(true);
  expect(app.shows("id:iptv-follow-page")).toBe(false);
  expect(playlistRequests).toBe(0);
  expect(favoriteRequests).toBe(0);

  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  await app.waitFor("id:video-catalog");
  expect(app.accessibility("id:nav-video")?.selected).toBe(true);

  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  await app.waitFor("id:iptv-empty");
  expect(app.shows("id:history-page")).toBe(false);
  expect(app.shows("id:iptv-follow-page")).toBe(false);
  expect(app.accessibility("id:nav-iptv")?.selected).toBe(true);
  expect(playlistRequests).toBe(1);

  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  await app.waitFor("id:multi-room-page");
  expect(app.accessibility("id:nav-multi-room")?.selected).toBe(true);

  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  expect(app.shows("label:切换为深色模式")).toBe(true);

  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  await app.waitFor("text:暂无观看记录");
  expect(app.shows("text:去直播看看")).toBe(true);
  expect(app.spanStyle("text:暂无观看记录").fontFamily).toContain("'Microsoft YaHei'");
  expect(app.shows("id:iptv-page")).toBe(false);
  expect(app.accessibility("id:nav-history")?.selected).toBe(true);

  await app.keyboard.press("shift+tab");
  await app.keyboard.press("space");
  expect(app.shows("label:切换为浅色模式")).toBe(true);

  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  await app.waitFor("id:settings-page");
  await app.press("id:settings-open-network");
  await app.waitFor("id:proxy-mode-auto");
  expect(app.accessibility("id:nav-settings")?.selected).toBe(true);
  expect(app.shows("id:proxy-save")).toBe(false);
  expect(app.layout("id:settings-route")).toMatchObject({ width: 1212, height: 684 });

  await app.press("id:nav-history");
  await app.waitFor("id:history-route");
  expect(app.shows("id:history-page")).toBe(true);
  expect(app.accessibility("id:nav-history")?.selected).toBe(true);

  await app.setViewport(960, 600);
  expect(app.layout("id:shell-titlebar")).toMatchObject({ height: 36 });
  expect(app.layout("id:app-sidebar")).toMatchObject({ width: 68 });
  expect(app.layout("id:history-route")).toMatchObject({ width: 892, height: 564 });

  await app.press("id:nav-follow");
  await app.press("id:follow-tab-iptv");
  await app.waitFor("id:iptv-follow-page");
  await app.waitUntil(() => favoriteRequests === 1);
}, 25_000);

test("最小窗口的点播时间线、侧栏和下载入口彼此独立", async () => {
  const id = "BV1GJ411x7h7";
  const card = { id, kind: "ugc", siteId: "bilibili", title: "点播排版测试", cover: "", author: "测试作者", duration: 95 };
  const app = await open("./App.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Video.browse": async () => ({ items: [card], hasMore: false, nextCursor: null }),
        "Video.detail": async () => ({
          ...card,
          description: "播放页布局回归",
          parts: [{ id: "1", cid: 1, title: "第一集", duration: 95 }],
          related: [],
        }),
        "VideoLibrary.videoHistoryGet": async () => null,
        "Video.open": async () => ({
          sessionId: "layout-check",
          url: "",
          qualities: [{ id: "32", label: "480P", available: true }],
          quality: "32",
        }),
        "Video.close": () => undefined,
        "Video.subtitles": async () => [],
        "Video.danmaku": async () => ({ items: [] }),
      },
    },
  });

  await app.press("id:nav-video");
  await app.waitFor("label:打开 点播排版测试");
  await app.press("label:打开 点播排版测试");
  await app.waitFor("id:seekable-player-controls");
  const timeline = app.layout("id:seekable-timeline-row");
  const controls = app.layout("id:seekable-player-controls");
  expect(timeline?.height).toBe(28);
  expect(controls?.y).toBeGreaterThan((timeline?.y ?? 0) + (timeline?.height ?? 0));
  expect(app.layout("id:video-playback-sidebar")?.width).toBe(320);
  expect(app.layout("id:video-playback-actions")).toMatchObject({ height: 41, width: 892 });

  await app.press("id:video-sidebar-danmaku");
  await app.waitFor("id:video-danmaku-list");
  await app.press("id:video-sidebar-settings");
  await app.waitFor("id:settings-danmaku-filter");

  await app.press("id:seekable-time-display");
  expect(app.accessibility("id:seekable-time-display")?.name).toContain("总时长 1:35");
  await app.press("id:video-sidebar-toggle");
  await app.waitUntil(() => !app.shows("id:video-playback-sidebar"));
  await app.press("id:video-sidebar-toggle");
  await app.waitFor("id:settings-danmaku-filter");
  await app.press("id:video-download-current");
  await app.waitFor("id:download-dialog");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:download-dialog"));
  expect(app.shows("id:seekable-player")).toBe(true);
});

test("视频列表滚动追加，尾部失败后重试保留旧结果", async () => {
  const pages: number[] = [];
  const card = (index: number) => ({ id: `video-${index}`, kind: "ugc", siteId: "bilibili", title: `测试视频 ${index}`, cover: "", author: "测试作者", duration: 30 });
  const first = Array.from({ length: 40 }, (_, index) => card(index + 1));
  const app = await open("./App.tsx", {
    platform: "windows", width: 960, height: 600,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Video.browse": async (_site: string, _section: string, _query: string, page: number) => {
          pages.push(page);
          if (page === 1) return { items: first, hasMore: true };
          if (pages.length === 2) throw new Error("续载失败");
          return { items: [first[39], card(41)], hasMore: false };
        },
      },
    },
  });

  await app.press("id:nav-video");
  await app.waitFor("label:打开 测试视频 1");
  expect(pages).toEqual([1]);
  await app.scroll("id:video-cards", 3000);
  await app.waitFor("id:video-feed-retry");
  expect(pages).toEqual([1, 2]);
  await app.press("id:video-feed-retry");
  await app.scroll("id:video-cards", 3000);
  await app.waitFor("label:打开 测试视频 41");
  expect(pages).toEqual([1, 2, 2]);
  await app.scroll("id:video-cards", -3000);
  await app.waitFor("label:打开 测试视频 1");
});

test("设置页可重试读取，保存时同时提交模式与地址且不泄露凭证", async () => {
  let loadCount = 0;
  let saved: { mode: string; address: string | null } = {
    mode: "auto",
    address: "http://user:secret@127.0.0.1:7890",
  };
  const saveCalls: { mode: string; address: string | null }[] = [];

  const app = await open("./App.tsx", {
    platform: "windows",
    width: 1280,
    height: 720,
    colorScheme: "dark",
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Settings.getProxySettings": async () => {
          loadCount++;
          if (loadCount === 1) throw new Error("settings unavailable");
          return { ...saved };
        },
        "Settings.setProxySettings": async (mode: string, address?: string | null) => {
          saveCalls.push({ mode, address: address ?? null });
          if (address?.startsWith("file:")) {
            throw new Error("file:///tmp/proxy?token=supersecret");
          }
          saved = {
            mode,
            address: mode === "custom" ? (address ?? null) : saved.address,
          };
        },
      },
      "rlive-iptv-native": {
        "Iptv.listFavoriteLibrary": async () => ({ favorites: [], groups: [] }),
        "Iptv.loadPlaylist": async () => [],
      },
    },
  });

  await app.press("id:nav-settings");
  await app.press("id:settings-open-network");
  await app.waitFor("id:settings-load-error");
  expect(app.texts().join("\n")).not.toContain("secret");
  expect(app.shows("id:settings-retry")).toBe(true);

  await app.press("id:settings-retry");
  await app.waitFor("id:proxy-mode-auto");
  expect(app.accessibility("id:proxy-mode-auto")?.selected).toBe(true);

  await app.press("id:proxy-mode-custom");
  await app.waitFor("id:proxy-address");
  expect(app.value("id:proxy-address")).toBe("http://user:secret@127.0.0.1:7890");
  expect(app.texts().join("\n")).not.toContain("secret");

  await app.clear("id:proxy-address");
  await app.type("id:proxy-address", "alice:supersecret@127.0.0.1:7890");
  expect(saveCalls).toHaveLength(0);

  await app.press("id:proxy-save");
  await app.waitFor("id:proxy-save-success");
  expect(saveCalls).toHaveLength(1);
  expect(app.accessibility("id:proxy-save-success")?.name).toBe("代理设置已保存");
  expect(saveCalls[0]).toEqual({
    mode: "custom",
    address: "alice:supersecret@127.0.0.1:7890",
  });
  expect(app.texts().join("\n")).not.toContain("supersecret");

  await app.press("id:proxy-mode-off");
  expect(saveCalls).toHaveLength(1);
  await app.press("id:proxy-save");
  await app.waitFor("id:proxy-save-success");
  expect(saveCalls[1]).toEqual({
    mode: "off",
    address: null,
  });

  await app.press("id:proxy-mode-custom");
  expect(app.value("id:proxy-address")).toBe("alice:supersecret@127.0.0.1:7890");
  await app.clear("id:proxy-address");
  await app.type("id:proxy-address", "bob:hidden@127.0.0.1:8080");
  await app.press("id:proxy-mode-off");
  await app.press("id:proxy-save");
  await app.waitFor("id:proxy-save-success");
  expect(saveCalls[2]).toEqual({
    mode: "off",
    address: null,
  });
  await app.press("id:proxy-mode-custom");
  expect(app.value("id:proxy-address")).toBe("alice:supersecret@127.0.0.1:7890");

  await app.clear("id:proxy-address");
  await app.type("id:proxy-address", "file:///tmp/proxy");
  await app.press("id:proxy-save");
  await app.waitFor("id:proxy-save-error");
  expect(app.texts().join("\n")).toContain("代理设置保存失败，请重试。");
  expect(app.texts().join("\n")).not.toContain("supersecret");
  expect(saveCalls).toHaveLength(4);
}, 25_000);

test("主题偏好启动读取，设置页与侧栏同步并实时跟随系统", async () => {
  const setCalls: string[] = [];
  const app = await open("./App.tsx", {
    platform: "windows",
    width: 1280,
    height: 720,
    colorScheme: "dark",
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Settings.getTheme": async () => "light",
        "Settings.setTheme": async (theme: string) => {
          setCalls.push(theme);
        },
      },
      "rlive-iptv-native": {
        "Iptv.listFavoriteLibrary": async () => ({ favorites: [], groups: [] }),
        "Iptv.loadPlaylist": async () => [],
      },
    },
  });

  await app.waitFor("label:切换为深色模式");

  await app.press("id:nav-settings");
  await app.press("id:settings-open-appearance");
  await app.waitFor("id:theme-settings");
  expect(app.accessibility("id:theme-light")?.selected).toBe(true);
  expect(app.accessibility("id:theme-system")?.selected).toBe(false);

  await app.press("id:theme-system");
  expect(app.shows("label:切换为浅色模式")).toBe(true);
  await app.setColorScheme("light");
  await app.waitFor("label:切换为深色模式");
  await app.setColorScheme("dark");
  await app.waitFor("label:切换为浅色模式");

  await app.press("id:theme-light");
  await app.setColorScheme("dark");
  expect(app.shows("label:切换为深色模式")).toBe(true);

  await app.press("id:theme-dark");
  expect(app.accessibility("id:theme-dark")?.selected).toBe(true);
  await app.press("id:appearance-toggle");
  expect(app.accessibility("id:theme-light")?.selected).toBe(true);
  await app.waitUntil(() =>
    setCalls.length >= 4 && setCalls[setCalls.length - 1] === "light",
  );
}, 25_000);

test("主题读取失败时默认跟随系统，写入失败提示仅本次生效并在成功后清除", async () => {
  let failWrites = true;
  const setCalls: string[] = [];
  const app = await open("./App.tsx", {
    platform: "windows",
    width: 1280,
    height: 720,
    colorScheme: "dark",
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Settings.getTheme": async () => {
          throw new Error("settings unavailable");
        },
        "Settings.setTheme": async (theme: string) => {
          setCalls.push(theme);
          if (failWrites) throw new Error("settings read only");
        },
      },
      "rlive-iptv-native": {
        "Iptv.listFavoriteLibrary": async () => ({ favorites: [], groups: [] }),
        "Iptv.loadPlaylist": async () => [],
      },
    },
  });

  await app.press("id:nav-settings");
  await app.press("id:settings-open-appearance");
  await app.waitFor("id:theme-settings");
  expect(app.accessibility("id:theme-system")?.selected).toBe(true);

  await app.setColorScheme("light");
  await app.waitFor("label:切换为深色模式");
  await app.setColorScheme("dark");
  await app.waitFor("label:切换为浅色模式");

  await app.press("id:appearance-toggle");
  await app.waitFor("text:仅本次生效");
  expect(app.accessibility("id:theme-light")?.selected).toBe(true);
  expect(setCalls).toEqual(["light"]);

  failWrites = false;
  await app.press("id:theme-dark");
  await app.waitUntil(() => setCalls.length === 2 && setCalls[1] === "dark");
  expect(app.shows("text:仅本次生效")).toBe(false);
  expect(app.accessibility("id:theme-dark")?.selected).toBe(true);
}, 25_000);

test("历史记录按原生直播能力标记 B站与抖音可进房", async () => {
  const now = Date.now();
  const app = await open("./App.tsx", {
    platform: "windows",
    width: 1280,
    height: 720,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Settings.getDisabledSiteIds": async () => [],
        "History.historyList": async () => [
          {
            siteId: "bilibili",
            roomId: "23058",
            title: "B站历史直播",
            userName: "B站主播",
            cover: "",
            watchedAt: now,
          },
          {
            siteId: "douyin",
            roomId: "100",
            title: "抖音历史直播",
            userName: "抖音主播",
            cover: "",
            watchedAt: now - 60_000,
          },
        ],
      },
      "rlive-iptv-native": {
        "Iptv.listFavoriteLibrary": async () => ({ favorites: [], groups: [] }),
        "Iptv.loadPlaylist": async () => [],
      },
    },
  });

  await app.press("id:nav-history");
  await app.waitFor("text:B站历史直播");
  expect(app.shows("text:抖音历史直播")).toBe(true);
  expect(app.shows("id:open-watch:bilibili:23058")).toBe(true);
  expect(app.enabled("id:open-watch:bilibili:23058")).toBe(true);
  expect(app.shows("id:open-watch:douyin:100")).toBe(true);
  expect(app.enabled("id:open-watch:douyin:100")).toBe(true);
}, 15_000);

test("关闭默认续录后先等待录制操作，再换台或离页", async () => {
  const channels = [
    { id: "parity-a", name: "测试频道甲", url: "https://example.test/a.m3u8" },
    { id: "parity-b", name: "测试频道乙", url: "https://example.test/b.m3u8" },
  ].map((channel) => ({ ...channel, protocol: "hls", group: "测试", logo: null, headers: {} }));
  const items = channels.map(({ id, name }) => ({
    id, sourceKey: `iptv:${id}`, title: name, status: "recording", includeDanmaku: false,
    continueOnLeave: false, startedAt: 0, sizeBytes: 1024, durationMs: 1000, danmakuCount: 0,
    userName: name, cover: "", userAvatar: "", protocol: "hls",
  }));
  const findItem = (id: string) => items.find((item) => item.id === id)!;
  let startChoice: boolean | undefined;
  let continued: string | undefined;
  let stopped: string | undefined;
  let finishContinue: (() => void) | undefined;
  let finishStop: (() => void) | undefined;
  let noteContinue: (() => void) | undefined;
  let noteStop: (() => void) | undefined;
  const continuing = new Promise<void>((resolve) => { noteContinue = resolve; });
  const stopping = new Promise<void>((resolve) => { noteStop = resolve; });
  let stopAttempts = 0;
  const app = await open("./App.tsx", {
    platform: "windows",
    width: 1280,
    height: 720,
    modules: {
      "rlive-native": {
        ...baseNativeModules,
        "Recording.active": items,
        "Recording.pollAutoTargets": async () => [],
        "Recording.startIptv": async (request: { channelId: string; continueOnLeave: boolean }) => {
          startChoice = request.continueOnLeave;
          return findItem(request.channelId);
        },
        "Recording.continueAfterLeave": async (id: string) => {
          await new Promise<void>((resolve) => { finishContinue = resolve; noteContinue?.(); });
          continued = id;
          return { ...findItem(id), continueOnLeave: true };
        },
        "Recording.stop": async (id: string) => {
          if (++stopAttempts === 1) throw new Error("测试收尾失败");
          await new Promise<void>((resolve) => { finishStop = resolve; noteStop?.(); });
          stopped = id;
          return { ...findItem(id), status: "completed" };
        },
      },
      "rlive-iptv-native": {
        "Iptv.listFavoriteLibrary": async () => ({ favorites: [], groups: [] }),
        "Iptv.loadPlaylist": async () => channels,
        "Iptv.openPreview": async () => "http://127.0.0.1:43210/iptv",
        "Iptv.closePreview": () => undefined,
      },
    },
  });

  const stage = () => app.accessibility("id:iptv-player-stage")?.name;
  const startRecording = async () => {
    await app.press("id:iptv-recording");
    const keep = "id:iptv-recording-continue-on-leave";
    await app.waitFor(keep);
    expect(app.accessibility(keep)?.checked).toBe("true");
    expect(app.enabled("id:iptv-recording-danmaku")).toBe(false);
    await app.press(keep);
    await app.press("id:iptv-recording-start");
    await app.waitFor("label:停止录制并保存");
  };

  await app.press("id:nav-iptv");
  await app.waitFor("id:iptv-channel-parity-a");
  await app.press("id:iptv-channel-parity-a");
  await startRecording();
  expect(startChoice).toBe(false);

  await app.press("id:nav-settings");
  await app.waitFor("id:recording-leave-dialog");
  await app.press("role:button[留在频道]");
  await app.waitFor("id:recording-leave-dialog", { state: "gone" });
  expect(stage()).toBe("测试频道甲 播放器");

  await app.press("id:iptv-player-channel-parity-b");
  const continuePress = app.press("role:button[继续录制并离开]");
  await continuing;
  expect(stage()).toBe("测试频道甲 播放器");
  finishContinue?.();
  await continuePress;
  await app.waitUntil(() => stage() === "测试频道乙 播放器");
  expect(continued).toBe("parity-a");

  await app.press("id:nav-settings");
  await app.press("role:button[停止录制并离开]");
  await app.waitFor("text:停止录制失败：测试收尾失败");
  expect(stage()).toBe("测试频道乙 播放器");
  const stopPress = app.press("role:button[停止录制并离开]");
  await stopping;
  expect(stage()).toBe("测试频道乙 播放器");
  finishStop?.();
  await stopPress;
  await app.waitFor("id:settings-route");
  expect(stopped).toBe("parity-b");
}, 15_000);
