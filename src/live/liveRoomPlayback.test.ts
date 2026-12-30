import { signal } from "nsh";
import { expect, test } from "nsh/test";
import { createLiveDanmakuTimeline } from "./liveDanmakuTimeline";
import { createLiveRoomPlayback } from "./liveRoomPlayback";
import type { LiveApi, LivePreparedRoom, LiveRoomSession, LiveRoomTarget } from "./types";

const target: LiveRoomTarget = { siteId: "twitch", roomId: "100" };
const alternate = { ...target, roomId: "200" };

function sessionFor(room: LiveRoomTarget, sourceId = "first"): LiveRoomSession {
  return {
    room: { roomId: room.roomId, title: "直播间", userName: "主播", cover: "", online: 1, liveStatus: true },
    playbackUrl: `https://example.test/${room.roomId}/${sourceId}`,
    selectedQuality: "高清",
    selectedSourceId: sourceId,
    sources: [{ id: "first", label: "线路一" }, { id: "second", label: "线路二" }],
    qualities: ["高清"],
  };
}

function setup(overrides: Partial<LiveApi> = {}) {
  const closed: string[] = [];
  const remembered: (string | null)[] = [];
  const opened: string[] = [];
  const playback = createLiveRoomPlayback({
    api: {
      openRoom: async (room, _quality, sourceId) => {
        opened.push(room.roomId);
        return sessionFor(room, sourceId ?? "first");
      },
      closeRoom: (url) => closed.push(url),
      rememberSource: (_site, session) => remembered.push(session.selectedSourceId),
      ...overrides,
    },
  });
  return { playback, closed, remembered, opened };
}

const loaded = { duration: 0, size: { width: 1920, height: 1080 } };
const position = (currentTime: number) => ({ currentTime, duration: 0 });

const chat = { id: 1, ts: 0, kind: "chat", userName: "观众", text: "进球", isSelf: false };
const superChat = { ...chat, id: 2, kind: "super_chat" };

async function setupTimeline() {
  const anchor = Date.now() - 5_000;
  const { playback } = setup({ liveSegmentStartMs: () => anchor });
  const enabled = signal(true);
  const timeline = createLiveDanmakuTimeline({ playback, enabled, superChatSupported: () => true });
  await playback.open(target);
  const stream = playback.stream()!;
  stream.onLoadStart();
  stream.onLoad(loaded);
  return { playback, stream, timeline, enabled, anchor };
}

test("直播飘屏和醒目留言只在起播后接收，按实际媒体进度延迟显示", async () => {
  const { playback, stream, timeline, anchor } = await setupTimeline();
  const message = { ...chat, ts: anchor + 3_500 };
  const paidMessage = { ...superChat, ts: message.ts };
  stream.onProgress(position(0));
  stream.onProgress(position(0));
  expect(timeline.danmakuVisible()).toBe(false);
  expect(timeline.superChatVisible()).toBe(false);
  timeline.enqueue([message, paidMessage]);
  stream.onProgress(position(1));
  expect(timeline.danmakuVisible()).toBe(true);
  timeline.enqueue([message, paidMessage]);
  stream.onProgress(position(1));
  stream.onProgress(position(1));
  expect(timeline.messages()).toEqual([]);
  expect(timeline.superChatMessages()).toEqual([]);
  stream.onProgress(position(4));
  expect(timeline.messages()).toEqual([message]);
  expect(timeline.superChatMessages()).toEqual([paidMessage]);
  playback.stop();
});

test("续流时按在播分片校时，时钟不倒退、不抢发，重新加载从新锚开始", async () => {
  const anchor = Date.now() - 60_000;
  let correction = 0;
  const { playback } = setup({
    liveRemuxTimeMs: (_url, _since, elapsed) => anchor + elapsed + correction,
  });
  const timeline = createLiveDanmakuTimeline({ playback, enabled: () => true, superChatSupported: () => true });
  await playback.open(target);
  const stream = playback.stream()!;
  stream.onLoadStart();
  stream.onProgress(position(10));
  stream.onProgress(position(11));
  const message = { ...chat, ts: anchor + 2_000 };
  timeline.enqueue([message]);
  correction = -3_000;
  stream.onProgress(position(12));
  timeline.enqueue([{ ...chat, id: 3, ts: anchor + 950 }]);
  stream.onProgress(position(14.9));
  expect(timeline.messages()).toEqual([]);
  stream.onProgress(position(15));
  expect(timeline.messages()).toEqual([message]);
  const paid = { ...superChat, ts: anchor + 3_000 };
  timeline.enqueue([paid]);
  correction = 0;
  stream.onProgress(position(15));
  stream.onProgress(position(15.25));
  expect(timeline.superChatMessages()).toEqual([]);
  stream.onProgress(position(16));
  expect(timeline.superChatMessages()).toEqual([paid]);
  const times: number[] = [];
  playback.onMediaProgress((time) => times.push(time));
  correction = 20_000;
  stream.onLoadStart();
  stream.onProgress(position(8));
  stream.onProgress(position(9));
  expect(times).toEqual([anchor + 20_000, anchor + 21_000]);
  playback.stop();
});

