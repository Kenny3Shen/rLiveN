import { expect, open, test, type App } from "nsh/test";
import type {
  DanmakuSendHistoryItem,
  HistoryItem,
  VideoHistoryItem,
  VideoHistoryKind,
} from "./historyModel";

type Calls = {
  historyRemove: string[][];
  historyClear: number;
  videoHistoryRemove: string[][];
  videoHistoryClear: number;
  danmakuSendHistoryClearAll: number;
  creationTarget: number;
  databaseCreate: string[][];
  settingsReads: number;
};

type Fixture = {
  live?: HistoryItem[];
  video?: VideoHistoryItem[];
  danmaku?: DanmakuSendHistoryItem[];
  disabledSiteIds?: () => Promise<string[]>;
  historyList?: () => Promise<HistoryItem[]>;
  databaseCreationTarget?: () => Promise<string | null>;
  databaseCreate?: (expectedPath: string) => Promise<void>;
};

const DATABASE_TARGET = "C:\\Users\\tester\\AppData\\Local\\rLive\\rlive.db";

function standIns(fixture: Fixture = {}) {
  const calls: Calls = {
    historyRemove: [],
    historyClear: 0,
    videoHistoryRemove: [],
    videoHistoryClear: 0,
    danmakuSendHistoryClearAll: 0,
    creationTarget: 0,
    databaseCreate: [],
    settingsReads: 0,
  };

  const modules = {
    "rlive-native": {
      "History.historyList": async (_siteId?: string | null) =>
        fixture.historyList ? await fixture.historyList() : (fixture.live ?? []),
      "History.historyRemove": async (siteId: string, roomId: string) => {
        calls.historyRemove.push([siteId, roomId]);
      },
      "History.historyClear": async () => {
        calls.historyClear += 1;
      },
      "History.videoHistoryList": async () => fixture.video ?? [],
      "History.videoHistoryRemove": async (kind: string, oid: string) => {
        calls.videoHistoryRemove.push([kind, oid]);
      },
      "History.videoHistoryClear": async () => {
        calls.videoHistoryClear += 1;
      },
      "History.danmakuSendHistoryListAll": async () => fixture.danmaku ?? [],
      "History.danmakuSendHistoryClearAll": async () => {
        calls.danmakuSendHistoryClearAll += 1;
      },
      "Settings.getDisabledSiteIds": async () => {
        calls.settingsReads += 1;
        return fixture.disabledSiteIds ? await fixture.disabledSiteIds() : [];
      },
      "Database.creationTarget": async () => {
        calls.creationTarget += 1;
        return fixture.databaseCreationTarget ? await fixture.databaseCreationTarget() : null;
      },
      "Database.create": async (expectedPath: string) => {
        calls.databaseCreate.push([expectedPath]);
        await fixture.databaseCreate?.(expectedPath);
      },
    },
  };

  return { calls, modules };
}

function liveItem(roomId: string, title: string, siteId = "bilibili"): HistoryItem {
  return {
    siteId,
    roomId,
    title,
    userName: "测试主播",
    cover: "",
    watchedAt: Date.now() - 60_000,
  };
}

function videoItem(kind: VideoHistoryKind, oid: string, title: string): VideoHistoryItem {
  return {
    kind,
    oid,
    title,
    cover: "",
    author: "测试作者",
    partTitle: "第一话",
    bvid: kind === "ugc" ? oid : "",
    cid: 1,
    epId: kind === "pgc" ? oid : "",
    aid: "",
    partId: "",
    progress: 30,
    duration: 120,
    watchedAt: Date.now() - 120_000,
  };
}

function danmakuItem(
  roomId: string,
  content: string,
  siteId = "bilibili",
): DanmakuSendHistoryItem {
  return {
    siteId,
    content,
    roomId,
    roomTitle: "测试直播间",
    roomUserName: "测试主播",
    sentAt: Date.now() - 180_000,
  };
}

async function waitForGone(app: App, selector: string) {
  await app.waitUntil(() => !app.shows(selector));
}

async function scrollHistoryTo(app: App, list: string, selector: string, direction: 1 | -1) {
  for (let step = 0; step < 80; step++) {
    const layout = app.layout(selector);
    if (layout && !layout.hidden && !layout.clipped) return;
    await app.scroll(list, direction * 480);
  }
  await app.waitFor(selector);
  expect(app.layout(selector)?.clipped).toBe(false);
}

