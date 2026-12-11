import { expect, open, test } from "nsh/test";

async function openPage() {
  return open("./LiveRoomFollow.test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });
}

test("房间关注查询、新增与取消使用 openRoom 返回的正式房间号", async () => {
  const app = await openPage();

  await app.waitFor("label:取消关注 主播甲");
  expect(app.spanStyle("id:live-room-host >> text:主播甲")).toMatchObject({ fontSize: 14, fontWeight: 600 });
  expect(app.spanStyle("id:live-room-host-id >> text:100")).toMatchObject({ fontSize: 12, fontWeight: 600 });
  expect(app.spanStyle("id:live-room-tab-follow >> text:关注")).toMatchObject({ fontSize: 14, fontWeight: 500 });
  expect(app.accessibility("id:live-room-follow-toggle")?.name).toBe(
    "取消关注 主播甲",
  );
  expect(app.texts().join("\n")).toContain("list:100");
  expect(app.texts().join("\n")).toContain(
    "open:https://www.twitch.tv/alias->100",
  );

  await app.press("id:live-room-follow-toggle");
  await app.waitFor("id:live-room-follow-confirm");
  expect(app.texts().join("\n")).not.toContain("remove:twitch:100");
  await app.press("id:live-room-follow-confirm");
  await app.waitFor("label:关注 主播甲");
  expect(app.texts().join("\n")).toContain("remove:twitch:100");

  await app.press("id:live-room-follow-toggle");
  await app.waitFor("id:live-room-follow-group");
  await app.type("label:新建分组名称", "常看");
  await app.press("role:button[新建]");
  await app.waitFor("text:常看");
  await app.press("id:live-room-follow-confirm");
  await app.waitFor("label:取消关注 主播甲");
  expect(app.texts().join("\n")).toContain("add:twitch:100:主播甲:常看");
  expect(app.texts().join("\n")).not.toContain("add:twitch:https");
}, 15_000);

test("切换主播后，旧主播的延迟关注结果不会写入新房间", async () => {
  const app = await openPage();

  await app.waitFor("label:取消关注 主播甲");
  await app.press("id:live-room-follow-toggle");
  await app.press("id:live-room-follow-confirm");
  await app.waitFor("label:关注 主播甲");

  await app.press("id:live-follow-test-hold-add");
  await app.press("id:live-room-follow-toggle");
  await app.waitUntil(() => app.enabled("id:live-room-follow-confirm"));
  await app.press("id:live-room-follow-confirm");
  await app.waitFor("label:关注 主播乙");
  expect(app.texts().join("\n")).toContain("open:beta->200");
  expect(app.texts().join("\n")).toContain("list:200");

  await app.press("id:live-follow-test-release-add");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("add-finished:100"),
  );
  expect(app.accessibility("id:live-room-follow-toggle")?.name).toBe("关注 主播乙");
}, 15_000);

test("切换直播间时显示等高骨架，资料到达即原位显示主播卡", async () => {
  const app = await open("./LiveRoomFollow.test-entry.tsx", {
    host: { params: { holdSwitch: true, appearance: "light" } },
    platform: "windows",
    width: 1200,
    height: 800,
    reducedMotion: true,
  });

  const card = "id:live-room-host";
  const skeleton = "id:live-room-host-loading";
  const tabs = "id:live-room-side-tabs";
  const followTab = "id:live-room-tab-follow";
  await app.waitFor("label:取消关注 主播甲");
  await app.press(followTab);
  const tabsTop = app.layout(tabs)?.y;
  const cardHeight = app.layout(card)?.height;
  expect(cardHeight).toBeGreaterThan(0);

  await app.press("id:live-room-follow-open:twitch:200");
  await app.waitFor(skeleton);
  expect(app.layout(card)?.height).toBe(cardHeight);
  expect(app.layout(tabs)?.y).toBe(tabsTop);
  expect(app.accessibility(skeleton)?.name).toBe("正在读取主播信息");
  expect(app.accessibility(followTab)?.selected).toBe(true);
  expect(app.shows("id:live-room-host-name")).toBe(false);
  expect(app.shows("id:live-room-follow-toggle")).toBe(false);

  await app.press("资料加载失败");
  await app.waitFor("暂时无法读取主播信息");
  expect(app.shows(skeleton)).toBe(false);
  expect(app.layout(tabs)?.y).toBe(tabsTop);

  await app.press("id:live-room-retry");
  await app.waitFor(skeleton);
  await app.press("资料加载成功");
  await app.waitFor(`${card} >> text:主播乙`);
  expect(app.shows(skeleton)).toBe(false);
  expect(app.shows("id:live-room-loading")).toBe(true);
  expect(app.layout(tabs)?.y).toBe(tabsTop);
}, 15_000);

test("AcFun 公开链接原样交给桥，并以桥返回的正式房间号读取关注", async () => {
  const app = await openPage();

  await app.waitFor("label:取消关注 主播甲");
  await app.press("id:live-follow-test-switch-acfun");
  await app.waitUntil(() =>
    app.texts().join("\n").includes(
      "open:https://live.acfun.cn/live/23682490->23682490",
    ),
  );
  expect(app.texts().join("\n")).toContain("list:23682490");
  await app.waitFor("label:关注 AcFun 主播");
  expect(app.texts().join("\n")).not.toContain("add:acfun:https");
}, 15_000);
