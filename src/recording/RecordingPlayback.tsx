import { batch, cleanup, effect, keymap, List, platform, resource, Scroll, signal, Text, View } from "nsh";
import type { PressEvent, VideoRef, ViewRef } from "nsh";
import { Radio, RadioGroup, Slider } from "nsh/base";
import { BackHandler } from "nsh/mobile";
import { Recording, Settings, type NativeRecordingItem } from "rlive-native";
import { DANMAKU_MERGE_WINDOW_SECONDS_DEFAULT } from "../shared/danmakuAggregation";
import { filterRecordedDanmakuEntries, parseRecordedDanmakuSidecar } from "../features/recording/recordedDanmaku";
import { AnchorAvatar } from "../follow/AnchorAvatar";
import { IptvChannelLogo } from "../iptv/IptvChannelLogo";
import { createPlayerChrome, PlayerChromeBand } from "../player/chrome";
import { createPlayerFullscreen, isPortraitMediaSize } from "../player/fullscreen";
import { holdDisplayAwake } from "../player/displayAwake";
import { bindPlayerMediaSession } from "../player/mediaSession";
import { PlayerActionBar, PlayerActionButton } from "../player/PlayerActionBar";
import { PlayerAudioControls } from "../player/PlayerAudioControls";
import { PlayerFailureCard } from "../player/PlayerFailureCard";
import { PlayerTouchSurface } from "../player/PlayerTouchSurface";
import { playerAudioMuted, playerAudioVolume, togglePlayerAudioMute } from "../player/playerAudioPreference";
import { createPlayerTouchFeedback } from "../player/touchFeedback";
import { createStageTap } from "../player/touch";
import { PlaybackVideo } from "../player/PlaybackVideo";
import { formatByteSize } from "../shared/formatByteSize";
import { SITE_LABELS, isSiteId } from "../shared/siteId";
import { Badge, Button, EmptyState, Icon, IconButton, mediaIconSize, PageTab, PageTabs, type BadgeTone } from "../ui";
import { MediaPanel } from "../ui/MediaPopup";
import { mediaSidebarStackClass, SidebarInfoCard, SidebarMetric } from "../ui/MediaSidebar";
import { colorMotion, createTabTransition, fadeMotion, spinMotion } from "../ui/motion";
import { createHorizontalSwipe } from "../ui/horizontalSwipe";
import { SiteLogo } from "../ui/SiteLogo";
import { DEFAULT_DANMAKU_APPEARANCE } from "../settings/danmakuAppearance";
import { isMobile } from "../shell/device";
import { recordingMessage } from "./recordingController";
import { formatRecordingDate, formatRecordingTime, recordingStatusLabel } from "./recordingFormat";
import { RecordedDanmakuOverlay } from "./RecordedDanmakuOverlay";
import { rememberReplayPosition, replayPosition } from "./replayPosition";

