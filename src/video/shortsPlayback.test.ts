import { expect, test } from "nsh/test";
import type { VideoCard } from "rlive-native";
import { createShortsPlayback } from "./shortsPlayback";

function card(id: string): VideoCard {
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
  };
}

interface Request {
  item: VideoCard;
  signal: AbortSignal;
  resolve: (handle: { sessionId: string; url: string }) => void;
  reject: (reason: unknown) => void;
}

function harness() {
  const requests: Request[] = [];
  const closed: string[] = [];
  let pending = 0;
  let peak = 0;
  const playback = createShortsPlayback({
    open: (item, signal) => new Promise((resolve, reject) => {
      pending += 1;
      peak = Math.max(peak, pending);
      signal.addEventListener("abort", () => { pending -= 1; }, { once: true });
      requests.push({
        item,
        signal,
        resolve: (handle) => {
          if (!signal.aborted) pending -= 1;
          resolve(handle);
        },
        reject: (reason) => {
          if (!signal.aborted) pending -= 1;
          reject(reason);
        },
      });
    }),
    close: (sessionId) => { closed.push(sessionId); },
  });
  return { playback, requests, closed, peakPending: () => peak };
}

async function flush() {
  for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
}

test("当前片和下一条并行取流，空出名额后准备上一条", async () => {
  const { playback, requests, closed } = harness();
  const currentItem = card("alpha");
  const previousItem = card("beta");
  const nextItem = card("gamma");

  playback.sync(currentItem, previousItem, nextItem);
  expect(requests.map((request) => request.item.id)).toEqual(["alpha", "gamma"]);
  requests[0].resolve({ sessionId: "session-alpha", url: "url-alpha" });
  await flush();
  expect(requests.map((request) => request.item.id)).toEqual(["alpha", "gamma", "beta"]);
  requests[1].resolve({ sessionId: "session-gamma", url: "url-gamma" });
  await flush();
  expect(requests.map((request) => request.item.id)).toEqual(["alpha", "gamma", "beta"]);
  requests[2].resolve({ sessionId: "session-beta", url: "url-beta" });
  await flush();

  expect(playback.get(currentItem)?.url).toBe("url-alpha");
  expect(playback.get(previousItem)?.url).toBe("url-beta");
  expect(playback.get(nextItem)?.url).toBe("url-gamma");
  playback.sync(currentItem, previousItem, nextItem);
  expect(requests.length).toBe(3);

  playback.dispose();
  expect(closed).toEqual(["session-alpha", "session-gamma", "session-beta"]);
});

test("相邻片在途时升为当前片不会重复取流", async () => {
  const { playback, requests } = harness();
  const currentItem = card("alpha");
  const adjacentItem = card("beta");
  const upcomingItem = card("gamma");

  playback.sync(currentItem, undefined, adjacentItem);
  requests[0].resolve({ sessionId: "session-alpha", url: "url-alpha" });
  await flush();
  expect(requests.map((request) => request.item.id)).toEqual(["alpha", "beta"]);

  playback.sync(adjacentItem, currentItem, upcomingItem);
  expect(requests.map((request) => request.item.id)).toEqual(["alpha", "beta", "gamma"]);
  requests[1].resolve({ sessionId: "session-beta", url: "url-beta" });
  await flush();
  expect(playback.get(adjacentItem)?.url).toBe("url-beta");
  expect(requests.filter((request) => request.item.id === "beta").length).toBe(1);
  playback.dispose();
});

test("离开预取窗口立即释放会话并取消在途请求，排队项不再取流", async () => {
  const { playback, requests, closed } = harness();
  const currentItem = card("alpha");
  const adjacentItem = card("beta");
  const queuedItem = card("gamma");
  const replacementItem = card("delta");

  playback.sync(currentItem, undefined, adjacentItem);
  requests[0].resolve({ sessionId: "session-alpha", url: "url-alpha" });
  await flush();
  playback.sync(currentItem, adjacentItem, queuedItem, card("skipped"));
  expect(requests.map((request) => request.item.id)).toEqual(["alpha", "beta", "gamma"]);

  playback.sync(replacementItem);
  expect(closed).toEqual(["session-alpha"]);
  expect(requests[1].signal.aborted).toBe(true);
  expect(requests[2].signal.aborted).toBe(true);
  requests[2].reject("已取消");
  requests[1].resolve({ sessionId: "session-beta", url: "url-beta" });
  await flush();
  expect(closed).toEqual(["session-alpha", "session-beta"]);
  expect(requests.map((request) => request.item.id)).toEqual(["alpha", "beta", "gamma", "delta"]);
  expect(playback.get(currentItem)).toBeUndefined();
  expect(playback.get(adjacentItem)?.url).toBeUndefined();
  expect(playback.get(queuedItem)).toBeUndefined();

  requests[3].resolve({ sessionId: "session-delta", url: "url-delta" });
  await flush();
  expect(playback.get(replacementItem)?.url).toBe("url-delta");
  playback.dispose();
  expect(closed).toEqual(["session-alpha", "session-beta", "session-delta"]);
});

