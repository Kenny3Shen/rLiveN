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