test("直播飘屏在暂停、缓冲、关闭、仅播声音和换流后不补发旧消息", async () => {
  const { playback, stream, timeline, enabled } = await setupTimeline();
  stream.onProgress(position(0));
  stream.onProgress(position(1));
  let time = 1;
  for (const toggle of [
    playback.togglePause,
    () => stream.onBuffer({ isBuffering: !playback.buffering() }),
    () => enabled.set(!enabled()),
    playback.toggleAudioOnly,
  ]) {
    timeline.enqueue([chat, superChat]);
    toggle();
    timeline.enqueue([chat, superChat]);
    toggle();
    time += 4;
    stream.onProgress(position(time));
    expect(timeline.messages()).toEqual([]);
    expect(timeline.superChatMessages()).toEqual([]);
  }
  timeline.enqueue([chat, superChat]);
  await playback.chooseSource("second");
  playback.stream()!.onProgress(position(100));
  playback.stream()!.onProgress(position(101));
  expect(timeline.messages()).toEqual([]);
  expect(timeline.superChatMessages()).toEqual([]);
  playback.stop();
});

test("直播飘屏丢弃回退前的待发消息和晚于媒体时钟的消息", async () => {
  const { playback, stream, timeline } = await setupTimeline();
  stream.onProgress(position(10));
  stream.onProgress(position(11));
  timeline.enqueue([chat]);
  stream.onProgress(position(2));
  stream.onProgress(position(15));
  expect(timeline.messages()).toEqual([]);
  timeline.enqueue([chat]);
  timeline.enqueue([superChat]);
  stream.onProgress(position(20));
  expect(timeline.superChatMessages()).toEqual([]);
  expect(timeline.messages()).toEqual([]);
  playback.stop();
});

test("手动换线仅在新时钟推进后记忆一次，旧流回调全部失效", async () => {
  const { playback, remembered, closed } = setup();
  await playback.open(target);
  const old = playback.stream()!;
  await playback.chooseSource("second");
  const current = playback.stream()!;
  expect(closed).toEqual([old.session.playbackUrl]);
  old.onLoad(loaded);
  old.onProgress(position(1));
  old.onProgress(position(2));
  old.onBuffer({ isBuffering: true });
  old.onEnd();
  expect(playback.mediaSize()).toBe(null);
  expect(playback.mediaPosition()).toBe(null);
  expect(playback.buffering()).toBe(false);
  expect(playback.playerError()).toBe(null);
  current.onLoadStart();
  current.onLoad(loaded);
  current.onProgress(position(10));
  current.onProgress(position(10));
  expect(playback.playbackConfirmed()).toBe(false);
  expect(remembered).toEqual([]);
  current.onProgress(position(10.1));
  current.onProgress(position(10.2));
  expect(playback.playbackConfirmed()).toBe(true);
  expect(remembered).toEqual(["second"]);
  playback.stop();
  expect(closed).toEqual([old.session.playbackUrl, current.session.playbackUrl]);
});

test("未起播的中继结束不自动重连，同一地址重试后旧事件不影响新流", async () => {
  let finishRelay: (ended: boolean) => void;
  const { playback, opened, closed } = setup({
    waitForRoomEnd: () => new Promise((resolve) => { finishRelay = resolve; }),
  });
  await playback.open(target);
  const first = playback.stream()!;
  first.onLoad(loaded);
  first.onProgress(position(50));
  finishRelay!(true);
  await Promise.resolve();
  expect(playback.playerError()).toBe("本机直播中继已关闭。");
  first.onEnd();
  expect(opened).toEqual(["100"]);
  await playback.reconnect();
  expect(closed).toEqual([]);
  first.onProgress(position(51));
  expect(playback.playbackConfirmed()).toBe(false);
  expect(playback.playerError()).toBe(null);
  playback.stop();
  expect(closed).toEqual([first.session.playbackUrl]);
});

test("同一地址换流时，只有当前流的中继结束通知可以停止播放", async () => {
  const endRelay: ((ended: boolean) => void)[] = [];
  const { playback, closed } = setup({
    waitForRoomEnd: () => new Promise((resolve) => endRelay.push(resolve)),
  });
  await playback.open(target);
  await playback.reconnect();
  const current = playback.stream()!;
  expect(endRelay).toHaveLength(2);
  endRelay[0](true);
  await Promise.resolve();
  expect(playback.playerError()).toBe(null);
  expect(closed).toEqual([]);
  endRelay[1](true);
  await Promise.resolve();
  expect(playback.playerError()).toBe("本机直播中继已关闭。");
  current.onLoad(loaded);
  current.onProgress(position(2));
  expect(playback.mediaSize()).toBe(null);
  expect(playback.mediaPosition()).toBe(null);
  playback.stop();
  expect(closed).toEqual([current.session.playbackUrl]);
});

