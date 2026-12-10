import { cleanup, effect, keymap, List, resource, signal, Text, Video, View } from "nsh";
import type { VideoRef } from "nsh";
import { Slider } from "nsh/base";
import { Recording, Settings, type NativeRecordingItem } from "rlive-native";
import { filterRecordedDanmakuEntries, parseRecordedDanmakuSidecar } from "../features/recording/recordedDanmaku";
import { createPlayerFullscreen } from "../player/fullscreen";
import { playerAudioMuted, playerAudioVolume, togglePlayerAudioMute } from "../player/playerAudioPreference";
import { Button, EmptyState, IconButton } from "../ui";
import { recordingMessage } from "./recordingController";
import { formatRecordingTime } from "./recordingFormat";
import { rememberReplayPosition, replayPosition } from "./replayPosition";

const TRACK_BYTE_LIMIT = 32 * 1024 * 1024;
let nextReplayKey = 0;

export function RecordingPlayback(props: { item: NativeRecordingItem; onBack: () => void }) {
  const key = ++nextReplayKey;
  const id = props.item.id;
  let video: VideoRef | undefined;
  let loaded = false;
  let lastSavedAt = 0;
  let disposed = false;
  const position = signal(0);
  const duration = signal(props.item.durationMs / 1000);
  const dragging = signal<number | null>(null);
  const paused = signal(false);
  const ended = signal(false);
  const showTrack = signal(false);
  const rate = signal(1);
  const failure = signal<string | null>(null);
  const viewportFocused = signal(false);
  const media = resource(async () => {
    const [url, resume] = await Promise.all([Recording.startReplay(id, key), replayPosition(id)]);
    if (disposed) Recording.closeReplay(key);
    return { url, resume };
  });
  const track = resource(showTrack, async (_, { signal: abortSignal }) => {
    const [url, filter] = await Promise.all([Recording.replayDanmakuUrl(id), Settings.getDanmakuFilter()]);
    if (!url) return [];
    const response = await fetch(url, { signal: abortSignal });
    const size = Number(response.headers.get("content-length"));
    if (!response.ok || !Number.isFinite(size) || size > TRACK_BYTE_LIMIT) {
      throw new Error("无法在应用内读取这段弹幕，可从录制库导出 ASS。");
    }
    return filterRecordedDanmakuEntries(parseRecordedDanmakuSidecar(await response.text()), {
      filterGifts: filter.filterGifts,
      showSuperChat: filter.superChatEnabled ?? true,
      shieldWords: filter.shieldWords,
      blockedUsers: filter.blockedUsers,
    });
  });
  const { fullScreen, toggleFullScreen, restoreWindowMode } = createPlayerFullscreen({
    canEnter: () => Boolean(media()) && !failure(),
    popupOpen: () => false,
  });

  function setDuration(seconds: number) {
    if (Number.isFinite(seconds) && seconds > 0) duration.set(seconds);
  }

  function seek(seconds: number) {
    if (!video || !Number.isFinite(seconds)) return;
    const next = Math.max(0, Math.min(seconds, duration()));
    video.seek(next);
    ended.set(false);
    position.set(next);
  }

  function togglePause() {
    if (!media() || failure()) return;
    if (ended()) {
      seek(0);
      paused.set(false);
    } else paused.update((value) => !value);
  }

  function back() {
    if (fullScreen()) restoreWindowMode(true);
    else props.onBack();
  }

  effect(() => {
    if (!viewportFocused()) return;
    const play = keymap.bind("Space", togglePause, { scope: "app" });
    const mute = keymap.bind("m", togglePlayerAudioMute, { scope: "app" });
    const fullscreen = keymap.bind("f", toggleFullScreen, { scope: "app" });
    return () => { play(); mute(); fullscreen(); };
  });

  cleanup(() => {
    disposed = true;
    Recording.closeReplay(key);
    if (loaded) rememberReplayPosition(id, position(), duration());
  });

  const error = () => failure() ?? (media.state() === "errored" ? recordingMessage(media.error()) : null);
  const clock = () => formatRecordingTime((dragging() ?? position()) * 1000);

  return (
    <View testID="recording-playback" class="min-h-0 flex-1 flex-col bg-background">
      <View class="min-h-0 flex-1 flex-row">
        <View
          class="relative min-w-0 flex-1 bg-media-stage"
          focusable
          onFocusIn={() => viewportFocused.set(true)}
          onFocusOut={() => viewportFocused.set(false)}
          accessibilityLabel="录制回放画面"
        >
          <If when={media() && !error() ? media() : undefined}>
            {(ready) => (
              <Video
                testID="recording-playback-video"
                ref={(node) => { video = node; }}
                class="absolute inset-0 size-full"
                src={ready().url}
                controls={false}
                paused={paused()}
                rate={rate()}
                muted={playerAudioMuted()}
                volume={playerAudioVolume()}
                onLoad={({ duration: seconds }) => {
                  setDuration(seconds);
                  if (!loaded && ready().resume >= 3 && ready().resume < duration() - 5) seek(ready().resume);
                  loaded = true;
                }}
                onProgress={({ currentTime, duration: seconds }) => {
                  setDuration(seconds);
                  if (!Number.isFinite(currentTime) || currentTime < 0) return;
                  position.set(currentTime);
                  if (loaded && Date.now() - lastSavedAt >= 8000) {
                    lastSavedAt = Date.now();
                    rememberReplayPosition(id, currentTime, duration());
                  }
                }}
                onEnd={() => {
                  ended.set(true);
                  paused.set(true);
                  position.set(duration());
                  rememberReplayPosition(id, duration(), duration());
                }}
                onError={() => failure.set("Windows 播放器无法解码该录制，请尝试外部播放器。")}
              />
            )}
          </If>
          <If when={!media() && !error()}>
            <View class="absolute inset-0 items-center justify-center">
              <Text class="text-sm text-media-controls-foreground">正在准备本地回放</Text>
            </View>
          </If>
          <If when={error()}>
            {(problem) => (
              <View class="absolute inset-0 items-center justify-center gap-3 px-5">
                <Text role="alert" class="text-center text-sm text-media-controls-foreground">{problem()}</Text>
                <Button label="用外部播放器打开" size="sm" onPress={() => void Recording.playExternal(id).catch((reason) => failure.set(recordingMessage(reason)))} />
              </View>
            )}
          </If>
        </View>
        <If when={showTrack() && !fullScreen()}>
          <View class="min-h-0 w-[300px] shrink-0 border-l border-border bg-card">
            <Text class="border-b border-border px-3 py-2.5 text-sm font-semibold text-foreground">录制弹幕</Text>
            <If when={track.state() === "errored"}>
              <Text role="alert" class="p-3 text-sm text-destructive">{recordingMessage(track.error())}</Text>
            </If>
            <If when={track() && !track()?.length}>
              <EmptyState title="没有可显示的弹幕" icon="message-square-text" />
            </If>
            <List class="min-h-0 flex-1 p-2" each={track() ?? []} keyExtractor={(entry) => String(entry.sequence)} estimatedItemSize={36}>
              {(entry) => (
                <Button variant="ghost" size="compact" class="w-full justify-start" onPress={() => seek(entry().offsetMs / 1000)}>
                  <Text class="shrink-0 text-sm tabular-nums text-muted-foreground">{formatRecordingTime(entry().offsetMs)}</Text>
                  <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{entry().event.user}：{entry().text}</Text>
                </Button>
              )}
            </List>
          </View>
        </If>
      </View>
      <View class="shrink-0 flex-row items-center gap-2 border-t border-border bg-card px-3 py-1.5">
        <IconButton size="iconSm" icon="chevron-left" label={fullScreen() ? "退出全屏" : "返回录制库"} testID="recording-playback-back" onPress={back} />
        <IconButton size="iconSm" icon={paused() ? "play" : "pause"} label={paused() ? "继续回放" : "暂停回放"} disabled={!media() || Boolean(error())} onPress={togglePause} />
        <IconButton size="iconSm" icon={playerAudioMuted() ? "volume-x" : "volume-2"} label={playerAudioMuted() ? "取消静音" : "静音"} onPress={togglePlayerAudioMute} />
        <Text testID="recording-playback-position" class="shrink-0 text-sm tabular-nums text-muted-foreground">{clock()}</Text>
        <Slider
          min={0}
          max={Math.max(1, duration())}
          step={0.25}
          value={dragging() ?? position()}
          disabled={!media() || Boolean(error()) || duration() <= 0}
          accessibilityLabel="录制回放进度"
          class="min-w-16 flex-1"
          trackClass="h-7 w-full justify-center"
          indicatorClass="h-1 rounded-full bg-muted"
          thumbClass="size-3 rounded-full border border-ring bg-primary-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onChange={({ value }) => { if (typeof value === "number") dragging.set(value); }}
          onChangeEnd={({ value }) => { dragging.set(null); if (typeof value === "number") seek(value); }}
        />
        <Text class="shrink-0 text-sm tabular-nums text-muted-foreground">{formatRecordingTime(duration() * 1000)}</Text>
        <Button label={`${rate()}×`} accessibilityLabel={`播放速度 ${rate()} 倍，点击切换`} size="compact" onPress={() => rate.update((value) => value === 2 ? 0.5 : value + 0.5)} />
        <If when={props.item.danmakuCount > 0 && !fullScreen()}>
          <IconButton size="iconSm" icon="message-square-text" label={showTrack() ? "隐藏录制弹幕" : "显示录制弹幕"} selected={showTrack()} onPress={() => showTrack.update((value) => !value)} />
        </If>
        <IconButton size="iconSm" icon={fullScreen() ? "shrink" : "expand"} label={fullScreen() ? "退出全屏" : "全屏"} disabled={!media() || Boolean(error())} onPress={toggleFullScreen} />
      </View>
    </View>
  );
}
