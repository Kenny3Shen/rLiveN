import { expect, open, test } from "nsh/test";
import type { LiveCaptionPreferences, VideoDubbingPreferences } from "rlive-native";

function nativeModules(overrides: Record<string, (...args: any[]) => unknown> = {}) {
  return {
    "rlive-native": {
      "Settings.getDisabledSiteIds": async () => [],
      "Settings.setSiteEnabled": async () => [],
      "Settings.getQualityLevel": async () => "high",
      "Settings.getVideoRecommendApi": async () => "app",
      "Settings.getBlockedVideoAuthors": async () => [],
      "Settings.setQualityLevel": async (level: string) => level,
      "Settings.getLiveRoomPrefetchEnabled": async () => true,
      "Settings.setLiveRoomPrefetchEnabled": async (enabled: boolean) => enabled,
      "Settings.setTheme": async () => undefined,
      ...overrides,
    },
  };
}

test("关于页统一检查 OTA 更新并在下载后提供重启启用", async () => {
  let checks = 0;
  let downloads = 0;
  let restarts = 0;
  let appChecks = 0;
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 720,
    modules: {
      ...nativeModules(),
      "nsh/updater": {
        checkForUpdate: async () => { appChecks += 1; return null; },
        downloadUpdate: async () => {},
        installAndRestart: async () => {},
        checkForPackage: async () => { checks += 1; return { version: "1.3.0", build: 5 }; },
        downloadPackage: async () => { downloads += 1; },
        restartToPackage: async () => { restarts += 1; },
      },
    },
  });
  await app.press("id:settings-open-about");
  await app.press("id:about-update");
  await app.waitFor("role:button[下载更新]");
  expect(checks).toBe(1);
  expect(appChecks).toBe(0);
  await app.press("id:about-update");
  await app.waitFor("role:button[重启启用更新]");
  expect(downloads).toBe(1);
  await app.press("id:about-update");
  expect(restarts).toBe(1);
}, 15_000);

test("设置概览在发现更新时标记关于 rLiveN", async () => {
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 720,
    host: { params: { autoUpdateCheck: true } },
    modules: {
      ...nativeModules(),
      "nsh/updater": {
        checkForPackage: async () => ({ version: "1.3.0", build: 5 }),
        checkForUpdate: async () => null,
        downloadUpdate: async () => {},
        installAndRestart: async () => {},
        downloadPackage: async () => {},
        restartToPackage: async () => {},
      },
    },
  });
  await app.waitFor("id:settings-about-update-badge");
  expect(app.accessibility("id:settings-open-about")?.description).toBe("发现新版本 1.3.0");
}, 15_000);

test("OTA 检查失败时继续检查并展示整包更新", async () => {
  let packageChecks = 0;
  let appChecks = 0;
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 720,
    modules: {
      ...nativeModules(),
      "nsh/updater": {
        checkForPackage: async () => {
          packageChecks += 1;
          throw new Error("OTA manifest unavailable");
        },
        checkForUpdate: async () => {
          appChecks += 1;
          return { version: "1.3.0", url: "https://example.com/rLiveN.zip", canInstall: true, shell: false };
        },
        downloadPackage: async () => {},
        downloadUpdate: async () => {},
        restartToPackage: async () => {},
        installAndRestart: async () => {},
      },
    },
  });
  await app.press("id:settings-open-about");
  await app.press("id:about-update");
  await app.waitFor("role:button[下载并安装]");
  expect(app.shows("id:about-version-row >> text:发现新版本 1.3.0")).toBe(false);
  expect(packageChecks).toBe(1);
  expect(appChecks).toBe(1);
}, 15_000);

test("OTA 检查失败且整包没有更新时仍报告检查失败", async () => {
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 720,
    modules: {
      ...nativeModules(),
      "nsh/updater": {
        checkForPackage: async () => {
          throw new Error("OTA manifest unavailable");
        },
        checkForUpdate: async () => null,
        downloadPackage: async () => {},
        downloadUpdate: async () => {},
        restartToPackage: async () => {},
        installAndRestart: async () => {},
      },
    },
  });
  await app.press("id:settings-open-about");
  await app.press("id:about-update");
  await app.waitFor("id:about-update-error");
  expect(app.shows("text:当前已是最新版本")).toBe(false);
}, 15_000);

test("应用启动时自动检测更新并在关于页显示结果", async () => {
  let checks = 0;
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 720,
    host: { params: { autoUpdateCheck: true } },
    modules: {
      ...nativeModules(),
      "nsh/updater": {
        checkForPackage: async () => { checks += 1; return { version: "1.3.0", build: 6 }; },
        checkForUpdate: async () => null,
        downloadPackage: async () => {},
        downloadUpdate: async () => {},
        restartToPackage: async () => {},
        installAndRestart: async () => {},
      },
    },
  });
  await app.waitUntil(() => checks === 1);
  await app.press("id:settings-open-about");
  await app.waitFor("id:about-version-row");
  expect(app.layout("id:about-version-row")).toMatchObject({ height: 56 });
  expect(app.shows("id:about-version-row >> text:发现 OTA 更新 1.3.0")).toBe(false);
  await app.waitFor("role:button[下载更新]");
}, 15_000);

test("关于页检查更新失败可重试，没有新版时保留当前版本", async () => {
  let attempts = 0;
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: {
      ...nativeModules(),
      "nsh/updater": {
        checkForPackage: async () => null,
      checkForUpdate: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("无法连接 GitHub");
        return null;
      },
      },
    },
  });
  await app.type("id:settings-search", "更新");
  await app.press("id:settings-open-about");
  await app.press("role:button[检查更新]");
  await app.waitFor("id:about-update-error");
  expect(app.enabled("id:about-update")).toBe(true);
  await app.press("role:button[重新检查更新]");
  await app.waitFor("text:当前已是最新版本");
  expect(attempts).toBe(2);
  expect(app.openedUrls()).toHaveLength(0);
}, 15_000);

test("数据管理支持选择 rLive 数据库，取消不写入，出错后可重试", async () => {
  let attempts = 0;
  let reloads = 0;
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: nativeModules({
      "ImageCache.usage": async () => ({ files: 0, bytes: 0, path: "C:\\Temp" }),
      "Database.importRliveDatabase": async () => {
        attempts += 1;
        if (attempts === 1) return null;
        if (attempts === 2) throw new Error("请选择兼容的 v9 数据库");
        return 7;
      },
      "Settings.getTheme": async () => {
        reloads += 1;
        return "light";
      },
    }),
  });
  await app.type("id:settings-search", "数据库");
  await app.press("id:settings-open-data");
  const button = "role:button[导入 rLive 数据库]";
  await app.waitFor(button);
  await app.press(button);
  await app.waitUntil(() => attempts === 1 && app.enabled(button));
  expect(app.shows("id:profile-feedback")).toBe(false);
  expect(app.shows("id:profile-error")).toBe(false);
  await app.press(button);
  await app.waitFor("id:profile-error");
  expect(app.accessibility("id:profile-error")?.name).toContain("请选择兼容的 v9 数据库");
  expect(reloads).toBe(0);
  await app.press(button);
  await app.waitFor("id:profile-feedback");
  expect(app.accessibility("id:profile-feedback")?.name).toContain("已从 rLive 导入 7 条记录");
  expect(app.shows("id:profile-error")).toBe(false);
  expect(app.enabled("id:profile-import")).toBe(true);
  expect(reloads).toBe(1);
}, 15_000);

test("录制偏好在切换或提交字段后自动保存", async () => {
  let preferences = {
    includeDanmaku: true,
    maxConcurrent: 2,
    splitMinutes: 0,
    timeoutSeconds: 10,
    reconnectSeconds: 5,
    hlsRetries: 3,
  };
  const saved: typeof preferences[] = [];
  let failWrites = true;
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    host: { params: { recordingEnabled: true } },
    modules: nativeModules({
      "Recording.preferences": async () => ({ ...preferences }),
      "Recording.storage": async () => ({ path: "C:\\Videos", isDefault: true, availableBytes: 1_000_000 }),
      "Recording.savePreferences": async (next: typeof preferences) => {
        saved.push({ ...next });
        if (failWrites) throw new Error("settings read only");
        preferences = { ...next };
        return preferences;
      },
    }),
  });

  await app.press("id:settings-open-recording");
  await app.waitFor("text:录制任务");
  expect(app.value("label:最大同时录制路数")).toBe("2");
  await app.press("label:默认包含弹幕");
  expect(app.accessibility("label:默认包含弹幕")?.checked).toBe("false");
  await app.waitUntil(() => saved.length === 1);
  expect(saved[0].includeDanmaku).toBe(false);
  await app.waitFor("role:button[重试]");
  failWrites = false;
  await app.press("role:button[重试]");
  await app.waitUntil(() => saved.length === 2);
  expect(saved[1].includeDanmaku).toBe(false);
  await app.waitUntil(() => app.enabled("label:最大同时录制路数"));

  await app.clear("label:最大同时录制路数");
  await app.type("label:最大同时录制路数", "4");
  expect(app.value("label:最大同时录制路数")).toBe("4");
  await app.submit("label:最大同时录制路数");
  await app.waitUntil(() => saved.length === 3);
  expect(saved[2].maxConcurrent).toBe(4);
  expect(app.shows("label:保存录制设置")).toBe(false);
}, 15_000);