test("新当前片抢占旧预取的在途名额，峰值不超过两个", async () => {
  const { playback, requests, closed, peakPending } = harness();
  const originalItem = card("original");
  const prefetchedItem = card("prefetched");
  const replacementItem = card("replacement");
  const trailingItem = card("trailing");

  playback.sync(originalItem, undefined, prefetchedItem);
  requests[0].resolve({ sessionId: "session-original", url: "url-original" });
  await flush();
  expect(requests.map((request) => request.item.id)).toEqual(["original", "prefetched"]);

  playback.sync(replacementItem, originalItem, trailingItem);
  expect(requests.map((request) => request.item.id)).toEqual(["original", "prefetched", "replacement", "trailing"]);
  expect(requests[1].signal.aborted).toBe(true);
  expect(peakPending()).toBe(2);
  requests[2].resolve({ sessionId: "session-replacement", url: "url-replacement" });
  await flush();
  expect(playback.get(replacementItem)?.url).toBe("url-replacement");
  expect(requests.length).toBe(4);

  requests[1].resolve({ sessionId: "session-prefetched", url: "url-prefetched" });
  await flush();
  expect(closed).toEqual(["session-prefetched"]);
  expect(requests.map((request) => request.item.id)).toEqual(["original", "prefetched", "replacement", "trailing"]);
  playback.dispose();
});

test("两路均未完成时，连续滑动保留新当前片并立即为同向邻片腾出名额", async () => {
  const { playback, requests, peakPending } = harness();
  const items = ["a", "b", "c", "d", "e", "f"].map(card);
  for (let index = 0; index < 4; index += 1) {
    playback.sync(items[index], items[index - 1], items[index + 1], items[index + 2]);
    expect(requests[index].signal.aborted).toBe(false);
    expect(requests[index + 1].item).toBe(items[index + 1]);
    if (index > 0) expect(requests[index - 1].signal.aborted).toBe(true);
  }
  expect(requests.map((request) => request.item.id)).toEqual(["a", "b", "c", "d", "e"]);
  requests[3].resolve({ sessionId: "d", url: "url-d" });
  await flush();
  expect(requests[5].item.id).toBe("f");
  expect(peakPending()).toBe(2);
  playback.dispose();
});

test("快滑持续推进预取窗口，回滑忽略同一条视频已取消的旧结果", async () => {
  const { playback, requests, closed, peakPending } = harness();
  const [first, second, third, fourth, fifth] = ["a", "b", "c", "d", "e"].map(card);
  playback.sync(first, undefined, second, third);
  requests[1].resolve({ sessionId: "b", url: "url-b" });
  await flush();
  expect(requests.map((request) => request.item.id)).toEqual(["a", "b", "c"]);
  playback.sync(second, first, third, fourth);
  requests[2].resolve({ sessionId: "c", url: "url-c" });
  await flush();
  playback.sync(third, second, fourth, fifth);
  expect(playback.get(third)?.url).toBe("url-c");
  expect(requests[0].signal.aborted).toBe(true);
  expect(requests.map((request) => request.item.id)).toEqual(["a", "b", "c", "d", "e"]);
  playback.sync(second, first, third, undefined, -1);
  expect(playback.get(second)?.url).toBe("url-b");
  expect(requests[3].signal.aborted).toBe(true);
  expect(requests[4].signal.aborted).toBe(true);
  expect(requests[5].item.id).toBe("a");
  requests[0].resolve({ sessionId: "old-a", url: "old-url-a" });
  await flush();
  expect(closed).toEqual(["old-a"]);
  expect(playback.get(first)?.url).toBeUndefined();
  requests[5].resolve({ sessionId: "a", url: "url-a" });
  await flush();
  expect(playback.get(first)?.url).toBe("url-a");
  expect(peakPending()).toBe(2);
  playback.dispose();
});

