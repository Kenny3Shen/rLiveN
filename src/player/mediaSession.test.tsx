import { expect, open, test } from "nsh/test";
import type { MediaMetadata, MediaSessionPlaybackState } from "nsh";

interface SessionSnapshot {
  metadata: MediaMetadata | null;
  nativeMetadata: MediaMetadata | null;
  playbackState: MediaSessionPlaybackState;
  nativePlaybackState: MediaSessionPlaybackState;
  hasPlay: boolean;
  hasPause: boolean;
  hasStop: boolean;
}

async function readSnapshot(app: Awaited<ReturnType<typeof open>>): Promise<SessionSnapshot> {
  await app.press("id:read-snapshot");
  const raw = app.texts("id:media-session-snapshot")[0] ?? "";
  return JSON.parse(raw) as SessionSnapshot;
}

test("Android 视频失焦仍保持亮屏，后台释放，回到前台恢复亮屏但不重建播放器", async () => {
  const requests: boolean[] = [];
  const performanceRequests: boolean[] = [];
  const app = await open("./mediaSession.test-entry.tsx", {
    platform: "android",
    modules: {
      "rlive-native": {
        "DisplayPower.setPlaybackPerformance": (active: boolean) => {
          performanceRequests.push(active);
          return true;
        },
        "DisplayPower.setAwake": async (awake: boolean) => {
          requests.push(awake);
          return true;
        },
      },
    },
  });

  await app.waitFor("id:toggle-pause-primary");
  expect(requests).toEqual([true]);
  await app.setLifecycle("inactive");
  expect(requests).toEqual([true]);
  await app.setLifecycle("background");
  expect(requests).toEqual([true, false]);
  await app.setLifecycle("active");
  expect(requests).toEqual([true, false, true]);
  expect(app.texts("id:media-action-log").join("")).toBe("");
  await app.press("id:toggle-secondary");
  await app.press("id:toggle-pause-primary");
  expect(requests).toEqual([true, false, true]);
  await app.press("id:toggle-pause-secondary");
  await app.press("id:toggle-pause-primary");
  await app.press("id:toggle-primary");
  expect(requests).toEqual([true, false, true, false, true, false]);
  expect(performanceRequests).toEqual([]);
});

test("播放器媒体会话在激活、叠加、暂停和卸载时同步并释放系统 MediaSession", async () => {
  const app = await open("./mediaSession.test-entry.tsx", {
    platform: "windows",
  });

  await app.waitFor("id:toggle-pause-primary");
  expect(await readSnapshot(app)).toEqual({
    metadata: {
      title: "直播间测试",
      artist: "测试主播",
      album: "哔哩哔哩",
    },
    nativeMetadata: {
      title: "直播间测试",
      artist: "测试主播",
      album: "哔哩哔哩",
    },
    playbackState: "playing",
    nativePlaybackState: "playing",
    hasPlay: true,
    hasPause: true,
    hasStop: true,
  });

  await app.press("id:system-pause");
  expect(await readSnapshot(app)).toMatchObject({
    playbackState: "paused",
    nativePlaybackState: "paused",
  });
  expect(app.texts("id:media-action-log")).toEqual(["primary:pause"]);

  // 叠加次级播放器后接管顶层会话，卸载后恢复主播放器状态
  await app.press("id:toggle-secondary");
  await app.waitFor("id:toggle-pause-secondary");
  expect(await readSnapshot(app)).toMatchObject({
    metadata: {
      title: "短视频测试",
      artist: "次级作者",
      album: "短视频",
    },
    nativeMetadata: {
      title: "短视频测试",
      artist: "次级作者",
      album: "短视频",
    },
    playbackState: "playing",
    nativePlaybackState: "playing",
  });

  await app.press("id:toggle-secondary");
  await app.waitFor("id:toggle-pause-secondary", { state: "gone" });
  expect(await readSnapshot(app)).toMatchObject({
    metadata: {
      title: "直播间测试",
      artist: "测试主播",
      album: "哔哩哔哩",
    },
    nativeMetadata: {
      title: "直播间测试",
      artist: "测试主播",
      album: "哔哩哔哩",
    },
    playbackState: "paused",
    nativePlaybackState: "paused",
  });

  await app.press("id:system-play");
  expect(await readSnapshot(app)).toMatchObject({
    playbackState: "playing",
    nativePlaybackState: "playing",
  });
  expect(app.texts("id:media-action-log")).toEqual(["primary:pause,primary:play"]);

  // 全部播放器卸载后清空系统媒体元数据、状态与动作处理器
  await app.press("id:toggle-primary");
  await app.waitFor("id:toggle-pause-primary", { state: "gone" });
  expect(await readSnapshot(app)).toEqual({
    metadata: null,
    nativeMetadata: null,
    playbackState: "none",
    nativePlaybackState: "none",
    hasPlay: false,
    hasPause: false,
    hasStop: false,
  });
});
