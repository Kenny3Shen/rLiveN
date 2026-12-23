import { expect, test } from "nsh/test";
import { defaultDanmakuAppearance } from "./danmakuAppearance";

test("弹幕外观默认值区分触屏端与桌面端", () => {
  expect(defaultDanmakuAppearance(false)).toMatchObject({ fontSize: 20, fontStroke: 0 });
  expect(defaultDanmakuAppearance(true)).toMatchObject({ fontSize: 12, fontStroke: 1 });
});
