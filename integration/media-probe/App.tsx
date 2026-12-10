import { batch, mount, signal, Text, Video, View, type VideoRef } from "nsh";
import { Window } from "nsh/desktop";
import { Danmaku } from "./Danmaku";
import sampleVideo from "./sample.mp4";
import { ControlButton, SourceInput } from "./ui/Controls";

function MediaProbe() {
  let video: VideoRef | undefined;
  const source = signal(sampleVideo);
  const address = signal("");
  const inputError = signal("");
  const playbackError = signal("");
  const paused = signal(false);
  const buffering = signal(false);
  const ended = signal(false);
  const duration = signal<number | null>(null);
  const time = signal(0);
  const width = signal(0);
  const danmakuEnabled = signal(true);

  const timeLabel = () => `${time().toFixed(2)} 秒`;
  const ready = () => duration() !== null && !playbackError();
  const canSeekToEight = () => {
    const length = duration();
    return ready() && length !== null && Number.isFinite(length) && length > 8;
  };
  const status = () => {
    if (playbackError()) return "播放失败";
    if (!ready()) return "正在打开视频";
    if (paused()) return "已暂停";
    if (ended()) return "已播放完毕";
    if (buffering()) return "正在缓冲";
    return time() > 0 ? "播放中" : "等待首帧";
  };

  function openSource(next: string) {
    inputError.set("");
    if (next === source()) return;
    batch(() => {
      playbackError.set("");
      paused.set(false);
      buffering.set(false);
      ended.set(false);
      duration.set(null);
      time.set(0);
      source.set(next);
    });
  }

  function openAddress() {
    const url = address().trim();
    if (!/^https?:\/\/[^/\s]+[^\s]*$/i.test(url)) {
      inputError.set("请输入完整的 HTTP 或 HTTPS 视频地址。");
      return;
    }
    openSource(url);
  }

  function seek(seconds: number) {
    if (!video) return;
    video.seek(seconds);
    batch(() => {
      time.set(seconds);
      ended.set(false);
    });
  }

  function togglePlayback() {
    if (ended()) seek(0);
    else paused.update((value) => !value);
  }

  return (
    <View class="flex-1 gap-3 bg-background p-4">
      <View class="flex-row items-center justify-between gap-3">
        <Text role="header" class="text-xl font-semibold text-foreground">
          视频与弹幕
        </Text>
        <Text
          testID="playback-status"
          class={playbackError() ? "text-sm text-destructive" : "text-sm text-muted-foreground"}
        >
          {status()}
        </Text>
      </View>
      <View class="flex-row items-center gap-2">
        <SourceInput value={address()} onChange={address.set} onSubmit={openAddress} />
        <ControlButton label="试播地址" onPress={openAddress} />
        <ControlButton
          label="播放样片"
          onPress={() => {
            if (source() !== sampleVideo) openSource(sampleVideo);
            else if (ready()) {
              seek(0);
              paused.set(false);
            }
          }}
        />
      </View>
      <If when={inputError() || playbackError()}>
        <Text testID="media-error" style={{ numberOfLines: 2 }} class="text-sm text-destructive">
          {inputError() || "Media Foundation 无法播放此来源。请检查地址或改用本地样片。"}
        </Text>
      </If>
      <View
        class="relative min-h-0 flex-1 overflow-hidden rounded-lg bg-stage"
        onLayout={({ bounds }) => width.set(bounds.size.width)}
      >
        <Video
          ref={video}
          testID="native-video"
          src={source()}
          paused={paused()}
          volume={0.2}
          progressUpdateInterval={32}
          class="h-full w-full object-contain"
          onLoad={({ duration: length }) => duration.set(length)}
          onProgress={({ currentTime }) => {
            if (!paused() && Number.isFinite(currentTime)) time.set(currentTime);
          }}
          onBuffer={({ isBuffering }) => buffering.set(isBuffering)}
          onEnd={() => ended.set(true)}
          onError={({ message }) => {
            console.warn("Media Foundation:", message);
            playbackError.set(message || "未知播放错误");
          }}
        />
        <Danmaku time={time()} width={width()} enabled={danmakuEnabled() && ready()} />
      </View>
      <View class="flex-row items-center gap-2">
        <ControlButton
          label={ended() ? "重播" : paused() ? "播放" : "暂停"}
          primary
          disabled={!ready()}
          onPress={togglePlayback}
        />
        <ControlButton label="跳到 8 秒" disabled={!canSeekToEight()} onPress={() => seek(8)} />
        <ControlButton
          label={danmakuEnabled() ? "隐藏弹幕" : "显示弹幕"}
          onPress={() => danmakuEnabled.update((value) => !value)}
        />
        <View class="flex-1" />
        <Text testID="media-time" class="font-mono text-sm text-muted-foreground">
          {timeLabel()}
        </Text>
      </View>
    </View>
  );
}

mount(() => <Window id="main">{MediaProbe}</Window>);