test("回滑先取当前片和上一条，当前片重试不等待两路预取", async () => {
  const { playback, requests, peakPending } = harness();
  const [first, second, third, fourth] = ["a", "b", "c", "d"].map(card);
  playback.sync(third, second, fourth, first, -1);
  expect(requests.map((request) => request.item.id)).toEqual(["c", "b"]);
  requests[0].reject("失败");
  await flush();
  expect(requests.length).toBe(3);
  playback.retry(third);
  expect(requests[2].signal.aborted).toBe(true);
  expect(requests[3].item.id).toBe("c");
  expect(peakPending()).toBe(2);
  playback.dispose();
  expect(requests[1].signal.aborted).toBe(true);
  expect(requests[3].signal.aborted).toBe(true);
});

test("预取失败不覆盖当前片，升为当前片时自动重试一次", async () => {
  const { playback, requests } = harness();
  const currentItem = card("alpha");
  const adjacentItem = card("beta");

  playback.sync(currentItem, undefined, adjacentItem);
  requests[0].resolve({ sessionId: "session-alpha", url: "url-alpha" });
  await flush();
  requests[1].reject("预取失败");
  await flush();
  expect(playback.get(currentItem)?.url).toBe("url-alpha");
  expect(playback.get(currentItem)?.error).toBeUndefined();
  expect(playback.get(adjacentItem)?.error).toBe("预取失败");

  playback.sync(adjacentItem, currentItem);
  expect(requests.map((request) => request.item.id)).toEqual(["alpha", "beta", "beta"]);
  requests[2].reject("当前片失败");
  await flush();
  expect(playback.get(adjacentItem)?.error).toBe("当前片失败");

  playback.sync(adjacentItem, currentItem);
  expect(requests.filter((request) => request.item.id === "beta").length).toBe(2);
  playback.retry(adjacentItem);
  expect(requests.filter((request) => request.item.id === "beta").length).toBe(3);
  requests[3].resolve({ sessionId: "session-beta", url: "url-beta" });
  await flush();
  expect(playback.get(adjacentItem)?.url).toBe("url-beta");
  expect(playback.get(adjacentItem)?.error).toBeUndefined();
  playback.dispose();
});

test("手动重试会替换已就绪会话，同一视频的新对象复用会话", async () => {
  const { playback, requests, closed } = harness();
  const currentItem = card("alpha");

  playback.sync(currentItem);
  requests[0].resolve({ sessionId: "old", url: "old-url" });
  await flush();
  playback.sync({ ...currentItem });
  expect(requests.length).toBe(1);
  expect(playback.get(currentItem)?.url).toBe("old-url");

  playback.retry(currentItem);
  expect(closed).toEqual(["old"]);
  expect(requests.length).toBe(2);
  requests[1].resolve({ sessionId: "new", url: "new-url" });
  await flush();
  expect(playback.get(currentItem)?.url).toBe("new-url");
  playback.dispose();
  expect(closed).toEqual(["old", "new"]);
});

test("仅 B 站 UGC 进入取流，销毁后关闭已就绪和迟到的会话", async () => {
  const { playback, requests, closed } = harness();
  const currentItem = card("alpha");
  const adjacentItem = card("beta");

  playback.sync({ ...currentItem, siteId: "acfun" });
  expect(requests.length).toBe(0);
  playback.sync(currentItem, undefined, adjacentItem);
  requests[0].resolve({ sessionId: "session-alpha", url: "url-alpha" });
  await flush();
  playback.dispose();
  expect(closed).toEqual(["session-alpha"]);

  requests[1].resolve({ sessionId: "session-beta", url: "url-beta" });
  await flush();
  expect(closed).toEqual(["session-alpha", "session-beta"]);
  expect(playback.get(currentItem)).toBeUndefined();
  expect(playback.get(adjacentItem)).toBeUndefined();

  playback.sync(adjacentItem, currentItem);
  playback.retry(adjacentItem);
  expect(requests.length).toBe(2);
});
