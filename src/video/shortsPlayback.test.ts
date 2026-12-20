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
  resolve: (handle: { sessionId: string; url: string }) => void;
  reject: (reason: unknown) => void;
}

function harness() {
  const requests: Request[] = [];
  const closed: string[] = [];
  let pending = 0;
  let peak = 0;
  const playback = createShortsPlayback({
    open: (item) => new Promise((resolve, reject) => {
      pending += 1;
      peak = Math.max(peak, pending);
      requests.push({
        item,
        resolve: (handle) => {
          pending -= 1;
          resolve(handle);
        },
        reject: (reason) => {
          pending -= 1;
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

test("当前片优先取流，随后依次准备下一条和上一条", async () => {
  const { playback, requests, closed } = harness();
  const currentItem = card("alpha");
  const previousItem = card("beta");
  const nextItem = card("gamma");

  playback.sync(currentItem, previousItem, nextItem);
  expect(requests.map((request) => request.item.id)).toEqual(["alpha"]);
  requests[0].resolve({ sessionId: "session-alpha", url: "url-alpha" });
  await flush();
  expect(requests.map((request) => request.item.id)).toEqual(["alpha", "gamma"]);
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
  expect(requests.map((request) => request.item.id)).toEqual(["alpha", "beta"]);
  requests[1].resolve({ sessionId: "session-beta", url: "url-beta" });
  await flush();
  expect(playback.get(adjacentItem)?.url).toBe("url-beta");
  expect(requests.filter((request) => request.item.id === "beta").length).toBe(1);
  playback.dispose();
});

test("离开三槽窗口的已就绪会话立即释放，排队与在途请求不再继续占用", async () => {
  const { playback, requests, closed } = harness();
  const currentItem = card("alpha");
  const adjacentItem = card("beta");
  const queuedItem = card("gamma");
  const replacementItem = card("delta");

  playback.sync(currentItem, undefined, adjacentItem);
  requests[0].resolve({ sessionId: "session-alpha", url: "url-alpha" });
  await flush();
  playback.sync(currentItem, adjacentItem, queuedItem);
  expect(requests.map((request) => request.item.id)).toEqual(["alpha", "beta"]);

  playback.sync(replacementItem);
  expect(closed).toEqual(["session-alpha"]);
  requests[1].resolve({ sessionId: "session-beta", url: "url-beta" });
  await flush();
  expect(closed).toEqual(["session-alpha", "session-beta"]);
  expect(requests.map((request) => request.item.id)).toEqual(["alpha", "beta", "delta"]);
  expect(playback.get(currentItem)).toBeUndefined();
  expect(playback.get(adjacentItem)?.url).toBeUndefined();
  expect(playback.get(queuedItem)).toBeUndefined();

  requests[2].resolve({ sessionId: "session-delta", url: "url-delta" });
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
  expect(requests.map((request) => request.item.id)).toEqual(["original", "prefetched", "replacement"]);
  expect(peakPending()).toBe(2);
  requests[2].resolve({ sessionId: "session-replacement", url: "url-replacement" });
  await flush();
  expect(playback.get(replacementItem)?.url).toBe("url-replacement");
  expect(requests.map((request) => request.item.id)).toEqual(["original", "prefetched", "replacement"]);

  requests[1].resolve({ sessionId: "session-prefetched", url: "url-prefetched" });
  await flush();
  expect(closed).toEqual(["session-prefetched"]);
  expect(requests.map((request) => request.item.id)).toEqual(["original", "prefetched", "replacement", "trailing"]);
  playback.dispose();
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