test("桌面端录制设置支持通过原生对话框选择保存目录并移动录制", async () => {
  const pickedArgs: (string | null | undefined)[] = [];
  const movedTo: (string | null)[] = [];
  let currentPath = "C:\\Videos";
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    host: { params: { recordingEnabled: true } },
    modules: nativeModules({
      "Recording.preferences": async () => ({
        includeDanmaku: true,
        maxConcurrent: 2,
        splitMinutes: 0,
        timeoutSeconds: 10,
        reconnectSeconds: 5,
        hlsRetries: 3,
      }),
      "Recording.storage": async () => ({ path: currentPath, isDefault: currentPath === "C:\\Videos", availableBytes: 2_000_000 }),
      "Recording.pickStorage": async (directory?: string | null) => {
        pickedArgs.push(directory);
        return pickedArgs.length === 1 ? null : "D:\\Recordings";
      },
      "Recording.setStorage": async (next: string | null) => {
        movedTo.push(next);
        currentPath = next ?? "C:\\Videos";
      },
    }),
  });

  await app.press("id:settings-open-recording");
  await app.waitFor("id:recording-settings-pick-storage");
  await app.press("id:recording-settings-pick-storage");
  await app.waitUntil(() => pickedArgs.length === 1 && app.enabled("id:recording-settings-pick-storage"));
  expect(pickedArgs[0]).toBe("C:\\Videos");
  expect(app.value("label:录制保存目录")).toBe("C:\\Videos");
  expect(app.enabled("role:button[移动录制到此目录]")).toBe(false);

  await app.press("id:recording-settings-pick-storage");
  await app.waitUntil(() => app.value("label:录制保存目录") === "D:\\Recordings");
  expect(app.enabled("role:button[移动录制到此目录]")).toBe(true);
  await app.press("role:button[移动录制到此目录]");
  await app.waitFor("text:录制保存位置已更新");
  expect(movedTo).toEqual(["D:\\Recordings"]);
}, 15_000);

test("Android 关于页支持 APK 应用内下载并调起系统安装器", async () => {
  let downloads = 0;
  let installs = 0;
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "android",
    width: 412,
    height: 850,
    modules: {
      ...nativeModules(),
      "nsh/updater": {
        checkForPackage: async () => null,
        checkForUpdate: async () => ({
          version: "1.3.0",
          url: "https://example.com/rLiveN-1.3.0-android-aarch64.apk",
          canInstall: true,
          shell: false,
        }),
        downloadUpdate: async () => { downloads += 1; },
        installAndRestart: async () => { installs += 1; },
      },
    },
  });

  await app.press("id:settings-open-about");
  await app.press("id:about-update");
  await app.waitFor("role:button[下载并安装]");
  await app.press("id:about-update");
  await app.waitFor("role:button[安装更新]");
  expect(app.shows("id:about-version-row >> text:安装包已下载，点击调起系统安装器")).toBe(false);
  expect(downloads).toBe(1);
  await app.press("id:about-update");
  expect(installs).toBe(1);
}, 15_000);

test("平台开关读取共享平台列表，成功后用返回值刷新", async () => {
  let disabled = ["huya", "youtube"];
  const calls: { siteId: string; enabled: boolean }[] = [];

  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: nativeModules({
      "Settings.getDisabledSiteIds": async () => [...disabled],
      "Settings.setSiteEnabled": async (siteId: string, enabled: boolean) => {
        calls.push({ siteId, enabled });
        disabled = enabled
          ? disabled.filter((id) => id !== siteId)
          : ["bilibili", "douyu", "huya", "douyin", "twitch", "youtube", "acfun"].filter(
              (id) => id === siteId || disabled.includes(id),
            );
        return [...disabled];
      },
    }),
  });

  await app.waitFor("id:settings-open-platform");
  await app.press("id:settings-open-platform");
  await app.waitFor("id:platform-settings");
  expect(app.accessibility("id:platform-enabled:bilibili")?.checked).toBe("true");
  expect(app.accessibility("id:platform-enabled:huya")?.checked).toBe("false");
  expect(app.accessibility("id:platform-enabled:youtube")?.checked).toBe("false");
  expect(app.count("id:platform-enabled:bilibili")).toBe(1);
  expect(app.count("id:platform-enabled:acfun")).toBe(1);

  const height = app.layout("id:platform-settings")!.height;
  await app.press("id:platform-enabled:douyu");
  await app.waitFor("text:已停用斗鱼直播");
  expect(app.layout("id:platform-settings")!.height).toBe(height);
  expect(app.accessibility("id:platform-save-success")?.role).toBe("status");
  await app.press("id:platform-save-dismiss");
  await app.waitFor("id:platform-save-success", { state: "gone" });
  expect(calls).toEqual([{ siteId: "douyu", enabled: false }]);
  expect(app.accessibility("id:platform-enabled:douyu")?.checked).toBe("false");
  expect(app.accessibility("id:platform-enabled:huya")?.checked).toBe("false");
}, 15_000);

test("最后一个启用平台不能关闭，并给出可访问说明", async () => {
  const calls: string[] = [];
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: nativeModules({
      "Settings.getDisabledSiteIds": async () => [
        "douyu",
        "huya",
        "douyin",
        "twitch",
        "youtube",
        "acfun",
      ],
      "Settings.setSiteEnabled": async (siteId: string, enabled: boolean) => {
        calls.push(`${siteId}:${enabled}`);
        return [];
      },
    }),
  });

  await app.waitFor("id:settings-open-platform");
  await app.press("id:settings-open-platform");
  await app.waitFor("id:platform-settings");
  expect(app.accessibility("id:platform-enabled:bilibili")?.checked).toBe("true");
  expect(app.accessibility("id:platform-enabled:bilibili")?.description).toBe("需至少保留一个平台");
  expect(app.enabled("id:platform-enabled:bilibili")).toBe(false);
  await expect(app.press("id:platform-enabled:bilibili")).rejects.toMatchObject({
    code: "ERR_NSH_TEST_DISABLED",
  });
  expect(calls).toEqual([]);
}, 15_000);

test("读取平台设置失败后可重试", async () => {
  let loadCount = 0;
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: nativeModules({
      "Settings.getDisabledSiteIds": async () => {
        loadCount++;
        if (loadCount === 1) throw new Error("settings unavailable");
        return ["huya"];
      },
    }),
  });

  await app.waitFor("id:settings-open-platform");
  expect(app.shows("id:settings-search")).toBe(true);
  await app.press("id:settings-open-platform");
  await app.waitFor("id:platform-load-error");
  expect(app.shows("id:platform-load-retry")).toBe(true);

  await app.press("id:platform-load-retry");
  await app.waitFor("id:platform-enabled:huya");
  expect(app.accessibility("id:platform-enabled:huya")?.checked).toBe("false");
}, 15_000);

test("写入失败保留旧状态，并可从错误提示重试", async () => {
  let failWrites = true;
  let disabled: string[] = [];
  const calls: { siteId: string; enabled: boolean }[] = [];
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: nativeModules({
      "Settings.getDisabledSiteIds": async () => [...disabled],
      "Settings.setSiteEnabled": async (siteId: string, enabled: boolean) => {
        calls.push({ siteId, enabled });
        if (failWrites) throw new Error("settings read only");
        disabled = enabled ? [] : [siteId];
        return [...disabled];
      },
    }),
  });

  await app.waitFor("id:settings-open-platform");
  await app.press("id:settings-open-platform");
  await app.waitFor("id:platform-settings");
  await app.press("id:platform-enabled:huya");
  await app.waitFor("id:platform-save-error");
  expect(app.texts().join("\n")).toContain("平台设置保存失败，请重试。");
  expect(app.accessibility("id:platform-enabled:huya")?.checked).toBe("true");
  expect(app.shows("id:platform-save-retry")).toBe(true);

  failWrites = false;
  await app.press("id:platform-save-retry");
  await app.waitFor("text:已停用虎牙直播");
  expect(app.accessibility("id:platform-enabled:huya")?.checked).toBe("false");
  expect(calls).toEqual([
    { siteId: "huya", enabled: false },
    { siteId: "huya", enabled: false },
  ]);
}, 15_000);

test("保存进行中禁用其他平台开关，避免并发写入", async () => {
  const gate: { release: (() => void) | null; started: boolean } = {
    release: null,
    started: false,
  };
  let disabled: string[] = [];
  const calls: { siteId: string; enabled: boolean }[] = [];
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: nativeModules({
      "Settings.getDisabledSiteIds": async () => [...disabled],
      "Settings.setSiteEnabled": async (siteId: string, enabled: boolean) => {
        calls.push({ siteId, enabled });
        if (calls.length === 1) {
          await new Promise<void>((resolve) => {
            gate.started = true;
            gate.release = resolve;
          });
        }
        disabled = enabled ? [] : [siteId];
        return [...disabled];
      },
    }),
  });

  await app.waitFor("id:settings-open-platform");
  await app.press("id:settings-open-platform");
  await app.waitFor("id:platform-settings");
  const firstPress = app.press("id:platform-enabled:huya");
  await app.waitUntil(() => gate.started);
  expect(app.enabled("id:platform-enabled:douyu")).toBe(false);
  await expect(app.press("id:platform-enabled:douyu")).rejects.toMatchObject({
    code: "ERR_NSH_TEST_DISABLED",
  });

  gate.release?.();
  await firstPress;
  await app.waitFor("text:已停用虎牙直播");
  expect(calls).toHaveLength(1);
  expect(app.enabled("id:platform-enabled:douyu")).toBe(true);
}, 15_000);