test("自然断流只重连一次，恢复未满五秒再次断流时保留手动重试", async () => {
  const { playback, opened } = setup();
  await playback.open(target);
  const first = playback.stream()!;
  first.onProgress(position(1));
  first.onProgress(position(2));
  first.onEnd();
  first.onEnd();
  expect(playback.pendingKind()).toBe("reconnect");
  expect(opened).toEqual(["100", "100"]);
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  const retried = playback.stream()!;
  expect(retried.id).not.toBe(first.id);
  retried.onProgress(position(100));
  retried.onProgress(position(104));
  retried.onEnd();
  expect(opened).toEqual(["100", "100"]);
  expect(playback.playerError()).toBe("直播播放已结束。");
  await playback.reconnect();
  expect(playback.playerError()).toBe(null);
  expect(opened).toEqual(["100", "100", "100"]);
  playback.stop();
});

test("换房后只丢弃迟到的准备凭据，不为旧房间打开中继", async () => {
  let finish: (room: LivePreparedRoom) => void;
  const discarded: string[] = [];
  const played: string[] = [];
  const { playback } = setup({
    roomPreparation: {
      prepare: async (room) => room === target
        ? new Promise((resolve) => { finish = resolve; })
        : { room: sessionFor(room).room, playbackToken: "current" },
      play: async (token, room) => {
        played.push(token);
        return sessionFor(room);
      },
      discard: (token) => discarded.push(token),
    },
  });
  const pending = playback.open(target);
  await playback.open(alternate);
  finish!({ room: sessionFor(target).room, playbackToken: "stale" });
  await pending;
  expect(played).toEqual(["current"]);
  expect(discarded).toEqual(["stale"]);
  expect(playback.currentRoom()?.roomId).toBe("200");
  playback.stop();
});

test("取流失败后重试只申请一次新凭据，保留正式房间资料且不重复写入历史", async () => {
  const played: string[] = [];
  const discarded: string[] = [];
  const history: string[] = [];
  let preparations = 0;
  const { playback } = setup({
    roomPreparation: {
      prepare: async () => ({ room: sessionFor(alternate).room, playbackToken: String(++preparations) }),
      play: async (token, room) => {
        played.push(token);
        if (token === "1") throw new Error("取流失败");
        return sessionFor(room);
      },
      discard: (token) => discarded.push(token),
    },
    recordWatch: async (_siteId, room) => { history.push(room.roomId); },
  });
  await playback.open(target);
  expect(playback.status()).toBe("request-error");
  expect(playback.requestError()).toBe("取流失败");
  expect(playback.details()).toEqual({ room: sessionFor(alternate).room });
  expect(discarded).toEqual(["1"]);

  const retry = playback.retryRequest();
  expect(playback.status()).toBe("preparing");
  expect(playback.currentRoom()?.roomId).toBe(alternate.roomId);
  await playback.retryRequest();
  await retry;
  expect(preparations).toBe(2);
  expect(played).toEqual(["1", "2"]);
  expect(discarded).toEqual(["1"]);
  expect(playback.playableUrl()).toBe(sessionFor(alternate).playbackUrl);
  expect(playback.requestError()).toBe(null);
  expect(history).toEqual([alternate.roomId]);
  playback.stop();
});

test("未开播房间重新加载时忽略重复刷新，只消费一次新凭据", async () => {
  let preparations = 0;
  const played: string[] = [];
  const { playback } = setup({
    roomPreparation: {
      prepare: async () => {
        const live = ++preparations > 1;
        return { room: { ...sessionFor(target).room, liveStatus: live }, playbackToken: live ? "live" : null };
      },
      play: async (token, room) => {
        played.push(token);
        return sessionFor(room);
      },
      discard: () => {},
    },
  });
  await playback.open(target);
  expect(playback.offline()).toBe(true);
  expect(played).toEqual([]);

  const reload = playback.reconnect();
  await playback.reconnect();
  await reload;
  expect(preparations).toBe(2);
  expect(played).toEqual(["live"]);
  expect(playback.offline()).toBe(false);
  expect(playback.playableUrl()).toBe(sessionFor(target).playbackUrl);
  playback.stop();
});

test("定时退出先卸载媒体，原生批量关闭失败时只补关当前中继一次", async () => {
  const { playback, closed } = setup({
    closeRoomsForExit: async () => { throw new Error("无法批量关闭"); },
  });
  await playback.open(target);
  const url = playback.playableUrl();
  const closing = playback.closeForExit();
  expect(playback.stream()).toBe(null);
  expect(playback.currentRoom()).toBe(null);
  expect(closed).toEqual([]);
  await closing;
  playback.stop();
  expect(closed).toEqual([url]);
});

test("定时退出收到原生关闭超时结果后不重复关闭中继", async () => {
  const { playback, closed } = setup({ closeRoomsForExit: async () => false });
  await playback.open(target);
  await playback.closeForExit();
  playback.stop();
  expect(closed).toEqual([]);
});
