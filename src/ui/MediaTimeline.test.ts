import { expect, test } from "nsh/test";
import type { VideoTimelinePreview } from "rlive-native";
import { chapterAt, timelineChapters, timelineFrameAt } from "./MediaTimeline";

const preview: VideoTimelinePreview = {
  images: ["sprite-1", "sprite-2"],
  times: [0, 10, 20, 30, 40],
  columns: 2,
  rows: 2,
  width: 160,
  height: 90,
};

test("进度预览按索引选择当前帧并保留最后采样帧", () => {
  expect(timelineFrameAt(preview, 0)).toBe(0);
  expect(timelineFrameAt(preview, 19.9)).toBe(1);
  expect(timelineFrameAt(preview, 20)).toBe(2);
  expect(timelineFrameAt(preview, 120)).toBe(4);
});

test("章节按起止时间划分，重叠处切换到新章，保留空档并截到片尾", () => {
  const chapters = timelineChapters([
    { title: "开场", startTime: 3, endTime: 16 },
    { title: "正文", startTime: 15, endTime: 25 },
    { title: "结尾", startTime: 30, endTime: 50 },
    { title: "超出片长", startTime: 42, endTime: 60 },
  ], 42);
  expect(chapters.length).toBe(3);
  expect(chapterAt(chapters, 0)).toBeUndefined();
  expect(chapterAt(chapters, 14.9)?.title).toBe("开场");
  expect(chapterAt(chapters, 15)?.title).toBe("正文");
  expect(chapterAt(chapters, 25)).toBeUndefined();
  expect(chapterAt(chapters, 30)?.endTime).toBe(42);
});

test("章首先使用本章第一帧，短章无采样时不借用相邻章节的画面", () => {
  const chapter = { title: "正文", startTime: 15, endTime: 35 };
  expect(timelineFrameAt(preview, 15, chapter)).toBe(2);
  expect(timelineFrameAt(preview, 34, chapter)).toBe(3);
  expect(timelineFrameAt(preview, 15, { ...chapter, endTime: 20 })).toBe(-1);
  expect(timelineFrameAt(preview, 46, { ...chapter, startTime: 45, endTime: 52 })).toBe(-1);
});