test("直播平台子页进入时刷新权限，返回按钮和 Escape 回到设置根页", async () => {
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 1280,
    height: 720,
    modules: nativeModules(),
  });

  await app.waitFor("id:settings-open-platform");
  await app.press("id:settings-open-platform");
  await app.waitFor("id:platform-settings");
  expect(app.shows("id:live-start-notifications-section")).toBe(true);
  expect(app.shows("id:live-start-notifications-toggle")).toBe(true);
  expect(app.shows("id:live-start-notifications-permission")).toBe(true);
  await app.waitFor("text:已授权");

  const platform = app.layout("id:platform-settings");
  const notifications = app.layout("id:live-start-notifications-section");
  expect(platform).not.toBeNull();
  expect(notifications).not.toBeNull();
  const gap = notifications!.y - (platform!.y + platform!.height);
  expect(gap).toBeGreaterThanOrEqual(15);
  expect(gap).toBeLessThanOrEqual(17);

  await app.press("id:settings-platform-back");
  await app.waitFor("id:settings-open-platform");
  expect(app.shows("id:platform-settings")).toBe(false);

  await app.press("id:settings-open-platform");
  await app.waitFor("id:platform-settings");
  await app.keyboard.press("escape");
  await app.waitFor("id:settings-open-platform");
  expect(app.shows("id:platform-settings")).toBe(false);
}, 15_000);

test("Windows 强调色切换保留窗口背景，支持自定义、取消和恢复默认", async () => {
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows", width: 892, height: 564, reducedMotion: true, modules: nativeModules(),
  });
  await app.type("id:settings-search", "强调色");
  await app.press("id:settings-open-appearance");
  await app.waitFor("id:accent-windows");
  const system = app.layout("id:accent-windows")!;
  const custom = app.layout("id:accent-custom")!;
  expect(Math.abs(system.y - custom.y)).toBeLessThanOrEqual(1);
  await app.press("id:theme-dark");
  const selectedColor = () => app.viewStyle("id:theme-dark")?.backgroundColor;
  const original = selectedColor();
  await app.press("id:accent-windows");
  expect(app.accessibility("id:accent-windows")?.selected).toBe(true);
  expect(app.storage()["appearance.accentColor"]).toBe("windows");
  await app.press("id:accent-preset-0078D4");
  expect(app.accessibility("id:accent-preset-0078D4")?.checked).toBe("true");
  expect(app.accessibility("id:accent-windows")?.selected).toBe(false);
  expect(selectedColor()).not.toBe(original);
  await app.keyboard.press("right");
  expect(app.accessibility("id:accent-preset-8764B8")?.checked).toBe("true");
  const purple = selectedColor();
  await app.press("id:window-background-mica");
  expect(selectedColor()).not.toBe(purple);
  await app.press("id:window-background-solid");
  expect(selectedColor()).toBe(purple);
  await app.press("id:accent-custom");
  await app.waitFor("id:accent-hex");
  expect(app.value("id:accent-hex")).toBe("#8764B8");
  await app.clear("id:accent-hex");
  await app.type("id:accent-hex", "#FFXY");
  await app.press("id:accent-apply");
  await app.waitFor("请输入 6 位十六进制色值，格式为 #RRGGBB。");
  await app.keyboard.press("escape");
  expect(app.shows("id:accent-hex")).toBe(false);
  expect(selectedColor()).toBe(purple);
  await app.press("id:accent-custom");
  await app.clear("id:accent-hex");
  await app.type("id:accent-hex", "12ab34");
  await app.press("id:accent-apply");
  await app.waitFor("#12AB34");
  expect(selectedColor()).not.toBe(purple);
  expect(app.storage()["appearance.accentColor"]).toBe("#12AB34");
  await app.press("id:theme-light");
  await app.press("id:accent-custom");
  expect(app.value("id:accent-hex")).toBe("#12AB34");
  await app.press("id:accent-reset");
  expect(app.storage()["appearance.accentColor"]).toBe("default");
  await app.press("id:theme-dark");
  expect(selectedColor()).toBe(original);
}, 15_000);

test("Windows 启动恢复强调色，调色板只在应用后保存", async () => {
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows", width: 892, height: 564, fontScale: 1.25, modules: nativeModules(),
    storage: { "appearance.accentColor": "#ffffff", "appearance.windowBackground": "mica" },
  });
  await app.press("id:settings-open-appearance");
  await app.waitFor("#FFFFFF");
  expect(app.accessibility("id:window-background-mica")?.selected).toBe(true);
  await app.press("id:accent-custom");
  await app.waitFor("id:accent-hex");
  expect(app.value("id:accent-hex")).toBe("#FFFFFF");
  await app.press("label:饱和度与亮度");
  expect(app.value("id:accent-hex")).not.toBe("#FFFFFF");
  await app.press("id:accent-cancel");
  expect(app.storage()["appearance.accentColor"]).toBe("#ffffff");
  await app.waitFor("#FFFFFF");
  await app.setViewport(390, 844);
  const info = app.layout("label:查看强调色说明")!;
  const blue = app.layout("id:accent-preset-0078D4")!;
  expect(blue.x).toBeGreaterThanOrEqual(info.x + info.width);
});

test("手机强调色单行显示，按钮与亮暗模式等高，支持预设、自定义和重启恢复", async () => {
  const key = "appearance.accentColor";
  const start = async (storage: Record<string, string>) => {
    const app = await open("./SettingsPage.test-entry.tsx", {
      platform: "android", width: 360, height: 800, reducedMotion: true, modules: nativeModules(), storage,
    });
    await app.type("id:settings-search", "主题色");
    await app.press("id:settings-open-appearance");
    await app.waitFor("id:accent-custom");
    return app;
  };
  const app = await start({ "appearance.windowBackground": "mica" });
  expect(app.shows("id:window-background-mica")).toBe(false);
  expect(app.shows("id:tab-transition-slide")).toBe(false);
  expect(app.shows("id:accent-windows")).toBe(false);
  const selection = () => app.viewStyle("id:theme-system")?.backgroundColor;
  const original = selection();
  const theme = app.layout("id:theme-dark")!;
  const info = app.layout("label:查看强调色说明")!;
  const presets = app.layout("id:accent-presets")!;
  const custom = app.layout("id:accent-custom")!;
  expect(presets.height).toBe(theme.height);
  expect(custom.height).toBe(theme.height);
  expect(custom.y).toBe(presets.y);
  expect(info.y + info.height / 2).toBe(custom.y + custom.height / 2);
  expect(presets.x).toBeGreaterThanOrEqual(info.x + info.width);
  expect(custom.x + custom.width).toBe(theme.x + theme.width);
  expect(app.shows("id:accent-preset-0078D4")).toBe(false);
  await app.press("id:accent-presets");
  await app.waitFor("id:accent-preset-0078D4");
  expect(app.layout("id:accent-preset-F7630C")?.y).toBe(app.layout("id:accent-preset-0078D4")?.y);
  expect(app.layout("id:accent-preset-69797E")?.y).toBe(app.layout("id:accent-preset-FFB900")?.y);
  for (const color of ["0078D4", "69797E"]) {
    const preset = "id:accent-preset-" + color;
    const bounds = app.layout(preset)!;
    expect(bounds.width).toBeGreaterThanOrEqual(48);
    expect(bounds.height).toBeGreaterThanOrEqual(48);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(360);
    await app.press(preset);
    expect(app.accessibility(preset)?.checked).toBe("true");
    expect(app.storage()[key]).toBe("#" + color);
  }
  await app.back();
  await app.waitFor("id:accent-preset-0078D4", { state: "gone" });
  expect(app.accessibility("id:accent-presets")?.selected).toBe(true);
  expect(app.shows("label:当前强调色：灰色")).toBe(true);
  await app.press("id:accent-presets");
  expect(app.accessibility("id:accent-preset-69797E")?.checked).toBe("true");
  await app.keyboard.press("right");
  expect(app.accessibility("id:accent-preset-0078D4")?.checked).toBe("true");
  await app.keyboard.press("left");
  expect(app.accessibility("id:accent-preset-69797E")?.checked).toBe("true");
  await app.keyboard.press("escape");
  expect(app.shows("id:accent-preset-69797E")).toBe(false);
  await app.keyboard.press("right");
  expect(app.storage()[key]).toBe("#69797E");
  expect(selection()).not.toBe(original);
  await app.press("id:accent-custom");
  await app.clear("id:accent-hex");
  await app.type("id:accent-hex", "#cc4411");
  await app.press("id:accent-apply");
  await app.waitUntil(() => app.storage()[key] === "#CC4411");
  const restored = await start(app.storage());
  expect(restored.accessibility("id:accent-custom")?.selected).toBe(true);
  expect(restored.shows("label:当前强调色：#CC4411")).toBe(true);
  expect(restored.viewStyle("id:theme-system")?.backgroundColor).toBe(selection());
  await restored.press("id:accent-custom");
  expect(restored.value("id:accent-hex")).toBe("#CC4411");
  await restored.press("id:accent-reset");
  expect(restored.viewStyle("id:theme-system")?.backgroundColor).toBe(original);
}, 15_000);

test("手机强调色横屏输入时保留操作，系统返回只取消调色", async () => {
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "ios", width: 320, height: 800, fontScale: 1.3, modules: nativeModules(),
  });
  await app.press("id:settings-open-appearance");
  await app.waitFor("id:accent-custom");
  const custom = app.layout("id:accent-custom")!;
  const label = app.layout("强调色")!;
  expect(label.height).toBeLessThanOrEqual(custom.height);
  expect(Math.abs(label.y + label.height / 2 - custom.y - custom.height / 2)).toBeLessThanOrEqual(1);
  expect(custom.x + custom.width).toBeLessThanOrEqual(320);
  await app.press("id:accent-presets");
  await app.waitFor("id:accent-preset-E81123");
  expect(app.shows("id:accent-system")).toBe(false);
  await app.press("id:accent-preset-E81123");
  await app.press("label:关闭预设强调色");
  await app.waitFor("id:accent-preset-E81123", { state: "gone" });
  await app.press("id:accent-custom");
  await app.waitFor("id:accent-hex");
  await app.setViewport(800, 360);
  await app.setKeyboardHeight(230);
  for (const id of ["accent-hex", "accent-cancel", "accent-apply"]) {
    const bounds = app.layout("id:" + id)!;
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(130);
  }
  await app.setKeyboardHeight(0);
  await app.back();
  await app.waitFor("id:accent-hex", { state: "gone" });
  expect(app.shows("id:settings-appearance-back")).toBe(true);
  expect(app.storage()["appearance.accentColor"]).toBe("#E81123");
});

