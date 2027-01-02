import { expect, test } from "nsh/test";
import type { VideoCard } from "rlive-native";
import { createShortsFeed, type ShortsPageFetcher } from "./shortsFeed";

function card(id: string, overrides: Partial<VideoCard> = {}): VideoCard {
  return {
    kind: "ugc",
    siteId: "bilibili",
    id,
    title: id,
    cover: "",
    author: "作者",
    duration: 30,
    publishedAt: 0,
    playCount: 0,
    orientation: "vertical",
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function flush() {
  for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
}

test("空推荐即使标记没有更多也能重试", async () => {
  let requests = 0;
  const feed = createShortsFeed("", () => true, {
    fetcher: async () => ({ items: requests++ ? [card("a")] : [], hasMore: false }),
  });
  feed.start();
  await flush();
  expect(feed.error()).toBe("没有可播放的短视频");
  feed.retry();
  await flush();
  expect(feed.current()?.id).toBe("a");
  expect(feed.error()).toBe("");
});

test("首屏剩余不足预测窗口时只补一页", async () => {
  const calls: Array<[string | null, boolean]> = [];
  const prefetch = deferred<{ items: VideoCard[]; hasMore: boolean }>();
  const feed = createShortsFeed("seed", () => true, {
    prefetchDistance: 2,
    fetcher: async (seed, more) => {
      calls.push([seed, more]);
      return calls.length === 1 ? { items: [card("a")], hasMore: true } : prefetch.promise;
    },
  });

  feed.start();
  await flush();
  expect(calls).toEqual([
    ["seed", false],
    ["a", true],
  ]);
  expect(feed.current()?.id).toBe("a");
  expect(feed.loading()).toBe(false);
  expect(feed.waiting()).toBe(false);
  feed.next();
  expect(calls.length).toBe(2);
  expect(feed.waiting()).toBe(true);
  prefetch.resolve({ items: [card("b")], hasMore: true });
  await flush();
  expect(feed.current()?.id).toBe("b");
  expect(feed.direction()).toBe(1);
  expect(feed.lookaheadItem()).toBeUndefined();
  expect(calls.length).toBe(2);
  expect(feed.waiting()).toBe(false);
});

test("剩余四条时提前补页，连续换片按实际滑动方向预取第二条", async () => {
  const calls: Array<[string | null, boolean]> = [];
  const pending = deferred<{ items: VideoCard[]; hasMore: boolean }>();
  const feed = createShortsFeed("", () => true, {
    fetcher: async (seed, more) => {
      calls.push([seed, more]);
      if (more) return pending.promise;
      return { items: ["a", "b", "c", "d", "e", "f"].map((id) => card(id)), hasMore: true };
    },
  });
  feed.start();
  await flush();
  feed.previous();
  expect(feed.direction()).toBe(1);
  expect(feed.lookaheadItem()?.id).toBe("c");
  expect(calls).toEqual([[null, false]]);

  feed.next();
  expect(calls).toEqual([[null, false], ["f", true]]);
  expect(feed.lookaheadItem()?.id).toBe("d");
  feed.next();
  feed.next();
  feed.previous();
  expect(feed.current()?.id).toBe("c");
  expect(feed.direction()).toBe(-1);
  expect(feed.lookaheadItem()?.id).toBe("a");
  pending.resolve({ items: [card("g")], hasMore: false });
  await flush();
  expect(calls.length).toBe(2);
  expect(feed.direction()).toBe(-1);
  expect(feed.lookaheadItem()?.id).toBe("a");

  feed.previous();
  expect(feed.lookaheadItem()).toBeUndefined();
  feed.next();
  expect(feed.direction()).toBe(1);
  expect(feed.lookaheadItem()?.id).toBe("e");
});

test("从当前片进入时立即展示，并用首屏请求补充去重后的队列", async () => {
  const pending = deferred<{ items: VideoCard[]; hasMore: boolean }>();
  const calls: Array<[string | null, boolean]> = [];
  const feed = createShortsFeed("seed", () => true, {
    initial: card("seed"),
    prefetchDistance: 0,
    fetcher: (seed, more) => {
      calls.push([seed, more]);
      return pending.promise;
    },
  });

  expect(feed.current()?.id).toBe("seed");
  feed.start();
  expect(feed.loading()).toBe(false);
  expect(feed.waiting()).toBe(false);
  expect(calls).toEqual([["seed", false]]);
  pending.resolve({ items: [card("seed"), card("next")], hasMore: true });
  await flush();
  expect(feed.current()?.id).toBe("seed");
  feed.next();
  expect(feed.current()?.id).toBe("next");
});

test("长页只裁剪已播放的历史，首屏与续页都按返回顺序播完", async () => {
  const seeds: Array<string | null> = [];
  const feed = createShortsFeed("seed", () => true, {
    limit: 3,
    prefetchDistance: 0,
    fetcher: async (seed, more) => {
      seeds.push(seed);
      return more
        ? { items: [card("d"), card("e"), card("f"), card("g")], hasMore: false }
        : { items: [card("a"), card("b"), card("c"), card("d")], hasMore: true };
    },
  });

  feed.start();
  await flush();
  expect(feed.current()?.id).toBe("a");
  for (const id of ["b", "c", "d", "e", "f", "g"]) {
    const previous = feed.current();
    feed.next();
    await flush();
    expect(feed.current()?.id).toBe(id);
    expect(feed.previousItem()).toBe(previous);
  }
  expect(seeds).toEqual(["seed", "d"]);
});

test("后台预取失败不显示等待和错误，用户到尾部后才接手显示", async () => {
  const userPage = deferred<{ items: VideoCard[]; hasMore: boolean }>();
  let count = 0;
  const feed = createShortsFeed("seed", () => true, {
    prefetchDistance: 0,
    fetcher: () => {
      count += 1;
      if (count === 1) return Promise.resolve({ items: [card("a"), card("b")], hasMore: true });
      if (count === 2) return Promise.reject(new Error("后台失败"));
      return userPage.promise;
    },
  });

  feed.start();
  await flush();
  feed.next();
  await flush();
  expect(feed.waiting()).toBe(false);
  expect(feed.loading()).toBe(false);
  expect(feed.error()).toBe("");

  feed.next();
  expect(feed.waiting()).toBe(true);
  expect(feed.loading()).toBe(true);
  userPage.resolve({ items: [card("a")], hasMore: true });
  await flush();
  expect(feed.waiting()).toBe(false);
  expect(feed.error()).toBe("暂时没有更多新内容，可重试。");
  expect(feed.current()?.id).toBe("b");
});

test("首屏过滤并去重，补页期间连续换片不会重建或重复请求", async () => {
  const pending = [deferred<{ items: VideoCard[]; hasMore: boolean }>(), deferred<{ items: VideoCard[]; hasMore: boolean }>()];
  const calls: Array<[string | null, boolean]> = [];
  const fetcher: ShortsPageFetcher = (seed, more) => {
    calls.push([seed, more]);
    return pending[calls.length - 1].promise;
  };
  const feed = createShortsFeed(" seed ", () => true, {
    fetcher,
    prefetchDistance: 2,
  });

  feed.start();
  feed.start();
  expect(calls).toEqual([["seed", false]]);
  pending[0].resolve({
    items: [
      card("seed"),
      card("b"),
      card("c"),
      card("d"),
      card("b"),
      card("pgc", { kind: "pgc" }),
      card("acfun", { siteId: "acfun" }),
    ],
    hasMore: true,
  });
  await flush();
  expect(feed.current()?.id).toBe("seed");
  expect(calls).toEqual([["seed", false]]);

  feed.next();
  expect(feed.current()?.id).toBe("b");
  expect(calls).toEqual([
    ["seed", false],
    ["d", true],
  ]);
  feed.next();
  expect(feed.current()?.id).toBe("c");
  expect(calls.length).toBe(2);

  pending[1].resolve({ items: [card("e"), card("f")], hasMore: true });
  await flush();
  expect(feed.current()?.id).toBe("c");
  expect(feed.loading()).toBe(false);
  feed.next();
  expect(feed.current()?.id).toBe("d");
});

test("回退会取消在途的自动前进，结果只补充队列", async () => {
  const nextPage = deferred<{ items: VideoCard[]; hasMore: boolean }>();
  let count = 0;
  const feed = createShortsFeed("seed", () => true, {
    prefetchDistance: 0,
    fetcher: () => {
      count += 1;
      return count === 1
        ? Promise.resolve({ items: [card("a"), card("b")], hasMore: true })
        : nextPage.promise;
    },
  });

  feed.start();
  await flush();
  feed.next();
  expect(feed.current()?.id).toBe("b");
  feed.next();
  feed.next();
  expect(count).toBe(2);
  feed.previous();
  expect(feed.current()?.id).toBe("a");

  nextPage.resolve({ items: [card("c")], hasMore: true });
  await flush();
  expect(feed.current()?.id).toBe("a");
  feed.next();
  expect(feed.current()?.id).toBe("b");
});

test("空页与失败不移动位置，重试可重新请求并接续", async () => {
  let count = 0;
  const feed = createShortsFeed("seed", () => true, {
    prefetchDistance: 0,
    fetcher: () => {
      count += 1;
      if (count === 1) return Promise.resolve({ items: [card("a"), card("b")], hasMore: true });
      if (count === 2) return Promise.resolve({ items: [card("a")], hasMore: true });
      if (count === 3) return Promise.reject(new Error("网络断开"));
      return Promise.resolve({ items: [card("c")], hasMore: true });
    },
  });

  feed.start();
  await flush();
  feed.next();
  feed.next();
  await flush();
  expect(feed.error()).toBe("暂时没有更多新内容，可重试。");
  expect(feed.current()?.id).toBe("b");

  feed.retry();
  await flush();
  expect(feed.error()).toBe("网络断开");
  expect(feed.current()?.id).toBe("b");

  feed.next();
  await flush();
  expect(feed.error()).toBe("");
  expect(feed.current()?.id).toBe("c");
});

test("滑动窗口有上限，裁剪旧条目后当前位置保持稳定", async () => {
  let count = 0;
  const feed = createShortsFeed("seed", () => true, {
    limit: 3,
    prefetchDistance: 0,
    fetcher: () => {
      count += 1;
      if (count === 1) return Promise.resolve({ items: [card("a"), card("b"), card("c")], hasMore: true });
      return Promise.resolve({ items: [card(String.fromCharCode(99 + count))], hasMore: true });
    },
  });

  feed.start();
  await flush();
  feed.next();
  feed.next();
  await flush();
  expect(feed.current()?.id).toBe("c");
  expect(feed.hasPrevious()).toBe(true);
  feed.previous();
  expect(feed.current()?.id).toBe("b");
  feed.previous();
  expect(feed.current()?.id).toBe("b");
});

test("失活不换片，销毁后在途结果和后续操作均失效", async () => {
  const pending = deferred<{ items: VideoCard[]; hasMore: boolean }>();
  let enabled = true;
  let count = 0;
  const feed = createShortsFeed("seed", () => enabled, {
    prefetchDistance: 0,
    fetcher: () => {
      count += 1;
      return count === 1
        ? Promise.resolve({ items: [card("a"), card("b")], hasMore: true })
        : pending.promise;
    },
  });
  feed.start();
  await flush();
  feed.next();
  expect(feed.current()?.id).toBe("b");
  feed.next();
  enabled = false;
  feed.next();
  pending.resolve({ items: [card("c")], hasMore: true });
  await flush();
  expect(feed.current()?.id).toBe("b");
  expect(feed.loading()).toBe(false);
  enabled = true;
  feed.start();
  feed.next();
  expect(feed.current()?.id).toBe("c");
  feed.dispose();
  feed.next();
  expect(feed.current()?.id).toBe("c");
});

test("previousItem 与 nextItem 始终与当前位置同步", async () => {
  const feed = createShortsFeed("seed", () => true, {
    prefetchDistance: 0,
    fetcher: async () => ({ items: [card("a"), card("b"), card("c")], hasMore: false }),
  });
  feed.start();
  await flush();
  expect(feed.previousItem()).toBeUndefined();
  expect(feed.current()?.id).toBe("a");
  expect(feed.nextItem()?.id).toBe("b");

  feed.next();
  expect(feed.previousItem()?.id).toBe("a");
  expect(feed.current()?.id).toBe("b");
  expect(feed.nextItem()?.id).toBe("c");

  feed.next();
  expect(feed.previousItem()?.id).toBe("b");
  expect(feed.current()?.id).toBe("c");
  expect(feed.nextItem()).toBeUndefined();

  feed.previous();
  expect(feed.previousItem()?.id).toBe("a");
  expect(feed.current()?.id).toBe("b");
  expect(feed.nextItem()?.id).toBe("c");
});
