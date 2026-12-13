import { expect, test } from "nsh/test";
import type { VideoTimelinePreview } from "rlive-native";
import { timelineFrameAt } from "./MediaTimeline";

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
