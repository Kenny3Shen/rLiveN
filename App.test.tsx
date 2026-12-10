import { expect, open, test } from "nsh/test";

const baseNativeModules = {
  "Settings.getIptvCustomM3uUrl": async () => null,
  "Settings.getProxySettings": async () => ({ mode: "auto", address: null }),
  "Settings.setProxySettings": async () => undefined,
  "Settings.getQualityLevel": async () => "high",
  "Settings.setQualityLevel": async (level: string) => level,
  "Settings.getLiveSitePreferences": async () => ({ defaultSite: "bilibili", disabledSiteIds: [] }),
  "Live.browse": async () => ({ items: [], hasMore: false }),
  "Live.categories": async () => [],
  "History.historyList": async () => [],
  "History.historyRemove": async () => undefined,
  "History.historyClear": async () => undefined,
  "History.videoHistoryList": async () => [],
  "History.videoHistoryRemove": async () => undefined,
  "History.videoHistoryClear": async () => undefined,
  "History.danmakuSendHistoryListAll": async () => [],
  "History.danmakuSendHistoryClearAll": async () => undefined,
};

const emptyHistoryModules = {
  "rlive-native": baseNativeModules,
};

test("Windows 外壳、设置入口与键盘焦点导航", async () => {
  let playlistRequests = 0;
  let favoriteRequests = 0;
  const app = await open("./App.tsx", {
    platform: "windows",
    width: 1280,
    height: 720,
    colorScheme: "dark",
    modules: {
      ...emptyHistoryModules,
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
  await app.waitFor("id:iptv-follow-page");
  await app.waitUntil(() => favoriteRequests === 1);
  expect(app.accessibility("id:nav-follow")?.selected).toBe(true);
  expect(playlistRequests).toBe(0);

  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  await app.waitFor("id:iptv-empty");
  expect(app.shows("id:history-page")).toBe(false);
  expect(app.shows("id:iptv-follow-page")).toBe(false);
  expect(app.accessibility("id:nav-iptv")?.selected).toBe(true);
  expect(playlistRequests).toBe(1);

  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  expect(app.shows("label:切换为深色模式")).toBe(true);

  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  await app.waitFor("text:暂无观看记录");
  expect(app.shows("text:去直播看看")).toBe(true);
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
}, 25_000);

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