for (const view of ["watch", "video", "danmaku"] as const) {
  const label = { watch: "直播", video: "视频", danmaku: "弹幕" }[view];
  test(`${label}历史跨日期往返滚动回收后，尾项导航与筛选仍正常`, async () => {
    const now = new Date(2026, 11, 12, 12).getTime();
    const indices = Array.from({ length: 65 }, (_, index) => index);
    const timestamp = (index: number) => {
      const daysAgo = Math.floor(index / 4) * 3 + Math.min(index % 4, 2);
      return new Date(2026, 11, 12 - daysAgo, 10).getTime();
    };
    const title = (index: number) =>
      `${index % 2 === 0 ? "筛选保留" : "筛选排除"}${label} ${index}`;
    const { calls, modules } = standIns({
      live: indices.map((index) => ({
        ...liveItem(`recycle-${index}`, title(index)),
        watchedAt: timestamp(index),
      })),
      video: indices.map((index) => ({
        ...videoItem("ugc", `BVrecycle${index}`, title(index)),
        watchedAt: timestamp(index),
      })),
      danmaku: indices.map((index) => ({
        ...danmakuItem(`recycle-${index}`, title(index)),
        roomTitle: `回收房间 ${index}`,
        sentAt: timestamp(index),
      })),
    });
    const app = await open("./HistoryPage.callback-test-entry.tsx", {
      modules,
      platform: "windows",
      width: 960,
      height: 600,
      clock: { time: now },
      reducedMotion: true,
    });
    const list = `id:history-list-${view}`;
    const openSelector = (index: number) => {
      if (view === "watch") return `id:open-watch:bilibili:recycle-${index}`;
      if (view === "video") return `id:open-video:video:ugc:BVrecycle${index}`;
      return `label:打开 回收房间 ${index}`;
    };
    const openItem = async (index: number) => {
      await app.press(openSelector(index));
      await app.waitFor(view === "video"
        ? `text:video:ugc:BVrecycle${index}`
        : `text:room:bilibili:recycle-${index}`);
    };
    const scrollTo = (index: number, direction: 1 | -1) =>
      scrollHistoryTo(app, list, openSelector(index), direction);

    await app.press(`id:history-tab-${view}`);
    await app.waitFor(`text:${title(0)}`);
    expect(app.shows(openSelector(64))).toBe(false);
    for (let round = 0; round < 2; round++) {
      if (view !== "video") await app.hover(openSelector(0));
      await scrollTo(64, 1);
      await openItem(64);
      await scrollTo(0, -1);
      await app.waitFor("text:今天");
      await openItem(0);
    }

    await scrollTo(64, 1);
    if (view !== "danmaku") {
      const deleteSelector = view === "watch"
        ? "id:delete-watch:bilibili:recycle-64"
        : "id:delete-video:video:ugc:BVrecycle64";
      await app.press(deleteSelector);
      await waitForGone(app, openSelector(64));
      expect(view === "watch" ? calls.historyRemove : calls.videoHistoryRemove).toEqual(
        view === "watch" ? [["bilibili", "recycle-64"]] : [["ugc", "BVrecycle64"]],
      );
      await scrollTo(63, -1);
      await openItem(63);
    }

    await app.type("id:history-search", "筛选保留");
    const filteredTail = view === "danmaku" ? 64 : 62;
    await scrollTo(0, -1);
    expect(app.shows(`text:${title(1)}`)).toBe(false);
    await openItem(0);
    await scrollTo(filteredTail, 1);
    await openItem(filteredTail);

    await app.press("label:清除搜索");
    await scrollTo(63, 1);
    await openItem(63);
    await scrollTo(0, -1);
    await app.waitFor("text:今天");
    await openItem(0);
    expect(calls.historyRemove).toHaveLength(view === "watch" ? 1 : 0);
    expect(calls.videoHistoryRemove).toHaveLength(view === "video" ? 1 : 0);
    expect(calls.danmakuSendHistoryClearAll).toBe(0);
  }, 45_000);
}

test("历史仅在顶部下拉足够距离并松开鼠标后刷新一次", async () => {
  let reads = 0;
  const { modules } = standIns({
    historyList: async () => {
      reads += 1;
      return Array.from({ length: 30 }, (_, index) => liveItem(String(index), `记录 ${reads}-${index}`));
    },
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules, platform: "windows", width: 960, height: 600, reducedMotion: true,
  });
  const list = "id:history-list-watch";
  await app.waitFor(list);
  await app.scroll(list, 400);
  await app.drag(list, { y: 100 });
  await app.scroll(list, -400);
  await app.drag(list, { y: 30 });
  await app.drag(list, { x: 120, y: 80 });
  expect(reads).toBe(1);
  await app.dragAndHold(list, { y: 100 });
  expect(app.shows("text:松开刷新")).toBe(true);
  expect(reads).toBe(1);
  await app.drop();
  await app.waitFor("text:记录 2-0");
  expect(reads).toBe(2);
  expect(app.shows("text:松开刷新")).toBe(false);
});

test("历史手动刷新时显示进度，重复按 F5 不重发，完成后收起", async () => {
  let reads = 0;
  const { modules } = standIns({
    historyList: async () => {
      reads += 1;
      if (reads === 1) return [liveItem("100", "刷新之前")];
      await new Promise((resolve) => setTimeout(resolve, 4_000));
      return [liveItem("101", "刷新之后")];
    },
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules, platform: "windows", width: 960, height: 600, reducedMotion: true,
  });
  await app.waitFor("text:刷新之前");
  expect(app.shows("text:正在刷新")).toBe(false);
  await app.drag("id:history-list-watch", { y: 100 });
  expect(app.shows("text:正在刷新")).toBe(true);
  await app.keyboard.press("f5");
  expect(reads).toBe(2);
  await app.waitFor("text:刷新之后");
  expect(app.shows("text:正在刷新")).toBe(false);
});

test("历史触屏下拉由原生列表触发一次刷新", async () => {
  let reads = 0;
  const { modules } = standIns({
    historyList: async () => [liveItem("100", `触摸读取 ${++reads}`)],
  });
  const app = await open("./HistoryPage.test-entry.tsx", { modules, width: 960, height: 720 });
  await app.waitFor("text:触摸读取 1");
  await app.drag("id:history-list-watch", { y: 200 });
  await app.waitFor("text:触摸读取 2");
  expect(reads).toBe(2);
});

