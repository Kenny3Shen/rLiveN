import { expect, open, test } from "nsh/test";
import { findVideoTimes, parseDescriptionTime } from "./videoCommentTime";

test("简介时间识别返回可点击的区间并忽略非法范围", () => {
  expect(findVideoTimes("开场 00：12，副歌 1:23 ~")).toMatchObject([
    { label: "00：12", seconds: 12, start: 3, end: 8 },
    { label: "1:23", seconds: 83 },
  ]);
  expect(parseDescriptionTime("副歌 1:23 ~")).toMatchObject({ label: "1:23", seconds: 83 });
  expect(findVideoTimes("错误 1:60")).toEqual([]);
});

test("简介中的时间点与链接可点击并触发对应回调", async () => {
  const app = await open("./VideoDescription.test-entry.tsx", {
    platform: "windows",
    width: 1000,
    height: 700,
  });
  await app.waitFor("id:video-description-seek-12");
  await app.press("text:https://example.com/raw");
  await app.press("text:扩展阅读");
  await app.press("id:video-description-seek-12");
  expect(app.accessibility("id:description-calls")?.name).toBe(
    "open:https://example.com/raw,open:https://example.com/extended,seek:12",
  );
});
