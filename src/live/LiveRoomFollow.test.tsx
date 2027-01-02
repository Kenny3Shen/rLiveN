import { expect, open, test } from "nsh/test";

type PrepareStepInput = {
  outcome: "success" | "fail";
  afterMs: number;
};

type TestApp = Awaited<ReturnType<typeof open>>;

async function openPage() {
  return open("./LiveRoomFollow.test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
  });
}

async function openHoverPreparation(
  preparePlan?: Record<string, PrepareStepInput[]>,
) {
  return open("./LiveRoomFollow.test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
    clock: {},
    host: { params: { hoverPreparation: true, preparePlan } },
  });
}

function callLog(app: TestApp): string {
  return app.texts().join("\n");
}

function countCall(log: string, call: string): number {
  return log.split(call).length - 1;
}

function runFor(app: TestApp, ms: number): Promise<void> {
  if (!app.clock) throw new Error("悬停准备测试需要手动时钟");
  return app.clock.runFor(ms);
}

async function openFollowTab(app: TestApp) {
  await app.waitFor("label:取消关注 主播甲");
  await app.press("id:live-room-tab-follow");
  await app.waitFor("id:live-room-follow-open:twitch:200");
}

test("手机直播侧栏可在关注和设置之间往返横滑，末页不循环", async () => {
  const app = await open("./LiveRoomFollow.test-entry.tsx", {
    platform: "android", width: 412, height: 850, clock: {}, reducedMotion: true,
  });
  await app.press("id:live-room-tab-follow");
  await app.waitFor("id:live-room-follow-panel");
  await app.drag("id:live-room-follow-panel", { x: -140, y: 0 });
  await app.waitFor("id:live-room-settings-scroll");
  await app.drag("id:live-room-settings-scroll", { x: -140, y: 0 });
  expect(app.accessibility("id:live-room-tab-settings")?.selected).toBe(true);
  await app.drag("text:播放质量", { x: 140, y: 0 });
  await app.waitFor("id:live-room-follow-panel");
  expect(app.accessibility("id:live-room-tab-follow")?.selected).toBe(true);
}, 15_000);

