import { expect, test } from "nsh/test";
import { parseDescriptionTime, parseVideoTime } from "./videoCommentTime";

test("评论时间解析支持方括号、全角冒号与时分秒，并拒绝无效范围", () => {
  expect(parseVideoTime("这一段很棒 1:23")).toMatchObject({ label: "1:23", seconds: 83 });
  expect(parseVideoTime("[01：02：03] 这里")).toMatchObject({ label: "01：02：03", seconds: 3723 });
  expect(parseVideoTime("跳到 1:60")).toBeNull();
  expect(parseVideoTime("版本 2:03:04:05")).toBeNull();
  expect(parseDescriptionTime("开场 00：12")).toMatchObject({ label: "00：12", seconds: 12 });
  expect(parseDescriptionTime("副歌 1:23 ~")).toMatchObject({ label: "1:23", seconds: 83 });
});
