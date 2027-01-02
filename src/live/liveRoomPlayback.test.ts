import { signal } from "nsh";
import { expect, test } from "nsh/test";
import { createLiveDanmakuTimeline } from "./liveDanmakuTimeline";
import { normalizeLiveRoomError } from "./liveModel";
import { createLiveRoomPlayback } from "./liveRoomPlayback";
import type { LiveApi, LivePreparedRoom, LiveRoomSession, LiveRoomTarget } from "./types";

const target: LiveRoomTarget = { siteId: "twitch", roomId: "100" };
const alternate = { ...target, roomId: "200" };
const bilibili: LiveRoomTarget = { siteId: "bilibili", roomId: "300" };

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
  const opened: string[] = [];
  const playback = createLiveRoomPlayback({
    api: {
      openRoom: async (room, _quality, sourceId) => {
        opened.push(room.roomId);
        return sessionFor(room, sourceId ?? "first");
      },
      closeRoom: (url) => closed.push(url),
      ...overrides,
    },
  });
  return { playback, closed, opened };
}

const loaded = { duration: 0, size: { width: 1920, height: 1080 } };
const position = (currentTime: number) => ({ currentTime, duration: 0 });

async function setupStartupFallback(overrides: Partial<LiveApi> = {}, initialRoom = bilibili) {
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const result = setup({
    roomPreparation: {
      prepare: async (room) => ({ room: sessionFor(room).room, playbackToken: "prepared" }),
      play: async (_token, room) => ({
        ...sessionFor(room, room.siteId === "bilibili" ? "fmp4" : "second"),
        startupFallback: true,
      }),
      discard: () => {},
    },
    openRoom: async (...args) => {
      requests.push(args);
      return sessionFor(args[0], args[2] ?? "ts");
    },
    ...overrides,
  });
  await result.playback.open(initialRoom);
  const first = result.playback.stream()!;
  first.onLoadStart();
  return { ...result, first, requests };
}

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

