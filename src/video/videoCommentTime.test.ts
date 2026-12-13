import { expect, test } from "nsh/test";
import { parseCommentTime } from "./VideoComments";

test("评论时间解析支持方括号、全角冒号与时分秒，并拒绝无效范围", () => {
  expect(parseCommentTime("这一段很棒 1:23")).toEqual({ label: "1:23", seconds: 83 });
  expect(parseCommentTime("[01：02：03] 这里")).toEqual({ label: "01：02：03", seconds: 3723 });
  expect(parseCommentTime("跳到 1:60")).toBeNull();
  expect(parseCommentTime("版本 2:03:04:05")).toBeNull();
});