const TRACK_BYTE_LIMIT = 32 * 1024 * 1024;
const PLAYBACK_RATES = [0.25, 0.5, 1.0, 1.5, 2.0];
const STAGE_TAP_INTERVAL_MS = 200;
const REPLAY_SEEK_STEP = 5;
const REPLAY_SLIDER_STEP = 0.25;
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
  let touchPreviewOrigin: number | null = null;
  let played = false;
  let lastSavedAt = 0;
  const position = signal(0);
  const seekRevision = signal(0);
  const duration = signal(props.item.durationMs / 1000);
  const dragging = signal<number | null>(null);
  const paused = signal(false);
  const ended = signal(false);
  const advanced = signal(false);
  const buffering = signal(false);
  const showTrack = signal(false);
  const sidebarOpen = signal(!isMobile);
  const showTotal = signal(false);
  const audioOpen = signal(false);
  const rateOpen = signal(false);
  const rate = signal(1);
  const holdingSpeed = signal(false);
  const failure = signal<string | null>(null);
  const failureDismissed = signal(false);
  const viewportFocused = signal(false);
  const mediaSize = signal<{ width: number; height: number } | null>(null);
  const popupOpen = () => audioOpen() || rateOpen();
  const touchFeedback = createPlayerTouchFeedback();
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
  const canHoldSpeed = () =>
    canControl() && advanced() && !paused() && !buffering() && !ended() && !error() &&
    !popupOpen() && !sidebarOpen();
  const canSwipeSeek = () => canControl() && duration() > 0 && !error() && !popupOpen() && !sidebarOpen();
  const effectiveRate = () => holdingSpeed() ? 3 : rate();
  const canRetry = () => !media.loading() && (canControl() || Boolean(error()));
  const { fullScreen, toggleFullScreen, restoreWindowMode } = createPlayerFullscreen({
    canEnter: canControl,
    popupOpen,
    onEscape: back,
    mobileOrientation: () => (isPortraitMediaSize(mediaSize()) ? "portrait" : "landscape"),
  });
  const danmakuAppearance = resource(() => Settings.getDanmakuAppearance());
  const danmakuFilter = resource(() => Settings.getDanmakuFilter());
  const track = resource(() => props.item.includeDanmaku, async (_, { signal: abortSignal }) => {
    const [url, filter] = await Promise.all([Recording.replayDanmakuUrl(id), Settings.getDanmakuFilter()]);
    if (!url) return [];
    const response = await fetch(url, { signal: abortSignal });
    const size = Number(response.headers.get("content-length"));
    if (!response.ok || !Number.isFinite(size) || size > TRACK_BYTE_LIMIT) {
      throw new Error("无法在应用内读取这段弹幕，可从录制库导出弹幕字幕。");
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
    batch(() => {
      ended.set(false);
      position.set(next);
      seekRevision.update((value) => value + 1);
    });
  }

  function togglePause() {
    if (!canControl()) return;
    if (ended()) {
      seek(0);
      paused.set(false);
    } else paused.update((value) => !value);
    chrome.reveal();
  }

  function holdSpeed(held: boolean) {
    const active = held && canHoldSpeed();
    holdingSpeed.set(active);
    if (active) {
      touchFeedback.hold("3 倍速播放中");
      chrome.reveal();
    } else {
      touchFeedback.dismiss();
    }
  }

  function previewSeek(seconds: number | null) {
    dragging.set(seconds);
    if (seconds === null) {
      touchPreviewOrigin = null;
      touchFeedback.dismiss();
      return;
    }
    if (touchPreviewOrigin === null) touchPreviewOrigin = position();
    touchFeedback.hold(`${seconds >= touchPreviewOrigin ? "快进至" : "快退至"} ${formatPlaybackTime(seconds)}`);
    chrome.reveal();
  }

  function commitSeek(seconds: number) {
    seek(seconds);
    touchFeedback.flash(`已跳转到 ${formatPlaybackTime(seconds)}`);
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
    if (isMobile && sidebarOpen()) sidebarOpen.set(false);
    else if (fullScreen()) restoreWindowMode(true);
    else props.onBack();
  }

  const visiblePosition = () => dragging() ?? position();
  const sliderPosition = () => {
    const seconds = visiblePosition();
    if (platform.os !== "windows" || !paused() || seconds >= duration()) return seconds;
    return Math.round(seconds / REPLAY_SLIDER_STEP) * REPLAY_SLIDER_STEP;
  };
  const displayedEndTime = () => showTotal()
    ? formatPlaybackTime(duration())
    : `-${formatPlaybackTime(duration() - visiblePosition())}`;
  const canHideControls = () => advanced() && !error() && !popupOpen() && dragging() === null && !(isMobile && sidebarOpen()) && !holdingSpeed();
  const chrome = createPlayerChrome({
    canAutoHide: () => canHideControls() && !paused() && !buffering(),
    canHide: canHideControls,
  });

  effect(() => {
    if (platform.os !== "android") return;
    return BackHandler.on("press", () => {
      if (popupOpen()) return false;
      back();
      return true;
    });
  });

  function clearPendingTap() {
    if (pendingTap === undefined) return;
    clearTimeout(pendingTap);
    pendingTap = undefined;
  }

  const mobileTap = createStageTap(chrome.toggle, togglePause);
  function pressStage(event: PressEvent) {
    const { clickCount } = event;
    if (clickCount === 0 || popupOpen() || (error() && !failureDismissed())) return;
    if (isMobile) {
      if (sidebarOpen()) {
        sidebarOpen.set(false);
        return;
      }
      mobileTap(event);
      return;
    }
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
    if (isMobile || !viewportFocused() || popupOpen()) return;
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
  holdDisplayAwake(() => canControl() && advanced() && !paused() && !buffering() && !ended() && !error());
  bindPlayerMediaSession({
    active: () => canControl() && advanced() && !error(),
    paused: () => paused() || ended(),
    title: () => props.item.title,
    artist: () => props.item.userName.trim() || undefined,
    album: () => `${siteLabel()}录制回放`,
    onPlay: () => { if (paused() || ended()) togglePause(); },
    onPause: () => { if (!paused() && !ended()) togglePause(); },
    onStop: () => { if (!paused() && !ended()) togglePause(); },
  });
  const user = () => props.item.siteId ? props.item.userName.trim() || siteLabel() : props.item.title;
  const face = () => props.item.userAvatar?.trim() || props.item.cover;
  const canExport = () => props.item.includeDanmaku && props.item.danmakuCount > 0;
  const danmakuCount = () => track.state() === "ready" ? String(track()?.length ?? 0) : undefined;
  const sidebarTabIndex = () => (showTrack() ? 1 : 0);
  const sidebarSwipe = createHorizontalSwipe({
    enabled: () => isMobile && sidebarOpen(),
    count: () => 2,
    index: sidebarTabIndex,
    onIndexChange: (index) => showTrack.set(index === 1),
  });
  const sidebarTabTransition = createTabTransition(showTrack, sidebarTabIndex);

  return (
    <View testID="recording-playback" class="min-h-0 flex-1 flex-col bg-player-page">
      <View class="relative min-h-0 flex-1 flex-row">
        <View
          class="relative min-w-0 flex-1 overflow-hidden bg-media-stage"
          ref={(node) => { stageRef = node; }}
          focusable={!isMobile}
          onFocus={() => viewportFocused.set(true)}
          onBlur={() => viewportFocused.set(false)}
          onFocusIn={() => chrome.setFocused(true)}
          onFocusOut={() => chrome.setFocused(false)}
          onMouseEnter={chrome.reveal}
          onMouseMove={chrome.reveal}
          onMouseLeave={chrome.leaveStage}
          testID="recording-playback-stage"
          accessibilityLabel="录制回放画面"
          accessibilityHint={isMobile ? "轻点显示或隐藏控制栏，双击暂停或继续，左右滑动跳转，长按三倍速" : "按空格或 K 播放或暂停，左右方向键快退或快进，M 静音，F 全屏"}
        >
          <Each of={mediaEntries()} key={(entry) => entry.key}>
            {(ready) => {
              const entry = ready();
              let loaded = false;
              const current = () => currentMedia()?.key === entry.key;
              return (
                <PlaybackVideo
                  mode="vod"
                  recording
                  testID="recording-playback-video"
                  ref={(node) => { video = node; }}
                  class="absolute inset-0 size-full object-contain"
                  src={entry.url}
                  controls={false}
                  focusable={false}
                  paused={paused()}
                  rate={effectiveRate()}
                  muted={playerAudioMuted()}
                  volume={playerAudioVolume()}
                  onLoad={({ duration: seconds, size }) => {
                    if (!current()) return;
                    mediaSize.set(size);
                    setDuration(seconds);
                    if (!loaded && (entry.retry || (entry.resume >= 3 && entry.resume < duration() - 5))) seek(entry.resume);
                    loaded = true;
                  }}
                  onProgress={({ currentTime, duration: seconds }) => {
                    if (!current() || !loaded) return;
                    setDuration(seconds);
                    if (!Number.isFinite(currentTime) || currentTime < 0) return;
                    if (!advanced() && !paused() && lastClock !== null && currentTime > lastClock + 0.01) {
                      advanced.set(true);
                      chrome.reveal();
                    }
                    lastClock = currentTime;
                    position.set(currentTime);
                    if (advanced()) played = true;
                    if (played && Date.now() - lastSavedAt >= 8000) {
                      lastSavedAt = Date.now();
                      rememberReplayPosition(id, currentTime, duration());
                    }
                  }}
                  onBuffer={({ isBuffering }) => {
                    if (!current() || buffering() === isBuffering) return;
                    buffering.set(isBuffering);
                    chrome.reveal();
                  }}
                  onEnd={() => {
                    if (!current()) return;
                    ended.set(true);
                    paused.set(true);
                    position.set(duration());
                    rememberReplayPosition(id, duration(), duration());
                  }}
                  onError={() => {
                    if (!current()) return;
                    failure.set("播放器无法解码该录制，请尝试外部播放器。");
                    chrome.reveal();
                  }}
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
              seekRevision={seekRevision}
              playing={() =>
                advanced() && !paused() && !buffering() && !ended() && !error()
              }
              playbackRate={effectiveRate}
            />
          </If>
          <PlayerTouchSurface
            testID="recording-playback-surface"
            feedbackTestID="recording-playback-touch-feedback"
            feedback={touchFeedback.message}
            onPress={pressStage}
            seek={{ enabled: canSwipeSeek, position, duration, onPreview: previewSeek, onSeek: commitSeek }}
            canHold={canHoldSpeed}
            onHold={holdSpeed}
            onActivity={chrome.reveal}
            locked={() => popupOpen() || sidebarOpen() || !canControl()}
          />
          <If when={!error() && (media.loading() || (!advanced() && !paused()) || buffering())}>
            <View class="absolute inset-0 items-center justify-center gap-[7.2px]" style={{ pointerEvents: "none" }}>
              <Icon name="loader-circle" size={18} tone="media" class={spinMotion} />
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
              <If when={!isMobile}>
                <View class="min-w-0 shrink flex-row items-center gap-1.5" style={{ pointerEvents: "none" }}>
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
              </If>
            </View>
            <If when={isMobile}>
              <IconButton size="media" icon={sidebarOpen() ? "panel-right-close" : "panel-right-open"} label={sidebarOpen() ? "关闭录制信息" : "打开录制信息"} selected={sidebarOpen()} testID="recording-playback-sidebar-toggle" onPress={() => sidebarOpen.update((open) => !open)} />
            </If>
          </PlayerChromeBand>
          <PlayerChromeBand edge="bottom" visible={chrome.visible()} onHoverChange={chrome.setHovered} testID="recording-playback-controls">
            <View class="min-w-0 flex-1 gap-1">
              <View class={`min-w-0 flex-row items-center gap-2 ${isMobile ? "min-h-12" : "h-7"}`}>
                <Text testID="recording-playback-position" class="shrink-0 text-xs tabular-nums text-media-controls-foreground">{formatPlaybackTime(visiblePosition())}</Text>
                <Slider
                  min={0}
                  max={Math.max(1, duration())}
                  step={REPLAY_SLIDER_STEP}
                  value={sliderPosition()}
                  disabled={!canControl() || duration() <= 0}
                  accessibilityLabel="录制回放进度"
                  class="group min-w-16 flex-1"
                  trackClass="h-7 w-full justify-center"
                  indicatorClass="h-1 rounded-full bg-media-controls-foreground/25"
                  rangeClass="rounded-full bg-media-controls-foreground/80"
                  thumbClass={`size-3 rounded-full bg-media-controls-foreground opacity-0 group-hover:opacity-100 active:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring ${fadeMotion}`}
                  onChange={({ value }) => { if (typeof value === "number") dragging.set(value); }}
                  onChangeEnd={({ value }) => { dragging.set(null); if (typeof value === "number") seek(value); }}
                />
                <Button variant="media" size={isMobile ? "mediaCompact" : "compact"} class={isMobile ? "min-w-12 px-1" : "px-0"} testID="recording-playback-time-display" accessibilityLabel={showTotal() ? `总时长 ${displayedEndTime()}，显示剩余时间` : `剩余时间 ${displayedEndTime().slice(1)}，显示总时长`} onPress={() => showTotal.update((value) => !value)}>
                  <Text class="text-xs tabular-nums text-media-controls-foreground/80">{displayedEndTime()}</Text>
                </Button>
              </View>
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-1">
                  <IconButton size="media" icon={paused() ? "play" : "pause"} label={paused() ? "继续回放" : "暂停回放"} testID="recording-playback-pause" disabled={!canControl()} onPress={togglePause} />
                  <If when={!isMobile}>
                    <IconButton size="media" icon="refresh-cw" label="刷新播放" testID="recording-playback-refresh" disabled={!canRetry()} onPress={retryPlayback} />
                  </If>
                  <PlayerAudioControls scope="recording" onOpenChange={audioOpen.set} />
                </View>
                <View class="flex-row items-center gap-1">
                  <ReplayRateSettings rate={rate()} open={rateOpen()} disabled={!canControl()} onOpenChange={rateOpen.set} onSelect={rate.set} />
                  <IconButton size="media" icon={fullScreen() ? (isMobile ? "minimize-2" : "shrink") : (isMobile ? "maximize-2" : "expand")} label={fullScreen() ? "退出全屏" : "全屏"} testID="recording-playback-fullscreen" disabled={!fullScreen() && !canControl()} onPress={toggleFullScreen} />
                  <If when={!isMobile && !fullScreen()}>
                    <IconButton size="media" icon={sidebarOpen() ? "panel-right-close" : "panel-right-open"} label={sidebarOpen() ? "收起侧栏" : "打开侧栏"} selected={sidebarOpen()} testID="recording-playback-sidebar-toggle" onPress={() => sidebarOpen.update((open) => !open)} />
                  </If>
                </View>
              </View>
            </View>
          </PlayerChromeBand>
        </View>
        <If when={isMobile && sidebarOpen()}>
          <View testID="recording-playback-sidebar-backdrop" class="absolute inset-0 z-20 bg-media-stage/45" accessible={false} onPress={() => sidebarOpen.set(false)} />
        </If>
        <If when={sidebarOpen() && (!fullScreen() || isMobile)}>
          <View role={isMobile ? "dialog" : "region"} accessibilityLabel="录制回放侧栏" testID="recording-playback-sidebar" class={`min-h-0 flex-col overflow-hidden bg-sidebar ${isMobile ? "absolute inset-y-0 right-0 z-30 w-[88%] max-w-[360px] rounded-l-2xl border-l border-border-subtle shadow-xl" : "w-80 shrink-0 border-l border-border-subtle xl:w-[340px]"}`}>
            <View class={`relative shrink-0 flex-row items-stretch border-b border-border-subtle ${isMobile ? "h-12" : "h-11"}`} testID="recording-playback-sidebar-tabs">
              <View class="min-w-0 flex-1">
                <PageTabs label="回放侧栏" equalWidth>
                  <PageTab
                    equalWidth
                    label="录制信息"
                    testID="recording-sidebar-info"
                    selected={!showTrack()}
                    onPress={() => showTrack.set(false)}
                  />
                  <PageTab
                    equalWidth
                    label="弹幕"
                    count={danmakuCount()}
                    accessibilityDescription={danmakuCount() ? `${danmakuCount()} 条弹幕` : undefined}
                    testID="recording-sidebar-danmaku"
                    selected={showTrack()}
                    onPress={() => showTrack.set(true)}
                  />
                </PageTabs>
              </View>
              <If when={isMobile}>
                <View class="w-12 shrink-0 justify-center">
                  <IconButton icon="x" label="关闭录制信息" size="iconSm" testID="recording-playback-sidebar-close" onPress={() => sidebarOpen.set(false)} />
                </View>
              </If>
            </View>
            <View {...sidebarSwipe} panActivation={sidebarSwipe.panActivation} style={sidebarTabTransition()} class="min-h-0 min-w-0 flex-1">
              <If when={!showTrack()}>
                <Scroll testID="recording-info-panel" class="min-h-0 flex-1" contentClass={mediaSidebarStackClass}>
                  <SidebarInfoCard testID="recording-info-card">
                    <View class="mb-1.5 min-h-10 min-w-0 flex-row items-center gap-2.5">
                      <View class="shrink-0" accessibilityElementsHidden>
                        <If when={props.item.siteId} else={
                          <IptvChannelLogo url={() => props.item.cover || null} class="size-10 items-center justify-center rounded-lg bg-muted" iconSize={20} imageClass="size-full object-contain p-1" />
                        }>
                          <AnchorAvatar name={user} face={face} class="size-10" />
                        </If>
                      </View>
                      <View class="min-w-0 flex-1 gap-0.5">
                        <Text class="truncate text-sm font-semibold leading-5 text-foreground">{user()}</Text>
                        <View class="min-h-4 min-w-0 flex-row items-center gap-1.5">
                          <If when={isSiteId(props.item.siteId) ? props.item.siteId : null} else={<Icon name="iptv" size={14} tone="muted" />}>
                            {(site) => <SiteLogo siteId={site()} className="size-3.5" />}
                          </If>
                          <Text class="min-w-0 flex-1 truncate text-xs leading-4 text-muted-foreground">
                            {siteLabel()}{props.item.roomId ? ` 房间 ${props.item.roomId}` : ""}
                          </Text>
                        </View>
                      </View>
                    </View>
                    <If when={props.item.title !== user()}>
                      <Text role="header" class="text-sm font-medium leading-5 text-foreground">{props.item.title}</Text>
                    </If>
                    <View class="mt-0.5 min-h-4 min-w-0 flex-row flex-wrap items-center gap-x-2 gap-y-1">
                      <SidebarMetric icon="clock-3" label="时长" value={formatPlaybackTime(props.item.durationMs / 1000)} />
                      <View class="h-2.5 w-px shrink-0 bg-border-subtle" />
                      <SidebarMetric icon="inbox" label="文件大小" value={formatByteSize(props.item.sizeBytes)} />
                      <If when={props.item.includeDanmaku}>
                        <View class="h-2.5 w-px shrink-0 bg-border-subtle" />
                        <SidebarMetric icon="message-square-text" label="弹幕" value={`${props.item.danmakuCount} 条`} />
                      </If>
                    </View>
                  </SidebarInfoCard>
                  <SidebarInfoCard>
                    <ReplayDetail label="开始时间" value={formatRecordingDate(props.item.startedAt)} />
                    <ReplayDetail label="来源协议" value={protocolLabels[props.item.protocol] ?? "未知"} badge="outline" />
                    <ReplayDetail label="状态" value={recordingStatusLabel(props.item.status)} badge={props.item.status === "failed" ? "danger" : "secondary"} last={!props.item.error} />
                    <If when={props.item.error}>
                      <View class="gap-1 py-3">
                        <Text class="text-sm font-medium text-foreground">{props.item.status === "failed" ? "录制失败" : "录制过程中断"}</Text>
                        <Text class="text-xs leading-4 text-muted-foreground">{props.item.error}</Text>
                      </View>
                    </If>
                  </SidebarInfoCard>
                </Scroll>
              </If>
              <If when={showTrack()}>
                <If when={!props.item.includeDanmaku}>
                  <EmptyState title="这段录制未包含弹幕" description={props.item.siteId ? "开始录制时勾选「包含弹幕」，即可回放和导出。" : "IPTV 录制不支持弹幕。"} icon="message-square-text" collection />
                </If>
                <If when={props.item.includeDanmaku}>
                  <View class="min-h-0 flex-1" testID="recording-danmaku-panel">
                    <If when={track.loading()}>
                      <Text accessibilityLiveRegion="polite" class="px-3 py-6 text-center text-sm text-muted-foreground">正在加载录制弹幕…</Text>
                    </If>
                    <If when={track.state() === "errored"}>
                      <View class="items-start gap-2 p-3">
                        <Text role="alert" class="text-sm leading-5 text-destructive">录制弹幕加载失败：{recordingMessage(track.error())}</Text>
                        <Button label="重试" size="sm" onPress={track.refetch} />
                      </View>
                    </If>
                    <If when={track.state() === "ready" && !track()?.length}>
                      <EmptyState title="这段录制没有可显示的弹幕" description={props.item.danmakuCount > 0 ? "弹幕可能被当前过滤规则隐藏。" : undefined} icon="message-square-text" collection />
                    </If>
                    <If when={track.state() === "ready" && Boolean(track()?.length)}>
                      <List class="min-h-0 flex-1" contentClass="p-2" each={track() ?? []} keyExtractor={(entry) => String(entry.sequence)} estimatedItemSize={isMobile ? 48 : 28} accessibilityLabel="录制弹幕">
                        {(entry) => (
                          <Button variant="row" size="compact" class="w-full justify-start" accessibilityLabel={`跳到 ${formatPlaybackTime(entry().offsetMs / 1000)}：${entry().event.user}：${entry().text}`} disabled={!canControl()} onPress={() => seek(entry().offsetMs / 1000)}>
                            <Text class="w-14 shrink-0 font-mono text-xs text-muted-foreground">{formatPlaybackTime(entry().offsetMs / 1000)}</Text>
                            <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{entry().event.user}：{entry().text}</Text>
                          </Button>
                        )}
                      </List>
                    </If>
                  </View>
                </If>
              </If>
            </View>
            <If when={isMobile && canExport()}>
              <View class="shrink-0 border-t border-border-subtle p-3">
                <Button size="sm" class="w-full" testID="recording-playback-export-ass" disabled={props.busy} onPress={props.onExportAss}>
                  <Icon name="captions" size={16} tone="foreground" />
                  <Text class="text-sm font-medium text-foreground">导出弹幕字幕</Text>
                </Button>
              </View>
            </If>
          </View>
        </If>
      </View>
      <If when={!fullScreen() && !isMobile}>
        <PlayerActionBar leading={<PlayerActionButton icon="chevron-left" label="返回录制库" testID="recording-playback-footer-back" onPress={back} />}>
          <If when={canExport()}>
            <PlayerActionButton icon="captions" label="导出弹幕字幕" disabled={props.busy} onPress={props.onExportAss} />
          </If>
          <PlayerActionButton icon="folder-open" label="在文件夹中显示" disabled={props.busy} onPress={props.onReveal} />
        </PlayerActionBar>
      </If>
    </View>
  );
}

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
    <MediaPanel
      title="倍数播放"
      open={props.open}
      onOpenChange={props.onOpenChange}
      placement="top"
      popupClass="w-[260px] gap-1.5 p-2"
      trigger={(onPress) => (
        <Button variant="media" size="media" testID="recording-playback-rate" accessibilityLabel="倍数播放" disabled={props.disabled} class={props.open ? "bg-media-control-hover" : undefined} onPress={onPress}>
          <Icon name="media-settings" size={mediaIconSize()} tone="media" />
        </Button>
      )}
    >
      <If when={!isMobile}><Text role="header" class="px-1 text-xs text-media-controls-foreground/70">倍数播放</Text></If>
      <RadioGroup axis="horizontal" accessibilityLabel="倍数播放" class="flex-row gap-1">
        {PLAYBACK_RATES.map((option) => (
          <Radio
            checked={option === props.rate}
            onChange={() => {
              props.onSelect(option);
              if (isMobile) props.onOpenChange(false);
            }}
            class={`${isMobile ? "h-12" : "h-8"} flex-1 items-center justify-center rounded-lg checked:bg-media-control-hover hover:bg-media-control-hover focus-visible:ring-2 focus-visible:ring-ring ${colorMotion}`}
          >
            <Text class="text-xs font-medium text-media-controls-foreground">{Number.isInteger(option) ? option.toFixed(1) : option}x</Text>
          </Radio>
        ))}
      </RadioGroup>
    </MediaPanel>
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
