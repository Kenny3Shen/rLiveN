import { expect, open, test } from "nsh/test";

const recordingItem = {
  id: "rec-1",
  sourceKey: "live:twitch:alpha",
  siteId: "twitch",
  roomId: "alpha",
  title: "测试录制",
  userName: "主播甲",
  cover: "",
  userAvatar: "",
  protocol: "hls",
  status: "recording",
  startedAt: 0,
  durationMs: 1000,
  sizeBytes: 1024,
  includeDanmaku: false,
  continueOnLeave: true,
  danmakuCount: 0,
};

const downloadItems = [
  { id: "d1", kind: "ugc", contentId: "c1", partId: "p1", title: "下载一", cover: "", author: "UP", duration: 120, quality: 80, qualityLabel: "1080P", status: "downloading", downloadedBytes: 1, totalBytes: 10, createdAt: 1, watchProgress: 0, watchDuration: 120 },
  { id: "d2", kind: "ugc", contentId: "c2", partId: "p2", title: "下载二", cover: "", author: "UP", duration: 120, quality: 80, qualityLabel: "1080P", status: "paused", downloadedBytes: 1, totalBytes: 10, createdAt: 1, watchProgress: 0, watchDuration: 120 },
];

test("关注页按来源显示活跃任务徽标，录制列表只显示当前类型", async () => {
  const channel = { ...recordingItem, id: "rec-2", sourceKey: "iptv:channel", title: "频道录制", siteId: null, roomId: null };
  const app = await open("./FollowBadge.test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
    modules: {
      "rlive-native": {
        "AnchorFollows.setAutoRecord": async () => undefined,
        "Recording.active": [recordingItem, channel],
        "Recording.list": async () => [],
        "Settings.getDisabledSiteIds": async () => [],
        "Recording.startLive": async () => recordingItem,
        "Recording.pollAutoTargets": async () => [],
        "VideoDownloads.list": async () => downloadItems,
      },
    },
  });
  await app.waitFor("id:follow-tab-video-badge");
  expect(app.accessibility("id:follow-tab-video")?.description).toBe("1 个进行中的下载任务");
  expect(app.shows("id:follow-tab-anchors-badge")).toBe(false);
  expect(app.shows("id:follow-tab-iptv-badge")).toBe(false);

  await app.press("id:badge-test-start-recording");
  for (const tab of ["anchors", "iptv"]) {
    await app.waitFor(`id:follow-tab-${tab}-badge`);
    expect(app.accessibility(`id:follow-tab-${tab}`)?.description).toBe("1 个进行中的录制任务");
  }
  await app.press("id:follow-category-iptv-recording");
  await app.waitFor("id:recording-stop");
  expect(app.texts()).toContain("频道录制");
  expect(app.texts()).not.toContain("测试录制");
  expect(app.shows("label:按平台筛选录制")).toBe(false);
  await app.press("id:follow-tab-anchors");
  await app.press("id:follow-category-recording");
  await app.waitFor("id:recording-stop");
  expect(app.texts()).toContain("测试录制");
  expect(app.texts()).not.toContain("频道录制");
  expect(app.shows("label:按平台筛选录制")).toBe(true);
}, 15_000);

test("键盘在关注类型和分类栏之间切换，方向键打开下载", async () => {
  const app = await open("./FollowBadge.test-entry.tsx", {
    platform: "windows", width: 960, height: 600, reducedMotion: true,
    modules: { "rlive-native": {
      "Recording.pollAutoTargets": async () => [],
      "VideoDownloads.list": async () => [],
    } },
  });
  await app.waitFor("id:badge-iptv-stub");
  await app.keyboard.press("tab");
  await app.keyboard.press("left");
  await app.waitFor("text:视频关注");
  await app.keyboard.press("tab");
  await app.keyboard.press("right");
  await app.waitFor("id:badge-downloads-stub");
  expect(app.accessibility("id:follow-tab-video")?.selected).toBe(true);
}, 15_000);