test("直播飘屏在暂停和缓冲时保留会话，换流后等待新时钟推进", async () => {
  const { playback, stream, timeline, anchor } = await setupTimeline();
  stream.onProgress(position(0));
  expect(timeline.danmakuReady()).toBe(false);
  stream.onProgress(position(1));
  const generation = timeline.generation();
  timeline.enqueue([{ ...chat, ts: anchor + 1_500 }]);
  stream.onProgress(position(2));
  expect(timeline.messages().length).toBe(1);
  playback.togglePause();
  expect(timeline.danmakuReady()).toBe(true);
  expect(timeline.playing()).toBe(false);
  expect(timeline.messages()).toEqual([]);
  stream.onBuffer({ isBuffering: true });
  playback.togglePause();
  expect(timeline.danmakuReady()).toBe(true);
  expect(timeline.playing()).toBe(false);
  stream.onBuffer({ isBuffering: false });
  expect(timeline.playing()).toBe(true);
  expect(timeline.generation()).toBe(generation);
  expect(timeline.positionMs()).toBe(2_000);
  expect(timeline.messages()).toEqual([]);
  await playback.chooseSource("second");
  const next = playback.stream()!;
  next.onProgress(position(5));
  stream.onProgress(position(20));
  expect(timeline.danmakuReady()).toBe(false);
  expect(timeline.generation()).toBe(generation + 1);
  expect(timeline.positionMs()).toBe(5_000);
  next.onProgress(position(5.25));
  expect(timeline.danmakuReady()).toBe(true);
  expect(timeline.messages()).toEqual([]);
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

test("手动换线仅在新时钟推进后确认起播，旧流回调全部失效", async () => {
  const { playback, closed } = setup();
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
  current.onProgress(position(10.1));
  current.onProgress(position(10.2));
  expect(playback.playbackConfirmed()).toBe(true);
  playback.stop();
  expect(closed).toEqual([old.session.playbackUrl, current.session.playbackUrl]);
});

test("手动换线起播后重连保留当前线路，离房后立即重进同房恢复默认首线", async () => {
  const { playback } = setup();
  await playback.open(target);
  expect(playback.session()?.selectedSourceId).toBe("first");
  await playback.chooseSource("second");
  const switched = playback.stream()!;
  expect(switched.session.selectedSourceId).toBe("second");
  switched.onProgress(position(1));
  switched.onProgress(position(2));
  expect(playback.playbackConfirmed()).toBe(true);

  await playback.reconnect();
  expect(playback.stream()?.id).not.toBe(switched.id);
  expect(playback.session()?.selectedSourceId).toBe("second");
  playback.stop();
  await playback.open(target);
  expect(playback.session()?.selectedSourceId).toBe("first");
  playback.stop();
});

function directSession(room: LiveRoomTarget, quality = "高清"): LiveRoomSession {
  return {
    ...sessionFor(room, "flv"),
    playbackUrl: "direct-token-" + quality,
    selectedQuality: quality,
    directProtocol: "flv",
    hlsSourceId: "fmp4",
  };
}

function directHlsSession(room: LiveRoomTarget, sourceId?: string | null, quality = "高清"): LiveRoomSession {
  return {
    ...sessionFor(room, sourceId ?? "fmp4"),
    playbackUrl: `direct-hls-token-${quality}-${sourceId ?? "auto"}`,
    selectedQuality: quality,
    directProtocol: "hls",
    directHlsSourcePinned: sourceId != null,
    preferFmp4: sourceId == null,
  };
}

function setupDirectFlv(overrides: Partial<LiveApi> = {}) {
  return setupStartupFallback({
    roomPreparation: {
      prepare: async (room) => ({ room: sessionFor(room).room, playbackToken: "prepared" }),
      play: async (_token, room) => directSession(room),
      discard: () => {},
    },
    ...overrides,
  });
}

test("非 B 站直连不启用 TS 追赶，断流同档同线切到中继，停钟不循环", async () => {
  for (const siteId of ["douyu", "huya", "acfun", "douyin", "twitch", "youtube"] as const) {
    const room = { ...target, siteId };
    const protocol = siteId === "douyu" || siteId === "huya" || siteId === "acfun" ? "flv" : "hls";
    const requests: Parameters<LiveApi["openRoom"]>[] = [];
    const { playback, closed } = setup({
      openRoom: async (...args) => {
        const session = sessionFor(room, "second");
        if (!args[1]) return { ...session, directProtocol: protocol, playbackUrl: "direct-token" };
        requests.push(args);
        return session;
      },
    });
    await playback.open(room);
    const first = playback.stream()!;
    first.onProgress(position(1));
    first.onProgress({ ...position(2), cacheAheadSeconds: 8 });
    expect(playback.rate()).toBe(1);
    expect(playback.captionUrl()).toBe(null);
    playback.togglePause();
    if (protocol === "flv") first.onEnd();
    else first.onError({ message: "直连媒体解码失败" });
    expect(requests).toEqual([]);
    playback.togglePause();
    for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
    expect(closed).toEqual(["direct-token"]);
    const relay = playback.stream()!;
    relay.onProgress(position(0));
    expect(playback.playbackConfirmed()).toBe(false);
    relay.onProgress(position(1));
    expect(playback.playbackConfirmed()).toBe(true);
    relay.onStallTimeout!();
    expect(playback.stream()).toBe(null);
    expect(requests).toEqual([[room, "高清", "second", false, "relay"]]);
    playback.stop();
  }
});

test("非 B 站手选线路可往返，失败保留旧流，回退同线中继后重新确认起播", async () => {
  const room: LiveRoomTarget = { siteId: "douyu", roomId: "100" };
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const { playback } = setup({
    openRoom: async (...args) => {
      const [, quality, sourceId, , route] = args;
      if (quality) requests.push(args);
      if (sourceId === "gone") throw new Error("线路已失效");
      const session = sessionFor(room, sourceId ?? "first");
      if (route === "relay") return session;
      return { ...session, directProtocol: "flv", playbackUrl: "direct-" + session.selectedSourceId };
    },
  });
  await playback.open(room);
  const first = playback.stream()!;
  await playback.chooseSource("gone");
  expect(playback.stream()).toBe(first);
  await playback.chooseSource("second");
  const second = playback.stream()!;
  second.onProgress(position(0));
  second.onProgress(position(1));
  expect(playback.session()?.selectedSourceId).toBe("second");
  expect(playback.playbackConfirmed()).toBe(true);
  await playback.chooseSource("first");
  playback.stream()!.onStartupTimeout!();
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  playback.stream()!.onProgress(position(0));
  expect(playback.playbackConfirmed()).toBe(false);
  playback.stream()!.onProgress(position(1));
  expect(playback.playbackConfirmed()).toBe(true);
  expect(playback.session()?.selectedSourceId).toBe("first");
  expect(requests).toEqual([
    [room, "高清", "gone", false, "preferDirect"],
    [room, "高清", "second", false, "preferDirect"],
    [room, "高清", "first", false, "preferDirect"],
    [room, "高清", "first", false, "relay"],
  ]);
  playback.stop();
});

test("抖音手选使用原菜单，轮换后采用新 ID，自动回退严格使用同档 HLS", async () => {
  const room: LiveRoomTarget = { siteId: "douyin", roomId: "100" };
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const lines = (id: string): LiveRoomSession["sources"] => [
    { id: "hls", label: "线路1", protocol: "hls" },
    { id, label: "FLV 直连", protocol: "flv", flvDirect: true },
  ];
  const { playback } = setup({
    openRoom: async (...args) => {
      const route = args[4];
      if (route) requests.push(args);
      const flv = route === "switchDirect";
      return {
        ...sessionFor(room, flv ? "new" : "hls"),
        sources: lines(route ? "new" : "old"),
        directProtocol: flv ? "flv" : route === "relay" ? undefined : "hls",
        hlsSourceId: flv ? "hls" : undefined,
      };
    },
  });
  await playback.open(room);
  await playback.chooseSource("old");
  const direct = playback.stream()!;
  direct.onProgress(position(0));
  expect(playback.playbackConfirmed()).toBe(false);
  direct.onProgress(position(1));
  expect(playback.playbackConfirmed()).toBe(true);
  expect(playback.session()?.selectedSourceId).toBe("new");
  direct.onEnd();
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  playback.stream()!.onEnd();
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(requests).toEqual([
    [room, "高清", "old", false, "switchDirect", lines("old")],
    [room, "高清", "hls", false, "directHls"],
    [room, "高清", "hls", false, "relay"],
  ]);
  playback.stop();
});

for (const [siteId, protocol, hlsFormat] of [
  ["bilibili", "flv"], ["bilibili", "hls", "ts"], ["bilibili", "hls", "fmp4"],
  ["douyin", "flv"], ["douyin", "hls"], ["douyu", "flv"], ["huya", "flv"],
  ["acfun", "flv"], ["twitch", "hls"], ["youtube", "hls"],
] as const) {
  test(siteId + " " + (hlsFormat ?? protocol) + " 直连刷新失败保留原流，重试允许同格式轮换且不锁线", async () => {
    const room = { ...target, siteId };
    const sources: LiveRoomSession["sources"] = siteId === "bilibili" ? [
      { id: "hls", label: "线路1", hlsFormat: hlsFormat ?? "ts" },
      { id: "flv", label: "FLV 直连", flvDirect: true },
    ] : [{ id: protocol, label: "线路1", protocol }];
    const requests: Parameters<LiveApi["openRoom"]>[] = [];
    const { playback, closed } = setup({
      openRoom: async (...args) => {
        const initial = {
          ...sessionFor(room, protocol), sources, directProtocol: protocol,
          hlsSourceId: protocol === "flv" && (siteId === "douyin" || siteId === "bilibili") ? "hls" : null,
          playbackUrl: "first-token",
        };
        if (!args[1]) return initial;
        requests.push(args);
        if (requests.length === 1) throw new Error("线路已下线");
        return {
          ...initial, selectedSourceId: "new", playbackUrl: "new-token",
          directHlsSourcePinned: siteId === "bilibili" && protocol === "hls",
          sources: sources.map((line) => line.id === protocol ? { ...line, id: "new" } : line),
        };
      },
    });
    await playback.open(room);
    const original = playback.stream()!;
    original.onProgress(position(0));
    original.onProgress(position(1));
    await playback.reconnect();
    expect(playback.playerError()).toBe(null);
    expect(playback.sourceError()).toBe("线路已下线");
    expect(playback.stream()).toBe(original);
    original.onProgress(position(2));
    expect(playback.mediaPosition()).toBe(2);
    expect(playback.playbackConfirmed()).toBe(true);
    expect(closed).toEqual([]);
    await playback.retrySource();
    const refresh = [room, "高清", protocol, false, "switchDirect", sources];
    expect(requests).toEqual([refresh, refresh]);
    expect(playback.sourceError()).toBe(undefined);
    expect(playback.session()?.selectedSourceId).toBe("new");
    expect(!!playback.session()?.directHlsSourcePinned).toBe(false);
    expect(closed).toEqual(["first-token"]);
    expect(playback.playbackConfirmed()).toBe(false);
    playback.stream()!.onProgress(position(0));
    playback.stream()!.onProgress(position(1));
    expect(playback.playbackConfirmed()).toBe(true);
    playback.stop();
  });
}

test("非 B 站启用字幕后进房与换档都要求中继", async () => {
  const room: LiveRoomTarget = { siteId: "douyin", roomId: "100" };
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  let required = false;
  const { playback } = setup({
    roomPreparation: {
      prepare: async () => ({ room: sessionFor(room).room, playbackToken: "prepared" }),
      play: async (_token, target, requireRelay) => {
        required = requireRelay === true;
        return sessionFor(target);
      },
      discard: () => {},
    },
    openRoom: async (...args) => {
      requests.push(args);
      return { ...sessionFor(room), selectedQuality: "原画" };
    },
  });
  playback.bindCaptions(() => true);
  await playback.open(room);
  expect(required).toBe(true);
  await playback.chooseQuality("原画");
  expect(requests).toEqual([[room, "原画", null, false, "relay"]]);
  playback.stop();
});

test("TS 直连仅在媒体时钟推进且缓存充足时追赶，不查中继", async () => {
  const { playback } = setup({
    openRoom: async (room) => directHlsSession(room, "ts"),
    liveRemuxAheadMs: () => { throw new Error("不应查询中继"); },
  });
  await playback.open(bilibili);
  const stream = playback.stream()!;
  const progress = (time: number, cacheAheadSeconds?: number) =>
    stream.onProgress({ ...position(time), cacheAheadSeconds });
  expect(stream.startupTimeoutMs).toBe(20_000);
  progress(4, 8);
  progress(4, 8);
  expect(playback.playbackConfirmed()).toBe(false);
  expect(playback.rate()).toBe(1);
  progress(5, 5.99);
  expect(playback.rate()).toBe(1);
  progress(6, 6);
  progress(7, 3.5);
  expect(playback.rate()).toBe(1.05);
  progress(8, 3.49);
  expect(playback.rate()).toBe(1);
  progress(9, 7);
  progress(10);
  expect(playback.rate()).toBe(1);
  progress(11, 7);
  stream.onBuffer({ isBuffering: true });
  expect(playback.rate()).toBe(1);
  stream.onBuffer({ isBuffering: false });
  progress(12, 7);
  expect(playback.rate()).toBe(1.05);
  playback.togglePause();
  playback.togglePause();
  expect(playback.rate()).toBe(1);
  progress(13, 7);
  progress(1, 7);
  expect(playback.rate()).toBe(1);
  playback.stop();
});

test("fMP4 直连起播前直接回退，起播后先刷新同线一次再切中继", async () => {
  for (const started of [false, true]) {
    const requests: Parameters<LiveApi["openRoom"]>[] = [];
    const stages: string[] = [];
    const { playback } = setup({
      liveStage: (phase) => stages.push(phase),
      openRoom: async (...args) => {
        if (!args[4]) return directHlsSession(args[0]);
        requests.push(args);
        return args[4] === "directHls"
          ? { ...directHlsSession(args[0], args[2], args[1] ?? "高清"), preferFmp4: true }
          : sessionFor(args[0], "ts");
      },
    });
    await playback.open(bilibili);
    const stream = playback.stream()!;
    expect(stream.startupTimeoutMs).toBe(8_000);
    expect(stream.stallTimeoutMs).toBe(20_000);
    stream.onLoad(loaded);
    stream.onProgress(position(1));
    stream.onProgress({ ...position(started ? 2 : 1), cacheAheadSeconds: 9 });
    expect(playback.rate()).toBe(1);
    stream.onStartupTimeout!();
    if (started) {
      expect(requests).toHaveLength(0);
      stream.onStallTimeout!();
      for (let turn = 0; turn < 10; turn++) await Promise.resolve();
      const retry = playback.stream()!;
      expect(requests).toEqual([[bilibili, "高清", "fmp4", true, "directHls"]]);
      expect(retry.session.directProtocol).toBe("hls");
      expect(retry.session.directHlsSourcePinned).toBe(false);
      retry.onLoad(loaded);
      retry.onProgress(position(0));
      retry.onProgress(position(1));
      retry.onStallTimeout!();
    }
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    expect(requests).toEqual(started
      ? [
          [bilibili, "高清", "fmp4", true, "directHls"],
          [bilibili, "高清", null, false, "relayHls"],
        ]
      : [[bilibili, "高清", null, false, "relayHls"]]);
    expect(playback.stream()!.startupTimeoutMs).toBe(20_000);
    expect(playback.playbackConfirmed()).toBe(false);
    expect(stages.filter((phase) => phase === "hls-reconnect")).toHaveLength(started ? 1 : 0);
    expect(stages.filter((phase) => phase === "direct-hls-fallback")).toHaveLength(1);
    playback.stop();
  }
});

test("fMP4 同线刷新失败立即回退中继，网络补试不再重复刷新直连", async () => {
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const resumes: (() => void)[] = [];
  let relayAttempt = 0;
  const closed: string[] = [];
  const playback = createLiveRoomPlayback({
    api: {
      roomPreparation: {
        prepare: async (room) => ({ room: sessionFor(room).room, playbackToken: "prepared" }),
        play: async (_token, room) => directHlsSession(room),
        discard: () => {},
      },
      openRoom: async (...args) => {
        requests.push(args);
        if (args[4] === "directHls") throw new Error("同线刷新失败");
        if (relayAttempt++ === 0) {
          throw normalizeLiveRoomError(new Error("RLIVE_BILIBILI_NETWORK: 打开直播间失败。请检查网络或代理后重试。"));
        }
        return sessionFor(args[0], "ts");
      },
      closeRoom: (url) => closed.push(url),
    },
    scheduleRetry(run) {
      resumes.push(run);
      return () => {};
    },
  });
  await playback.open(bilibili);
  const first = playback.stream()!;
  first.onLoad(loaded);
  first.onProgress(position(0));
  first.onProgress(position(1));
  first.onStallTimeout!();
  for (let turn = 0; turn < 10 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(requests).toEqual([
    [bilibili, "高清", "fmp4", true, "directHls"],
    [bilibili, "高清", null, false, "relayHls"],
  ]);
  expect(resumes).toHaveLength(1);
  resumes[0]();
  for (let turn = 0; turn < 10 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(requests).toEqual([
    [bilibili, "高清", "fmp4", true, "directHls"],
    [bilibili, "高清", null, false, "relayHls"],
    [bilibili, "高清", null, false, "relayHls"],
  ]);
  expect(playback.stream()!.session.directProtocol).toBe(undefined);
  expect(playback.playerError()).toBe(null);
  expect(closed).toEqual([first.session.playbackUrl]);
  playback.stop();
});

test("直连刷新后尚未起播即失败，仍延续原播放的网络退避预算", async () => {
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const resumes: (() => void)[] = [];
  let relayAttempt = 0;
  const playback = createLiveRoomPlayback({
    api: {
      openRoom: async (...args) => {
        if (!args[4]) return directHlsSession(args[0]);
        requests.push(args);
        if (args[4] === "directHls") {
          return { ...directHlsSession(args[0], args[2], args[1] ?? "高清"), preferFmp4: true };
        }
        if (relayAttempt++ === 0) throw networkError();
        return sessionFor(args[0], "ts");
      },
      closeRoom: () => {},
    },
    scheduleRetry(run) {
      resumes.push(run);
      return () => {};
    },
  });
  await playback.open(bilibili);
  const first = playback.stream()!;
  first.onProgress(position(0));
  first.onProgress(position(1));
  first.onStallTimeout!();
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  expect(requests).toEqual([[bilibili, "高清", "fmp4", true, "directHls"]]);
  expect(playback.playerError()).toBe(null);
  playback.stream()!.onEnd();
  for (let turn = 0; turn < 10 && !resumes.length; turn++) await Promise.resolve();
  expect(resumes).toHaveLength(1);
  resumes[0]();
  for (let turn = 0; turn < 10 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(requests).toEqual([
    [bilibili, "高清", "fmp4", true, "directHls"],
    [bilibili, "高清", null, false, "relayHls"],
    [bilibili, "高清", null, false, "relayHls"],
  ]);
  expect(playback.session()?.directProtocol).toBe(undefined);
  expect(playback.playerError()).toBe(null);
  playback.stop();
});

test("手动 fMP4 直连刷新携带原线路菜单，轮换后跟随新 ID 并保持锁线", async () => {
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const sources: LiveRoomSession["sources"] = [
    { id: "first", label: "线路1", hlsFormat: "fmp4" },
    { id: "second", label: "线路2", hlsFormat: "fmp4" },
  ];
  const updated = [
    { id: "replacement", label: "线路1", hlsFormat: "fmp4" as const },
    sources[1],
  ];
  const { playback } = setup({
    openRoom: async (...args) => {
      if (!args[4]) {
        return {
          ...directHlsSession(args[0], "first"),
          sources,
          preferFmp4: true,
          directHlsSourcePinned: true,
        };
      }
      requests.push(args);
      return {
        ...directHlsSession(args[0], "replacement", args[1] ?? "高清"),
        sources: updated,
        preferFmp4: true,
        directHlsSourcePinned: true,
      };
    },
  });
  await playback.open(bilibili);
  const first = playback.stream()!;
  first.onLoad(loaded);
  first.onProgress(position(0));
  first.onProgress(position(1));
  first.onStallTimeout!();
  for (let turn = 0; turn < 10 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(requests).toEqual([
    [bilibili, "高清", "first", true, "directHls", sources],
  ]);
  expect(playback.session()?.selectedSourceId).toBe("replacement");
  expect(playback.stream()!.session.directHlsSourcePinned).toBe(true);
  playback.stop();
});

test("锁线 fMP4 刷新已取得同档同线中继时直接复用，离房才关闭", async () => {
  const sources: LiveRoomSession["sources"] = [{ id: "first", label: "线路1", hlsFormat: "fmp4" }];
  const relay = { ...sessionFor(bilibili), sources, preferFmp4: true };
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const { playback, closed } = setup({
    openRoom: async (...args) => {
      if (!args[4]) return { ...directHlsSession(bilibili, "first"), sources, preferFmp4: true };
      requests.push(args);
      return relay;
    },
  });
  await playback.open(bilibili);
  const first = playback.stream()!;
  first.onProgress(position(0));
  first.onProgress(position(1));
  first.onEnd();
  for (let turn = 0; turn < 10 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(requests).toEqual([[bilibili, "高清", "first", true, "directHls", sources]]);
  expect(playback.stream()?.session.playbackUrl).toBe(relay.playbackUrl);
  expect(playback.playbackConfirmed()).toBe(false);
  expect(closed).toEqual([first.session.playbackUrl]);
  playback.stop();
  expect(closed).toEqual([first.session.playbackUrl, relay.playbackUrl]);
});

test("fMP4 同线刷新确认下播后不再请求中继", async () => {
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const { playback } = setup({
    openRoom: async (...args) => {
      if (!args[4]) return directHlsSession(bilibili);
      requests.push(args);
      const session = sessionFor(bilibili);
      return { ...session, playbackUrl: null, room: { ...session.room, liveStatus: false } };
    },
  });
  await playback.open(bilibili);
  const first = playback.stream()!;
  first.onProgress(position(0));
  first.onProgress(position(1));
  first.onEnd();
  for (let turn = 0; turn < 10 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(requests).toEqual([[bilibili, "高清", "fmp4", true, "directHls"]]);
  expect(playback.pendingKind()).toBe(null);
  expect(playback.stream()).toBe(null);
  expect(!!playback.playerError()).toBe(true);
  playback.stop();
});

test("自动 fMP4 刷新轮换 CDN 后不锁线，直接回退中继", async () => {
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const { playback, closed } = setup({
    openRoom: async (...args) => {
      if (!args[4]) return directHlsSession(args[0]);
      requests.push(args);
      return args[4] === "directHls"
        ? { ...directHlsSession(args[0], "replacement", args[1] ?? "高清"), preferFmp4: true }
        : sessionFor(args[0], "ts");
    },
  });
  await playback.open(bilibili);
  const first = playback.stream()!;
  first.onProgress(position(0));
  first.onProgress(position(1));
  first.onStallTimeout!();
  for (let turn = 0; turn < 10 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(requests).toEqual([
    [bilibili, "高清", "fmp4", true, "directHls"],
    [bilibili, "高清", null, false, "relayHls"],
  ]);
  expect(playback.session()?.directProtocol).toBe(undefined);
  expect(closed).toEqual([first.session.playbackUrl, directHlsSession(bilibili, "replacement").playbackUrl]);
  playback.stop();
});

test("手动 fMP4 刷新返回轮换线路后开启字幕，中继使用新 ID 并关闭迟到句柄", async () => {
  const enabled = signal(false);
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const sources: LiveRoomSession["sources"] = [
    { id: "first", label: "线路1", hlsFormat: "fmp4" },
    { id: "second", label: "线路2", hlsFormat: "fmp4" },
  ];
  const updated = [
    { id: "replacement", label: "线路1", hlsFormat: "fmp4" as const },
    sources[1],
  ];
  const { playback, closed } = setup({
    openRoom: async (...args) => {
      if (!args[4]) {
        return {
          ...directHlsSession(args[0], "first"),
          sources,
          preferFmp4: true,
          directHlsSourcePinned: true,
        };
      }
      requests.push(args);
      if (args[4] === "directHls") {
        enabled.set(true);
        return {
          ...directHlsSession(args[0], "replacement"),
          sources: updated,
          preferFmp4: true,
          directHlsSourcePinned: true,
        };
      }
      return sessionFor(args[0], args[2] ?? "ts");
    },
  });
  playback.bindCaptions(enabled);
  await playback.open(bilibili);
  const first = playback.stream()!;
  first.onProgress(position(0));
  first.onProgress(position(1));
  first.onStallTimeout!();
  for (let turn = 0; turn < 10 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(requests).toEqual([
    [bilibili, "高清", "first", true, "directHls", sources],
    [bilibili, "高清", "replacement", false, "relayHls"],
  ]);
  expect(playback.session()?.directProtocol).toBe(undefined);
  expect(playback.captionUrl()).toBe(sessionFor(bilibili, "replacement").playbackUrl);
  expect(closed).toEqual([
    first.session.playbackUrl,
    directHlsSession(bilibili, "replacement").playbackUrl,
  ]);
  playback.stop();
});

test("直连刷新完成前开启字幕时不挂载直连，改为中继并关闭迟到句柄", async () => {
  for (const mode of ["paused", "returned"]) {
    const enabled = signal(false);
    const requests: Parameters<LiveApi["openRoom"]>[] = [];
    let playback: ReturnType<typeof setup>["playback"];
    const result = setup({
      liveStage: (phase) => {
        if (mode === "paused" && phase === "hls-stall-timeout") {
          playback.togglePause();
          enabled.set(true);
        }
      },
      openRoom: async (...args) => {
        if (!args[4]) return directHlsSession(args[0]);
        requests.push(args);
        if (args[4] === "directHls") {
          if (mode === "returned") enabled.set(true);
          return directHlsSession(args[0], args[2], args[1] ?? "高清");
        }
        return sessionFor(args[0], "ts");
      },
    });
    playback = result.playback;
    playback.bindCaptions(enabled);
    await playback.open(bilibili);
    const first = playback.stream()!;
    first.onProgress(position(0));
    first.onProgress(position(1));
    first.onStallTimeout!();
    if (mode === "paused") playback.togglePause();
    for (let turn = 0; turn < 10 && playback.pendingKind(); turn++) await Promise.resolve();
    expect(requests).toEqual(mode === "paused"
      ? [[bilibili, "高清", null, false, "relayHls"]]
      : [
          [bilibili, "高清", "fmp4", true, "directHls"],
          [bilibili, "高清", null, false, "relayHls"],
        ]);
    expect(playback.session()?.directProtocol).toBe(undefined);
    expect(playback.captionUrl()).toBe(sessionFor(bilibili, "ts").playbackUrl);
    expect(result.closed).toEqual(mode === "paused"
      ? [first.session.playbackUrl]
      : [first.session.playbackUrl, directHlsSession(bilibili, "fmp4").playbackUrl]);
    playback.stop();
  }
});

test("FLV、HLS 直连和同档中继依次切换，直连不查询中继且旧回调无效", async () => {
  for (const reason of ["timeout", "error", "end", "stall"]) {
    const requests: Parameters<LiveApi["openRoom"]>[] = [];
    const relayReads: string[] = [];
    const read = (url: string) => { relayReads.push(url); return null; };
    const stages: string[] = [];
    const { playback, first, closed } = await setupDirectFlv({
      openRoom: async (...args) => {
        requests.push(args);
        if (args[4] === "directHls") {
          if (args[2] !== null) throw new Error("刷新失败");
          return directHlsSession(args[0]);
        }
        return sessionFor(args[0], "ts");
      },
      liveRemuxTimeMs: read,
      liveSegmentStartMs: read,
      liveRemuxAheadMs: read,
      waitForRoomEnd: async (url) => { relayReads.push(url); return false; },
      liveStage: (phase) => stages.push(phase),
    });
    first.onError({ message: "FLV 不可用" });
    first.onEnd();
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    const direct = playback.stream()!;
    expect(direct.session.directProtocol).toBe("hls");
    expect(playback.captionUrl()).toBe(null);
    direct.onLoadStart();
    direct.onLoad(loaded);
    direct.onProgress(position(6));
    direct.onProgress(position(6));
    expect(playback.playbackConfirmed()).toBe(false);
    if (reason === "stall") {
      direct.onProgress(position(7));
      expect(playback.playbackConfirmed()).toBe(true);
      playback.togglePause();
      direct.onStallTimeout!();
      expect(requests).toHaveLength(1);
      playback.togglePause();
      direct.onStallTimeout!();
    } else if (reason === "timeout") direct.onStartupTimeout!();
    else if (reason === "end") direct.onEnd();
    else direct.onError({ message: "HLS 不可用" });
    direct.onEnd();
    expect(playback.stream()).toBe(null);
    expect(relayReads).toEqual([]);
    for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
    const relay = playback.stream()!;
    expect(requests).toEqual([
      [bilibili, "高清", null, true, "directHls"],
      ...(reason === "stall" ? [[bilibili, "高清", "fmp4", true, "directHls"]] : []),
      [bilibili, "高清", null, false, "relayHls"],
    ]);
    expect(stages.filter((phase) => phase.endsWith("-fallback"))).toEqual(["direct-flv-fallback", "direct-hls-fallback"]);
    expect(relayReads).toEqual([relay.session.playbackUrl]);
    expect(playback.captionUrl()).toBe(relay.session.playbackUrl);
    direct.onProgress(position(10));
    direct.onProgress(position(11));
    expect(playback.playbackConfirmed()).toBe(false);
    relay.onStartupTimeout!();
    relay.onEnd();
    expect(requests).toHaveLength(reason === "stall" ? 3 : 2);
    expect(playback.playerError()).toBe("等待直播起播超时。");
    playback.stop();
    await Promise.resolve();
    expect(closed).toEqual([first.session.playbackUrl, direct.session.playbackUrl, relay.session.playbackUrl]);
  }
});

test("直连降级中继停钟二十秒后只重连同档同线，恢复未满五秒不再重连", async () => {
  for (const route of ["directHls", "relayHls"]) {
    const stages: string[] = [];
    const { playback, first, requests } = await setupDirectFlv({ liveStage: (phase) => stages.push(phase) });
    expect(first.stallTimeoutMs).toBe(12_000);
    if (route === "directHls") first.onEnd();
    else playback.bindCaptions(() => true);
    for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
    const relay = playback.stream()!;
    expect(relay.stallTimeoutMs).toBe(20_000);
    relay.onProgress(position(0));
    relay.onProgress(position(5));
    playback.togglePause();
    relay.onStallTimeout!();
    expect(requests).toHaveLength(1);
    playback.togglePause();
    relay.onStallTimeout!();
    for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
    const retry = playback.stream()!;
    retry.onProgress(position(0));
    retry.onProgress(position(4));
    relay.onStallTimeout!();
    expect(playback.playerError()).toBe(null);
    retry.onStallTimeout!();
    expect(playback.playerError()).toBe("直播播放进度长时间未更新。");
    expect(requests).toEqual([
      [bilibili, "高清", null, true, route],
      [bilibili, "高清", "ts", false, "relayHls"],
    ]);
    expect(stages.filter((phase) => phase === "hls-stall-timeout")).toHaveLength(2);
    playback.stop();
  }
});

test("直连回退得到的中继在重试和自然重连时仍校验同档同线并等待时钟", async () => {
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const { playback, first } = await setupDirectFlv({
    openRoom: async (...args) => {
      requests.push(args);
      if (args[4] === "directHls") return directHlsSession(args[0]);
      const relay = sessionFor(args[0], "ts");
      if (requests.length === 3) return { ...relay, selectedQuality: "流畅" };
      if (requests.length === 4) return sessionFor(args[0], "fmp4");
      return relay;
    },
  });
  first.onEnd();
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  playback.stream()!.onEnd();
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  playback.stream()!.onStartupTimeout!();
  for (let attempt = 0; attempt < 2; attempt++) {
    await playback.reconnect();
    expect(playback.stream()).toBe(null);
    expect(playback.playerError()).toBe("无法取得当前画质的 HLS 线路。");
  }
  await playback.reconnect();
  const retry = playback.stream()!;
  retry.onProgress(position(2));
  retry.onProgress(position(8));
  retry.onEnd();
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  const recovered = playback.stream()!;
  expect(recovered.id).not.toBe(retry.id);
  recovered.onStartupTimeout!();
  expect(playback.playerError()).toBe("等待直播起播超时。");
  expect(requests).toHaveLength(6);
  for (const request of requests.slice(2)) {
    expect(request).toEqual([bilibili, "高清", "ts", false, "relayHls"]);
  }
  playback.stop();
});

test("降级中继暂停时断流只在恢复后处理，仍遵守五秒重连预算", async () => {
  for (const stable of [false, true]) {
    const { playback, first, requests } = await setupDirectFlv();
    first.onEnd();
    for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
    const relay = playback.stream()!;
    relay.onProgress(position(0));
    relay.onProgress(position(stable ? 5 : 1));
    playback.togglePause();
    relay.onEnd();
    relay.onError({ message: "重复报错" });
    expect(requests).toHaveLength(1);
    expect(playback.playerError()).toBe(null);
    playback.togglePause();
    if (stable) {
      expect(requests[1]).toEqual([bilibili, "高清", "ts", false, "relayHls"]);
      for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
      expect(playback.stream()?.id).not.toBe(relay.id);
    } else {
      expect(requests).toHaveLength(1);
      expect(playback.stream()).toBe(null);
      expect(playback.playerError()).toBe("直播播放已结束。");
    }
    playback.stop();
  }
});

test("暂停期间只延后真实直连终止，恢复时按原原因回退一次，离房后丢弃", async () => {
  for (const reason of ["decode", "end", "leave"]) {
    const { playback, first, requests, closed } = await setupDirectFlv();
    playback.togglePause();
    first.onStartupTimeout!();
    if (reason === "decode") first.onError({ message: "直连媒体解码失败" });
    first.onEnd();
    first.onProgress(position(0));
    first.onProgress(position(1));
    expect(playback.playbackConfirmed()).toBe(false);
    expect(requests).toEqual([]);
    if (reason === "leave") {
      playback.stop();
      await playback.open(bilibili);
      expect(requests).toEqual([]);
    } else {
      playback.togglePause();
      first.onEnd();
      for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
      expect(requests).toEqual([[bilibili, "高清", null, true, "directHls"]]);
    }
    expect(closed).toEqual([first.session.playbackUrl]);
    playback.stop();
  }
});

test("手动换流期间直连已中断，切换失败后只为仍然有效的原流回退一次", async () => {
  for (const replacing of ["source", "reconnect"]) {
    const requests: Parameters<LiveApi["openRoom"]>[] = [];
    const { playback, first, closed } = await setupDirectFlv({
      openRoom: async (...args) => {
        requests.push(args);
        if (requests.length === 1) throw new Error("切换失败");
        return sessionFor(args[0], "ts");
      },
    });
    const pending = replacing === "source" ? playback.chooseSource("second") : playback.reconnect();
    first.onError({ message: "旧流已中断" });
    expect(requests).toHaveLength(1);
    await pending;
    for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual([bilibili, "高清", null, true, "directHls"]);
    expect(playback.playerError()).toBe(null);
    expect(playback.stream()?.session.selectedSourceId).toBe("ts");
    expect(closed).toEqual([first.session.playbackUrl]);
    playback.stop();
  }
});

test("匿名取流档位不符时仅用户主动换档可重试直连，保留锁线且遵守字幕限制", async () => {
  for (const mode of ["auto", "pinned", "captions", "ordinary"]) {
    const requests: Parameters<LiveApi["openRoom"]>[] = [];
    const { playback } = setup({
      roomPreparation: {
        prepare: async (room) => ({ room: sessionFor(room).room, playbackToken: "prepared" }),
        play: async (_token, room) => ({
          ...sessionFor(room, "fmp4"),
          selectedQuality: "原画",
          preferFmp4: true,
          retryDirectOnQuality: mode !== "ordinary",
          directHlsSourcePinned: mode === "pinned",
        }),
        discard: () => {},
      },
      openRoom: async (...args) => {
        requests.push(args);
        if (args[4] === "preferDirect") return directSession(args[0], args[1]!);
        if (args[4] === "directHls") return directHlsSession(args[0], args[2], args[1]!);
        return sessionFor(args[0], "fmp4");
      },
    });
    playback.bindCaptions(() => mode === "captions");
    await playback.open(bilibili);
    await playback.chooseQuality("原画");
    expect(requests).toEqual([]);
    await playback.chooseQuality("流畅");
    if (mode === "auto") {
      expect(requests).toEqual([[bilibili, "流畅", null, true, "preferDirect"]]);
      expect(playback.session()?.directProtocol).toBe("flv");
    } else if (mode === "pinned") {
      expect(requests).toEqual([[bilibili, "流畅", "fmp4", false, "directHls"]]);
      expect(playback.session()?.directProtocol).toBe("hls");
    } else {
      expect(requests).toEqual([[bilibili, "流畅", null, true]]);
    }
    playback.stop();
    requests.length = 0;
    await playback.open(bilibili);
    await playback.reconnect();
    expect(requests).toEqual([[bilibili, "原画", "fmp4"]]);
    playback.stop();
  }
});

test("手动切线带上同次协议菜单，轮换后使用实际起播的线路", async () => {
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const sources: LiveRoomSession["sources"] = [
    { id: "first", label: "线路1", hlsFormat: "ts" },
    { id: "fmp4", label: "线路2", hlsFormat: "fmp4" },
    { id: "flv", label: "FLV 直连", flvDirect: true },
  ];
  const updated = [sources[0], { ...sources[1], id: "rotated" }, sources[2]];
  const { playback } = setup({
    async openRoom(...args) {
      requests.push(args);
      if (!args[2]) return { ...directSession(bilibili), sources };
      if (args[2] === "flv") return { ...directSession(bilibili), sources: updated };
      return { ...directHlsSession(bilibili, "rotated"), sources: updated, preferFmp4: true };
    },
  });
  await playback.open(bilibili);
  await playback.chooseSource("fmp4");
  expect(requests[1]).toEqual([bilibili, "高清", "fmp4", false, "switchDirect", sources]);
  const hls = playback.stream()!;
  hls.onProgress(position(0));
  expect(playback.playbackConfirmed()).toBe(false);
  hls.onProgress(position(1));
  expect(playback.playbackConfirmed()).toBe(true);
  expect(playback.session()?.selectedSourceId).toBe("rotated");
  await playback.chooseSource("flv");
  expect(requests[2]).toEqual([bilibili, "高清", "flv", false, "switchDirect", updated]);
  const flv = playback.stream()!;
  flv.onProgress(position(0));
  flv.onProgress(position(1));
  expect(playback.playbackConfirmed()).toBe(true);
  expect(playback.session()?.selectedSourceId).toBe("flv");
  playback.stop();
});

test("手选 HLS 直连在换画质和中继回退时保持线路，重新进房后恢复自动选线", async () => {
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const { playback } = setup({
    roomPreparation: {
      prepare: async (room) => ({ room: sessionFor(room).room, playbackToken: "prepared" }),
      play: async (_token, room) => directHlsSession(room),
      discard: () => {},
    },
    openRoom: async (...args) => {
      requests.push(args);
      const [room, quality, sourceId, , route] = args;
      return route === "relayHls"
        ? { ...sessionFor(room, sourceId!), selectedQuality: quality }
        : directHlsSession(room, sourceId, quality!);
    },
  });
  await playback.open(bilibili);
  await playback.chooseSource("first");
  await playback.chooseQuality("原画");
  expect(playback.session()?.selectedSourceId).toBe("first");
  const prior = playback.stream()!;
  const switching = playback.chooseSource("second");
  prior.onError({ message: "旧流错误" });
  await switching;
  const current = playback.stream()!;
  expect(current.session.directProtocol).toBe("hls");
  current.onProgress(position(0));
  expect(playback.playbackConfirmed()).toBe(false);
  current.onProgress(position(1));
  expect(playback.playbackConfirmed()).toBe(true);
  expect(playback.session()?.directHlsSourcePinned).toBe(true);
  current.onEnd();
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(requests).toEqual([
    [bilibili, "高清", "first", false, "preferDirect"],
    [bilibili, "原画", "first", false, "directHls"],
    [bilibili, "原画", "second", false, "preferDirect"],
    [bilibili, "原画", "second", false, "relayHls"],
  ]);
  expect(playback.session()?.selectedSourceId).toBe("second");
  const relay = playback.stream()!;
  relay.onProgress(position(2));
  relay.onProgress(position(3));
  expect(playback.playbackConfirmed()).toBe(true);
  playback.stop();
  await playback.open(bilibili);
  expect(playback.session()?.selectedSourceId).toBe("fmp4");
  expect(playback.session()?.directHlsSourcePinned).toBe(false);
  playback.stop();
});

test("手选 HLS 直连未起播时只在同档同线中继的时钟推进后确认起播", async () => {
  for (const result of [
    sessionFor(bilibili, "second"),
    sessionFor(bilibili, "first"),
    { ...sessionFor(bilibili, "second"), selectedQuality: "流畅" },
    directHlsSession(bilibili, "second"),
  ]) {
    const { playback } = await setupDirectFlv({
      openRoom: async (room, _quality, sourceId, _preferFmp4, route) => route === "preferDirect"
        ? directHlsSession(room, sourceId)
        : result,
    });
    await playback.chooseSource("second");
    const direct = playback.stream()!;
    direct.onProgress(position(0));
    direct.onStartupTimeout!();
    for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
    expect(playback.playbackConfirmed()).toBe(false);
    if (result.directProtocol || result.selectedSourceId !== "second" || result.selectedQuality !== "高清") {
      expect(playback.stream()).toBe(null);
      expect(playback.playerError()).toBe("无法取得当前画质的 HLS 线路。");
    } else {
      const relay = playback.stream()!;
      relay.onProgress(position(0));
      expect(playback.playbackConfirmed()).toBe(false);
      relay.onProgress(position(1));
      relay.onProgress(position(2));
      expect(playback.playbackConfirmed()).toBe(true);
      expect(playback.session()?.selectedSourceId).toBe("second");
    }
    playback.stop();
  }
});

test("字幕已开直接要求中继，HLS 直连开启字幕后不提交直连句柄", async () => {
  const enabled = signal(true);
  const relayRequests: (boolean | undefined)[] = [];
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const { playback } = setup({
    roomPreparation: {
      prepare: async (room) => ({ room: sessionFor(room).room, playbackToken: "prepared" }),
      play: async (_token, room, requireRelay) => {
        relayRequests.push(requireRelay);
        return requireRelay ? sessionFor(room) : directHlsSession(room, "second");
      },
      discard: () => {},
    },
    openRoom: async (...args) => {
      requests.push(args);
      return sessionFor(args[0], args[2]!);
    },
  });
  playback.bindCaptions(enabled);
  await playback.open(bilibili);
  expect(relayRequests).toEqual([true]);
  expect(playback.captionUrl()).toBe(sessionFor(bilibili).playbackUrl);
  expect(requests).toEqual([]);
  enabled.set(false);
  playback.stop();
  await playback.open(bilibili);
  expect(playback.session()?.directProtocol).toBe("hls");
  enabled.set(true);
  expect(playback.captionUrl()).toBe(null);
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(requests).toEqual([[bilibili, "高清", "second", false, "relayHls"]]);
  expect(playback.captionUrl()).toBe(sessionFor(bilibili, "second").playbackUrl);
  playback.stop();
});

test("libmpv 后端失败立即关闭直连或中继，不再换线、重连或等待恢复播放", async () => {
  for (const prepare of [setupDirectFlv, setupStartupFallback]) {
    for (const started of [false, true]) {
      const { playback, first, requests, closed } = await prepare();
      if (started) {
        first.onProgress(position(0));
        first.onProgress(position(6));
        playback.togglePause();
      }
      first.onError({ code: "MPV_BACKEND", message: "播放器无法初始化音视频输出" });
      expect(playback.stream()).toBe(null);
      expect(playback.playerError()).toBe("播放器无法初始化音视频输出");
      expect(playback.playbackConfirmed()).toBe(false);
      first.onEnd();
      first.onError({ message: "迟到的解码错误" });
      if (started) playback.togglePause();
      await Promise.resolve();
      expect(requests).toEqual([]);
      expect(closed).toEqual([first.session.playbackUrl]);
      playback.stop();
    }
  }
});

test("直连仅用媒体时钟推进弹幕，停钟只回退同档 HLS 并保留恢复预算", async () => {
  const relayReads: string[] = [];
  const read = (url: string) => { relayReads.push(url); return null; };
  const stages: string[] = [];
  const { playback, first, requests, closed } = await setupDirectFlv({
    liveRemuxTimeMs: read,
    liveSegmentStartMs: read,
    liveRemuxAheadMs: read,
    waitForRoomEnd: async (url) => { relayReads.push(url); return false; },
    liveStage: (phase) => stages.push(phase),
  });
  const times: number[] = [];
  playback.onMediaProgress((time) => times.push(time));
  first.onLoad(loaded);
  first.onProgress(position(7));
  first.onProgress(position(7));
  expect(playback.playbackConfirmed()).toBe(false);
  first.onProgress(position(8));
  expect(playback.playbackConfirmed()).toBe(true);
  expect(times).toEqual([times[0], times[0], times[0] + 1000]);
  expect(relayReads).toEqual([]);
  expect(playback.captionUrl()).toBe(null);
  first.onStartupTimeout!();
  playback.togglePause();
  first.onStallTimeout!();
  expect(requests).toEqual([]);
  playback.togglePause();
  first.onStallTimeout!();
  expect(playback.stream()).toBe(null);
  first.onEnd();
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  await Promise.resolve();
  expect(requests).toEqual([[bilibili, "高清", null, true, "directHls"]]);
  expect(stages.filter((phase) => phase === "direct-flv-fallback")).toHaveLength(1);
  expect(relayReads).toEqual([playback.playbackUrl()]);
  expect(closed).toEqual([first.session.playbackUrl]);
  const fallback = playback.stream()!;
  fallback.onProgress(position(0));
  fallback.onProgress(position(4));
  first.onError({ message: "旧流报错" });
  expect(playback.playerError()).toBe(null);
  fallback.onEnd();
  expect(requests).toHaveLength(1);
  expect(playback.playerError()).toBe("直播播放已结束。");
  playback.stop();
});

test("直连起播失败和播放中断均只切一次 HLS，备用流无时钟时正常提示", async () => {
  for (const reason of ["timeout", "error", "end", "playing-error", "playing-end"]) {
    const { playback, first, requests, closed } = await setupDirectFlv();
    first.onProgress(position(0));
    if (reason.startsWith("playing")) first.onProgress(position(1));
    if (reason === "timeout") first.onStartupTimeout!();
    else if (reason.endsWith("error")) first.onError({ message: "无法播放" });
    else first.onEnd();
    for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
    const fallback = playback.stream()!;
    expect(fallback.id).not.toBe(first.id);
    fallback.onStartupTimeout!();
    fallback.onEnd();
    fallback.onProgress(position(0));
    fallback.onProgress(position(1));
    expect(playback.stream()).toBe(null);
    expect(playback.playbackConfirmed()).toBe(false);
    expect(playback.captionUrl()).toBe(null);
    expect(playback.playerError()).toBe("等待直播起播超时。");
    expect(requests).toEqual([[bilibili, "高清", null, true, "directHls"]]);
    playback.stop();
    await Promise.resolve();
    expect(closed).toEqual([first.session.playbackUrl, fallback.session.playbackUrl]);
  }
});

test("直连停钟回退失败不再挂载旧流，手动重试仅用保留的同档资料", async () => {
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const { playback, first, closed } = await setupDirectFlv({
    openRoom: async (...args) => {
      requests.push(args);
      if (requests.length === 1) throw new Error("线路暂不可用");
      return sessionFor(bilibili, "fmp4");
    },
  });
  first.onProgress(position(0));
  first.onProgress(position(1));
  first.onStallTimeout!();
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(playback.playerError()).toBe("线路暂不可用");
  expect(closed).toEqual([first.session.playbackUrl]);
  expect(playback.stream()).toBe(null);
  const retry = playback.reconnect();
  expect(playback.stream()).toBe(null);
  first.onLoadStart();
  first.onProgress(position(2));
  first.onProgress(position(3));
  expect(playback.playbackConfirmed()).toBe(false);
  await retry;
  expect(playback.stream()?.session.selectedSourceId).toBe("fmp4");
  expect(requests).toEqual([[bilibili, "高清", null, true, "directHls"], [bilibili, "高清", null, true, "directHls"]]);
  playback.stop();
  await Promise.resolve();
  expect(closed).toEqual([first.session.playbackUrl, sessionFor(bilibili, "fmp4").playbackUrl]);
});

async function setupNetworkRecovery(openRoom: LiveApi["openRoom"], room = bilibili) {
  const timers: { run: () => void; delay: number }[] = [];
  const playback = createLiveRoomPlayback({
    api: {
      openRoom: async (...args) => args[4] ? openRoom(...args) : directSession(args[0]),
      closeRoom: () => {},
    },
    scheduleRetry(run, delay) {
      const timer = { run, delay };
      timers.push(timer);
      return () => timers.splice(timers.indexOf(timer), 1);
    },
  });
  await playback.open(room);
  const first = playback.stream()!;
  first.onProgress(position(0));
  const settle = async () => {
    for (let turn = 0; turn < 10 && playback.pendingKind() && !timers.length; turn++) await Promise.resolve();
  };
  return { playback, first, timers, settle };
}

function networkError() {
  return normalizeLiveRoomError(new Error("RLIVE_BILIBILI_NETWORK: 打开直播间失败。请检查网络或代理后重试。"));
}

test("非 B 站回退断网补试仍须同线，不接收新直连或降档", async () => {
  const room: LiveRoomTarget = { siteId: "huya", roomId: "100" };
  for (const wrong of [directHlsSession(room, "flv"), sessionFor(room), { ...sessionFor(room, "flv"), selectedQuality: "流畅" }]) {
    const requests: Parameters<LiveApi["openRoom"]>[] = [];
    const { playback, first, timers, settle } = await setupNetworkRecovery(async (...args) => {
      requests.push(args);
      if (requests.length === 1) throw normalizeLiveRoomError(new Error("RLIVE_LIVE_NETWORK: 网络不可用"));
      return wrong;
    }, room);
    first.onProgress(position(1));
    first.onStallTimeout!();
    await settle();
    expect(timers).toHaveLength(1);
    timers[0].run();
    await settle();
    expect(requests).toEqual([[room, "高清", "flv", false, "relay"], [room, "高清", "flv", false, "relay"]]);
    expect(playback.playerError()).toBe("无法取得当前画质的中继线路。");
    expect(playback.stream()).toBe(null);
    playback.stop();
  }
});

test("直连停钟取流断网只在恢复播放后补试，重新取流仍须时钟推进", async () => {
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const { playback, first, timers, settle } = await setupNetworkRecovery(async (...args) => {
    requests.push(args);
    if (requests.length === 1) throw networkError();
    return directHlsSession(bilibili);
  });
  first.onProgress(position(1));
  first.onStallTimeout!();
  await settle();
  expect(playback.pendingKind()).toBe("reconnect");
  expect(playback.stream()).toBe(null);
  expect(timers).toHaveLength(1);
  playback.togglePause();
  expect(timers).toHaveLength(0);
  playback.togglePause();
  await playback.reconnect();
  expect(requests).toHaveLength(1);
  timers[0].run();
  await settle();
  expect(requests).toEqual([[bilibili, "高清", null, true, "directHls"], [bilibili, "高清", null, true, "directHls"]]);
  const recovered = playback.stream()!;
  recovered.onProgress(position(0));
  expect(playback.playbackConfirmed()).toBe(false);
  recovered.onProgress(position(1));
  expect(playback.playbackConfirmed()).toBe(true);
  playback.stop();
});

test("FLV 回退的 HLS 直连未起播时，取中继不继承 FLV 的网络补试", async () => {
  for (const delays of [[], [2000, 5000, 10000]]) {
    const requests: Parameters<LiveApi["openRoom"]>[] = [];
    const { playback, first, timers, settle } = await setupNetworkRecovery(async (...args) => {
      requests.push(args);
      if (args[4] === "directHls" && requests.length > delays.length) return directHlsSession(bilibili);
      throw networkError();
    });
    first.onProgress(position(1));
    first.onEnd();
    await settle();
    for (const delay of delays) {
      expect(timers[0].delay).toBe(delay);
      timers[0].run();
      await settle();
    }
    const hls = playback.stream()!;
    expect(hls.session.directProtocol).toBe("hls");
    hls.onStartupTimeout!();
    await settle();
    expect(requests).toHaveLength(delays.length + 2);
    expect(requests[requests.length - 1]).toEqual([bilibili, "高清", null, false, "relayHls"]);
    expect(timers).toHaveLength(0);
    expect(playback.pendingKind()).toBe(null);
    expect(playback.playerError()).toBe("打开直播间失败。请检查网络或代理后重试。");
    playback.stop();
  }
});

test("直连回退网络补试逐次退避，耗尽后只显示脱敏文案且手动重试不循环", async () => {
  let attempts = 0;
  const { playback, first, timers, settle } = await setupNetworkRecovery(async () => {
    attempts++;
    throw networkError();
  });
  first.onProgress(position(1));
  first.onEnd();
  await settle();
  for (const delay of [2000, 5000, 10000]) {
    expect(timers).toHaveLength(1);
    expect(timers[0].delay).toBe(delay);
    timers[0].run();
    await settle();
  }
  expect(attempts).toBe(4);
  expect(playback.playerError()).toBe("打开直播间失败。请检查网络或代理后重试。");
  await playback.reconnect();
  expect(attempts).toBe(5);
  expect(timers).toHaveLength(0);
  playback.stop();
});

test("未起播或已下播不补试，换房丢弃旧房间的网络补试", async () => {
  for (const mode of ["startup", "offline", "switch"]) {
    let attempts = 0;
    const { playback, first, timers, settle } = await setupNetworkRecovery(async () => {
      attempts++;
      if (mode !== "offline") throw networkError();
      const session = sessionFor(bilibili);
      return { ...session, playbackUrl: null, room: { ...session.room, liveStatus: false } };
    });
    if (mode !== "startup") first.onProgress(position(1));
    first.onEnd();
    await settle();
    if (mode === "switch") {
      const stale = timers[0].run;
      await playback.open({ ...bilibili, roomId: "400" });
      stale();
      await settle();
      expect(playback.session()?.room.roomId).toBe("400");
    }
    expect(playback.pendingKind()).toBe(null);
    expect(attempts).toBe(1);
    expect(timers).toHaveLength(0);
    playback.stop();
  }
});

test("直连切画质延续 FLV，断流后依次回退到 HLS 直连和中继", async () => {
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const { playback } = await setupDirectFlv({
    openRoom: async (...args) => {
      requests.push(args);
      const [room, quality, sourceId, , route] = args;
      if (route === "preferDirect") return directSession(room, quality!);
      if (route === "directHls") return directHlsSession(room, sourceId, quality!);
      return { ...sessionFor(room, sourceId ?? "fmp4"), selectedQuality: quality, preferFmp4: true };
    },
  });
  await playback.chooseQuality("原画");
  expect(playback.session()?.directProtocol).toBe("flv");
  playback.stream()!.onEnd();
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(playback.session()?.directProtocol).toBe("hls");
  await playback.chooseQuality("高清");
  expect(playback.session()?.directProtocol).toBe("hls");
  playback.stream()!.onEnd();
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(playback.session()?.directProtocol).toBe(undefined);
  expect(requests).toEqual([
    [bilibili, "原画", null, true, "preferDirect"],
    [bilibili, "原画", null, true, "directHls"],
    [bilibili, "高清", null, true, "directHls"],
    [bilibili, "高清", null, false, "relayHls"],
  ]);
  playback.stop();

  const switching = await setupDirectFlv();
  const pending = switching.playback.chooseSource("second");
  switching.first.onEnd();
  switching.first.onStartupTimeout!();
  await pending;
  switching.first.onError({ message: "旧流报错" });
  expect(switching.requests).toEqual([[bilibili, "高清", "second", false, "preferDirect"]]);
  expect(switching.playback.playerError()).toBe(null);
  switching.playback.stop();
});

test("开启字幕才切换 HLS，暂停时等待，失败后不循环且不向字幕提交直连凭据", async () => {
  const enabled = signal(false);
  const { playback, requests } = await setupDirectFlv();
  playback.bindCaptions(enabled);
  expect(playback.captionUrl()).toBe(null);
  expect(requests).toEqual([]);
  playback.togglePause();
  enabled.set(true);
  expect(requests).toEqual([]);
  playback.togglePause();
  expect(playback.captionUrl()).toBe(null);
  for (let turn = 0; turn < 6; turn++) await Promise.resolve();
  expect(requests).toEqual([[bilibili, "高清", null, true, "relayHls"]]);
  expect(playback.captionUrl()).toBe(sessionFor(bilibili, "ts").playbackUrl);
  playback.stop();

  let attempts = 0;
  const failed = await setupDirectFlv({
    openRoom: async () => { attempts++; throw new Error("HLS 暂不可用"); },
  });
  failed.playback.bindCaptions(enabled);
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
  expect(attempts).toBe(1);
  expect(failed.playback.playerError()).toBe("HLS 暂不可用");
  expect(failed.playback.captionUrl()).toBe(null);
  expect(failed.playback.stream()).toBe(failed.first);
  failed.first.onProgress(position(0));
  failed.first.onProgress(position(1));
  expect(failed.playback.playbackConfirmed()).toBe(true);
  expect(failed.closed).toEqual([]);
  failed.playback.stop();
});

test("直连刷新拒绝降档、更换协议和中继，关闭新地址但不中断原流", async () => {
  for (const wrong of [directSession(bilibili, "流畅"), directHlsSession(bilibili), sessionFor(bilibili)]) {
    const { playback, first, closed } = await setupDirectFlv({ openRoom: async () => wrong });
    await playback.reconnect();
    expect(playback.stream()).toBe(first);
    expect(playback.playerError()).toBe(null);
    expect(playback.sourceError()).toBe("无法取得当前画质和格式的直连线路。");
    expect(closed).toEqual([wrong.playbackUrl]);
    playback.stop();
  }
});

test("直连回退拒绝降档或再次直连，离房后关闭迟到的中继", async () => {
  for (const wrong of [directSession(bilibili, "高清"), { ...sessionFor(bilibili), selectedQuality: "流畅" }]) {
    const { playback, first } = await setupDirectFlv({ openRoom: async () => wrong });
    first.onEnd();
    for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
    expect(playback.stream()).toBe(null);
    expect(playback.playerError()).toBe("无法取得当前画质的 HLS 线路。");
    expect(playback.session()?.selectedQuality).toBe("高清");
    playback.stop();
  }

  let finish: (session: LiveRoomSession) => void;
  const { playback, first, closed } = await setupDirectFlv({
    openRoom: async () => new Promise((resolve) => { finish = resolve; }),
  });
  first.onStartupTimeout!();
  playback.stop();
  first.onEnd();
  finish!(sessionFor(bilibili));
  for (let turn = 0; turn < 6; turn++) await Promise.resolve();
  expect(playback.stream()).toBe(null);
  expect(closed).toEqual([first.session.playbackUrl, sessionFor(bilibili).playbackUrl]);
});

test("自动线路起播失败按同画质回退一次，不占用起播后的自然重连", async () => {
  const { playback, first, requests, closed } = await setupStartupFallback();
  first.onLoad(loaded);
  first.onProgress(position(1));
  first.onProgress(position(1));
  first.onError({ message: "解码失败" });
  first.onEnd();
  expect(playback.pendingKind()).toBe("reconnect");
  expect(playback.playerError()).toBe(null);
  expect(requests).toEqual([[bilibili, "高清", null]]);
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  await Promise.resolve();
  const fallback = playback.stream()!;
  expect(fallback.session.selectedSourceId).toBe("ts");
  expect(closed).toEqual([first.session.playbackUrl]);
  first.onProgress(position(2));
  expect(playback.playbackConfirmed()).toBe(false);
  fallback.onProgress(position(0));
  fallback.onProgress(position(0.1));
  expect(playback.playbackConfirmed()).toBe(true);
  fallback.onEnd();
  expect(requests).toEqual([[bilibili, "高清", null], [bilibili, "高清", "ts"]]);
  playback.stop();
});

test("切画质延续 fMP4，起播失败时回退新画质，后续切换不强制 fMP4", async () => {
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  const { playback } = setup({
    openRoom: async (...args) => {
      requests.push(args);
      const [room, quality, , preferFmp4] = args;
      const fmp4 = !quality || preferFmp4 === true;
      return {
        ...sessionFor(room, fmp4 ? "fmp4" : "ts"),
        selectedQuality: quality ?? "原画",
        preferFmp4: fmp4,
        startupFallback: fmp4,
      };
    },
  });
  await playback.open(bilibili);
  await playback.chooseQuality("超清");
  const switched = playback.stream()!;
  expect(switched.session.selectedSourceId).toBe("fmp4");
  switched.onLoadStart();
  switched.onError({ message: "解码失败" });
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(playback.session()?.selectedSourceId).toBe("ts");
  expect(playback.session()?.selectedQuality).toBe("超清");
  await playback.chooseQuality("高清");
  expect(requests).toEqual([
    [bilibili, null],
    [bilibili, "超清", null, true],
    [bilibili, "超清", null],
    [bilibili, "高清"],
  ]);
  playback.stop();
});

test("首选线路中继提前结束时回退，备用线路仍未起播则提示而不循环", async () => {
  let finishRelay: (ended: boolean) => void;
  const { playback, requests } = await setupStartupFallback({
    waitForRoomEnd: () => new Promise((resolve) => { finishRelay = resolve; }),
  });
  finishRelay!(true);
  await Promise.resolve();
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  playback.stream()!.onEnd();
  expect(requests).toEqual([[bilibili, "高清", null]]);
  expect(playback.playerError()).toBe("直播播放已结束。");
  playback.stop();
});

test("起播超时不抢占暂停、手动切换或离房，回退取流失败正常提示", async () => {
  const { playback, first } = await setupStartupFallback({
    openRoom: async () => { throw new Error("备用线路不可用"); },
  });
  playback.togglePause();
  first.onStartupTimeout!();
  expect(playback.pendingKind()).toBe(null);
  expect(playback.playerError()).toBe(null);
  playback.togglePause();
  first.onStartupTimeout!();
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(playback.playerError()).toBe("备用线路不可用");
  playback.stop();

  const switching = await setupStartupFallback();
  const pending = switching.playback.chooseSource("second");
  switching.first.onStartupTimeout!();
  switching.first.onEnd();
  await pending;
  expect(switching.playback.session()?.selectedSourceId).toBe("second");
  expect(switching.requests).toEqual([[bilibili, "高清", "second"]]);
  switching.playback.stop();

  const detached = await setupStartupFallback();
  detached.playback.stop();
  detached.first.onStartupTimeout!();
  detached.first.onEnd();
  expect(detached.requests).toEqual([]);
});

test("首选线路起播确认后忽略超时并按原线路重连", async () => {
  const { playback, first, requests } = await setupStartupFallback();
  first.onProgress(position(1));
  first.onProgress(position(2));
  first.onStartupTimeout!();
  expect(first.stallTimeoutMs).toBe(undefined);
  expect(first.onStallTimeout).toBe(undefined);
  expect(requests).toEqual([]);
  first.onEnd();
  expect(requests).toEqual([[bilibili, "高清", "fmp4"]]);
  playback.stop();
});

test("斗鱼和虎牙短窗未起播只回退一次，保持画质与线路", async () => {
  for (const siteId of ["douyu", "huya"] as const) {
    const room = { ...target, siteId };
    const { playback, first, requests } = await setupStartupFallback({}, room);
    first.onProgress(position(1));
    first.onProgress(position(1));
    first.onStallTimeout!();
    expect(requests).toEqual([]);
    first.onStartupTimeout!();
    first.onError({ message: "旧流错误" });
    expect(requests).toEqual([[room, "高清", "second"]]);
    for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
    const fallback = playback.stream()!;
    expect(fallback.onStartupTimeout).toBe(undefined);
    expect(fallback.onStallTimeout).toBe(undefined);
    fallback.onEnd();
    expect(playback.playerError()).toBe("直播播放已结束。");
    expect(requests).toHaveLength(1);
    playback.stop();
  }
});

test("同流再次加载后按本次时钟判断超时，恢复失败仍按原线路自动重连一次", async () => {
  const huya: LiveRoomTarget = { siteId: "huya", roomId: "998" };
  for (const room of [huya, bilibili]) {
    const stages: string[] = [];
    const { playback, first, requests } = await setupStartupFallback({
      liveStage: (phase) => stages.push(phase),
    }, room);
    first.onProgress(position(0));
    first.onProgress(position(1));
    first.onLoadStart();
    first.onProgress(position(0));
    first.onProgress(position(1));
    first.onStartupTimeout!();
    expect(requests).toEqual([]);
    expect(stages.filter((phase) => phase === "clock-advanced")).toHaveLength(2);

    first.onLoadStart();
    first.onProgress(position(0));
    first.onStallTimeout?.();
    expect(playback.playbackConfirmed()).toBe(false);
    expect(requests).toEqual([]);
    first.onStartupTimeout!();
    first.onEnd();
    expect(requests).toEqual([[room, "高清", first.session.selectedSourceId]]);
    for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
    const replacement = playback.stream()!;
    replacement.onProgress(position(0));
    replacement.onProgress(position(1));
    replacement.onEnd();
    expect(requests).toHaveLength(1);
    expect(playback.playerError()).toBe("直播播放已结束。");
    playback.stop();
  }
});

test("短窗只在连续请求余量充足时追赶，缓冲、暂停、换线即恢复正常速度", async () => {
  const room: LiveRoomTarget = { siteId: "huya", roomId: "998" };
  let ahead: number | null = 6000;
  const api = { liveRemuxAheadMs: () => ahead };
  const { first, playback } = await setupStartupFallback(api, room);
  first.onLoad(loaded);
  first.onProgress(position(0));
  expect(playback.rate()).toBe(1);
  first.onProgress(position(0.1));
  expect(playback.rate()).toBe(1.05);
  ahead = 4200;
  first.onProgress(position(0.2));
  expect(playback.rate()).toBe(1.05);
  ahead = 3400;
  first.onProgress(position(0.3));
  expect(playback.rate()).toBe(1);
  ahead = 7000;
  first.onProgress(position(0.4));
  expect(playback.rate()).toBe(1.05);
  first.onBuffer({ isBuffering: true });
  expect(playback.rate()).toBe(1);
  first.onBuffer({ isBuffering: false });
  first.onProgress(position(0.5));
  playback.togglePause();
  playback.togglePause();
  expect(playback.rate()).toBe(1);
  first.onProgress(position(0.6));
  ahead = null;
  first.onProgress(position(0.7));
  expect(playback.rate()).toBe(1);
  ahead = 8000;
  first.onProgress(position(0.8));
  await playback.chooseSource("first");
  first.onProgress(position(0.9));
  expect(playback.rate()).toBe(1);
  playback.stop();

  const regular = await setupStartupFallback(api);
  regular.first.onLoad(loaded);
  regular.first.onProgress(position(0));
  regular.first.onProgress(position(1));
  expect(regular.playback.rate()).toBe(1);
  regular.playback.stop();
});


test("短窗起播后停钟走原线路自动重连，暂停、切线和旧流超时不抢占", async () => {
  const room: LiveRoomTarget = { siteId: "huya", roomId: "998" };
  const { playback, first, requests } = await setupStartupFallback({}, room);
  first.onProgress(position(0));
  first.onProgress(position(0.1));
  first.onStartupTimeout!();
  playback.togglePause();
  first.onStallTimeout!();
  expect(requests).toEqual([]);
  playback.togglePause();
  first.onBuffer({ isBuffering: true });
  first.onStallTimeout!();
  expect(requests).toEqual([[room, "高清", "second"]]);
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  const fallback = playback.stream()!;
  fallback.onProgress(position(0));
  fallback.onProgress(position(1));
  first.onStallTimeout!();
  expect(playback.playbackConfirmed()).toBe(true);
  fallback.onEnd();
  expect(requests).toHaveLength(1);
  expect(playback.playerError()).toBe("直播播放已结束。");
  playback.stop();

  const switching = await setupStartupFallback({}, room);
  switching.first.onProgress(position(1));
  switching.first.onProgress(position(2));
  const pending = switching.playback.chooseSource("first");
  switching.first.onStallTimeout!();
  await pending;
  expect(switching.requests).toEqual([[room, "高清", "first", false, "preferDirect"]]);
  expect(switching.playback.playerError()).toBe(null);
  switching.playback.stop();
});

function setupHlsWatchdog() {
  const stages: [string, number, number][] = [];
  const requests: Parameters<LiveApi["openRoom"]>[] = [];
  return {
    ...setup({
      liveStage: (...stage) => stages.push(stage),
      openRoom: async (...args) => {
        requests.push(args);
        return { ...sessionFor(args[0], args[2] ?? "first"), hlsWatchdog: true };
      },
    }),
    stages,
    requests,
  };
}

test("普通 HLS 只加载未推进时同档同线路重新取流一次，仍未推进则提示", async () => {
  const { playback, requests, stages } = setupHlsWatchdog();
  await playback.open(target);
  const first = playback.stream()!;
  first.onLoadStart();
  first.onLoad(loaded);
  first.onProgress(position(0));
  first.onProgress(position(0));
  first.onClockDiagnostic!();
  first.onClockDiagnostic!();
  expect(playback.playbackConfirmed()).toBe(false);
  expect(stages.map(([phase]) => phase)).toEqual(["player-load-start", "player-loaded", "clock-first", "clock-stalled"]);
  expect(stages.every(([, elapsed, anchor]) => elapsed >= 0 && anchor === stages[0][2])).toBe(true);
  first.onStartupTimeout!();
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  const retry = playback.stream()!;
  expect(retry.id).not.toBe(first.id);
  first.onStartupTimeout!();
  first.onError({ message: "旧流错误" });
  expect(playback.playerError()).toBe(null);
  retry.onStartupTimeout!();
  expect(playback.playerError()).toBe("等待直播起播超时。");
  expect(requests).toEqual([[target, null], [target, "高清", "first"]]);
  playback.stop();
});

test("普通 HLS 停钟忽略暂停与切线，自动恢复后推进未满五秒不会再次重连", async () => {
  const { playback, requests } = setupHlsWatchdog();
  await playback.open(target);
  const first = playback.stream()!;
  first.onProgress(position(0));
  first.onProgress(position(1));
  playback.togglePause();
  first.onStallTimeout!();
  expect(requests).toHaveLength(1);
  playback.togglePause();
  const switching = playback.chooseSource("second");
  first.onStallTimeout!();
  await switching;
  const switched = playback.stream()!;
  switched.onProgress(position(0));
  switched.onProgress(position(1));
  switched.onStallTimeout!();
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  const retry = playback.stream()!;
  retry.onProgress(position(0));
  retry.onProgress(position(4));
  retry.onLoadStart();
  retry.onProgress(position(0));
  retry.onStartupTimeout!();
  expect(playback.playerError()).toBe("等待直播起播超时。");
  expect(requests).toEqual([[target, null], [target, "高清", "second", false, "preferDirect"], [target, "高清", "second"]]);
  expect(retry.session.selectedSourceId).toBe("second");
  playback.stop();
  retry.onStartupTimeout!();
  expect(requests).toHaveLength(3);
});

test("普通 HLS 报错时重新取流，自动恢复稳定后才重新允许停钟恢复", async () => {
  const { playback, requests } = setupHlsWatchdog();
  await playback.open(target);
  playback.stream()!.onError({ message: "分片请求失败" });
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  const retry = playback.stream()!;
  retry.onProgress(position(0));
  retry.onProgress(position(5));
  retry.onLoadStart();
  retry.onStartupTimeout!();
  for (let turn = 0; turn < 6 && playback.pendingKind(); turn++) await Promise.resolve();
  expect(requests).toEqual([[target, null], [target, "高清", "first"], [target, "高清", "first"]]);
  expect(playback.playerError()).toBe(null);
  playback.stop();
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