test("历史读取成功时不查询建库位置", async () => {
  const { calls, modules } = standIns();
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.waitFor("text:暂无观看记录");
  expect(app.shows("id:create-local-database")).toBe(false);
  expect(calls.creationTarget).toBe(0);
});

test("历史读取失败时显示建库位置，创建后立即重读并显示空态", async () => {
  let historyCalls = 0;
  let created = false;
  const { calls, modules } = standIns({
    historyList: async () => {
      historyCalls += 1;
      if (!created) throw new Error("history_database_missing");
      return [];
    },
    databaseCreationTarget: async () => (created ? null : DATABASE_TARGET),
    databaseCreate: async () => {
      created = true;
    },
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.waitFor("id:create-local-database");
  expect(app.shows("text:将使用的位置")).toBe(true);
  expect(app.texts()).toContain(DATABASE_TARGET);
  expect(historyCalls).toBe(1);
  expect(calls.databaseCreate).toEqual([]);

  await app.press("id:create-local-database");
  await app.waitFor("text:暂无观看记录");
  await waitForGone(app, "id:create-local-database");

  expect(calls.databaseCreate).toEqual([[DATABASE_TARGET]]);
  expect(historyCalls).toBeGreaterThanOrEqual(2);
});

test("并发出现其它数据库时创建失败，保留错误提示与原重试", async () => {
  let attempted = false;
  const { calls, modules } = standIns({
    historyList: async () => {
      throw new Error("history_database_missing");
    },
    databaseCreationTarget: async () => (attempted ? null : DATABASE_TARGET),
    databaseCreate: async () => {
      attempted = true;
      throw new Error("数据库文件已存在，未创建本机数据库");
    },
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.waitFor("id:create-local-database");
  await app.press("id:create-local-database");
  await app.waitFor("id:database-create-error");

  expect(app.shows("text:重试")).toBe(true);
  expect(app.texts().some((text) => text.includes("数据库文件已存在"))).toBe(true);
  expect(calls.databaseCreate).toEqual([[DATABASE_TARGET]]);

  await waitForGone(app, "id:create-local-database");
  expect(app.shows("id:database-create-error")).toBe(true);
});

test("无法唯一确定建库位置时不显示新建入口", async () => {
  const { calls, modules } = standIns({
    historyList: async () => {
      throw new Error("history_database_ambiguous");
    },
    databaseCreationTarget: async () => null,
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.waitFor("text:观看历史加载失败");
  expect(app.shows("id:create-local-database")).toBe(false);
  expect(app.shows("text:重试")).toBe(true);
  expect(calls.creationTarget).toBe(1);
});

test("真实列表渲染、搜索过滤，未注入导航时不显示假打开按钮", async () => {
  const { modules } = standIns({
    live: [liveItem("room-cat", "猫猫直播间"), liveItem("room-game", "游戏直播间")],
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.waitFor("text:猫猫直播间");
  expect(app.shows("text:游戏直播间")).toBe(true);
  expect(app.shows("id:open-watch:bilibili:room-cat")).toBe(false);

  await app.type("id:history-search", "猫");
  await app.waitFor("text:猫猫直播间");
  await waitForGone(app, "text:游戏直播间");
  expect(app.shows("text:猫猫直播间")).toBe(true);
});

test("历史日期支持预设和自然日范围，Escape 丢弃未选完的范围", async () => {
  const date = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
  const { modules } = standIns({
    live: [
      { ...liveItem("lower", "首日记录"), watchedAt: date(7, 0) },
      { ...liveItem("upper", "末日记录"), watchedAt: date(8, 23) },
      { ...liveItem("next", "今天的记录"), watchedAt: date(10, 8) },
    ],
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 600,
    clock: { time: date(10, 12) },
    reducedMotion: true,
  });
  await app.waitFor("text:末日记录");
  await app.press("id:history-date-filter");
  await app.press("role:button[今天]");
  await waitForGone(app, "text:末日记录");

  await app.press("id:history-date-filter");
  await app.press("id:date-day:2026-12-07");
  expect(app.shows("id:history-date-popup")).toBe(true);
  expect(app.shows("text:今天的记录")).toBe(true);
  await app.keyboard.press("escape");
  await waitForGone(app, "id:history-date-popup");

  await app.press("id:history-date-filter");
  await app.press("id:date-day:2026-12-08");
  expect(app.shows("id:history-date-popup")).toBe(true);
  await app.press("id:date-day:2026-12-08");
  await app.waitFor("text:末日记录");
  await waitForGone(app, "text:今天的记录");
  expect(app.shows("text:首日记录")).toBe(false);

  await app.press("id:history-date-filter");
  await app.press("id:date-day:2026-12-07");
  await app.press("id:date-day:2026-12-08");
  await app.waitFor("text:首日记录");
  expect(app.shows("text:末日记录")).toBe(true);
  expect(app.shows("text:今天的记录")).toBe(false);
});

test("直播、视频和弹幕视图按需调用真实列表命令", async () => {
  const { modules } = standIns({
    live: [liveItem("room-cat", "猫猫直播间")],
    video: [videoItem("ugc", "BV1", "视频一号")],
    danmaku: [danmakuItem("room-cat", "这是一条已发送弹幕")],
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.waitFor("text:猫猫直播间");

  await app.press("id:history-tab-video");
  await app.waitFor("text:视频一号");
  expect(app.shows("id:open-video:video:ugc:BV1")).toBe(false);

  await app.press("id:history-tab-danmaku");
  await app.waitFor("text:这是一条已发送弹幕");
  expect(app.shows("label:打开 测试直播间")).toBe(false);
});

test("注入导航回调后，直播、视频与弹幕记录都能打开", async () => {
  const { modules } = standIns({
    live: [
      liveItem("room-cat", "猫猫直播间"),
      liveItem("123456", "抖音直播间", "douyin"),
    ],
    video: [videoItem("ugc", "BV1", "视频一号")],
    danmaku: [danmakuItem("room-cat", "这是一条已发送弹幕")],
  });
  const app = await open("./HistoryPage.callback-test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.waitFor("text:猫猫直播间");
  await app.press("id:open-watch:bilibili:room-cat");
  await app.waitFor("text:room:bilibili:room-cat");

  await app.press("id:open-watch:douyin:123456");
  await app.waitFor("text:room:douyin:123456");

  await app.press("id:history-tab-video");
  await app.waitFor("text:视频一号");
  await app.press("id:open-video:video:ugc:BV1");
  await app.waitFor("text:video:ugc:BV1");

  await app.press("id:history-tab-danmaku");
  await app.waitFor("text:这是一条已发送弹幕");
  await app.press("label:打开 测试直播间");
  await app.waitFor("text:room:bilibili:room-cat");
});

test("观看直播卡片与弹幕房间入口预取，移开、滚动、切换视图取消且不预取视频", async () => {
  const live = Array.from({ length: 12 }, (_, index) => ({
    ...liveItem(`room-${index}`, `直播 ${index}`),
    watchedAt: Date.now() - index * 60_000,
  }));
  const { modules } = standIns({
    live,
    video: [videoItem("ugc", "BV1", "视频一号")],
    danmaku: [danmakuItem("room-cat", "这是一条已发送弹幕")],
  });
  const app = await open("./HistoryPage.callback-test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 600,
  });

  await app.waitFor("text:直播 0");
  const texts = () => app.texts().join("\n");
  const count = (text: string) => texts().split(text).length - 1;
  const card = "id:open-watch:bilibili:room-0";
  const schedule = "schedule:bilibili:room-0";
  const cancel = "cancel:bilibili:room-0";

  await app.hover(card);
  await app.waitUntil(() => count(schedule) === 1);
  await app.hover("id:history-tab-watch");
  await app.waitUntil(() => count(cancel) === 1);

  await app.hover(card);
  await app.waitUntil(() => count(schedule) === 2);
  const scrollCancels = count("cancel:*");
  await app.scroll("id:history-list-watch", 200);
  await app.waitUntil(() => count("cancel:*") > scrollCancels);

  await app.press("id:history-tab-danmaku");
  await app.waitFor("text:这是一条已发送弹幕");
  const danmakuSchedule = "schedule:bilibili:room-cat";
  const danmakuCancels = count("cancel:*");
  await app.hover("label:打开 测试直播间");
  await app.waitUntil(() => count(danmakuSchedule) === 1);
  await app.press("id:history-tab-video");
  await app.waitUntil(() => count("cancel:*") > danmakuCancels);

  await app.waitFor("text:视频一号");
  const schedules = count("schedule:");
  await app.hover("id:open-video:video:ugc:BV1");
  expect(count("schedule:")).toBe(schedules);

  await app.press("id:history-tab-watch");
  await app.waitFor("text:直播 0");
  await app.hover(card);
  const cancelsBeforeOpen = count(cancel);
  await app.press(card);
  await app.waitFor("text:room:bilibili:room-0");
  expect(texts()).toContain("retain:bilibili:room-0");
  expect(count(cancel)).toBe(cancelsBeforeOpen);
}, 15_000);

test("观看历史卡片的键盘焦点开始预取，失焦取消", async () => {
  const { modules } = standIns({
    live: [liveItem("room-cat", "猫猫直播间")],
  });
  const app = await open("./HistoryPage.callback-test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 600,
  });

  await app.waitFor("text:猫猫直播间");
  const texts = () => app.texts().join("\n");
  for (let step = 0; step < 20 && !texts().includes("schedule:bilibili:room-cat"); step++) {
    await app.keyboard.press("tab");
  }
  expect(texts()).toContain("schedule:bilibili:room-cat");

  for (let step = 0; step < 4 && !texts().includes("cancel:bilibili:room-cat"); step++) {
    await app.keyboard.press("tab");
  }
  expect(texts()).toContain("cancel:bilibili:room-cat");
}, 15_000);

test("空状态入口只在注入对应回调时出现", async () => {
  const { modules } = standIns();
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.waitFor("text:暂无观看记录");
  expect(app.shows("label:去直播看看")).toBe(false);

  await app.press("id:history-tab-video");
  await app.waitFor("text:暂无视频观看记录");
  expect(app.shows("label:去看视频")).toBe(false);
});

test("空状态的直播与视频库入口调用注入回调", async () => {
  const { modules } = standIns();
  const app = await open("./HistoryPage.callback-test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.waitFor("text:暂无观看记录");
  await app.press("label:去直播看看");
  await app.waitFor("text:live");

  await app.press("id:history-tab-video");
  await app.waitFor("text:暂无视频观看记录");
  await app.press("label:去看视频");
  await app.waitFor("text:video-library");
});

test("删除与清空都调用真实命令，取消确认时不改动数据", async () => {
  const { calls, modules } = standIns({
    live: [liveItem("room-cat", "猫猫直播间"), liveItem("room-game", "游戏直播间")],
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.waitFor("text:猫猫直播间");
  expect(calls.historyRemove).toEqual([]);

  await app.press("id:delete-watch:bilibili:room-cat");
  await waitForGone(app, "text:猫猫直播间");
  expect(calls.historyRemove).toEqual([["bilibili", "room-cat"]]);

  await app.press("label:清空观看历史");
  await app.press("id:history-clear-dialog-cancel");
  await app.press("label:清空观看历史");
  await app.keyboard.press("escape");
  await waitForGone(app, "id:history-clear-dialog");
  expect(calls.historyClear).toBe(0);
  expect(app.shows("text:游戏直播间")).toBe(true);

  await app.press("label:清空观看历史");
  await app.press("id:history-clear-dialog-confirm");
  await app.waitFor("text:已清空观看历史");
  expect(calls.historyClear).toBe(1);
  expect(app.shows("text:游戏直播间")).toBe(false);
});

test("视频和弹幕历史各自删除、清空，不调用其他视图命令", async () => {
  const { calls, modules } = standIns({
    video: [videoItem("ugc", "BV1", "视频一号"), videoItem("acfun", "ac1", "视频二号")],
    danmaku: [danmakuItem("room-cat", "这是一条已发送弹幕")],
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.press("id:history-tab-video");
  await app.waitFor("text:视频一号");
  await app.press("id:delete-video:video:ugc:BV1");
  await waitForGone(app, "text:视频一号");
  expect(calls.videoHistoryRemove).toEqual([["ugc", "BV1"]]);

  await app.press("label:清空视频历史");
  await app.press("id:history-clear-dialog-confirm");
  await app.waitFor("text:已清空视频历史");
  expect(calls.videoHistoryClear).toBe(1);
  expect(app.shows("text:视频二号")).toBe(false);

  await app.press("id:history-tab-danmaku");
  await app.waitFor("text:这是一条已发送弹幕");
  await app.press("label:清空弹幕历史");
  await app.press("id:history-clear-dialog-confirm");
  await app.waitFor("text:已清空弹幕历史");
  expect(calls.danmakuSendHistoryClearAll).toBe(1);
  expect(calls.historyClear).toBe(0);
});

test("停用平台在直播、视频和弹幕视图都隐藏，平台选项同步收窄", async () => {
  const { calls, modules } = standIns({
    live: [
      liveItem("room-cat", "猫猫直播间"),
      liveItem("room-dog", "虎牙直播间", "huya"),
    ],
    video: [videoItem("ugc", "BV1", "B站视频"), videoItem("acfun", "ac1", "AcFun 视频")],
    danmaku: [
      danmakuItem("room-cat", "B站弹幕"),
      danmakuItem("room-dog", "虎牙弹幕", "huya"),
    ],
    disabledSiteIds: async () => ["huya", "acfun"],
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.waitFor("text:猫猫直播间");
  expect(app.shows("text:虎牙直播间")).toBe(false);

  await app.press("id:history-tab-video");
  await app.waitFor("text:B站视频");
  expect(app.shows("text:AcFun 视频")).toBe(false);

  await app.press("id:history-tab-danmaku");
  await app.waitFor("text:B站弹幕");
  expect(app.shows("text:虎牙弹幕")).toBe(false);

  await app.press("id:history-platform-filter");
  expect(app.shows("id:history-platform-filter-option:bilibili")).toBe(true);
  expect(app.shows("id:history-platform-filter-option:huya")).toBe(false);
  expect(app.shows("id:history-platform-filter-option:acfun")).toBe(false);

  expect(calls.historyRemove).toEqual([]);
  expect(calls.videoHistoryRemove).toEqual([]);
});

test("视频按平台筛选并支持 oid 搜索，筛选与刷新不改动记录", async () => {
  const { calls, modules } = standIns({
    video: [
      videoItem("ugc", "BV123", "B站视频"),
      videoItem("acfun", "ac999", "AcFun 视频"),
    ],
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.press("id:history-tab-video");
  await app.waitFor("text:B站视频");

  await app.press("id:history-platform-filter");
  await app.press("id:history-platform-filter-option:acfun");
  await app.waitUntil(() => !app.shows("text:B站视频"));
  expect(app.shows("text:AcFun 视频")).toBe(true);

  await app.press("id:history-platform-filter");
  await app.press("id:history-platform-filter-option:all");
  await app.waitFor("text:B站视频");

  await app.type("id:history-search", "BV123");
  await app.waitUntil(() => !app.shows("text:AcFun 视频"));
  expect(app.shows("text:B站视频")).toBe(true);

  await app.press("label:清除搜索");
  await app.waitFor("text:AcFun 视频");

  await app.press("id:history-platform-filter");
  await app.press("id:history-platform-filter-option:acfun");
  await app.waitUntil(() => !app.shows("text:B站视频"));
  await app.keyboard.press("f5");
  await app.waitFor("text:AcFun 视频");
  await app.waitUntil(() => !app.shows("text:B站视频"));

  expect(calls.videoHistoryRemove).toEqual([]);
  expect(calls.videoHistoryClear).toBe(0);
  expect(calls.historyRemove).toEqual([]);
  expect(calls.historyClear).toBe(0);
});

test("平台筛选跨视图保留，刷新后仍只显示所选平台", async () => {
  const { calls, modules } = standIns({
    live: [
      liveItem("room-cat", "猫猫直播间"),
      liveItem("room-dog", "虎牙直播间", "huya"),
    ],
    video: [videoItem("ugc", "BV1", "B站视频"), videoItem("acfun", "ac1", "AcFun 视频")],
    danmaku: [
      danmakuItem("room-cat", "B站弹幕"),
      danmakuItem("room-dog", "虎牙弹幕", "huya"),
    ],
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.waitFor("text:猫猫直播间");
  await app.press("id:history-platform-filter");
  await app.press("id:history-platform-filter-option:bilibili");
  await app.waitUntil(() => !app.shows("text:虎牙直播间"));

  await app.press("id:history-tab-video");
  await app.waitFor("text:B站视频");
  expect(app.shows("text:AcFun 视频")).toBe(false);

  await app.keyboard.press("f5");
  await app.waitFor("text:B站视频");
  expect(app.shows("text:AcFun 视频")).toBe(false);

  await app.press("id:history-tab-danmaku");
  await app.waitFor("text:B站弹幕");
  expect(app.shows("text:虎牙弹幕")).toBe(false);

  await app.press("id:history-platform-filter");
  await app.press("id:history-platform-filter-option:all");
  await app.waitFor("text:虎牙弹幕");

  expect(calls.historyRemove).toEqual([]);
  expect(calls.videoHistoryRemove).toEqual([]);
  expect(calls.historyClear).toBe(0);
  expect(calls.videoHistoryClear).toBe(0);
});

test("平台偏好读取失败时仍显示可用历史，不误判建库失败", async () => {
  let historyCalls = 0;
  const { calls, modules } = standIns({
    live: [
      liveItem("room-cat", "猫猫直播间"),
      liveItem("room-dog", "虎牙直播间", "huya"),
    ],
    historyList: async () => {
      historyCalls += 1;
      return [
        liveItem("room-cat", "猫猫直播间"),
        liveItem("room-dog", "虎牙直播间", "huya"),
      ];
    },
    disabledSiteIds: async () => {
      throw new Error("settings_schema_unsupported");
    },
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.waitFor("text:猫猫直播间");
  expect(app.shows("text:虎牙直播间")).toBe(true);
  expect(app.shows("id:create-local-database")).toBe(false);
  expect(app.shows("text:观看历史加载失败")).toBe(false);
  expect(historyCalls).toBe(1);
  expect(calls.creationTarget).toBe(0);
  expect(calls.settingsReads).toBe(1);
});

test("平台偏好读取失败可显式重试，重试成功后隐藏停用平台", async () => {
  let attempts = 0;
  const { calls, modules } = standIns({
    live: [
      liveItem("room-cat", "猫猫直播间"),
      liveItem("room-dog", "虎牙直播间", "huya"),
    ],
    disabledSiteIds: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("settings_schema_unsupported");
      return ["huya"];
    },
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.waitFor("text:猫猫直播间");
  expect(app.shows("text:虎牙直播间")).toBe(true);
  expect(app.shows("id:history-preferences-error")).toBe(true);
  expect(app.shows("id:history-preferences-retry")).toBe(true);

  await app.press("id:history-preferences-retry");
  await app.waitFor("text:猫猫直播间");
  await app.waitUntil(() => !app.shows("text:虎牙直播间"));

  expect(app.shows("id:history-preferences-error")).toBe(false);
  expect(calls.settingsReads).toBe(2);
  expect(calls.creationTarget).toBe(0);
});

test("平台偏好读取失败且历史库缺失时，首次建库入口照常可用", async () => {
  const { modules } = standIns({
    historyList: async () => {
      throw new Error("history_database_missing");
    },
    disabledSiteIds: async () => {
      throw new Error("history_database_missing");
    },
    databaseCreationTarget: async () => DATABASE_TARGET,
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.waitFor("id:create-local-database");
  expect(app.shows("text:将使用的位置")).toBe(true);
  expect(app.shows("id:history-preferences-error")).toBe(false);
});

test("首次建库后重新读取平台偏好并按停用列表收窄历史", async () => {
  let created = false;
  const { calls, modules } = standIns({
    historyList: async () => {
      if (!created) throw new Error("history_database_missing");
      return [
        liveItem("room-cat", "猫猫直播间"),
        liveItem("room-dog", "虎牙直播间", "huya"),
      ];
    },
    disabledSiteIds: async () => {
      if (!created) throw new Error("history_database_missing");
      return ["huya"];
    },
    databaseCreationTarget: async () => (created ? null : DATABASE_TARGET),
    databaseCreate: async () => {
      created = true;
    },
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
  });

  await app.waitFor("id:create-local-database");
  await app.press("id:create-local-database");
  await app.waitFor("text:猫猫直播间");
  await app.waitUntil(() => !app.shows("text:虎牙直播间"));

  expect(calls.databaseCreate).toEqual([[DATABASE_TARGET]]);
  expect(calls.settingsReads).toBeGreaterThanOrEqual(2);
});

test("Android 大字号平台与日期筛选可选择并更新观看记录", async () => {
  const now = new Date(2026, 11, 12, 12).getTime();
  const { modules } = standIns({
    live: [
      {
        ...liveItem("room-cat", "猫猫直播间"),
        watchedAt: new Date(2026, 11, 11, 10).getTime(),
      },
      {
        ...liveItem("room-dog", "虎牙直播间", "huya"),
        watchedAt: new Date(2026, 11, 12, 10).getTime(),
      },
    ],
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "android",
    width: 360,
    height: 780,
    fontScale: 1.3,
    clock: { time: now },
    reducedMotion: true,
  });

  await app.waitFor("text:猫猫直播间");
  expect(app.shows("text:虎牙直播间")).toBe(true);
  expect(app.layout("id:history-platform-filter")?.height).toBeGreaterThanOrEqual(48);
  expect(app.layout("id:history-date-filter")?.height).toBeGreaterThanOrEqual(48);

  await app.press("id:history-platform-filter");
  await app.waitFor("id:history-platform-filter-option:huya");
  await app.press("id:history-platform-filter-option:huya");
  await app.waitUntil(() => !app.shows("text:猫猫直播间"));
  expect(app.shows("text:虎牙直播间")).toBe(true);

  await app.press("id:history-platform-filter");
  await app.press("id:history-platform-filter-option:all");
  await app.waitFor("text:猫猫直播间");

  await app.press("id:history-date-filter");
  await app.waitFor("id:history-date-popup");
  const popup = app.layout("id:history-date-popup")!;
  expect(popup.clipped).toBe(false);
  expect(popup.x).toBeGreaterThanOrEqual(0);
  expect(popup.x + popup.width).toBeLessThanOrEqual(360);
  await app.press("role:button[今天]");
  await app.waitUntil(() => !app.shows("text:猫猫直播间"));
  expect(app.shows("text:虎牙直播间")).toBe(true);

  await app.press("id:history-date-filter");
  await app.press("id:date-day:2026-12-11");
  await app.keyboard.press("escape");
  await waitForGone(app, "id:history-date-popup");
  expect(app.shows("text:虎牙直播间")).toBe(true);
  expect(app.shows("text:猫猫直播间")).toBe(false);

  await app.press("id:history-date-filter");
  await app.press("id:date-day:2026-12-11");
  expect(app.shows("id:history-date-popup")).toBe(true);
  await app.press("id:date-day:2026-12-12");
  await app.waitFor("text:猫猫直播间");
  expect(app.shows("text:虎牙直播间")).toBe(true);
  expect(app.layout("id:history-date-filter")?.clipped).toBe(false);
});

test("Android 大字号可直接打开弹幕房间记录", async () => {
  const { modules } = standIns({
    danmaku: [danmakuItem("room-cat", "这是一条已发送弹幕")],
  });
  const app = await open("./HistoryPage.callback-test-entry.tsx", {
    modules,
    platform: "android",
    width: 360,
    height: 780,
    fontScale: 1.3,
    reducedMotion: true,
  });

  await app.press("id:history-tab-danmaku");
  await app.waitFor("text:这是一条已发送弹幕");
  const entry = "label:打开 测试直播间";
  const bounds = app.layout(entry)!;
  expect(bounds.width).toBeGreaterThanOrEqual(48);
  expect(bounds.height).toBeGreaterThanOrEqual(48);

  await app.press(entry);
  await app.waitFor("text:room:bilibili:room-cat");
});

test("Android 横屏键盘出现时临时收起筛选并保留搜索，收起后恢复", async () => {
  const { modules } = standIns({
    live: [
      liveItem("room-cat", "猫猫直播间"),
      liveItem("room-dog", "虎牙直播间", "huya"),
    ],
  });
  const app = await open("./HistoryPage.test-entry.tsx", {
    modules,
    platform: "android",
    width: 780,
    height: 360,
    fontScale: 1.3,
    reducedMotion: true,
  });

  await app.waitFor("text:猫猫直播间");
  expect(app.shows("id:history-platform-filter")).toBe(true);
  expect(app.shows("id:history-date-filter")).toBe(true);

  await app.setKeyboardHeight(240);
  await app.waitUntil(
    () => !app.shows("id:history-platform-filter") && !app.shows("id:history-date-filter"),
  );
  await app.type("id:history-search", "猫猫");
  await app.waitFor("text:猫猫直播间");
  await app.waitUntil(() => !app.shows("text:虎牙直播间"));
  expect(app.value("id:history-search")).toBe("猫猫");
  const search = app.layout("id:history-search")!;
  expect(search.hidden).toBe(false);
  expect(search.clipped).toBe(false);

  await app.setKeyboardHeight(0);
  await app.waitFor("id:history-platform-filter");
  await app.waitFor("id:history-date-filter");
  expect(app.value("id:history-search")).toBe("猫猫");
  expect(app.shows("text:猫猫直播间")).toBe(true);
  expect(app.shows("text:虎牙直播间")).toBe(false);
});

test("直播与视频记录的删除按钮位于卡片内右侧并垂直居中", async () => {
  const { modules } = standIns({
    live: [liveItem("room-cat", "猫猫直播间")],
    video: [videoItem("ugc", "BV1", "视频一号")],
  });
  const app = await open("./HistoryPage.callback-test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
    reducedMotion: true,
  });
  const centered = (cardID: string, removeID: string) => {
    const card = app.layout(cardID);
    const remove = app.layout(removeID);
    expect(card).toBeDefined();
    expect(remove).toBeDefined();
    expect(card!.hidden).toBe(false);
    expect(remove!.hidden).toBe(false);
    expect(remove!.x).toBeGreaterThan(card!.x);
    expect(remove!.y).toBeGreaterThanOrEqual(card!.y);
    expect(remove!.x + remove!.width).toBeLessThanOrEqual(card!.x + card!.width);
    expect(remove!.y + remove!.height).toBeLessThanOrEqual(card!.y + card!.height);
    expect(remove!.x + remove!.width / 2).toBeGreaterThan(card!.x + card!.width / 2);
    expect(Math.abs(remove!.y + remove!.height / 2 - card!.y - card!.height / 2)).toBeLessThanOrEqual(1.5);
  };

  await app.waitFor("text:猫猫直播间");
  centered("id:watch-card:bilibili:room-cat", "id:delete-watch:bilibili:room-cat");

  await app.press("id:history-tab-video");
  await app.waitFor("text:视频一号");
  centered("id:video-card:video:ugc:BV1", "id:delete-video:video:ugc:BV1");
});

for (const platform of ["windows", "android"] as const) {
  test(`${platform} 视频历史长标题不挤占平台徽标和删除按钮`, async () => {
    const title = "超长视频标题".repeat(20);
    const acfunTitle = "AcFun".repeat(30);
    const { modules } = standIns({
      video: [videoItem("ugc", "BV1", title), videoItem("acfun", "ac1", acfunTitle)],
    });
    const app = await open("./HistoryPage.callback-test-entry.tsx", {
      modules,
      platform,
      width: platform === "android" ? 360 : 960,
      height: 780,
      fontScale: 1.3,
      reducedMotion: true,
    });

    await app.press("id:history-tab-video");
    await app.waitFor("id:delete-video:video:acfun:ac1");
    const video = app.layout(`text:${title}`)!;
    const acfun = app.layout(`text:${acfunTitle}`)!;
    const badge = app.layout("text:AcFun")!;
    expect(video.width).toBeGreaterThan(0);
    expect(video.x + video.width).toBeLessThan(app.layout("id:delete-video:video:ugc:BV1")!.x);
    expect(acfun.width).toBeGreaterThan(0);
    expect(acfun.x + acfun.width).toBeLessThan(badge.x);
    expect(badge.x + badge.width).toBeLessThan(app.layout("id:delete-video:video:acfun:ac1")!.x);
  });
}

test("Android 直播记录的删除按钮收在卡片内并垂直居中", async () => {
  const { modules } = standIns({ live: [liveItem("room-cat", "猫猫直播间")] });
  const app = await open("./HistoryPage.callback-test-entry.tsx", {
    modules,
    platform: "android",
    width: 360,
    height: 780,
    fontScale: 1.3,
    reducedMotion: true,
  });

  await app.waitFor("text:猫猫直播间");
  const card = app.layout("id:watch-card:bilibili:room-cat")!;
  const remove = app.layout("id:delete-watch:bilibili:room-cat")!;
  expect(remove.width).toBeGreaterThanOrEqual(48);
  expect(remove.x).toBeGreaterThanOrEqual(card.x);
  expect(remove.x + remove.width).toBeLessThanOrEqual(card.x + card.width);
  expect(remove.y).toBeGreaterThanOrEqual(card.y);
  expect(remove.y + remove.height).toBeLessThanOrEqual(card.y + card.height);
  expect(Math.abs(remove.y + remove.height / 2 - card.y - card.height / 2)).toBeLessThanOrEqual(1.5);
});

test("删除记录不触发打开，打开与删除是彼此独立的点击区域", async () => {
  const { calls, modules } = standIns({
    live: [liveItem("room-cat", "猫猫直播间")],
    video: [videoItem("ugc", "BV1", "视频一号")],
  });
  const app = await open("./HistoryPage.callback-test-entry.tsx", {
    modules,
    platform: "windows",
    width: 960,
    height: 720,
    reducedMotion: true,
  });

  await app.waitFor("text:猫猫直播间");
  await app.press("id:delete-watch:bilibili:room-cat");
  await waitForGone(app, "text:猫猫直播间");
  expect(calls.historyRemove).toEqual([["bilibili", "room-cat"]]);
  expect(app.texts().join("\n")).not.toContain("room:bilibili:room-cat");

  await app.press("id:history-tab-video");
  await app.waitFor("text:视频一号");
  await app.press("id:delete-video:video:ugc:BV1");
  await waitForGone(app, "text:视频一号");
  expect(calls.videoHistoryRemove).toEqual([["ugc", "BV1"]]);
  expect(app.texts().join("\n")).not.toContain("video:ugc:BV1");
});
