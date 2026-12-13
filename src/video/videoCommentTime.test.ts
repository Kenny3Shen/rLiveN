import { expect, test } from "nsh/test";
import { findVideoTimes, parseDescriptionTime, parseVideoTime } from "./videoCommentTime";

const timestamps = (text: string) =>
  findVideoTimes(text).map(({ label, seconds }) => ({ label, seconds }));

test("parseVideoTime 返回首个合法时间并支持方括号", () => {
  expect(parseVideoTime("这一段很棒 1:23")).toMatchObject({ label: "1:23", seconds: 83 });
  expect(parseVideoTime("[01：02：03] 这里")).toMatchObject({ label: "01：02：03", seconds: 3723 });
  expect(parseVideoTime("跳到 1:60")).toBeNull();
  expect(parseVideoTime("版本 2:03:04:05")).toBeNull();
});

test("支持分秒、时分秒、全角冒号、零秒与中文紧邻", () => {
  expect(timestamps("开场0:00，精彩01:23，结尾1:02:03，全角１２不识别 02：34")).toEqual([
    { label: "0:00", seconds: 0 },
    { label: "01:23", seconds: 83 },
    { label: "1:02:03", seconds: 3723 },
    { label: "02：34", seconds: 154 },
  ]);
});

test("分钟可超过 59，重复时间和连续中文都保留偏移", () => {
  const text = "空降123:45再看123:45";
  const matches = findVideoTimes(text);
  expect(matches.map((match) => match.seconds)).toEqual([7425, 7425]);
  expect(matches.map((match) => text.slice(match.start, match.end))).toEqual(["123:45", "123:45"]);
});

test("非法格式不能从后缀误提取时间", () => {
  for (const text of ["1:99", "1:99:23", "1:60:23", "1:2:03", "1:02:3", "1:02:03:04", "1::02:03", "1:234", "1:2"]) {
    expect(findVideoTimes(text)).toEqual([]);
  }
  expect(parseDescriptionTime("版本 1:2:03")).toBeNull();
  expect(parseDescriptionTime("版本 1:02:03:04")).toBeNull();
});

test("不拆开编号、小数、路径或超安全整数", () => {
  for (const text of ["abc01:23", "01:23xyz", "1.01:23", "01:23.45", "/01:23/", "9999999999999999999:00"]) {
    expect(findVideoTimes(text)).toEqual([]);
  }
});

test("无时间戳、换行和标点保持原样，仅合法时间可跳转", () => {
  expect(findVideoTimes("")).toEqual([]);
  expect(findVideoTimes("纯文本[大哭]")).toEqual([]);
  expect(timestamps("00:00开始\n1:23 高能！\n1:99非法 2：03结尾")).toEqual([
    { label: "00:00", seconds: 0 },
    { label: "1:23", seconds: 83 },
    { label: "2：03", seconds: 123 },
  ]);
  expect(timestamps("00:00-01:00")).toEqual([
    { label: "00:00", seconds: 0 },
    { label: "01:00", seconds: 60 },
  ]);
});

test("简介末尾时间沿用同一解析规则", () => {
  expect(parseDescriptionTime("开场 00：12")).toMatchObject({ label: "00：12", seconds: 12 });
  expect(parseDescriptionTime("副歌 1:23 ~")).toMatchObject({ label: "1:23", seconds: 83 });
  expect(parseDescriptionTime("00:00-01:00")).toMatchObject({ label: "01:00", seconds: 60 });
});

test("评论中的 11 个【MM:SS】时间点全部识别并保留原文偏移", () => {
  const comment = [
    "已烹饪好，别忘了动态的 plus 抽奖",
    "",
    "【00:05】 1. Tibo 意气风发：名人名言大合集",
    "【01:06】 2. Google：更多内容即将到来，感受 RSI",
    "【01:39】 3. OpenAI：解决数论三大圣杯难题 - 沙努尔猜想 - 自创框架",
    "【02:53】 4. 认知领域的哥白尼式革命、生物基础、计算主义",
    "【03:51】 5. OpenAI：Helio Alpha、实体定制、图片搜索",
    "【04:24】 6. ChatGPT 有事是真上啊，救了一位 60 岁的用户",
    "【04:55】 7. 6.3 Astra：钢琴、流浪地球-太空电梯、蜘蛛侠-平行宇宙、GTA6",
    "【07:12】 8. GPT-6.3 Astra 测试合集",
    "【08:37】 9. 《华尔街日报》：OpenAI 的内部财务数据爆雷",
    "【09:03】 10. B站公布“AI 大肥鱼”智能体账号治理公告",
    "【09:22】 11. MiniMax Plan 支持自部署 DeepSeek Flash",
  ].join("\n");
  const expected = [
    ["00:05", 5],
    ["01:06", 66],
    ["01:39", 99],
    ["02:53", 173],
    ["03:51", 231],
    ["04:24", 264],
    ["04:55", 295],
    ["07:12", 432],
    ["08:37", 517],
    ["09:03", 543],
    ["09:22", 562],
  ];
  const matches = findVideoTimes(comment);
  expect(matches.map(({ label, seconds }) => [label, seconds])).toEqual(expected);
  expect(matches.map(({ start, end }) => comment.slice(start, end))).toEqual(expected.map(([label]) => label));
  expect(matches.every(({ start, end }) => comment[start - 1] === "【" && comment[end] === "】")).toBe(true);
  expect(parseVideoTime(comment)).toMatchObject({ label: "00:05", seconds: 5 });
});
