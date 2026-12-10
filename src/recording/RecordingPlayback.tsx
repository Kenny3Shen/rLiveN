import { cleanup, effect, keymap, List, resource, signal, Text, Video, View } from "nsh";
import type { VideoRef } from "nsh";
import { Slider, Tab, Tabs } from "nsh/base";
import { Recording, Settings, type NativeRecordingItem } from "rlive-native";
import { filterRecordedDanmakuEntries, parseRecordedDanmakuSidecar } from "../features/recording/recordedDanmaku";
import { AnchorAvatar } from "../follow/AnchorAvatar";
import { createPlayerChrome, PlayerChromeBand } from "../player/chrome";
import { createPlayerFullscreen } from "../player/fullscreen";
import { PlayerAudioControls } from "../player/PlayerAudioControls";
import { playerAudioMuted, playerAudioVolume, togglePlayerAudioMute } from "../player/playerAudioPreference";
import { formatByteSize } from "../shared/formatByteSize";
import { SITE_LABELS, isSiteId } from "../shared/siteId";
import { Badge, Button, EmptyState, Icon, IconButton } from "../ui";
import { SiteLogo } from "../ui/SiteLogo";
import { recordingMessage } from "./recordingController";
import { formatRecordingDate, formatRecordingTime, recordingStatusLabel } from "./recordingFormat";
import { rememberReplayPosition, replayPosition } from "./replayPosition";

const TRACK_BYTE_LIMIT = 32 * 1024 * 1024;
let nextReplayKey = 0;