test("960x600 下设置页可滚动，主题和代理仍可操作", async () => {
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    colorScheme: "dark",
    modules: nativeModules(),
  });

  await app.waitFor("id:settings-open-platform");
  const scroll = app.layout("id:settings-scroll")!;
  const scrollbar = app.layout("label:设置列表滚动条")!;
  const row = app.layout("id:settings-open-platform")!;
  expect(scroll).toMatchObject({ x: 0, y: 0, width: 960, height: 600 });
  expect(Math.abs(scrollbar.x + scrollbar.width - 960)).toBeLessThanOrEqual(1);
  expect(row.x + row.width).toBeLessThanOrEqual(scrollbar.x);

  expect(app.enabled("id:settings-open-home")).toBe(false);
  expect(app.accessibility("id:settings-open-home")?.description).toBe(
    "主页入口尚未迁移到 Windows",
  );

  await app.type("id:settings-search", "主题");
  await app.waitFor("id:settings-open-appearance");
  expect(app.shows("id:settings-open-home")).toBe(false);

  await app.press("id:settings-open-appearance");
  await app.waitFor("id:theme-dark");
  await app.press("id:theme-dark");
  expect(app.accessibility("id:theme-dark")?.selected).toBe(true);

  await app.press("id:settings-appearance-back");
  expect(app.value("id:settings-search")).toBe("主题");
  await app.press("id:settings-search-clear");
  await app.waitFor("id:settings-open-network");
  await app.press("id:settings-open-network");
  await app.waitFor("id:proxy-mode-off");
  await app.press("id:proxy-mode-off");
  await app.press("id:proxy-save");
  await app.waitFor("id:proxy-save-success");
  expect(app.accessibility("id:proxy-save-success")?.name).toBe("代理设置已保存");
}, 15_000);

test("加速代理独立保存，失败时恢复原值并支持重试和关闭", async () => {
  let preference = "gh-proxy.com";
  let reads = 0;
  const writes: string[] = [];
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows", width: 960, height: 600,
    modules: nativeModules({
      "Settings.getGithubProxy": async () => {
        if (++reads === 1) throw new Error("读取失败");
        return preference;
      },
      "Settings.setGithubProxy": async (value: string) => {
        writes.push(value);
        if (writes.length === 1) throw new Error("保存失败");
        preference = value;
      },
    }),
  });

  await app.type("id:settings-search", "加速代理 gh-proxy.org");
  await app.press("id:settings-open-network");
  await app.press("label:重试读取加速代理");
  await app.press("id:proxy-mode-off");
  await app.press("id:github-proxy");
  expect(app.accessibility("role:option[gh-proxy.com]")?.selected).toBe(true);
  await app.press("role:option[gh-proxy.org]");
  await app.waitFor("id:github-proxy-save-error");
  await app.waitFor("text:gh-proxy.com");
  await app.press("id:github-proxy-save-retry");
  await app.waitUntil(() => preference === "gh-proxy.org");
  await app.waitFor("text:gh-proxy.org");
  expect(app.shows("id:proxy-save")).toBe(true);
  await app.press("id:github-proxy");
  await app.press("role:option[关闭]");
  await app.waitUntil(() => preference === "off");
  expect(writes).toEqual(["gh-proxy.org", "gh-proxy.org", "off"]);
}, 15_000);

test("UP 主屏蔽名单读取失败可重试，解除失败保留条目和同号作者", async () => {
  let reads = 0;
  let writes = 0;
  const authors = [
    { platform: "bilibili", authorId: "42", name: "" },
    { platform: "acfun", authorId: "42", name: "作者甲" },
  ];
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows", width: 960, height: 600, clock: {},
    modules: nativeModules({
      "Settings.getBlockedVideoAuthors": async () => {
        if (++reads === 1) throw new Error("读取失败");
        return authors;
      },
      "Settings.setVideoAuthorBlocked": async (platform: string, id: string, _name: string, blocked: boolean) => {
        if (++writes === 1) throw new Error("写入失败");
        return authors.filter((author) => blocked || author.authorId !== id || author.platform !== platform);
      },
    }),
  });
  await app.press("id:settings-open-playback");
  await app.press("label:重试读取 UP 主屏蔽名单");
  await app.press("id:settings-blocked-authors-manage");
  await app.waitFor("text:Bilibili UID 42");
  const unblock = "label:解除屏蔽 作者甲";
  await app.press(unblock);
  await app.waitFor("text:解除屏蔽失败，请重试。");
  await app.press(unblock);
  await app.waitFor(unblock, { state: "gone" });
  expect(app.shows("text:Bilibili UID 42")).toBe(true);
  await app.press("label:关闭 UP 主屏蔽名单");
  await app.waitFor("text:Bilibili UID 42", { state: "gone" });
  expect(app.shows("id:settings-blocked-authors-manage")).toBe(true);
});

test("补充说明不占用设置行，鼠标悬停和键盘聚焦时显示", async () => {
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: nativeModules({
      "Settings.getRoomCardPreviewEnabled": async () => true,
    }),
  });

  const row = "id:settings-room-card-preview-row";
  const help = "role:button[查看直播卡片悬停预览说明]";
  const hint = "text:悬停时播放静音低画质预览；开启减少动态效果时不播放。";
  await app.press("id:settings-open-playback");
  await app.waitFor(help);
  expect(app.layout(row)?.height).toBe(56);
  expect(app.shows(hint)).toBe(false);

  await app.hover(help);
  await app.waitFor(hint);
  expect(app.layout(row)?.height).toBe(56);

  const apiHint = "text:切换视频首页的推荐来源。短视频始终使用 App API。";
  await app.hover("role:button[查看推荐接口说明]");
  expect(app.shows(apiHint)).toBe(true);
  expect(app.shows(hint)).toBe(false);
  await app.hover("id:settings-room-card-preview");
  expect(app.shows(apiHint)).toBe(false);

  for (let focusStep = 0; focusStep < 6 && !app.shows(apiHint); focusStep++) {
    await app.keyboard.press("tab");
  }
  expect(app.shows(apiHint)).toBe(true);
  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  expect(app.shows("text:右键视频卡片可屏蔽作者。仅在本机隐藏其作品，不会取消关注。")).toBe(true);
  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  expect(app.shows(hint)).toBe(true);
}, 15_000);

test("直播间预取读取已关闭值，切换后保存并刷新共享开关", async () => {
  const calls: boolean[] = [];
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: nativeModules({
      "Settings.getLiveRoomPrefetchEnabled": async () => false,
      "Settings.setLiveRoomPrefetchEnabled": async (enabled: boolean) => {
        calls.push(enabled);
        return enabled;
      },
    }),
  });

  await app.press("id:settings-open-playback");
  await app.waitFor("id:settings-live-room-prefetch");
  expect(app.accessibility("id:settings-live-room-prefetch")?.checked).toBe("false");

  await app.press("id:settings-live-room-prefetch");
  await app.waitUntil(() => calls.length === 1);
  expect(calls).toEqual([true]);
  expect(app.accessibility("id:settings-live-room-prefetch")?.checked).toBe("true");
}, 15_000);

test("直播间预取保存失败回滚并可从错误提示重试", async () => {
  let failWrites = true;
  const calls: boolean[] = [];
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: nativeModules({
      "Settings.getLiveRoomPrefetchEnabled": async () => true,
      "Settings.setLiveRoomPrefetchEnabled": async (enabled: boolean) => {
        calls.push(enabled);
        if (failWrites) throw new Error("settings read only");
        return enabled;
      },
    }),
  });

  await app.press("id:settings-open-playback");
  await app.waitFor("id:settings-live-room-prefetch");
  await app.press("id:settings-live-room-prefetch");
  await app.waitFor("id:settings-live-room-prefetch-save-error");
  expect(app.accessibility("id:settings-live-room-prefetch")?.checked).toBe("true");

  failWrites = false;
  await app.press("id:settings-live-room-prefetch-save-retry");
  await app.waitUntil(() => calls.length === 2);
  expect(calls).toEqual([false, false]);
  expect(app.accessibility("id:settings-live-room-prefetch")?.checked).toBe("false");
}, 15_000);

test("热词在管理抽屉逐条编辑，Escape 先取消编辑再关闭并归还焦点", async () => {
  const preferences: LiveCaptionPreferences = {
    model: "qwen3",
    provider: "auto",
    vadEnabled: true,
    punctuationEnabled: true,
    speakerEnabled: false,
    hotwords: ["主播名"],
    windowSeconds: 0.2,
    fontSize: 20,
    translationEnabled: false,
    translationFrom: "auto",
    translationTo: "zh-CN",
  };
  const saved: string[][] = [];
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 1280,
    height: 720,
    modules: nativeModules({
      "Settings.getLiveCaptionPreferences": async () => preferences,
      "Settings.setLiveCaptionPreferences": async (next: LiveCaptionPreferences) => {
        saved.push(next.hotwords);
        return next;
      },
    }),
  });

  const hotwords = "id:settings-live-captions-hotwords";
  const manage = `${hotwords}-manage`;
  const drawer = `${hotwords}-drawer`;
  const input = `${hotwords}-input`;
  const edit = `${hotwords}-edit-input`;
  await app.press("id:settings-open-playback");
  await app.waitFor(manage);
  await app.scroll("id:settings-playback-scroll", 740);
  expect(app.shows(hotwords)).toBe(false);
  expect(app.shows(input)).toBe(false);
  await app.press(manage);
  await app.waitFor(drawer);

  await app.type(input, " 游戏名 ");
  await app.submit(input);
  await app.waitUntil(() => saved.length === 1);
  expect(saved[0]).toEqual(["主播名", "游戏名"]);
  await app.press("role:button[编辑游戏名]");
  await app.type(edit, "未提交的修改");
  await app.keyboard.press("escape");
  await app.waitFor(edit, { state: "gone" });
  await app.waitFor("text:游戏名");
  expect(app.shows(drawer)).toBe(true);

  await app.keyboard.press("escape");
  await app.waitFor(drawer, { state: "gone" });
  await app.keyboard.press("return");
  await app.waitFor(drawer);
  await app.press("role:button[删除主播名]");
  await app.waitFor("text:主播名", { state: "gone" });
  await app.waitUntil(() => saved.length === 2);
  await app.press(`${hotwords}-close`);
  await app.waitFor(drawer, { state: "gone" });

  expect(saved).toEqual([["主播名", "游戏名"], ["游戏名"]]);
  expect(app.shows("id:settings-live-captions-save")).toBe(false);
}, 15_000);

