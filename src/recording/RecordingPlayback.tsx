import { batch, cleanup, effect, keymap, List, reduceMotion, resource, signal, Text, Video, View } from "nsh";
import type { VideoRef, ViewRef } from "nsh";
import { Radio, RadioGroup, Slider, Tab, Tabs } from "nsh/base";
import { Recording, Settings, type NativeRecordingItem } from "rlive-native";
import { DANMAKU_MERGE_WINDOW_SECONDS_DEFAULT } from "../shared/danmakuAggregation";
import { filterRecordedDanmakuEntries, parseRecordedDanmakuSidecar } from "../features/recording/recordedDanmaku";
import { AnchorAvatar } from "../follow/AnchorAvatar";
import { createPlayerChrome, PlayerChromeBand } from "../player/chrome";
import { createPlayerFullscreen } from "../player/fullscreen";
import { PlayerAudioControls } from "../player/PlayerAudioControls";
import { PlayerFailureCard } from "../player/PlayerFailureCard";
import { playerAudioMuted, playerAudioVolume, togglePlayerAudioMute } from "../player/playerAudioPreference";
import { formatByteSize } from "../shared/formatByteSize";
import { SITE_LABELS, isSiteId } from "../shared/siteId";
import { Badge, Button, EmptyState, Icon, IconButton, type BadgeTone } from "../ui";
import { MediaPopover } from "../ui/MediaPopup";
import { colorMotion, popupMotion } from "../ui/motion";
import { SiteLogo } from "../ui/SiteLogo";
import { DEFAULT_DANMAKU_APPEARANCE } from "../settings/danmakuAppearance";
import { recordingMessage } from "./recordingController";
import { formatRecordingDate, formatRecordingTime, recordingStatusLabel } from "./recordingFormat";
import { RecordedDanmakuOverlay } from "./RecordedDanmakuOverlay";
import { rememberReplayPosition, replayPosition } from "./replayPosition";

const TRACK_BYTE_LIMIT = 32 * 1024 * 1024;
const PLAYBACK_RATES = [0.25, 0.5, 1.0, 1.5, 2.0];
const STAGE_TAP_INTERVAL_MS = 200;
const REPLAY_SEEK_STEP = 5;
const protocolLabels: Record<string, string> = { flv: "FLV", hls: "HLS", mpeg_ts: "MPEG-TS", native: "原生" };
let nextReplayKey = 0;