export function RecordingPlayback(props: {
  item: NativeRecordingItem;
  busy: boolean;
  onBack: () => void;
  onReveal: () => void;
  onExportAss: () => void;
}) {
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
  const advanced = signal(false);
  const sidebarOpen = signal(true);
  const showTrack = signal(false);
  const audioOpen = signal(false);
  const rate = signal(1);
  const failure = signal<string | null>(null);
  const viewportFocused = signal(false);
  const media = resource(async () => {
    const [url, resume] = await Promise.all([Recording.startReplay(id, key), replayPosition(id)]);
    if (disposed) Recording.closeReplay(key);
    return { url, resume };
  });
  const track = resource(() => sidebarOpen() && showTrack(), async (_, { signal: abortSignal }) => {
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
  const { fullScreen, windowMode, toggleFullScreen, restoreWindowMode } = createPlayerFullscreen({
    canEnter: () => Boolean(media()) && !failure(),
    popupOpen: audioOpen,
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
  const chrome = createPlayerChrome({
    windowMode,
    canAutoHide: () => advanced() && !paused() && !error() && !audioOpen() && dragging() === null,
  });
  const user = () => props.item.userName || (props.item.siteId ? "未知主播" : "IPTV");
  const siteLabel = () => props.item.siteId ? SITE_LABELS[props.item.siteId] ?? props.item.siteId : "IPTV";
  const canExport = () => props.item.includeDanmaku && props.item.danmakuCount > 0;

  return (
    <View testID="recording-playback" class="min-h-0 flex-1 flex-col bg-background">
      <View class="min-h-0 flex-1 flex-row">
        <View
          class="relative min-w-0 flex-1 overflow-hidden bg-media-stage"
          focusable
          onFocus={() => viewportFocused.set(true)}
          onBlur={() => viewportFocused.set(false)}
          onFocusIn={() => chrome.setFocused(true)}
          onFocusOut={() => chrome.setFocused(false)}
          onMouseEnter={chrome.reveal}
          onMouseMove={chrome.reveal}
          onMouseLeave={chrome.leaveStage}
          testID="recording-playback-stage"
          accessibilityLabel="录制回放画面"
        >
          <If when={media() && !error() ? media() : undefined}>
            {(ready) => (
              <Video
                testID="recording-playback-video"
                ref={(node) => { video = node; }}
                class="absolute inset-0 size-full object-contain"
                src={ready().url}
                controls={false}
                focusable={false}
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
                  if (!advanced() && currentTime > 0.05) advanced.set(true);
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
          <PlayerChromeBand edge="top" visible={chrome.visible()} onHoverChange={chrome.setHovered} testID="recording-playback-hud">
            <IconButton size="media" placement="bottom" icon="chevron-left" label={fullScreen() ? "退出全屏" : "返回录制库"} testID="recording-playback-back" onPress={back} />
            <Text class="min-w-0 shrink truncate text-base font-semibold text-media-controls-foreground">{props.item.title}</Text>
            <Text class="min-w-0 shrink truncate text-sm text-media-controls-foreground/80">{user()}</Text>
            <If when={isSiteId(props.item.siteId) ? props.item.siteId : null}>
              {(site) => <SiteLogo siteId={site()} className="size-3.5" tone="media" />}
            </If>
            <Text class="shrink-0 text-xs tabular-nums text-media-controls-foreground/80">{props.item.roomId}</Text>
          </PlayerChromeBand>
          <PlayerChromeBand edge="bottom" visible={chrome.visible()} onHoverChange={chrome.setHovered} testID="recording-playback-controls">
            <View class="min-w-0 flex-1 gap-1">
              <View class="h-7 min-w-0 flex-row items-center gap-2">
                <Text testID="recording-playback-position" class="shrink-0 text-xs tabular-nums text-media-controls-foreground">{clock()}</Text>
                <Slider
                  min={0}
                  max={Math.max(1, duration())}
                  step={0.25}
                  value={dragging() ?? position()}
                  disabled={!media() || Boolean(error()) || duration() <= 0}
                  accessibilityLabel="录制回放进度"
                  class="min-w-16 flex-1"
                  trackClass="h-7 w-full justify-center"
                  indicatorClass="h-1 rounded-full bg-media-controls-foreground/45"
                  thumbClass="size-3 rounded-full bg-media-controls-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  onChange={({ value }) => { if (typeof value === "number") dragging.set(value); }}
                  onChangeEnd={({ value }) => { dragging.set(null); if (typeof value === "number") seek(value); }}
                />
                <Text class="shrink-0 text-xs tabular-nums text-media-controls-foreground/80">{formatRecordingTime(duration() * 1000)}</Text>
              </View>
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-1">
                  <IconButton size="media" icon={paused() ? "play" : "pause"} label={paused() ? "继续回放" : "暂停回放"} disabled={!media() || Boolean(error())} onPress={togglePause} />
                  <IconButton size="media" icon="refresh-cw" label="从头播放" disabled={!media() || Boolean(error())} onPress={() => { seek(0); paused.set(false); }} />
                  <PlayerAudioControls scope="recording" onOpenChange={audioOpen.set} />
                </View>
                <View class="flex-row items-center gap-1">
                  <Button variant="media" size="media" accessibilityLabel={`播放速度 ${rate()} 倍，点击切换`} onPress={() => rate.update((value) => value === 2 ? 0.5 : value + 0.5)}>
                    <Text class="text-sm font-medium text-media-controls-foreground">{rate()}×</Text>
                  </Button>
                  <If when={!fullScreen()}>
                    <IconButton size="media" icon={sidebarOpen() ? "panel-right-close" : "panel-right-open"} label={sidebarOpen() ? "隐藏回放侧栏" : "显示回放侧栏"} onPress={() => sidebarOpen.update((value) => !value)} />
                  </If>
                  <IconButton size="media" icon={fullScreen() ? "shrink" : "expand"} label={fullScreen() ? "退出全屏" : "全屏"} disabled={!media() || Boolean(error())} onPress={toggleFullScreen} />
                </View>
              </View>
            </View>
          </PlayerChromeBand>
        </View>
        <If when={sidebarOpen() && !fullScreen()}>
          <View role="region" accessibilityLabel="录制回放侧栏" testID="recording-playback-sidebar" class="min-h-0 w-[300px] shrink-0 border-l border-border-subtle bg-sidebar lg:w-80">
            <View class="h-[77px] shrink-0 justify-center border-b border-border-subtle px-2.5">
              <View class="flex-row items-center gap-2.5 rounded-[16.8px] border border-border-subtle bg-card p-2.5">
                <AnchorAvatar name={user} face={() => ""} class="size-10" />
                <View class="min-w-0 flex-1 gap-1">
                  <Text class="truncate text-sm font-semibold leading-5 text-foreground">{user()}</Text>
                  <View class="flex-row items-center gap-1.5">
                    <If when={isSiteId(props.item.siteId) ? props.item.siteId : null}>
                      {(site) => <SiteLogo siteId={site()} className="size-3.5" />}
                    </If>
                    <Text class="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                      {siteLabel()}{props.item.roomId ? ` 房间 ${props.item.roomId}` : ""}
                    </Text>
                  </View>
                </View>
              </View>
            </View>
            <Tabs orientation="horizontal" accessibilityLabel="回放侧栏页签" class="h-11 shrink-0 flex-row border-b border-border-subtle px-2" indicatorClass="bottom-0 h-0.5 bg-primary">
              <Tab selected={!showTrack()} class={replayTabClass} onPress={() => showTrack.set(false)}>
                <Text class="text-sm font-medium text-muted-foreground group-selected:text-foreground">录制信息</Text>
              </Tab>
              <Tab selected={showTrack()} class={replayTabClass} onPress={() => showTrack.set(true)}>
                <Text class="text-sm font-medium text-muted-foreground group-selected:text-foreground">弹幕</Text>
              </Tab>
            </Tabs>
            <If when={!showTrack()}>
              <View class="px-3">
                <ReplayDetail label="开始时间" value={formatRecordingDate(props.item.startedAt)} />
                <ReplayDetail label="时长" value={formatRecordingTime(props.item.durationMs)} />
                <ReplayDetail label="文件大小" value={formatByteSize(props.item.sizeBytes)} />
                <ReplayDetail label="弹幕" value={props.item.includeDanmaku ? `${props.item.danmakuCount} 条` : "未录制"} />
                <ReplayDetail label="状态" value={recordingStatusLabel(props.item.status)} badge />
              </View>
            </If>
            <If when={showTrack()}>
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
            </If>
          </View>
        </If>
      </View>
      <If when={!fullScreen()}>
        <View class="h-[41px] shrink-0 flex-row items-center justify-between gap-1.5 border-t border-border-subtle bg-sidebar px-3">
          <Button variant="ghost" size="compact" accessibilityLabel="返回录制库" testID="recording-playback-footer-back" onPress={back}>
            <Icon name="chevron-left" size={14} tone="foreground" />
            <Text class="text-[12.8px] font-medium text-foreground">返回录制库</Text>
          </Button>
          <View class="flex-row gap-1.5">
            <If when={canExport()}>
              <Button variant="ghost" size="compact" label="导出弹幕字幕" disabled={props.busy} onPress={props.onExportAss} />
            </If>
            <Button variant="ghost" size="compact" accessibilityLabel="打开文件位置" disabled={props.busy} onPress={props.onReveal}>
              <Icon name="folder-open" size={14} tone="foreground" />
              <Text class="text-[12.8px] font-medium text-foreground">打开文件位置</Text>
            </Button>
          </View>
        </View>
      </If>
    </View>
  );
}

const replayTabClass = "group h-full min-w-0 flex-1 items-center justify-center hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function ReplayDetail(props: { label: string; value: string; badge?: boolean }) {
  return (
    <View class="h-[46px] flex-row items-center justify-between gap-2 border-b border-border-subtle">
      <Text class="shrink-0 text-xs text-muted-foreground">{props.label}</Text>
      <If when={props.badge} else={<Text class="min-w-0 shrink truncate text-sm font-medium tabular-nums text-foreground">{props.value}</Text>}>
        <Badge label={props.value} tone="secondary" pill />
      </If>
    </View>
  );
}
