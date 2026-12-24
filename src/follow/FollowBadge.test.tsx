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

test("关注页录制与下载页签显示进行中任务数字徽标", async () => {
  const app = await open("./FollowBadge.test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
    modules: {
      "rlive-native": {
        "AnchorFollows.setAutoRecord": async () => undefined,
        "Recording.active": [recordingItem],
        "Recording.startLive": async () => recordingItem,
        "Recording.pollAutoTargets": async () => [],
        "VideoDownloads.list": async () => downloadItems,
      },
    },
  });
  await app.waitFor("id:follow-tab-downloads-badge");
  expect(app.accessibility("id:follow-tab-downloads")?.description).toBe("1 个进行中的下载任务");
  expect(app.shows("id:follow-tab-recording-badge")).toBe(false);

  await app.press("id:badge-test-start-recording");
  await app.waitFor("id:follow-tab-recording-badge");
  expect(app.accessibility("id:follow-tab-recording")?.description).toBe("1 个进行中的录制任务");
}, 15_000);