test("手机热词面板关闭动画结束后可重开，返回先取消编辑", async () => {
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "android", width: 412, height: 850, clock: {},
    modules: nativeModules({
      "Settings.getLiveCaptionPreferences": async () => ({
        model: "qwen3", provider: "auto", vadEnabled: true, punctuationEnabled: true,
        speakerEnabled: false, hotwords: ["主播名"], windowSeconds: 0.2, fontSize: 20,
        translationEnabled: false, translationFrom: "auto", translationTo: "zh-CN",
      }),
    }),
  });
  const hotwords = "id:settings-live-captions-hotwords";
  await app.press("id:settings-open-playback");
  await app.scroll("id:settings-playback-scroll", 760);
  await app.press(hotwords + "-manage");
  await app.waitFor("role:button[编辑主播名]");
  await app.press("role:button[编辑主播名]");
  await app.back();
  await app.waitFor("role:button[编辑主播名]");
  app.clock!.pause();
  await app.press(hotwords + "-close");
  expect(app.layout(hotwords + "-drawer")).not.toBe(null);
  app.clock!.resume();
  await app.waitFor(hotwords + "-drawer", { state: "gone" });
  await app.press(hotwords + "-manage");
  await app.waitFor(hotwords + "-input");
  await app.back();
  await app.waitFor(hotwords + "-drawer", { state: "gone" });
  expect(app.shows("id:settings-playback-back")).toBe(true);
}, 15_000);

test("Windows 全局配音模型保存失败可重试，保留后端、音色、音量和翻译偏好", async () => {
  const initial: VideoDubbingPreferences = {
    model: "qwen3-tts-0.6b", provider: "cpu", voiceClone: false, voice: "serena", volume: 65, originalVolume: 10, autoTranslate: false,
  };
  const saved: VideoDubbingPreferences[] = [];
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows", width: 1280, height: 900,
    modules: nativeModules({
      "Settings.getVideoDubbingPreferences": async () => initial,
      "Settings.setVideoDubbingPreferences": async (preferences: VideoDubbingPreferences) => {
        saved.push(preferences);
        if (saved.length === 1) throw new Error("settings read only");
        return preferences;
      },
    }),
  });
  await app.press("id:settings-open-playback");
  await app.waitFor("id:settings-dubbing-model");
  await app.scroll("id:settings-playback-scroll", 640);
  expect(app.shows("id:settings-dubbing-model-row >> text:TTS模型")).toBe(true);
  expect(app.shows("id:settings-dubbing-provider >> text:CPU")).toBe(true);
  await app.press("id:settings-dubbing-model");
  await app.press("text:Qwen3-TTS Base 1.7B");
  await app.waitFor("id:settings-dubbing-save-error");
  expect(saved[0]).toEqual({ ...initial, model: "qwen3-tts-1.7b" });
  expect(app.shows("id:settings-dubbing-model >> text:Qwen3-TTS Base 0.6B")).toBe(true);
  await app.press("id:settings-dubbing-save-retry");
  await app.waitFor("id:settings-dubbing-save-error", { state: "gone" });
  expect(saved[1]).toEqual(saved[0]);
  await app.waitFor("id:settings-dubbing-model >> text:Qwen3-TTS Base 1.7B");
  expect(app.accessibility("id:settings-dubbing-translate")?.checked).toBe("false");
}, 15_000);

test("Windows 音色克隆开关保留并禁用统一预设，说明仅通过提示图标展示", async () => {
  const initial: VideoDubbingPreferences = {
    model: "qwen3-tts-0.6b", provider: "auto", voiceClone: false, voice: "vivian", volume: 100, originalVolume: 20, autoTranslate: true,
  };
  const saved: VideoDubbingPreferences[] = [];
  const hint = "开启后，所有配音语言都从当前进度附近提取视频原声，仅本次配音有效。请只使用本人或获授权的声音。首次使用可能需下载约 168 MB 的识别模型。";
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows", width: 1280, height: 900,
    modules: nativeModules({
      "Settings.getVideoDubbingPreferences": async () => saved.at(-1) ?? initial,
      "Settings.setVideoDubbingPreferences": async (preferences: VideoDubbingPreferences) => {
        saved.push(preferences);
        return preferences;
      },
    }),
  });
  await app.press("id:settings-open-playback");
  await app.waitFor("id:settings-dubbing-model");
  await app.scroll("id:settings-playback-scroll", 640);
  const row = "id:settings-dubbing-clone-row";
  const toggle = "id:settings-dubbing-clone";
  const help = "role:button[查看音色克隆说明]";
  await app.waitFor(help);
  expect(app.layout(row)?.height).toBe(56);
  expect(app.shows(`text:${hint}`)).toBe(false);
  expect(app.accessibility(toggle)?.checked).toBe("false");
  await app.hover(help);
  await app.waitFor(`text:${hint}`);
  expect(app.layout(row)?.height).toBe(56);
  await app.hover("id:settings-dubbing-model");
  expect(app.shows(`text:${hint}`)).toBe(false);

  await app.press(toggle);
  await app.waitUntil(() => saved.length === 1 && app.enabled(toggle));
  expect(saved[0]).toEqual({ ...initial, voiceClone: true });
  expect(app.accessibility(toggle)?.checked).toBe("true");
  expect(app.enabled("id:settings-dubbing-voice")).toBe(false);
  await app.press(toggle);
  await app.waitUntil(() => saved.length === 2 && app.enabled("id:settings-dubbing-voice"));
  expect(saved[1]).toEqual(initial);
  expect(app.enabled("id:settings-dubbing-voice")).toBe(true);
  expect(app.shows("id:settings-dubbing-voice >> text:Vivian（女）")).toBe(true);
  await app.press("id:settings-dubbing-voice");
  for (const title of ["Serena（女）", "Vivian（女）", "Uncle Fu（男）", "Dylan（男）", "Eric（男）", "Ryan（男）", "Aiden（男）", "Ono Anna（女）", "Sohee（女）"]) {
    expect(app.shows(`role:option[${title}]`)).toBe(true);
  }
  await app.press("role:option[Sohee（女）]");
  await app.waitUntil(() => saved.length === 3);
  expect(saved[2]).toEqual({ ...initial, voice: "sohee" });
}, 15_000);

test("字幕设置自动保存，失败后可重试并应用原生返回值", async () => {
  let preferences: LiveCaptionPreferences = {
    model: "qwen3",
    provider: "auto",
    vadEnabled: true,
    punctuationEnabled: true,
    speakerEnabled: false,
    hotwords: ["主播名"],
    windowSeconds: 0.2,
    fontSize: 20,
    translationEnabled: false,
    translationFrom: "auto",
    translationTo: "zh-CN",
  };
  let failWrites = true;
  const saved: LiveCaptionPreferences[] = [];
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 1280,
    height: 720,
    modules: nativeModules({
      "Settings.getLiveCaptionPreferences": async () => ({ ...preferences }),
      "Settings.setLiveCaptionPreferences": async (next: LiveCaptionPreferences) => {
        saved.push(next);
        if (failWrites) throw new Error("settings read only");
        preferences = { ...next, fontSize: 24 };
        return preferences;
      },
    }),
  });

  await app.press("id:settings-open-playback");
  await app.waitFor("id:settings-live-captions-model");
  expect(app.texts().join("\n")).toContain("推理后端");
  expect(app.texts().join("\n")).toContain("更新间隔");
  expect(app.texts().join("\n")).not.toContain("识别窗口");
  expect(app.shows("id:settings-live-captions-save")).toBe(false);

  await app.press("id:settings-live-captions-provider");
  await app.press("text:CPU");
  await app.waitFor("id:settings-live-captions-save-error");
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ provider: "cpu", hotwords: ["主播名"] });

  failWrites = false;
  await app.press("id:settings-live-captions-save-retry");
  await app.waitUntil(() => saved.length === 2);
  await app.waitFor("id:settings-live-captions-save-error", { state: "gone" });
  expect(saved[1]).toEqual(saved[0]);
  expect(app.texts().join("\n")).toContain("24px");

  await app.press("id:settings-live-captions-vad");
  await app.waitUntil(() => saved.length === 3);
  expect(saved[2].vadEnabled).toBe(false);
  expect(app.accessibility("id:settings-live-captions-vad")?.checked).toBe("false");
}, 15_000);

