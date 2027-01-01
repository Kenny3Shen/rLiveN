import { cleanup, fpsEnabled, host, mount, platform, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Application } from "nsh/desktop";
import { DanmakuDisplay } from "rlive-native";
import { LiveCaptionControls } from "./LiveCaptionControls";
import { LiveCaptionOverlay } from "./LiveCaptionOverlay";
import { LiveRoomView } from "./LiveRoomView";
import { createLiveMediaClock } from "./liveModel";
import { LiveDanmakuOverlay } from "./LiveDanmakuOverlay";
import { PlaybackVideo } from "../player/PlaybackVideo";
import { holdDisplayAwake } from "../player/displayAwake";
import { DEFAULT_DANMAKU_APPEARANCE } from "../settings/danmakuAppearance";
import { createLiveCaptionSession } from "./liveCaptionSession";
import { captionTranscript } from "./liveCaptionTranscript";
import type {
  LiveApi,
  LiveChatApi,
  LiveChatMessage,
  LiveRoomSession,
  LiveRoomTarget,
} from "./types";

const TARGET: LiveRoomTarget = { siteId: "twitch", roomId: "100" };
const OLD_PLAYBACK_URL = "https://example.com/live-old.m3u8";
const NEW_PLAYBACK_URL = "https://example.com/live-new.m3u8";
const QUALITIES = ["720p", "1080p"];

function sessionFor(
  playbackUrl: string | null,
  liveStatus: boolean,
  selectedQuality: string | null,
  qualities: string[],
): LiveRoomSession {
  return {
    room: {
      roomId: "100",
      title: "可访问性测试直播间",
      userName: "测试主播",
      cover: "",
      online: 1,
      liveStatus,
    },
    qualities,
    chatRoomId: "100",
    selectedQuality,
    sources: [],
    selectedSourceId: null,
    playbackUrl,
  };
}

function CaptionTestEntry() {
  const captions = createLiveCaptionSession({
    playbackUrl: () => OLD_PLAYBACK_URL,
    canRun: () => true,
    sourceKey: () => "caption-test-room",
    sourceTitle: () => "字幕测试直播间",
  });
  captions.enable();

  return (
    <View class="relative min-h-0 flex-1 bg-media-stage">
      <Text testID="caption-test-state" class="px-4 py-2 text-sm text-media-controls-foreground">
        字幕测试状态 {JSON.stringify({
          enabled: captions.enabled(),
          displayLines: captions.displayLines(),
          text: captions.text(),
          message: captions.message(),
          translation: captions.translation(),
          active: captionTranscript.active(),
          partial: captionTranscript.partial(),
          entries: captionTranscript.entries().filter((entry) => entry.kind === "caption")
            .map((entry) => ({ text: entry.text, speakerId: entry.speakerId, ...(entry.translation ? { translation: entry.translation } : {}) })),
        })}
      </Text>
      <If when={captions.enabled()}>
        <LiveCaptionOverlay
          session={captions}
          phase={captions.phase}
          text={captions.text}
          message={captions.message}
          speakerId={captions.speakerId}
          fontSize={captions.fontSize}
          onRetry={captions.retry}
          onClose={captions.disable}
          onFontSizeChange={captions.setFontSize}
        />
      </If>
      <View class="absolute bottom-4 left-4">
        <LiveCaptionControls
          session={captions}
          disabled={false}
          testID="live-captions-toggle"
          onToggle={() => captions.enabled() ? captions.disable() : captions.enable()}
          onOpenChange={() => {}}
        />
      </View>
    </View>
  );
}