export function RecordingPlayback(props: {
  item: NativeRecordingItem;
  busy: boolean;
  onBack: () => void;
  onReveal: () => void;
  onExportAss: () => void;
}) {
  const id = props.item.id;
  let requestKey: number | undefined;
  let retryAt: number | undefined;
  let video: VideoRef | undefined;
  let stageRef: ViewRef | undefined;
  let lastClock: number | null = null;
  let pendingTap: ReturnType<typeof setTimeout> | undefined;
  let played = false;
  let lastSavedAt = 0;
  const position = signal(0);
  const duration = signal(props.item.durationMs / 1000);
  const dragging = signal<number | null>(null);
  const paused = signal(false);
  const ended = signal(false);
  const advanced = signal(false);
  const buffering = signal(false);
  const showTrack = signal(false);
  const showTotal = signal(false);
  const audioOpen = signal(false);
  const rateOpen = signal(false);
  const rate = signal(1);
  const failure = signal<string | null>(null);
  const failureDismissed = signal(false);
  const viewportFocused = signal(false);
  const popupOpen = () => audioOpen() || rateOpen();
  const media = resource(async ({ signal: abortSignal }) => {
    const key = ++nextReplayKey;
    requestKey = key;
    const target = retryAt;
    try {
      const [url, resume] = await Promise.all([Recording.startReplay(id, key), target ?? replayPosition(id)]);
      return { key, url, resume, retry: target !== undefined };
    } finally {
      if (abortSignal.aborted) Recording.closeReplay(key);
    }
  });
  const error = () => failure() ?? (media.state() === "errored" ? recordingMessage(media.error()) : null);
  const currentMedia = () => media.state() === "ready" && !failure() ? media() : undefined;
  const mediaEntries = () => {
    const current = currentMedia();
    return current ? [current] : [];
  };
  const canControl = () => currentMedia() !== undefined;
  const canRetry = () => !media.loading() && (canControl() || Boolean(error()));
  const { fullScreen, windowMode, toggleFullScreen, restoreWindowMode } = createPlayerFullscreen({
    canEnter: canControl,
    popupOpen,
  });
  const danmakuAppearance = resource(() => Settings.getDanmakuAppearance());
  const danmakuFilter = resource(() => Settings.getDanmakuFilter());
  const track = resource(() => props.item.includeDanmaku, async (_, { signal: abortSignal }) => {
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
  function setDuration(seconds: number) {
    if (Number.isFinite(seconds) && seconds > 0) duration.set(seconds);
  }

  function seek(seconds: number) {
    if (!video || !canControl() || !Number.isFinite(seconds)) return;
    const next = Math.max(0, duration() > 0 ? Math.min(seconds, duration()) : seconds);
    lastClock = null;
    video.seek(next);
    ended.set(false);
    position.set(next);
  }

  function togglePause() {
    if (!canControl()) return;
    if (ended()) {
      seek(0);
      paused.set(false);
    } else paused.update((value) => !value);
    chrome.reveal();
  }

  function retryPlayback() {
    if (!canRetry()) return;
    retryAt = position();
    lastClock = null;
    batch(() => {
      media.refetch();
      advanced.set(false);
      buffering.set(false);
      ended.set(false);
      dragging.set(null);
      failure.set(null);
      failureDismissed.set(false);
    });
    chrome.reveal();
  }

  function back() {
    if (fullScreen()) restoreWindowMode(true);
    else props.onBack();
  }

  const visiblePosition = () => dragging() ?? position();
  const displayedEndTime = () => showTotal()
    ? formatPlaybackTime(duration())
    : `-${formatPlaybackTime(duration() - visiblePosition())}`;
  const chrome = createPlayerChrome({
    windowMode,
    canAutoHide: () => advanced() && !paused() && !buffering() && !error() && !popupOpen() && dragging() === null,
  });

  function clearPendingTap() {
    if (pendingTap === undefined) return;
    clearTimeout(pendingTap);
    pendingTap = undefined;
  }

  function pressStage(clickCount: number) {
    if (clickCount === 0 || popupOpen() || (error() && !failureDismissed())) return;
    stageRef?.focus();
    chrome.setFocused(false);
    chrome.reveal();
    if (!canControl()) return;
    if (clickCount === 2 && pendingTap !== undefined) {
      clearPendingTap();
      toggleFullScreen();
    } else if (clickCount <= 2) {
      clearPendingTap();
      pendingTap = setTimeout(() => {
        pendingTap = undefined;
        if (viewportFocused() && !popupOpen()) togglePause();
      }, STAGE_TAP_INTERVAL_MS);
    }
  }

  effect(() => {
    canControl();
    advanced();
    buffering();
    chrome.reveal();
  });
  effect(() => {
    if (!viewportFocused() || popupOpen()) return;
    const toggles = keymap.bind({
      space: togglePause,
      k: togglePause,
      m: () => { togglePlayerAudioMute(); chrome.reveal(); },
      f: () => { toggleFullScreen(); chrome.reveal(); },
    }, { when: "notEditing" });
    const step = (seconds: number) => { seek(position() + seconds); chrome.reveal(); };
    const arrows = keymap.bind({ left: () => step(-REPLAY_SEEK_STEP), right: () => step(REPLAY_SEEK_STEP) }, {
      when: "notEditing",
      repeat: true,
    });
    return () => { toggles(); arrows(); };
  });
  cleanup(() => {
    clearPendingTap();
    if (requestKey !== undefined) Recording.closeReplay(requestKey);
    if (played) rememberReplayPosition(id, position(), duration());
  });

  const hudUser = () => props.item.userName.trim() || "本地录制";
  const siteLabel = () => props.item.siteId ? SITE_LABELS[props.item.siteId] ?? props.item.siteId : "IPTV";
  const user = () => props.item.userName.trim() || siteLabel();
  const face = () => props.item.userAvatar?.trim() || props.item.cover;
  const canExport = () => props.item.includeDanmaku && props.item.danmakuCount > 0;

  return (
    <View testID="recording-playback" class="min-h-0 flex-1 flex-col bg-background">
      <View class="min-h-0 flex-1 flex-row">
        <View
          class="relative min-w-0 flex-1 overflow-hidden bg-media-stage"
          ref={(node) => { stageRef = node; }}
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
          accessibilityHint="按空格或 K 播放或暂停，左右方向键快退或快进，M 静音，F 全屏"
        >
          <Each of={mediaEntries()} key={(entry) => entry.key}>
            {(ready) => {
              const entry = ready();
              let loaded = false;
              const current = () => currentMedia()?.key === entry.key;
              return (
                <Video
                  testID="recording-playback-video"
                  ref={(node) => { video = node; }}
                  class="absolute inset-0 size-full object-contain"
                  src={entry.url}
                  controls={false}
                  focusable={false}
                  paused={paused()}
                  rate={rate()}
                  muted={playerAudioMuted()}
                  volume={playerAudioVolume()}
                  onLoad={({ duration: seconds }) => {
                    if (!current()) return;
                    setDuration(seconds);
                    if (!loaded && (entry.retry || (entry.resume >= 3 && entry.resume < duration() - 5))) seek(entry.resume);
                    loaded = true;
                  }}
                  onProgress={({ currentTime, duration: seconds }) => {
                    if (!current() || !loaded) return;
                    setDuration(seconds);
                    if (!Number.isFinite(currentTime) || currentTime < 0) return;
                    if (!advanced() && !paused() && lastClock !== null && currentTime > lastClock + 0.01) advanced.set(true);
                    lastClock = currentTime;
                    position.set(currentTime);
                    if (advanced()) played = true;
                    if (played && Date.now() - lastSavedAt >= 8000) {
                      lastSavedAt = Date.now();
                      rememberReplayPosition(id, currentTime, duration());
                    }
                  }}
                  onBuffer={({ isBuffering }) => { if (current()) buffering.set(isBuffering); }}
                  onEnd={() => {
                    if (!current()) return;
                    ended.set(true);
                    paused.set(true);
                    position.set(duration());
                    rememberReplayPosition(id, duration(), duration());
                  }}
                  onError={() => { if (current()) failure.set("Windows 播放器无法解码该录制，请尝试外部播放器。"); }}
                />
              );
            }}
          </Each>
          <If when={track.state() === "ready" && Boolean(track()?.length)}>
            <RecordedDanmakuOverlay
              entries={() => track() ?? []}
              appearance={() => danmakuAppearance() ?? DEFAULT_DANMAKU_APPEARANCE}
              mergeWindowSeconds={() =>
                danmakuFilter()?.mergeWindowSeconds ?? DANMAKU_MERGE_WINDOW_SECONDS_DEFAULT
              }
              mediaTime={position}
              playing={() =>
                advanced() && !paused() && !buffering() && !ended() && !error()
              }
              playbackRate={rate}
            />
          </If>
          <View testID="recording-playback-surface" class="absolute inset-0" accessible={false} focusable={false} onPress={({ clickCount }) => pressStage(clickCount)} />
          <If when={!error() && (media.loading() || (!advanced() && !paused()) || buffering())}>
            <View class="absolute inset-0 items-center justify-center gap-[7.2px]" style={{ pointerEvents: "none" }}>
              <Icon name="loader-circle" size={18} tone="media" class="animate-spin motion-reduce:animate-none" />
              <Text class="text-sm text-media-controls-foreground" accessibilityLiveRegion="polite">{buffering() ? "正在缓冲…" : "正在加载录制…"}</Text>
            </View>
          </If>
          <If when={failureDismissed() ? null : error()}>
            {(problem) => (
              <PlayerFailureCard
                title="录制回放失败"
                message={problem()}
                testID="recording-playback-failure"
                onClose={() => failureDismissed.set(true)}
                onRetry={retryPlayback}
              >
                <Button variant="media" label="用外部播放器打开" size="sm" onPress={() => void Recording.playExternal(id).catch((reason) => failure.set(recordingMessage(reason)))} />
              </PlayerFailureCard>
            )}
          </If>
          <PlayerChromeBand edge="top" visible={chrome.visible()} onHoverChange={chrome.setHovered} testID="recording-playback-hud">
            <IconButton size="media" placement="bottom" icon="chevron-left" label={fullScreen() ? "退出全屏" : "返回录制库"} testID="recording-playback-back" onPress={back} />
            <View class="min-w-0 flex-1 flex-row items-center gap-1.5" style={{ pointerEvents: "none" }}>
              <Text class="min-w-0 shrink truncate text-base font-semibold text-media-controls-foreground">{props.item.title}</Text>
              <AnchorAvatar name={hudUser} face={face} class="size-6 bg-media-control-hover" />
              <Text class="min-w-0 shrink truncate text-sm text-media-controls-foreground/80">{hudUser()}</Text>
              <If when={props.item.roomId}>
                <View class="shrink-0 flex-row items-center gap-1 border-l border-media-controls-foreground/20 pl-1.5">
                  <If when={isSiteId(props.item.siteId) ? props.item.siteId : null}>
                    {(site) => <SiteLogo siteId={site()} className="size-3.5" tone="media" />}
                  </If>
                  <Text class="text-xs tabular-nums text-media-controls-foreground/80">{props.item.roomId}</Text>
                </View>
              </If>
            </View>
          </PlayerChromeBand>
          <PlayerChromeBand edge="bottom" visible={chrome.visible()} onHoverChange={chrome.setHovered} testID="recording-playback-controls">
            <View class="min-w-0 flex-1 gap-1">
              <View class="h-7 min-w-0 flex-row items-center gap-2">
                <Text testID="recording-playback-position" class="shrink-0 text-xs tabular-nums text-media-controls-foreground">{formatPlaybackTime(visiblePosition())}</Text>
                <Slider
                  min={0}
                  max={Math.max(1, duration())}
                  step={0.25}
                  value={visiblePosition()}
                  disabled={!canControl() || duration() <= 0}
                  accessibilityLabel="录制回放进度"
                  class="group min-w-16 flex-1"
                  trackClass="h-7 w-full justify-center"
                  indicatorClass="h-1 rounded-full bg-media-controls-foreground/25"
                  rangeClass="rounded-full bg-media-controls-foreground/80"
                  thumbClass="size-3 rounded-full bg-media-controls-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
                  onChange={({ value }) => { if (typeof value === "number") dragging.set(value); }}
                  onChangeEnd={({ value }) => { dragging.set(null); if (typeof value === "number") seek(value); }}
                />
                <Button variant="media" size="compact" class="px-0" testID="recording-playback-time-display" accessibilityLabel={showTotal() ? `总时长 ${displayedEndTime()}，显示剩余时间` : `剩余时间 ${displayedEndTime().slice(1)}，显示总时长`} onPress={() => showTotal.update((value) => !value)}>
                  <Text class="text-xs tabular-nums text-media-controls-foreground/80">{displayedEndTime()}</Text>
                </Button>
              </View>
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-1">
                  <IconButton size="media" icon={paused() ? "play" : "pause"} label={paused() ? "继续回放" : "暂停回放"} testID="recording-playback-pause" disabled={!canControl()} onPress={togglePause} />
                  <IconButton size="media" icon="refresh-cw" label="刷新播放" testID="recording-playback-refresh" disabled={!canRetry()} onPress={retryPlayback} />
                  <PlayerAudioControls scope="recording" onOpenChange={audioOpen.set} />
                </View>
                <View class="flex-row items-center gap-1">
                  <ReplayRateSettings rate={rate()} open={rateOpen()} disabled={!canControl()} onOpenChange={rateOpen.set} onSelect={rate.set} />
                  <IconButton size="media" icon={fullScreen() ? "shrink" : "expand"} label={fullScreen() ? "退出全屏" : "全屏"} testID="recording-playback-fullscreen" disabled={!fullScreen() && !canControl()} onPress={toggleFullScreen} />
                </View>
              </View>
            </View>
          </PlayerChromeBand>
        </View>
        <If when={!fullScreen()}>
          <View role="region" accessibilityLabel="录制回放侧栏" testID="recording-playback-sidebar" class="min-h-0 w-[300px] shrink-0 border-l border-border-subtle bg-sidebar lg:w-80">
            <View class="h-[77px] shrink-0 justify-center border-b border-border-subtle px-2.5">
              <View class="flex-row items-center gap-2.5 rounded-[16.8px] border border-border-subtle bg-card/75 px-2.5 py-2 shadow-sm">
                <AnchorAvatar name={user} face={face} class="size-11" />
                <View class="min-w-0 flex-1 gap-1">
                  <Text class="truncate text-sm font-semibold leading-5 text-foreground">{user()}</Text>
                  <View class="flex-row items-center gap-1.5">
                    <If when={isSiteId(props.item.siteId) ? props.item.siteId : null} else={<Icon name="iptv" size={14} tone="muted" />}>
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
                <ReplayDetail label="时长" value={formatPlaybackTime(props.item.durationMs / 1000)} />
                <ReplayDetail label="文件大小" value={formatByteSize(props.item.sizeBytes)} />
                <ReplayDetail label="格式" value={protocolLabels[props.item.protocol] ?? "未知"} badge="outline" />
                <ReplayDetail label="弹幕" value={props.item.includeDanmaku ? `${props.item.danmakuCount} 条` : "未录制"} />
                <ReplayDetail label="状态" value={recordingStatusLabel(props.item.status)} badge={props.item.status === "failed" ? "danger" : "secondary"} last />
                <If when={props.item.error}>
                  <View class="gap-1 py-3">
                    <Text class="text-sm font-medium text-foreground">{props.item.status === "failed" ? "录制失败" : "录制过程中断"}</Text>
                    <Text class="text-xs text-muted-foreground">{props.item.error}</Text>
                  </View>
                </If>
              </View>
            </If>
            <If when={showTrack()}>
              <If when={!props.item.includeDanmaku}>
                <Text class="px-3 py-6 text-center text-sm text-muted-foreground">这段录制未包含弹幕轨。</Text>
              </If>
              <If when={track.loading()}>
                <Text accessibilityLiveRegion="polite" class="px-3 py-6 text-center text-sm text-muted-foreground">正在加载录制弹幕…</Text>
              </If>
              <If when={track.state() === "errored"}>
                <View class="items-start gap-2 p-3">
                  <Text role="alert" class="text-sm text-destructive">录制弹幕加载失败：{recordingMessage(track.error())}</Text>
                  <Button label="重试" size="sm" onPress={track.refetch} />
                </View>
              </If>
              <If when={track.state() === "ready" && !track()?.length}>
                <EmptyState title="这段录制没有可显示的弹幕" icon="message-square-text" />
              </If>
              <If when={track.state() === "ready" && Boolean(track()?.length)}>
                <List class="min-h-0 flex-1 p-2" each={track() ?? []} keyExtractor={(entry) => String(entry.sequence)} estimatedItemSize={36} accessibilityLabel="录制弹幕">
                  {(entry) => (
                    <Button variant="ghost" size="compact" class="w-full justify-start" disabled={!canControl()} onPress={() => seek(entry().offsetMs / 1000)}>
                      <Text class="shrink-0 text-sm tabular-nums text-muted-foreground">{formatPlaybackTime(entry().offsetMs / 1000)}</Text>
                      <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{entry().event.user}：{entry().text}</Text>
                    </Button>
                  )}
                </List>
              </If>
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
              <Button variant="ghost" size="compact" accessibilityLabel="导出弹幕字幕" disabled={props.busy} onPress={props.onExportAss}>
                <Icon name="captions" size={14} tone="foreground" />
                <Text class="text-[12.8px] font-medium text-foreground">导出弹幕字幕</Text>
              </Button>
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

function formatPlaybackTime(seconds: number) {
  return formatRecordingTime(seconds * 1000).replace(/^0(?=\d:)/, "");
}

function ReplayRateSettings(props: {
  rate: number;
  open: boolean;
  disabled: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (rate: number) => void;
}) {
  return (
    <MediaPopover
      open={props.open}
      onOpenChange={({ open }) => props.onOpenChange(open)}
      placement="top"
      align="end"
      offset={6}
      margin={8}
      radiusClass="rounded-xl"
      popupClass={`w-[260px] gap-1.5 p-2 ${popupMotion}`}
      popupStartingClass={reduceMotion() ? undefined : "opacity-0"}
      popupEndingClass={reduceMotion() ? undefined : "opacity-0"}
      trigger={
        <Button variant="media" size="media" testID="recording-playback-rate" accessibilityLabel="倍数播放" disabled={props.disabled} class={props.open ? "bg-media-control-hover" : undefined}>
          <Icon name="media-settings" size={24} tone="media" />
        </Button>
      }
    >
      <Text role="header" class="px-1 text-xs text-media-controls-foreground/70">倍数播放</Text>
      <RadioGroup axis="horizontal" accessibilityLabel="倍数播放" class="flex-row gap-1">
        {PLAYBACK_RATES.map((option) => (
          <Radio
            checked={option === props.rate}
            onChange={() => props.onSelect(option)}
            class={`h-8 flex-1 items-center justify-center rounded-lg checked:bg-media-control-hover hover:bg-media-control-hover focus-visible:ring-2 focus-visible:ring-ring ${colorMotion}`}
          >
            <Text class="text-xs font-medium text-media-controls-foreground">{Number.isInteger(option) ? option.toFixed(1) : option}x</Text>
          </Radio>
        ))}
      </RadioGroup>
    </MediaPopover>
  );
}

function ReplayDetail(props: { label: string; value: string; badge?: BadgeTone; last?: boolean }) {
  return (
    <View class={`h-[46px] flex-row items-center justify-between gap-2 ${props.last ? "" : "border-b border-border-subtle"}`}>
      <Text class="shrink-0 text-xs text-muted-foreground">{props.label}</Text>
      <If when={props.badge} else={<Text class="min-w-0 shrink truncate text-sm font-medium tabular-nums text-foreground">{props.value}</Text>}>
        <Badge label={props.value} tone={props.badge} pill />
      </If>
    </View>
  );
}