test("320 宽直播侧栏可访问全部字幕设置，热词样式与设置页一致且控件不溢出", async () => {
  const preferences: LiveCaptionPreferences = {
    model: "qwen3",
    provider: "auto",
    vadEnabled: true,
    punctuationEnabled: true,
    speakerEnabled: false,
    hotwords: ["主播名"],
    windowSeconds: 0.2,
    fontSize: 20,
    translationEnabled: false,
    translationFrom: "auto",
    translationTo: "zh-CN",
  };

  for (const colorScheme of ["light", "dark"] as const) {
    const saved: LiveCaptionPreferences[] = [];
    const app = await open("../live/LiveRoomAccessibility.test-entry.tsx", {
      platform: "windows",
      width: 960,
      height: 600,
      colorScheme,
      reducedMotion: true,
      modules: nativeModules({
        "Settings.getLiveCaptionPreferences": async () => preferences,
        "Settings.setLiveCaptionPreferences": async (next: LiveCaptionPreferences) => {
          saved.push(next);
          return next;
        },
      }),
    });

    await app.press("id:live-room-tab-settings");
    await app.waitFor("id:settings-live-captions-model");
    expect(app.layout("id:live-room-settings-panel")?.width).toBe(319);
    const section = app.layout("id:settings-live-captions");
    expect(section).not.toBeNull();
    for (const field of ["model", "provider", "vad", "punctuation", "speaker", "hotwords-manage", "window", "font-size"]) {
      const control = app.layout(`id:settings-live-captions-${field}`);
      expect(control).not.toBeNull();
      expect(control!.width).toBeGreaterThan(0);
      expect(control!.x).toBeGreaterThanOrEqual(section!.x);
      expect(control!.x + control!.width).toBeLessThanOrEqual(section!.x + section!.width);
    }

    await app.press("id:settings-live-captions-model");
    await app.press("text:xASR");
    await app.waitUntil(() => saved.length === 1 && app.enabled("id:settings-live-captions-model"));
    expect(app.enabled("id:settings-live-captions-hotwords-manage")).toBe(false);
    expect(app.texts().join("\n")).toContain("1 / 100");
    expect(app.texts().join("\n")).not.toContain("已添加 1 / 100 条");
    await app.press("id:settings-live-captions-model");
    await app.press("text:Qwen3-ASR");
    await app.waitUntil(() => saved.length === 2 && app.enabled("id:settings-live-captions-hotwords-manage"));
    expect(app.enabled("id:settings-live-captions-hotwords-manage")).toBe(true);
    await app.press("id:settings-live-captions-hotwords-manage");
    await app.waitFor("id:settings-live-captions-hotwords-drawer");
    await app.type("id:settings-live-captions-hotwords-input", "游戏名");
    await app.submit("id:settings-live-captions-hotwords-input");
    await app.waitUntil(() => saved.length === 3);
    await app.press("role:button[编辑游戏名]");
    await app.type("id:settings-live-captions-hotwords-edit-input", "未提交的修改");
    await app.keyboard.press("escape");
    await app.waitFor("id:settings-live-captions-hotwords-edit-input", { state: "gone" });
    await app.keyboard.press("escape");
    await app.waitFor("id:settings-live-captions-hotwords-drawer", { state: "gone" });
    await app.keyboard.press("return");
    await app.waitFor("id:settings-live-captions-hotwords-drawer");
    expect(app.shows("text:游戏名")).toBe(true);
    await app.press("id:settings-live-captions-hotwords-close");
    expect(saved).toHaveLength(3);
    expect(saved[2].hotwords).toEqual(["主播名", "游戏名"]);
    expect(app.shows("id:settings-live-captions-save")).toBe(false);
  }
}, 15_000);

test("手机账号操作与状态分行，横屏键盘避让且滚动时返回栏固定", async () => {
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "android", width: 360, height: 800,
    modules: nativeModules({
      "BilibiliTv.getProfile": async () => ({ status: "none", hasToken: false }),
      "Accounts.getProfile": async () => ({ status: "none", hasCookie: false }),
    }),
  });
  await app.press("id:settings-open-account");
  await app.waitFor("text:Web 未登录");
  const scan = app.layout("id:account-bilibili-scan")!;
  const manual = app.layout("id:account-bilibili-manual")!;
  expect(manual.height).toBeGreaterThanOrEqual(48);
  expect(scan.height).toBeGreaterThanOrEqual(48);
  expect(scan.width).toBe(manual.width);
  expect(scan.y).toBe(manual.y);
  for (const id of ["account-bilibili-app-status", "account-bilibili-status"]) {
    const badge = app.layout(`id:${id}`)!;
    expect(manual.y).toBeGreaterThanOrEqual(badge.y + badge.height);
  }
  await app.press("id:account-bilibili-manual");
  await app.waitFor("id:account-bilibili-cookie-input");
  await app.setViewport(800, 360);
  await app.setKeyboardHeight(230);
  for (const id of ["account-bilibili-cookie-input", "account-dialog-cancel", "account-dialog-submit"]) {
    const bounds = app.layout(`id:${id}`)!;
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(130);
  }
  await app.press("id:account-dialog-cancel");
  await app.setKeyboardHeight(0);
  const back = app.layout("id:settings-account-back")!;
  await app.scroll("id:settings-account-scroll", 320);
  expect(app.layout("id:settings-account-back")?.y).toBe(back.y);
  await app.press("id:settings-account-back");
  await app.waitFor("id:settings-search");
}, 15_000);

test("手机账号操作随大字号切为单列并保持触控尺寸", async () => {
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "android", width: 360, height: 800, fontScale: 1.4, colorScheme: "light",
    modules: nativeModules({
      "BilibiliTv.getProfile": async () => ({ status: "none", hasToken: false }),
      "Accounts.getProfile": async () => ({ status: "none", hasCookie: false }),
    }),
  });
  await app.press("id:settings-open-account");
  await app.waitFor("text:Web 未登录");
  const scan = app.layout("id:account-bilibili-scan")!;
  const manual = app.layout("id:account-bilibili-manual")!;
  expect(scan.height).toBeGreaterThanOrEqual(48);
  expect(manual.height).toBeGreaterThanOrEqual(48);
  expect(manual.y).toBeGreaterThanOrEqual(scan.y + scan.height);
}, 15_000);

test("斗鱼签到使用 Toast，关闭后相同轮询结果不再弹出，成功后自动收起", async () => {
  let reads = 0;
  let enabled = false;
  let success = false;
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows", width: 960, height: 600, clock: {}, reducedMotion: true,
    modules: nativeModules({
      "BilibiliTv.getProfile": async () => ({ status: "none", hasToken: false }),
      "Accounts.getProfile": async (site: string) => site === "douyu"
        ? { status: "valid", hasCookie: true }
        : { status: "none", hasCookie: false },
      "DouyuCheckin.status": async () => {
        reads += 1;
        return { enabled, hasCookie: true, lastStatus: success ? "success" : "failed", lastMessage: "签到未完成" };
      },
      "DouyuCheckin.setEnabled": async (next: boolean) => {
        enabled = next;
        return { enabled, hasCookie: true, lastStatus: "failed", lastMessage: "签到未完成" };
      },
    }),
  });
  await app.press("id:settings-open-account");
  await app.waitUntil(() => app.enabled("id:account-douyu-checkin"));
  const height = app.layout("id:account-douyu-row")!.height;
  await app.press("id:account-douyu-checkin");
  await app.waitFor("id:account-douyu-checkin-error");
  expect(app.accessibility("id:account-douyu-checkin-error")?.role).toBe("alert");
  expect(app.layout("id:account-douyu-row")!.height).toBe(height);
  await app.press("id:account-douyu-checkin-dismiss");
  await app.waitFor("id:account-douyu-checkin-error", { state: "gone" });
  await app.wait(5200);
  expect(reads).toBeGreaterThan(1);
  expect(app.shows("text:签到未完成")).toBe(false);
  success = true;
  await app.waitFor("id:account-douyu-checkin-status", { timeout: 6000 });
  expect(app.shows("text:斗鱼今日已签到。")).toBe(true);
  await app.wait(4000);
  expect(app.shows("id:account-douyu-checkin-status")).toBe(false);
  expect(app.accessibility("id:account-douyu-checkin")?.selected).toBe(true);
}, 15_000);

test("哔哩哔哩共用一个扫码入口，同排展示两端登录状态", async () => {
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: nativeModules({
      "BilibiliTv.getProfile": async () => ({ status: "valid", hasToken: true, mid: "12345" }),
      "Accounts.getProfile": async (site: string) => site === "bilibili"
        ? { status: "valid", hasCookie: true, username: "示例昵称", level: 6 }
        : { status: "none", hasCookie: false },
    }),
  });

  await app.press("id:settings-open-account");
  await app.waitFor("text:App 已登录");
  await app.waitFor("text:Web 已登录");
  expect(app.shows("text:App UID 12345")).toBe(true);
  expect(app.shows("text:等级 6")).toBe(true);
  expect(app.shows("id:account-bilibili-tv-row")).toBe(false);

  const scan = app.layout("id:account-bilibili-scan");
  expect(scan?.height).toBe(28);
  for (const id of ["account-bilibili-app-status", "account-bilibili-status"]) {
    const badge = app.layout(`id:${id}`);
    expect(badge?.height).toBe(20);
    expect(badge!.y + badge!.height / 2).toBe(scan!.y + scan!.height / 2);
  }
}, 15_000);