function BenchmarkVideo(props: { src: string; onClock: (positionMs: number, playing: boolean) => void }) {
  const clock = createLiveMediaClock(false);
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const playing = signal(false);
  holdDisplayAwake(playing);
  let lastSecond = -1;
  let positionMs = 0;
  let buffering = false;
  function stop() {
    playing.set(false);
    props.onClock(positionMs, false);
  }
  return (
    <PlaybackVideo
      mode="live"
      src={props.src}
      class="absolute inset-0 size-full object-contain"
      controls={false}
      muted
      paused={false}
      progressUpdateInterval={playing() ? 250 : 50}
      onLoad={({ size }) => console.log("decode-load", elapsed(), size.width, size.height)}
      onProgress={({ currentTime }) => {
        if (!clock.advance(currentTime) || buffering) return;
        positionMs = Math.round(currentTime * 1000);
        props.onClock(positionMs, true);
        if (!playing()) playing.set(true);
        const second = Math.floor(currentTime);
        if (second === lastSecond) return;
        lastSecond = second;
        console.log("decode-clock", elapsed(), Math.round(currentTime * 1000));
      }}
      onBuffer={({ isBuffering }) => {
        buffering = isBuffering;
        if (buffering) stop();
        console.log("decode-buffer", elapsed(), isBuffering);
      }}
      onEnd={() => { stop(); console.log("decode-end", elapsed()); }}
      onError={({ code }) => { stop(); console.log("decode-error", elapsed(), code); }}
    />
  );
}

function DanmakuEchoTestEntry(props: { count: number; continuous?: boolean; video?: string; perSecond?: number }) {
  const positionMs = signal(0);
  const video = signal(props.video);
  const playing = signal(true);
  const disabled = props.perSecond === 0;
  const mediaClock = () => platform.os === "android" && !!video();
  const messages = signal<LiveChatMessage[]>([
    { id: 1, kind: "chat", userName: "本人", text: "回显样例", isSelf: true, ts: 1 },
    { id: 2, kind: "chat", userName: "观众", text: "滚动样例", isSelf: false, ts: 2 },
    ...Array.from({ length: props.count - 1 }, (_, index) => ({
      id: index + 3, kind: "chat", userName: "观众", text: `测试多轨弹幕同时滚动 ${index}`, isSelf: false, ts: index + 3,
    })),
  ]);
  const appearance = { ...DEFAULT_DANMAKU_APPEARANCE };
  if (props.continuous) {
    holdDisplayAwake(() => true);
    console.log("danmaku-start", props.perSecond, disabled ? "off" : DanmakuDisplay.enabled() ? "native" : "canvas");
  }
  let sent = 0;
  let tick = 0;
  let started = performance.now();
  function selectVideo(height: number) {
    const src = `file:///sdcard/Android/data/com.longbridge.nsh.host/files/rlive-bench-${height}.mp4`;
    if (video() === src) return;
    messages.set([]);
    positionMs.set(0);
    playing.set(false);
    sent = tick = 0;
    started = performance.now();
    video.set(src);
  }
  if (props.continuous && !disabled) {
    appearance.area = 1;
    appearance.speed = 200;
    const samples = messages().slice(1);
    messages.set([]);
    const timer = setInterval(() => {
      if (!playing()) return;
      const ts = Date.now();
      if (!mediaClock()) positionMs.set(Math.round(performance.now() - started));
      const count = props.perSecond ? Math.floor(++tick * props.perSecond / 4) - sent : samples.length;
      messages.set(samples.slice(0, count).map((sample) => {
        const id = ++sent;
        return { ...sample, id, text: `${sample.text} ${id}`, ts };
      }));
      if (sent % 1_000 === 0) console.log("danmaku-bench", sent, Math.round(performance.now() - started));
    }, 250);
    cleanup(() => clearInterval(timer));
  }
  return (
    <View class="relative min-h-0 flex-1 bg-media-stage">
      <Each of={video() ? [video()!] : []} key={(src) => src}>
        {(source) => {
          const src = source();
          return <BenchmarkVideo src={src} onClock={(position, running) => {
            if (!mediaClock() || src !== video() || disabled) return;
            positionMs.set(position);
            playing.set(running);
          }} />;
        }}
      </Each>
      {props.continuous && platform.os === "android" ? (
        <View class="flex-row justify-center gap-4 pt-10">
          <Each of={[1080, 2160]}>
            {(height) => (
              <Button onPress={() => selectVideo(height())}>
                <Text class="p-3 text-media-controls-foreground bg-media-stage">播放 {height()}p</Text>
              </Button>
            )}
          </Each>
        </View>
      ) : <Button onPress={() => messages.set([
        { id: 3, kind: "chat", userName: "观众", text: "滚动样例", isSelf: false, ts: 3 },
        { id: 4, kind: "chat", userName: "观众", text: "新消息", isSelf: false, ts: 4 },
      ])}>
        <Text testID="live-echo-test-state">回显测试就绪</Text>
      </Button>}
      <Each of={disabled ? [] : [video() ?? ""]} key={(src) => src}>
        {() => <LiveDanmakuOverlay
          fixedTracks={new Set()}
          positionMs={props.continuous ? positionMs : undefined}
          playing={playing}
          benchmark={props.continuous && platform.os === "android"}
          messages={messages}
          appearance={() => appearance}
          mergeWindowSeconds={() => 10}
        />}
      </Each>
    </View>
  );
}

