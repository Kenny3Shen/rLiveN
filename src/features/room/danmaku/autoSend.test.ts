import { expect, test } from "nsh/test";
import {
  AUTO_DANMAKU_SEND_DEFAULT_INTERVAL_SECONDS,
  AUTO_DANMAKU_SEND_MAX_INTERVAL_SECONDS,
  AUTO_DANMAKU_SEND_MIN_INTERVAL_SECONDS,
  nextAutoDanmakuSegmentIndex,
  normalizeAutoDanmakuSendIntervalSeconds,
  remainingAutoDanmakuSendDelay,
  splitAutoDanmakuText,
} from "./autoSend";

test("自动弹幕按字素计数且不拆组合字符和 emoji 家族", () => {
  const result = splitAutoDanmakuText("e\u0301".repeat(21) + "👨‍👩‍👧‍👦", 100);
  expect(result.error).toBe(null);
  expect(result.segments).toHaveLength(2);
  expect(result.segments[0]).toBe("e\u0301".repeat(20));
  expect(result.segments[1]).toBe("e\u0301👨‍👩‍👧‍👦");
});

test("自动弹幕归一化空白并拒绝空文本、非法上限与控制字符", () => {
  const normalized = splitAutoDanmakuText("  第一行\n\t第二行   第三行  ", 40);
  expect(normalized.error).toBe(null);
  expect(normalized.normalized).toBe("第一行 第二行 第三行");
  expect(normalized.segments).toEqual(["第一行 第二行 第三行"]);

  expect(splitAutoDanmakuText("  \n\t  ", 20).error).toBe("请输入要自动发送的弹幕内容。");
  expect(splitAutoDanmakuText("你好", 0).error).toBe("当前平台的弹幕长度限制不可用。");
  expect(splitAutoDanmakuText("你好", 1.5).error).toBe("当前平台的弹幕长度限制不可用。");
  expect(splitAutoDanmakuText("你好\u0007", 20).error).toBe("弹幕不能包含控制字符。");
  expect(splitAutoDanmakuText("你好\u007f", 20).error).toBe("弹幕不能包含控制字符。");
});

test("自动弹幕同时受 UTF-16 长度约束且拒绝超限单字素", () => {
  const byUtf16 = splitAutoDanmakuText("😀😀😀", 4);
  expect(byUtf16.error).toBe(null);
  expect(byUtf16.segments).toEqual(["😀😀", "😀"]);

  const oversized = splitAutoDanmakuText("👨‍👩‍👧‍👦", 10);
  expect(oversized.segments).toEqual([]);
  expect(oversized.error).toBe("单个用户可见字符超过单条弹幕 10 个 UTF-16 字符的限制。");
});

test("自动发送间隔、等待时间和分段轮转符合边界约束", () => {
  expect(normalizeAutoDanmakuSendIntervalSeconds(Number.NaN)).toBe(AUTO_DANMAKU_SEND_DEFAULT_INTERVAL_SECONDS);
  expect(normalizeAutoDanmakuSendIntervalSeconds(Number.POSITIVE_INFINITY)).toBe(AUTO_DANMAKU_SEND_DEFAULT_INTERVAL_SECONDS);
  expect(normalizeAutoDanmakuSendIntervalSeconds(3)).toBe(AUTO_DANMAKU_SEND_MIN_INTERVAL_SECONDS);
  expect(normalizeAutoDanmakuSendIntervalSeconds(9999)).toBe(AUTO_DANMAKU_SEND_MAX_INTERVAL_SECONDS);
  expect(normalizeAutoDanmakuSendIntervalSeconds(25.6)).toBe(26);

  expect(remainingAutoDanmakuSendDelay(null, 1_000, 20_000)).toBe(0);
  expect(remainingAutoDanmakuSendDelay(1_000, 6_000, 20_000)).toBe(15_000);
  expect(remainingAutoDanmakuSendDelay(1_000, 25_000, 20_000)).toBe(0);
  expect(remainingAutoDanmakuSendDelay(5_000, 2_000, 20_000)).toBe(20_000);

  expect(nextAutoDanmakuSegmentIndex(0, 0)).toBe(0);
  expect(nextAutoDanmakuSegmentIndex(0, 3)).toBe(1);
  expect(nextAutoDanmakuSegmentIndex(2, 3)).toBe(0);
  expect(nextAutoDanmakuSegmentIndex(-2, 3)).toBe(1);
});
