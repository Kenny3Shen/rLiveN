import { expect, test } from "nsh/test";
import type { RecordedDanmakuEntry } from "../features/recording/recordedDanmaku";
import {
  layoutRecordedDanmaku,
  recordedDanmakuInWindow,
  visibleRecordedDanmaku,
} from "./recordedDanmakuLayout";

function entry(offsetMs: number, text: string, sequence: number): RecordedDanmakuEntry {
  return {
    offsetMs,
    text,
    sequence,
    event: { kind: "chat", user: "viewer", content: text, color: null, ts: offsetMs },
  };
}

function layout(
  entries: readonly RecordedDanmakuEntry[],
  mergeWindowMs = 0,
) {
  return layoutRecordedDanmaku(entries, {
    laneCount: 4,
    stageWidth: 1_000,
    padding: 20,
    laneGap: 10,
    measure: (text) => text.length * 10,
    lifetimeFor: () => 1_000,
    staticLayout: false,
    mergeWindowMs,
    maxGroupSpanMs: 5_000,
  });
}

test("窗口包含存活弹幕与即将入场的弹幕，不包含已离场弹幕", () => {
  const value = layout([
    entry(0, "first", 0),
    entry(1_000, "second", 1),
    entry(2_000, "third", 2),
  ]);

  expect(recordedDanmakuInWindow(value, 1_000, 2_000).map((bullet) => bullet.text)).toEqual([
    "second",
    "third",
  ]);
  expect(visibleRecordedDanmaku(value, 1_000).map((bullet) => bullet.text)).toEqual(["second"]);
  expect(recordedDanmakuInWindow(value, 900, 2_100).map((bullet) => bullet.text)).toEqual([
    "first",
    "second",
    "third",
  ]);
});

test("提前绘制不泄露未来的合并计数", () => {
  const value = layout(
    [entry(0, "hello", 0), entry(100, "hello", 1), entry(900, "hello", 2)],
    1_000,
  );

  expect(visibleRecordedDanmaku(value, 50).map((bullet) => bullet.text)).toEqual(["hello"]);
  expect(visibleRecordedDanmaku(value, 150).map((bullet) => bullet.text)).toEqual(["hello ×2"]);
  expect(visibleRecordedDanmaku(value, 900).map((bullet) => bullet.text)).toEqual(["hello ×3"]);

  const ahead = recordedDanmakuInWindow(value, 150, 950);
  expect(ahead).toHaveLength(1);
  expect(ahead[0]?.count).toBe(2);
  expect(ahead[0]?.text).toBe("hello ×2");

  expect(recordedDanmakuInWindow(value, 1_000, 1_000)).toEqual([]);
});