for (const colorScheme of ["light", "dark"] as const) {
  test(`直播间侧栏关注卡片、按钮、徽章和取消关注弹窗与关注页一致（${colorScheme}）`, async () => {
    const options = { platform: "windows", width: 1200, height: 800, reducedMotion: true } as const;
    const page = await open("../follow/FollowPage.test-entry.tsx", {
      ...options,
      host: { params: { appearance: colorScheme } },
      modules: { "rlive-native": { "Settings.getDisabledSiteIds": async () => [] } },
    });
    await page.waitFor("id:follow-tab-anchors");
    await page.press("id:follow-tab-anchors");
    const cardBadge = "id:anchor-follow-live-status:twitch:alpha";
    await page.waitFor(cardBadge);
    const room = await open("./LiveRoomFollow.test-entry.tsx", {
      ...options,
      host: { params: { appearance: colorScheme, hoverPreparation: true } },
    });
    await openFollowTab(room);
    const current = "id:live-room-follow-open:twitch:100";
    const card = "id:live-room-follow-open:twitch:200";
    const rest = room.viewStyle(card)!;
    expect(rest.backgroundColor).toBe(page.viewStyle("id:anchor-follow-card:twitch:alpha")?.backgroundColor);
    expect(rest.cornerRadii).toEqual([12, 12, 12, 12]);
    expect(rest.borderWidths).toEqual([1, 1, 1, 1]);
    expect(room.accessibility(current)?.current).toBe("page");
    expect(room.viewStyle(current)?.backgroundColor).not.toBe(rest.backgroundColor);
    expect(room.viewStyle(current)?.borderColors).not.toEqual(rest.borderColors);
    await room.hover(card);
    expect(room.viewStyle(card)?.backgroundColor).not.toBe(rest.backgroundColor);
    const badge = "id:live-room-follow-status:twitch:200";
    const offline = "id:live-room-follow-status:twitch:300";
    expect(room.accessibility(badge)?.name).toBe("直播中");
    expect(room.accessibility(offline)?.name).toBe("未开播");
    expect(room.viewStyle(badge)?.backgroundColor).toBe(page.viewStyle(cardBadge)?.backgroundColor);
    expect(room.viewStyle(badge)?.backgroundColor).toBe(undefined);
    expect(room.viewStyle(offline)?.backgroundColor).toBe(undefined);
    expect(room.spanStyle(badge + " >> text:直播中")?.color).not.toBe(room.spanStyle(offline + " >> text:未开播")?.color);
    expect(room.spanStyle(badge + " >> text:直播中")?.color).toBe(page.spanStyle(cardBadge + " >> text:直播中")?.color);
    expect(room.layout(badge)?.height).toBe(page.layout(cardBadge)?.height);
    expect(room.layout(badge)?.width).toBe(page.layout(cardBadge)?.width);
    const toggle = "id:live-room-follow-toggle";
    expect(room.viewStyle(toggle)?.backgroundColor).toBe(undefined);
    expect(room.accessibility(toggle)?.selected).toBe(true);
    await room.hover(toggle);
    expect(room.viewStyle(toggle)?.backgroundColor).toBe(undefined);

    const pageDialog = "id:anchor-follow-remove-dialog";
    const pageCancel = `${pageDialog}-cancel`;
    const pageConfirm = `${pageDialog}-confirm`;
    await page.press("id:anchor-follow-remove:bilibili:legacy");
    await page.waitFor(pageDialog);

    const roomDialog = "id:live-room-follow-remove-dialog";
    const roomCancel = `${roomDialog}-cancel`;
    const roomConfirm = `${roomDialog}-confirm`;
    await room.rightClick(card);
    await room.press("id:anchor-action-unfollow");
    await room.waitFor(roomDialog);

    const description = "text:这位主播将从关注列表中移除。";
    const pageTitle = page.layout("text:取消关注「旧版主播」？")!;
    const roomBody = room.layout(description)!;
    const action = room.layout(roomConfirm)!;
    expect(pageTitle.height).toBe(24);
    expect(roomBody.height).toBe(20);
    expect(roomBody.y).toBe(page.layout(description)!.y);
    expect(roomBody.y > pageTitle.y + pageTitle.height).toBe(true);
    expect(action.y > roomBody.y + roomBody.height).toBe(true);
    expect(action.height).toBe(32);
    expect(action.x + action.width).toBe(options.width / 2 + 416 / 2 - 17);
    expect(room.layout(roomCancel)?.width).toBe(page.layout(pageCancel)?.width);
    expect(room.layout(roomCancel)?.height).toBe(page.layout(pageCancel)?.height);
    expect(room.layout(roomConfirm)?.width).toBe(page.layout(pageConfirm)?.width);
    expect(room.layout(roomConfirm)?.height).toBe(page.layout(pageConfirm)?.height);
    expect(room.viewStyle(roomCancel)?.backgroundColor).toBe(page.viewStyle(pageCancel)?.backgroundColor);
    expect(room.viewStyle(roomConfirm)?.backgroundColor).toBe(page.viewStyle(pageConfirm)?.backgroundColor);
    expect(room.spanStyle(`${roomCancel} >> text:取消`)?.color).toBe(page.spanStyle(`${pageCancel} >> text:取消`)?.color);
    expect(room.spanStyle(`${roomConfirm} >> text:取消关注`)?.color).toBe(page.spanStyle(`${pageConfirm} >> text:取消关注`)?.color);
    const pageGap = page.layout(pageConfirm)!.x - page.layout(pageCancel)!.x - page.layout(pageCancel)!.width;
    const roomGap = room.layout(roomConfirm)!.x - room.layout(roomCancel)!.x - room.layout(roomCancel)!.width;
    expect(roomGap).toBe(pageGap);
    expect(roomGap).toBe(8);
  }, 15_000);
}

test("手机长按直播间关注项打开操作菜单，返回不切房", async () => {
  const app = await open("./LiveRoomFollow.test-entry.tsx", {
    platform: "android", width: 412, height: 850, reducedMotion: true,
    host: { params: { hoverPreparation: true } },
  });
  await app.waitFor("id:live-room-tab-follow");
  await app.press("id:live-room-tab-follow");
  const row = "id:live-room-follow-open:twitch:200";
  await app.waitFor(row);
  expect(app.spanStyle(row + " >> text:主播乙")).toMatchObject({ fontSize: 13, fontWeight: 500 });
  await app.longPress(row);
  await app.waitFor("text:移至分组");
  await app.back();
  await app.waitFor("text:移至分组", { state: "gone" });
  expect(app.shows(row)).toBe(true);
  expect(callLog(app)).not.toContain("play:hover-token-200");
}, 15_000);