test("B 站只发起一次扫码，确认后刷新双端状态，退出同时清除两端", async () => {
  const events: string[] = [];
  let signedIn = false;
  let web = true;
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: nativeModules({
      "BilibiliTv.getProfile": async () => ({ hasToken: signedIn, status: signedIn ? "valid" : "none" }),
      "Accounts.getProfile": async (site: string) => site === "bilibili" && signedIn && web
        ? { status: "valid", hasCookie: true }
        : { status: "none", hasCookie: false },
      "BilibiliTv.startQr": async () => {
        events.push("start");
        return { handle: "local", imageSrc: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };
      },
      "BilibiliTv.pollQr": async (handle: string) => { events.push(`poll:${handle}`); return "confirmed"; },
      "BilibiliTv.commitQr": async (handle: string) => { events.push(`save:${handle}`); signedIn = true; return web; },
      "BilibiliTv.cancelQr": async (handle: string) => { events.push(`cancel:${handle}`); },
      "BilibiliTv.clear": async () => { events.push("clear"); signedIn = false; },
    }),
  });
  await app.press("id:settings-open-account");
  await app.waitFor("text:App 未登录");
  await app.press("id:account-bilibili-scan");
  await app.waitFor("id:account-bilibili-qr-image");
  const qr = app.layout("id:account-bilibili-qr-image")!;
  expect(qr.x + qr.width / 2).toBe(480);
  expect(qr.clipped).toBe(false);
  await app.waitFor("id:account-dialog-cancel");
  await app.press("id:account-dialog-cancel");
  await app.waitUntil(() => events.length === 2);
  expect(events).toEqual(["start", "cancel:local"]);
  await app.press("id:account-bilibili-scan");
  await app.waitFor("text:Web 和 App 登录已保存。", { timeout: 5000 });
  await app.waitFor("text:Web 已登录");
  await app.waitFor("text:App 已登录");
  expect(events.slice(2)).toEqual(["start", "poll:local", "save:local"]);
  await app.press("id:account-bilibili-clear");
  await app.press("id:account-dialog-submit");
  await app.waitFor("text:Web 未登录");
  await app.waitFor("text:App 未登录");
  expect(events[5]).toBe("clear");
  web = false;
  await app.press("id:account-bilibili-scan");
  await app.waitFor("text:平台仅授权了 App，Web 登录未变更。可手动输入 Web Cookie。", { timeout: 5000 });
  await app.waitFor("text:App 已登录");
  expect(app.shows("text:Web 未登录")).toBe(true);
}, 15_000);

test("飘屏不透明度读取、拖动和保存回读均显示整数百分比", async () => {
  const appearance = {
    opacity: Math.fround(0.8),
    area: Math.fround(0.35),
    fontSize: 20,
    speed: 100,
    fontStroke: 0.5,
  };
  const saved: number[] = [];
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 1280,
    height: 720,
    modules: nativeModules({
      "Settings.getDanmakuAppearance": async () => appearance,
      "Settings.setDanmakuAppearance": async (opacity: number) => {
        saved.push(opacity);
        return { ...appearance, opacity: Math.fround(opacity) };
      },
    }),
  });

  await app.press("id:settings-open-playback");
  await app.waitFor("text:80%");
  expect(app.shows("text:35%")).toBe(true);
  expect(app.shows("text:0.5px")).toBe(true);
  await app.drag("label:不透明度", { x: 12, y: 0 });
  await app.waitFor("id:settings-danmaku-save-success");
  expect(saved).toHaveLength(1);
  const percent = Math.round(saved[0] * 100);
  expect(percent).toBeGreaterThan(80);
  expect(percent).toBeLessThan(100);
  expect(saved[0]).toBe(percent / 100);
  await app.waitFor(`text:${percent}%`);
}, 15_000);

test("保存期间禁用质量选项，成功后用桥返回值刷新选中", async () => {
  const gate: { started: boolean; release: (() => void) | null } = {
    started: false,
    release: null,
  };
  const calls: string[] = [];
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: nativeModules({
      "Settings.getQualityLevel": async () => "high",
      "Settings.setQualityLevel": async (level: string) => {
        calls.push(level);
        await new Promise<void>((resolve) => {
          gate.started = true;
          gate.release = resolve;
        });
        return "mid";
      },
    }),
  });

  await app.waitFor("id:settings-open-playback");
  await app.press("id:settings-open-playback");
  await app.waitFor("id:settings-quality-high");
  const savePress = app.press("id:settings-quality-low");
  await app.waitUntil(() => gate.started);
  expect(app.enabled("id:settings-quality-high")).toBe(false);
  expect(app.enabled("id:settings-quality-mid")).toBe(false);
  expect(app.enabled("id:settings-quality-low")).toBe(false);
  expect(app.accessibility("id:settings-quality-high")?.selected).toBe(true);
  expect(app.accessibility("id:settings-quality-mid")?.selected).toBe(false);
  expect(app.accessibility("id:settings-quality-low")?.selected).toBe(false);
  expect(app.shows("id:settings-quality-save-success")).toBe(false);

  gate.release?.();
  await savePress;
  await app.waitFor("id:settings-quality-save-success");
  expect(calls).toEqual(["low"]);
  expect(app.accessibility("id:settings-quality-mid")?.selected).toBe(true);
  expect(app.accessibility("id:settings-quality-high")?.selected).toBe(false);
  expect(app.accessibility("id:settings-quality-low")?.selected).toBe(false);
  expect(app.enabled("id:settings-quality-high")).toBe(true);
  expect(app.enabled("id:settings-quality-mid")).toBe(true);
  expect(app.enabled("id:settings-quality-low")).toBe(true);
  expect(app.accessibility("id:settings-quality-save-success")?.name).toBe(
    "优先清晰度已保存",
  );
  expect(app.texts().join("\n")).not.toContain("自动回退");
}, 15_000);

test("播放质量读取失败后隐藏选项并可重试", async () => {
  let loadCount = 0;
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: nativeModules({
      "Settings.getQualityLevel": async () => {
        loadCount++;
        if (loadCount === 1) throw new Error("settings unavailable");
        return "low";
      },
    }),
  });

  await app.waitFor("id:settings-open-playback");
  await app.press("id:settings-open-playback");
  await app.waitFor("id:settings-quality-load-error");
  expect(app.shows("id:settings-quality-high")).toBe(false);
  expect(app.shows("id:settings-quality-save-success")).toBe(false);

  await app.press("id:settings-quality-load-retry");
  await app.waitFor("id:settings-quality-low");
  expect(app.accessibility("id:settings-quality-low")?.selected).toBe(true);
}, 15_000);

test("播放质量保存失败回到已确认值，不显示成功并可重试", async () => {
  let failWrites = true;
  const calls: string[] = [];
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: nativeModules({
      "Settings.getQualityLevel": async () => "high",
      "Settings.setQualityLevel": async (level: string) => {
        calls.push(level);
        if (failWrites) throw new Error("settings read only");
        return level;
      },
    }),
  });

  await app.waitFor("id:settings-open-playback");
  await app.press("id:settings-open-playback");
  await app.waitFor("id:settings-quality-high");
  await app.press("id:settings-quality-low");
  await app.waitFor("id:settings-quality-save-error");
  expect(app.shows("id:settings-quality-save-success")).toBe(false);
  expect(app.texts().join("\n")).toContain("优先清晰度保存失败，请重试。");
  expect(app.accessibility("id:settings-quality-high")?.selected).toBe(true);
  expect(app.accessibility("id:settings-quality-low")?.selected).toBe(false);

  failWrites = false;
  await app.press("id:settings-quality-save-retry");
  await app.waitFor("id:settings-quality-save-success");
  expect(app.accessibility("id:settings-quality-low")?.selected).toBe(true);
  expect(calls).toEqual(["low", "low"]);
}, 15_000);

test("缺少播放质量桥接方法时显示读取失败而非成功", async () => {
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: {
      "rlive-native": {
        "Settings.getDisabledSiteIds": async () => [],
        "Settings.setSiteEnabled": async () => [],
        "Settings.setTheme": async () => undefined,
      },
    },
  });

  await app.waitFor("id:settings-open-playback");
  await app.press("id:settings-open-playback");
  await app.waitFor("id:settings-quality-load-error");
  expect(app.shows("id:settings-quality-high")).toBe(false);
  expect(app.shows("id:settings-quality-save-success")).toBe(false);
}, 15_000);

test("局域网发送默认不含 Cookie，开启后使用一次性加密配对，停止后复位", async () => {
  const starts: boolean[] = [];
  let stops = 0;
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 800,
    modules: nativeModules({
      "ImageCache.usage": async () => ({ files: 0, bytes: 0, path: "C:\Temp" }),
      "Profile.startLanSync": async (cookies: boolean) => {
        starts.push(cookies);
        return {
          addresses: ["192.168.1.25:45678"],
          code: cookies ? "A_b-Cdef0123456789abcd" : "123456",
          expiresAt: Date.now() + 120_000,
          status: "waiting",
        };
      },
      "Profile.stopLanSync": async () => { stops += 1; },
    }),
  });
  await app.type("id:settings-search", "局域网");
  await app.press("id:settings-open-data");
  await app.waitFor("id:lan-sync-create");
  expect(app.accessibility("id:lan-sync-include-cookies")?.checked).toBe("false");
  await app.press("id:lan-sync-create");
  await app.waitFor("id:lan-sync-stop");
  await app.press("id:lan-sync-stop");
  await app.waitFor("id:lan-sync-create");
  await app.press("id:lan-sync-include-cookies");
  await app.press("id:lan-sync-create");
  await app.waitFor("id:lan-sync-stop");
  expect(starts).toEqual([false, true]);
  expect(app.enabled("id:lan-sync-include-cookies")).toBe(false);
  expect(app.texts().join("\n")).toContain("加密配对码（区分大小写）");
  await app.press("id:lan-sync-receive");
  await app.waitFor("id:lan-sync-receive-code");
  expect(stops).toBe(2);
  await app.press("id:lan-sync-send");
  expect(app.accessibility("id:lan-sync-include-cookies")?.checked).toBe("false");
}, 15_000);

