import { expect, test } from "nsh/test";
import { videoHttpUrl, videoTextLinks } from "./videoTextLinks";

test("仅在支持跳转时拆分正文的时间点，并保留括号和换行", () => {
  const text = "【00:05】 开头\n【09:22】 结尾";
  expect(videoTextLinks(text)).toEqual([{ text }]);
  expect(videoTextLinks(text, true)).toEqual([
    { text: "【" },
    { text: "00:05", seconds: 5 },
    { text: "】 开头\n【" },
    { text: "09:22", seconds: 562 },
    { text: "】 结尾" },
  ]);
});

test("识别 HTTP(S) 地址，保留尾部标点和换行", () => {
  expect(videoTextLinks("看 https://example.com/a(b)，或 WWW.example.org/test。\n下一行")).toEqual([
    { text: "看 " },
    { text: "https://example.com/a(b)", url: "https://example.com/a(b)" },
    { text: "，或 " },
    { text: "WWW.example.org/test", url: "https://WWW.example.org/test" },
    { text: "。\n下一行" },
  ]);
  expect(videoTextLinks("(http://example.com/a)." )).toEqual([
    { text: "(" },
    { text: "http://example.com/a", url: "http://example.com/a" },
    { text: ")." },
  ]);
});

test("其他协议、无效地址与邮箱保持为普通文字", () => {
  const text = "file:///tmp/example https://:80 mail@www.example.org";
  expect(videoTextLinks(text)).toEqual([{ text }]);
  expect(videoHttpUrl("javascript:alert(1)")).toBeUndefined();
});