test("直播间关注侧栏右键取消关注先确认，取消和 Escape 不写入", async () => {
  const app = await openPage();
  await app.waitFor("label:取消关注 主播甲");
  await app.press("id:live-room-tab-follow");
  const row = "id:live-room-follow-open:twitch:100";
  await app.waitFor(row);
  const dialog = "id:live-room-follow-remove-dialog";
  const cancel = `${dialog}-cancel`;
  const confirm = `${dialog}-confirm`;

  await app.rightClick(row);
  await app.press("id:anchor-action-unfollow");
  await app.waitFor(dialog);
  expect(app.texts().join("\n")).toContain("取消关注「主播甲」？");
  expect(countCall(callLog(app), "remove:twitch:100")).toBe(0);

  await app.press(cancel);
  await app.waitFor(dialog, { state: "gone" });
  await app.waitFor(row);
  expect(countCall(callLog(app), "remove:twitch:100")).toBe(0);

  await app.rightClick(row);
  await app.press("id:anchor-action-unfollow");
  await app.waitFor(dialog);
  await app.keyboard.press("escape");
  await app.waitFor(dialog, { state: "gone" });
  await app.waitFor(row);
  expect(countCall(callLog(app), "remove:twitch:100")).toBe(0);

  await app.rightClick(row);
  await app.press("id:anchor-action-unfollow");
  await app.waitFor(confirm);
  await app.press(confirm);
  await app.waitFor(dialog, { state: "gone" });
  await app.waitFor(row, { state: "gone" });
  expect(countCall(callLog(app), "remove:twitch:100")).toBe(1);
  expect(app.shows("id:live-room-follow-notice >> text:已取消关注 主播甲")).toBe(true);
}, 15_000);

test("侧栏取消关注提交时保持弹窗并禁用重复操作，失败后关闭并原位提示", async () => {
  const app = await open("./LiveRoomFollow.test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
    clock: {},
    host: { params: { removeDelayMs: 100, failRemove: true } },
  });
  await app.waitFor("label:取消关注 主播甲");
  await app.press("id:live-room-tab-follow");
  const row = "id:live-room-follow-open:twitch:100";
  await app.waitFor(row);
  const dialog = "id:live-room-follow-remove-dialog";
  const confirm = `${dialog}-confirm`;

  await app.rightClick(row);
  await app.press("id:anchor-action-unfollow");
  await app.waitFor(confirm);
  await app.press(confirm);
  expect(app.shows(dialog)).toBe(true);
  expect(app.enabled(confirm)).toBe(false);
  await expect(app.press(confirm)).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  expect(countCall(callLog(app), "remove:twitch:100")).toBe(1);

  await runFor(app, 100);
  await app.waitFor(dialog, { state: "gone" });
  await app.waitFor("id:live-room-follow-notice >> text:取消关注失败：模拟取消失败");
  expect(app.shows(row)).toBe(true);
}, 15_000);

test("直播间关注列表使用 F5 刷新，不再占用浮动刷新按钮", async () => {
  const app = await openPage();
  await app.waitFor("label:取消关注 主播甲");
  await app.press("id:live-room-tab-follow");
  await app.waitFor("id:live-room-follow-open:twitch:100");
  expect(app.shows("id:live-room-follow-refresh")).toBe(false);
  const listsBefore = countCall(callLog(app), "list:100");

  await app.keyboard.press("f5");
  await app.waitUntil(() => countCall(callLog(app), "list:100") === listsBefore + 1);
  expect(app.shows("id:live-room-follow-open:twitch:100")).toBe(true);
  await app.waitFor("id:live-copy-room-url-feedback");
  expect(app.accessibility("id:live-copy-room-url-feedback")?.name).toBe(
    "已检查 1 位主播的开播状态",
  );
  expect(app.shows("id:live-room-follow-notice")).toBe(false);
}, 15_000);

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
  const group = "id:live-room-follow-group";
  await app.waitFor(group);
  await app.type("label:新建分组名称", "常看");
  await app.press("role:button[新建]");
  await app.waitFor("text:常看");
  await app.press(group);
  const ungrouped = "role:option[未分组]";
  await app.waitFor(ungrouped);
  const dialog = app.layout("id:live-room-follow-dialog");
  const trigger = app.layout(group);
  const option = app.layout(ungrouped);
  if (!dialog || !trigger || !option) throw new Error("未找到关注弹窗、分组选择框或选项");
  expect(trigger.x + trigger.width / 2).toBe(dialog.x + dialog.width / 2);
  expect(trigger.y + trigger.height).toBeLessThan(dialog.y + dialog.height / 2);
  expect(option.x + option.width / 2).toBe(trigger.x + trigger.width / 2);
  expect(option.y - (trigger.y + trigger.height)).toBe(5);
  await app.press(ungrouped);
  await app.waitFor(`${group} >> text:未分组`);
  await app.press(group);
  await app.press("role:option[常看]");
  await app.waitFor(`${group} >> text:常看`);
  await app.press("id:live-room-follow-confirm");
  await app.waitFor("label:取消关注 主播甲");
  expect(app.texts().join("\n")).toContain("add:twitch:100:主播甲:常看");
  expect(app.texts().join("\n")).not.toContain("add:twitch:https");
}, 15_000);