function TestEntry() {
  const params = host.params as {
    captionTest?: boolean;
    chatCount?: number;
    chatTest?: boolean;
    selfEchoTest?: boolean;
    composer?: boolean;
    mediaUrl?: string;
    holdSwitch?: boolean;
    sourceSwitch?: boolean;
    sourceSite?: "douyin" | "huya";
  };
  if (params.captionTest) return <CaptionTestEntry />;
  if (params.selfEchoTest) return <DanmakuEchoTestEntry count={params.chatCount ?? 1} />;
  const sample = Application.launch().args.find((arg) => /^http:\/\/127\.0\.0\.1:\d{1,5}\//.test(arg));
  const target: LiveRoomTarget = {
    ...TARGET,
    siteId: params.sourceSite ?? (params.composer || params.sourceSwitch ? "bilibili" : TARGET.siteId),
  };
  const calls = signal<string[]>([]);
  const attempt = signal(0);
  const switchPending = signal(false);
  let firstQualitySwitch = true;
  let releaseSwitch: (() => void) | undefined;
  const chatMessages = signal<LiveChatMessage[]>(
    params.chatTest
      ? Array.from({ length: params.chatCount ?? 40 }, (_, index) => ({
        id: index + 1,
        kind: "chat",
        userName: `用户${index + 1}`,
        text: `弹幕 ${index + 1}`,
        isSelf: index === 0,
        ts: index + 1,
      }))
      : [],
  );

  function record(call: string) {
    calls.update((current) => [...current, call]);
  }

  function appendChatMessage() {
    const id = (chatMessages().at(-1)?.id ?? 0) + 1;
    chatMessages.update((current) => [...current, {
      id,
      kind: "chat",
      userName: `用户${id}`,
      text: `弹幕 ${id}`,
      isSelf: false,
      ts: id,
    }]);
  }

  const chat: LiveChatApi | undefined = params.chatTest
    ? {
      start: async () => {
        record("chat:start");
        return "test-chat";
      },
      poll: (_sessionId, after) => ({
        state: "connected",
        messages: chatMessages().filter((message) => message.id > after),
      }),
      stop: () => record("chat:stop"),
    }
    : undefined;

  const api: LiveApi = {
    browse: async () => ({ items: [], hasMore: false }),
    categories: async () => [],
    categoryRooms: async () => ({ items: [], hasMore: false }),
    openRoom: async (_target, quality, sourceId) => {
      const next = attempt() + 1;
      attempt.set(next);
      record(`open:${quality ?? "initial"}:${next}`);
      if (params.sourceSite) {
        record(`source:${sourceId ?? "initial"}`);
        const douyin = params.sourceSite === "douyin";
        const selectedSourceId = sourceId ?? (douyin ? "hls" : "cdn-b");
        return {
          ...sessionFor(sourceId ? NEW_PLAYBACK_URL : OLD_PLAYBACK_URL, true, "720p", QUALITIES),
          sources: douyin ? [
            { id: "hls", label: "线路1", protocol: "hls" },
            { id: "flv", label: "FLV 直连", protocol: "flv", flvDirect: true },
          ] : [
            { id: "cdn-b", label: "线路1", protocol: "flv" },
            { id: "cdn-a", label: "线路2", protocol: "flv" },
          ],
          selectedSourceId,
          directProtocol: douyin ? selectedSourceId === "flv" ? "flv" : "hls" : undefined,
        };
      }
      if (params.sourceSwitch) {
        record(`source:${sourceId ?? "initial"}`);
        if (next === 2) throw new Error("该线路已不可用，请重新打开直播间");
        return {
          ...sessionFor(sourceId ? NEW_PLAYBACK_URL : OLD_PLAYBACK_URL, true, "720p", QUALITIES),
          sources: [
            { id: "ts", label: "线路1", hlsFormat: "ts" },
            { id: "fmp4", label: "线路2", hlsFormat: "fmp4" },
            { id: "flv", label: "FLV 直连", flvDirect: true },
          ],
          selectedSourceId: sourceId ?? "flv",
          directProtocol: sourceId ? "hls" : "flv",
        };
      }
      if (next === 1) {
        return sessionFor(params.mediaUrl ?? sample ?? OLD_PLAYBACK_URL, true, "720p", QUALITIES);
      }
      if (quality === "1080p" && firstQualitySwitch) {
        firstQualitySwitch = false;
        if (!params.holdSwitch) return sessionFor(null, false, null, []);
        await new Promise<void>((resolve) => {
          switchPending.set(true);
          releaseSwitch = resolve;
        });
      }
      return sessionFor(
        sample ?? NEW_PLAYBACK_URL,
        true,
        quality ?? "1080p",
        QUALITIES,
      );
    },
    closeRoom: (playbackUrl) => record(`close:${playbackUrl}`),
    recordWatch: async () => {},
    chat,
    danmakuSend: params.composer ? {
      status: async () => ({ available: true, message: "可发送" }),
      send: async (_siteId, _roomId, message) => {
        if (message === "发送失败") throw new Error("模拟发送失败");
        record(`send:${message}`);
      },
    } : undefined,
    danmakuFavorites: params.composer ? {
      list: async () => [{ content: "收藏样例", addedAt: 1 }],
      add: async (_siteId, content) => record(`favorite:${content}`),
      remove: async () => {},
    } : undefined,
    danmakuSendHistory: params.composer ? {
      list: async () => [{ ...target, roomTitle: "", roomUserName: "", content: "历史样例", sentAt: 1 }],
      clear: async () => record("clear-history"),
    } : undefined,
  };

  return (
    <View class="min-h-0 flex-1 flex-col">
      <Text
        testID="live-quality-test-calls"
        class="px-5 py-2 text-sm text-muted-foreground"
      >
        {calls().join(" || ")}
      </Text>
      <If when={params.chatTest === true}>
        <Text testID="live-chat-test-latest">最新弹幕 {chatMessages().at(-1)?.id ?? 0}</Text>
        <Button accessibilityLabel="追加测试弹幕" onPress={appendChatMessage}>
          <Text>追加测试弹幕</Text>
        </Button>
      </If>
      <If when={params.holdSwitch}>
        <Button
          testID="live-release-quality-open"
          disabled={!switchPending()}
          onPress={() => {
            switchPending.set(false);
            releaseSwitch?.();
          }}
        >
          <Text>放行画质请求</Text>
        </Button>
      </If>
      <LiveRoomView
        api={api}
        target={() => target}
        onBack={() => {}}
      />
    </View>
  );
}

mount(() => {
  if (platform.os === "windows" && Application.launch().args.includes("--danmaku-bench")) {
    const video = Application.launch().args.find((arg) => arg.startsWith("--bench-video="))?.slice("--bench-video=".length);
    const perSecond = Number(Application.launch().args.find((arg) => arg.startsWith("--bench-rate="))?.slice("--bench-rate=".length));
    const rate = [10, 50, 100, 300].includes(perSecond) ? perSecond : 200;
    return <DanmakuEchoTestEntry count={Math.ceil(rate / 4)} continuous video={video} perSecond={rate} />;
  }
  if (platform.os !== "android" || Object.keys(host.params).length) return <TestEntry />;
  const rate = DanmakuDisplay.benchmarkRate();
  return (
    <If when={fpsEnabled()} else={<TestEntry />}>
      <DanmakuEchoTestEntry count={Math.ceil(rate / 4)} continuous perSecond={rate} />
    </If>
  );
});