test("局域网加密接收须先预览，取消不写库，确认后只按本次选择导入 Cookie", async () => {
  const address = "192.168.1.25:45678";
  const code = "A_b-Cdef0123456789abcd";
  const received: string[][] = [];
  const imports: boolean[] = [];
  const cancelled: number[] = [];
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: nativeModules({
      "ImageCache.usage": async () => ({ files: 0, bytes: 0, path: "C:\Temp" }),
      "Settings.getTheme": async () => "dark",
      "ProfileQr.receiveLan": async (endpoint: string, pairingCode: string) => {
        received.push([endpoint, pairingCode]);
        return { id: received.length, cookieSites: ["bilibili", "huya"] };
      },
      "ProfileQr.cancel": (id: number) => { cancelled.push(id); },
      "ProfileQr.confirm": async (_id: number, cookies: boolean) => {
        imports.push(cookies);
        return { follows: 1, videoFollows: 0, videoFollowGroups: 0, iptvFavorites: 0, iptvFavoriteGroups: 0, tags: 0, history: 0 };
      },
    }),
  });
  await app.type("id:settings-search", "局域网");
  await app.press("id:settings-open-data");
  await app.press("id:lan-sync-receive");
  await app.scroll("id:settings-data-scroll", 430);
  await app.type("id:lan-sync-receive-address", address);
  for (const choice of ["cancel", "skip", "replace"]) {
    await app.type("id:lan-sync-receive-code", code);
    await app.press("id:lan-sync-receive-submit");
    await app.waitFor("id:qr-profile-confirm");
    expect(app.layout("id:qr-profile-confirm")?.clipped).toBe(false);
    expect(app.texts().join("\n")).toContain("B站、虎牙");
    expect(app.accessibility("id:qr-profile-import-cookies")?.checked).toBe("false");
    if (choice !== "skip") await app.press("id:qr-profile-import-cookies");
    if (choice === "cancel") {
      await app.keyboard.press("escape");
      await app.waitUntil(() => cancelled.includes(1));
      expect(imports).toEqual([]);
    } else {
      await app.press("id:qr-profile-confirm");
      await app.waitFor("id:lan-sync-feedback");
      expect(app.texts().join("\n")).toContain(choice === "skip" ? "未更改本机登录" : "已更新 2 个平台");
    }
    expect(app.value("id:lan-sync-receive-code")).toBe("");
  }
  expect(received).toEqual([[address, code], [address, code], [address, code]]);
  expect(imports).toEqual([false, true]);
}, 20_000);

test("局域网接收保留六位配对码，错误的加密码不降级为普通同步", async () => {
  const codes: string[] = [];
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "android",
    width: 412,
    height: 850,
    modules: nativeModules({
      "ImageCache.usage": async () => ({ files: 0, bytes: 0, path: "/data/tmp" }),
      "Settings.getTheme": async () => "light",
      "Profile.receiveLanSync": async (_address: string, code: string) => {
        codes.push(code);
        return { follows: 0, videoFollows: 0, videoFollowGroups: 0, iptvFavorites: 0, iptvFavoriteGroups: 0, tags: 0, history: 0 };
      },
      "ProfileQr.receiveLan": async () => { throw new Error("配对失败"); },
    }),
  });
  await app.press("id:settings-open-data");
  await app.press("id:lan-sync-receive");
  await app.scroll("id:settings-data-scroll", 300);
  await app.type("id:lan-sync-receive-address", "192.168.1.25:45678");
  await app.type("id:lan-sync-receive-code", "123456abc");
  await app.press("id:lan-sync-receive-submit");
  await app.waitFor("id:lan-sync-error");
  await app.clear("id:lan-sync-receive-code");
  await app.type("id:lan-sync-receive-code", "A_b-Cdef0123456789abcd");
  await app.press("id:lan-sync-receive-submit");
  await app.waitFor("id:qr-profile-dialog-error");
  expect(app.shows("id:qr-profile-generate")).toBe(false);
  await app.back();
  expect(codes).toEqual([]);
  await app.type("id:lan-sync-receive-code", "001234");
  await app.press("id:lan-sync-receive-submit");
  await app.waitFor("id:lan-sync-feedback");
  expect(codes).toEqual(["001234"]);
}, 15_000);

test("桌面端可按需生成扫码配置二维码，并关闭发送会话", async () => {
  const starts: boolean[] = [];
  const cancelled: number[] = [];
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "windows",
    width: 960,
    height: 600,
    modules: nativeModules({
      "ImageCache.usage": async () => ({ files: 0, bytes: 0, path: "C:\\Temp" }),
      "ProfileQr.start": async (includeCookies: boolean) => {
        starts.push(includeCookies);
        return { id: 17, imageSrc: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };
      },
      "ProfileQr.status": () => ["waiting", "expired", "sent"][starts.length - 1],
      "ProfileQr.cancel": (id: number) => { cancelled.push(id); },
    }),
  });
  await app.type("id:settings-search", "二维码");
  await app.press("id:settings-open-data");
  await app.waitFor("id:qr-profile-show");
  await app.press("id:qr-profile-show");
  await app.waitFor("id:qr-profile-generate");
  expect(app.accessibility("id:qr-profile-include-cookies")?.checked).toBe("false");
  await app.press("id:qr-profile-include-cookies");
  expect(app.accessibility("id:qr-profile-include-cookies")?.checked).toBe("true");
  await app.press("id:qr-profile-generate");
  await app.waitFor("id:qr-profile-image");
  expect(app.layout("id:qr-profile-image")?.clipped).toBe(false);
  expect(starts).toEqual([true]);
  expect(app.accessibility("id:qr-profile-send-status")?.name).toContain("扫描二维码");
  await app.press("id:qr-profile-close");
  await app.waitUntil(() => cancelled.includes(17));
  expect(app.shows("id:qr-profile-dialog")).toBe(false);

  await app.press("id:qr-profile-show");
  await app.press("id:qr-profile-generate");
  await app.waitFor("id:qr-profile-dialog-error");
  expect(app.texts().join("\n")).toContain("已过期");
  expect(app.shows("id:qr-profile-image")).toBe(false);
  await app.press("id:qr-profile-generate");
  await app.waitUntil(() => app.texts().join("\n").includes("已发送"));
  expect(starts).toEqual([true, false, false]);
  expect(app.shows("id:qr-profile-image")).toBe(false);
  await app.keyboard.press("escape");
  expect(app.shows("id:qr-profile-dialog")).toBe(false);
  expect(app.shows("id:qr-profile-show")).toBe(true);
}, 15_000);

test("手机端扫码先预览 Cookie 站点，未选择时不导入登录", async () => {
  const imports: boolean[] = [];
  let cancelled = 0;
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "android",
    width: 412,
    height: 850,
    modules: nativeModules({
      "ImageCache.usage": async () => ({ files: 0, bytes: 0, path: "/data/tmp" }),
      "Settings.getTheme": async () => "light",
      "ProfileQr.scan": async () => ({ id: 7, cookieSites: ["bilibili", "douyu"] }),
      "ProfileQr.confirm": async (_id: number, cookies: boolean) => {
        imports.push(cookies);
        return { follows: 1, videoFollows: 0, videoFollowGroups: 0, iptvFavorites: 0, iptvFavoriteGroups: 0, tags: 0, history: 2 };
      },
      "ProfileQr.cancel": () => { cancelled += 1; },
    }),
  });
  await app.press("id:settings-open-data");
  await app.press("id:qr-profile-scan");
  await app.waitFor("id:qr-profile-confirm");
  expect(app.layout("id:qr-profile-confirm")?.clipped).toBe(false);
  expect(app.texts().join("\n")).toContain("B站、斗鱼");
  expect(app.accessibility("id:qr-profile-import-cookies")?.checked).toBe("false");
  await app.press("id:qr-profile-confirm");
  await app.waitFor("id:profile-feedback");
  expect(app.texts().join("\n")).toContain("未更改本机登录");
  expect(imports).toEqual([false]);
  expect(app.shows("id:qr-profile-dialog")).toBe(false);

  await app.press("id:qr-profile-scan");
  await app.waitFor("id:qr-profile-confirm");
  await app.press("id:qr-profile-import-cookies");
  await app.press("id:qr-profile-confirm");
  await app.waitFor("id:profile-feedback");
  expect(app.texts().join("\n")).toContain("已更新 2 个平台");
  expect(imports).toEqual([false, true]);
  expect(cancelled).toBe(0);
}, 15_000);

test("手机扫码返回丢弃预览，导入失败须重新扫码", async () => {
  const cancelled: number[] = [];
  let attempts = 0;
  const app = await open("./SettingsPage.test-entry.tsx", {
    platform: "android",
    width: 412,
    height: 850,
    modules: nativeModules({
      "ImageCache.usage": async () => ({ files: 0, bytes: 0, path: "/data/tmp" }),
      "ProfileQr.scan": async () => ({ id: 9, cookieSites: [] }),
      "ProfileQr.confirm": async () => {
        attempts += 1;
        throw new Error("数据库已锁定");
      },
      "ProfileQr.cancel": (id: number) => { cancelled.push(id); },
    }),
  });
  await app.press("id:settings-open-data");
  await app.press("id:qr-profile-scan");
  await app.waitFor("id:qr-profile-confirm");
  await app.back();
  await app.waitUntil(() => cancelled.includes(9));
  expect(attempts).toBe(0);
  await app.press("id:qr-profile-scan");
  await app.waitFor("id:qr-profile-confirm");
  await app.press("id:qr-profile-confirm");
  await app.waitFor("id:qr-profile-dialog-error");
  expect(attempts).toBe(1);
  expect(app.shows("id:qr-profile-confirm")).toBe(false);
  expect(app.texts().join("\n")).toContain("重新扫码");
  await app.press("id:qr-profile-close");
  expect(app.shows("id:qr-profile-dialog")).toBe(false);
}, 15_000);