test("切换平台后，迟到的关注查询不覆盖新房间的按钮", async () => {
  const app = await open("./LiveRoomFollow.test-entry.tsx", {
    platform: "windows", width: 1200, height: 800, clock: {},
    host: { params: { delayFirstRead: true } },
  });
  await app.waitFor("label:正在读取 主播甲 的关注状态");
  expect(app.enabled("id:live-room-follow-toggle")).toBe(false);
  await app.press("id:live-follow-test-switch-acfun");
  await app.waitFor("label:关注 AcFun 主播");
  expect(callLog(app)).not.toContain("list-finished:100");
  await runFor(app, 2_000);
  expect(callLog(app)).toContain("list-finished:100");
  expect(app.accessibility("id:live-room-follow-toggle")?.name).toBe("关注 AcFun 主播");
  expect(countCall(callLog(app), "list:100")).toBe(1);
  expect(countCall(callLog(app), "list:23682490")).toBe(1);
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
  expect(app.shows("id:live-room-title")).toBe(false);
  expect(app.shows("id:live-player-hud >> text:主播乙")).toBe(false);
  expect(app.shows("id:live-player-hud >> label:Twitch房间号：200")).toBe(false);
  expect(app.shows("id:live-player-hud >> text:主播甲")).toBe(false);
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

test("关注行悬停 150ms 只为在播非当前房准备一次，且不提前播放", async () => {
  const app = await openHoverPreparation();
  await openFollowTab(app);

  const currentPrepares = countCall(callLog(app), "prepare:100");
  expect(currentPrepares).toBeGreaterThan(0);
  await app.hover("id:live-room-follow-open:twitch:100");
  await runFor(app, 1000);
  expect(countCall(callLog(app), "prepare:100")).toBe(currentPrepares);

  await app.hover("id:live-room-follow-open:twitch:300");
  await runFor(app, 1000);
  expect(callLog(app)).not.toContain("prepare:300");

  await app.hover("id:live-room-follow-open:twitch:200");
  await runFor(app, 149);
  expect(callLog(app)).not.toContain("prepare:200");

  await runFor(app, 1);
  expect(countCall(callLog(app), "prepare:200:1")).toBe(1);

  await runFor(app, 1500);
  const log = callLog(app);
  expect(countCall(log, "prepare:200:1")).toBe(1);
  expect(countCall(log, "prepare:200:2")).toBe(0);
  expect(log).not.toContain("play:");
  expect(log).not.toContain("discard:");
  expect(app.shows("id:live-native-video")).toBe(false);
}, 15_000);

test("点击接管悬停准备时不重复 prepare，完成前不 play", async () => {
  const app = await openHoverPreparation({
    "200": [{ outcome: "success", afterMs: 500 }],
  });
  await openFollowTab(app);
  const row = "id:live-room-follow-open:twitch:200";

  await app.hover(row);
  await runFor(app, 150);
  expect(countCall(callLog(app), "prepare:200:1")).toBe(1);

  await runFor(app, 400);
  expect(callLog(app)).not.toContain("play:");

  await app.press(row);
  let log = callLog(app);
  expect(countCall(log, "prepare:200:1")).toBe(1);
  expect(log).not.toContain("prepare:200:2");
  expect(log).not.toContain("play:");

  await runFor(app, 150);
  log = callLog(app);
  expect(log).toContain("play:hover-token-200-1:200");
  expect(log).not.toContain("prepare:200:2");
  expect(log).not.toContain("discard:hover-token-200-1");

  await app.waitFor("id:live-room-host >> text:主播乙");
  expect(app.accessibility("id:live-room-tab-follow")?.selected).toBe(true);
}, 15_000);

test("关闭预取丢弃进行中的凭据，点击仍可进房", async () => {
  const app = await openHoverPreparation({
    "200": [{ outcome: "success", afterMs: 500 }],
  });
  await openFollowTab(app);
  const row = "id:live-room-follow-open:twitch:200";
  await app.hover(row);
  await runFor(app, 150);
  expect(callLog(app)).toContain("prepare:200:1");

  await app.press("id:live-follow-test-disable-prefetch");
  await runFor(app, 550);
  expect(callLog(app)).toContain("discard:hover-token-200-1");
  await app.hover(row);
  await runFor(app, 550);
  expect(callLog(app)).not.toContain("prepare:200:2");

  await app.press(row);
  await app.waitFor("id:live-room-host >> text:主播乙");
  expect(callLog(app)).toContain("prepare:200:2");
}, 15_000);

test("悬停离开后迟到结果被丢弃，重新悬停点击会重新准备", async () => {
  const app = await openHoverPreparation({
    "200": [
      { outcome: "success", afterMs: 500 },
      { outcome: "success", afterMs: 500 },
    ],
  });
  await openFollowTab(app);
  const row = "id:live-room-follow-open:twitch:200";

  await app.hover(row);
  await runFor(app, 150);
  expect(callLog(app)).toContain("prepare:200:1");

  await app.press("id:live-room-tab-chat");
  await runFor(app, 550);
  let log = callLog(app);
  expect(log).toContain("discard:hover-token-200-1");
  expect(log).not.toContain("play:");

  await app.press("id:live-room-tab-follow");
  await app.waitFor(row);
  await app.hover(row);
  await runFor(app, 150);
  log = callLog(app);
  expect(countCall(log, "prepare:200:2")).toBe(1);

  await app.press(row);
  await runFor(app, 550);
  log = callLog(app);
  expect(log).toContain("play:hover-token-200-2:200");
  expect(log).not.toContain("play:hover-token-200-1");
  expect(log).not.toContain("prepare:200:3");
}, 15_000);

test("换候选会丢弃旧悬停准备，点击只接管当前候选", async () => {
  const app = await openHoverPreparation({
    "200": [{ outcome: "success", afterMs: 500 }],
    "400": [{ outcome: "success", afterMs: 500 }],
  });
  await openFollowTab(app);
  const row200 = "id:live-room-follow-open:twitch:200";
  const row400 = "id:live-room-follow-open:twitch:400";

  await app.hover(row200);
  await runFor(app, 150);
  expect(callLog(app)).toContain("prepare:200:1");

  await app.hover(row400);
  await runFor(app, 149);
  expect(callLog(app)).not.toContain("prepare:400");
  await runFor(app, 1);
  expect(callLog(app)).toContain("prepare:400:1");

  await runFor(app, 350);
  let log = callLog(app);
  expect(log).toContain("discard:hover-token-200-1");
  expect(log).not.toContain("play:");

  await app.press(row400);
  await runFor(app, 500);
  log = callLog(app);
  expect(log).toContain("play:hover-token-400-1:400");
  expect(log).not.toContain("play:hover-token-200-1");
  expect(log).not.toContain("prepare:200:2");
  await app.waitFor("id:live-room-host >> text:主播丁");
}, 15_000);

test("悬停失败静默，点击可接管；待决失败后回退到常规准备", async () => {
  const app = await openHoverPreparation({
    "400": [{ outcome: "fail", afterMs: 500 }],
    "200": [
      { outcome: "fail", afterMs: 500 },
      { outcome: "success", afterMs: 500 },
    ],
  });
  await openFollowTab(app);

  await app.hover("id:live-room-follow-open:twitch:400");
  await runFor(app, 150);
  expect(callLog(app)).toContain("prepare:400:1");
  await runFor(app, 550);
  let log = callLog(app);
  expect(log).toContain("prepare-fail:400:1");
  expect(log).not.toContain("play:");
  expect(app.shows("id:live-room-error")).toBe(false);
  expect(app.shows("id:live-room-follow-notice")).toBe(false);
  expect(app.shows("text:悬停准备失败")).toBe(false);

  const row200 = "id:live-room-follow-open:twitch:200";
  await app.hover(row200);
  await runFor(app, 150);
  expect(callLog(app)).toContain("prepare:200:1");

  await app.press(row200);
  await runFor(app, 550);
  await runFor(app, 50);
  log = callLog(app);
  expect(log).toContain("prepare-fail:200:1");
  expect(log).toContain("prepare:200:2");
  expect(log).not.toContain("play:hover-token-200-1");
  expect(app.shows("id:live-room-error")).toBe(false);

  await runFor(app, 550);
  log = callLog(app);
  expect(log).toContain("play:hover-token-200-2:200");
  expect(log).not.toContain("prepare:200:3");
  await app.waitFor("id:live-room-host >> text:主播乙");
}, 15_000);
