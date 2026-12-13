import { batch, cleanup, computed, effect, keymap, signal, Text, Video, View, type JSX, type VideoRef, type ViewRef } from "nsh";
import type { VideoChapter, VideoTimelinePreview } from "rlive-native";
import { Button, Icon, IconButton, LoadingIndicator } from "../ui";
import { MediaHoverMenu, MediaHoverPopover, MediaMenuHeading, MediaMenuOption, MediaMenuSeparator } from "../ui/MediaPopup";
import { MediaTimeline } from "../ui/MediaTimeline";
import { createPlayerChrome, PlayerChromeBand } from "./chrome";
import { holdDisplayAwake } from "./displayAwake";
import { createPlayerFullscreen } from "./fullscreen";
import { PlayerAudioControls } from "./PlayerAudioControls";
import { PlayerAudioOnlyIndicator } from "./PlayerAudioOnly";
import { PlayerFailureCard } from "./PlayerFailureCard";
import { playerAudioMuted, playerAudioVolume, playerAudioVolumePercent, setPlayerAudioVolume, togglePlayerAudioMute } from "./playerAudioPreference";

export type PlaybackClock = { position: number; duration: number; rate: number; advanced: boolean; running: boolean; seeking: boolean };

const RATES = [0.5, 1, 1.25, 1.5, 2, 3];
const START_TIMEOUT = 30_000;

export function SeekablePlayer(props: {
  controls: "video" | "offline";
  title: string;
  src?: string;
  resume?: number;
  duration?: number;
  error?: string | null;
  loadingLabel?: string;
  onBack: () => void;
  onRetry: (position: number) => void;
  onClock?: (clock: PlaybackClock) => void;
  onEnded?: () => void;
  renderOverlay?: (clock: () => PlaybackClock) => JSX.Element;
  hudLeading?: JSX.Element;
  hudActions?: JSX.Element;
  centerAction?: JSX.Element;
  playbackQualities?: JSX.Element;
  playbackOptions?: JSX.Element;
  overlayAction?: JSX.Element;
  panelAction?: JSX.Element;
  dialogOpen?: boolean;
  onDialogOpenChange?: (open: boolean) => void;
  onSeekReady?: (seek: (position: number) => void) => void;
  chapters?: readonly VideoChapter[];
  timelinePreview?: VideoTimelinePreview | null;
  fullscreen?: ReturnType<typeof createPlayerFullscreen>;
  windowFill?: boolean;
  onWindowFillChange?: (filled: boolean) => void;
  onNext?: () => void;
  audioOnly?: boolean;
  repeat?: boolean;
  active?: boolean;
}) {
  const position = signal(0);
  const length = signal(0);
  const preview = signal<number | null>(null);
  const paused = signal(false);
  const ended = signal(false);
  const advanced = signal(false);
  const loaded = signal(false);
  const buffering = signal(false);
  const nativeFailure = signal<string | null>(null);
  const rate = signal(1);
  const audioOpen = signal(false);
  const rateOpen = signal(false);
  const chaptersOpen = signal(false);
  const seekPending = signal(false);
  const focused = signal(false);
  const isActive = () => props.active !== false;
  const effectivePaused = () => paused() || !isActive();
  const duration = () => length() || props.duration || 0;
  const failure = () => props.error || nativeFailure();
  const available = () => Boolean(props.src && !failure());
  const popupOpen = () => audioOpen() || rateOpen() || chaptersOpen() || props.dialogOpen === true;
  // 控制栏休眠与显示常亮只跟随播放状态，媒体进度更新不算用户活动。
  const running = computed(() => isActive() && advanced() && !paused() && !buffering() && !seekPending() && available());
  const clock = computed((): PlaybackClock => ({
    position: position(), duration: duration(), rate: rate(), advanced: advanced(), seeking: seekPending(),
    running: running(),
  }));
  const { fullScreen, windowMode, toggleFullScreen, restoreWindowMode } = props.fullscreen ?? createPlayerFullscreen({
    canEnter: () => isActive() && available(),
    popupOpen: () => !isActive() || popupOpen(),
    onEscape: () => props.onBack(),
    canEscapeWindowed: isActive,
  });
  function toggleNativeFullScreen() {
    if (fullScreen() || available()) toggleFullScreen();
  }
  function back() {
    if (fullScreen()) restoreWindowMode(true);
    else if (props.windowFill) props.onWindowFillChange?.(false);
    else props.onBack();
  }
  const chrome = createPlayerChrome({
    windowMode,
    canAutoHide: () => running() && !popupOpen() && preview() === null,
  });
  holdDisplayAwake(running);

  let video: VideoRef | undefined;
  let stage: ViewRef | undefined;
  let playbackSettingsTrigger: ViewRef | null = null;
  let lastClock: number | null = null;
  let tapTimer: ReturnType<typeof setTimeout> | undefined;
  let seeking: number | null = null;
  let pendingSeek: number | null = null;
  let seekUntil = 0;
  const sources = () => props.src && !failure() ? [props.src] : [];

  function seek(seconds: number) {
    if (!Number.isFinite(seconds) || failure()) return;
    if (!video || !loaded()) {
      pendingSeek = Math.max(0, duration() > 0 ? Math.min(duration(), seconds) : seconds);
      return;
    }
    const target = Math.max(0, duration() > 0 ? Math.min(duration(), seconds) : seconds);
    seeking = target;
    seekUntil = Date.now() + 2000;
    lastClock = null;
    seekPending.set(true);
    video.seek(target);
    ended.set(false);
  }

  function togglePause() {
    if (!available()) return;
    if (ended()) {
      seek(0);
      paused.set(false);
    } else paused.update((value) => !value);
    chrome.reveal();
  }

  function startSource() {
    lastClock = null;
    seeking = null;
    batch(() => {
      loaded.set(false);
      advanced.set(false);
      seekPending.set(false);
      nativeFailure.set(null);
      ended.set(false);
      buffering.set(false);
      length.set(0);
      position.set(0);
      preview.set(null);
    });
  }

  function updateLength(seconds: number) {
    if (Number.isFinite(seconds) && seconds > 0) length.set(seconds);
  }

  function updateClock(seconds: number, total: number) {
    if (!loaded() || !Number.isFinite(seconds) || seconds < 0) return;
    updateLength(total);
    if (seeking !== null && Math.abs(seconds - seeking) > 1.5 && Date.now() < seekUntil) return;
    batch(() => {
      seeking = null;
      if (!paused() && lastClock !== null && seconds > lastClock + 0.01) advanced.set(true);
      lastClock = seconds;
      position.set(seconds);
      seekPending.set(false);
    });
  }

  function clearTap() {
    if (tapTimer !== undefined) clearTimeout(tapTimer);
    tapTimer = undefined;
  }

  function pressStage(clickCount: number) {
    if (!clickCount || popupOpen()) return;
    stage?.focus();
    // 空白舞台保留快捷键焦点，但不因此阻止控制栏休眠。
    chrome.setFocused(false);
    chrome.reveal();
    clearTap();
    if (clickCount === 2) toggleNativeFullScreen();
    else if (clickCount === 1) tapTimer = setTimeout(() => {
      tapTimer = undefined;
      if (focused() && !popupOpen()) togglePause();
    }, 220);
  }

  effect(() => {
    props.src;
    startSource();
  });
  effect(() => {
    if (!isActive() || !available() || advanced() || paused()) return;
    const timer = setTimeout(() => nativeFailure.set("媒体时钟未推进，请重试。"), START_TIMEOUT);
    return () => clearTimeout(timer);
  });
  effect(() => { props.onClock?.(clock()); });
  effect(() => { props.onSeekReady?.(seek); });
  effect(() => { props.onDialogOpenChange?.(popupOpen()); });
  effect(() => {
    if (!isActive() || !focused() || popupOpen()) return;
    const wake = (action: () => void) => () => { chrome.reveal(); action(); };
    const buttons = keymap.bind({
      space: wake(togglePause), k: wake(togglePause), m: wake(togglePlayerAudioMute), f: wake(toggleNativeFullScreen),
    }, { when: "notEditing" });
    const arrows = keymap.bind({
      left: wake(() => seek((seeking ?? position()) - 5)), right: wake(() => seek((seeking ?? position()) + 5)),
      up: wake(() => setPlayerAudioVolume((playerAudioMuted() ? 0 : playerAudioVolumePercent()) + 5)),
      down: wake(() => setPlayerAudioVolume((playerAudioMuted() ? 0 : playerAudioVolumePercent()) - 5)),
    }, { when: "notEditing", repeat: true });
    return () => { buttons(); arrows(); };
  });
  cleanup(() => {
    clearTap();
    video = undefined;
    stage = undefined;
    playbackSettingsTrigger = null;
  });

  return (
    <View
      testID="seekable-player"
      ref={(node) => { stage = node; }}
      focusable
      accessibilityLabel="视频播放画面"
      accessibilityHint="空格暂停，左右方向键跳转，上下方向键调音量，M 静音，F 全屏"
      class="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-media-stage focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onMouseEnter={chrome.reveal}
      onMouseMove={chrome.reveal}
      onMouseLeave={chrome.leaveStage}
      onKeyDown={chrome.reveal}
      onFocusIn={() => chrome.setFocused(true)}
      onFocusOut={() => { chrome.setFocused(false); preview.set(null); }}
      onFocus={() => focused.set(true)}
      onBlur={() => {
        focused.set(false);
        // 舞台转向子控件不重新触发 onFocusIn，需恢复输入和键盘操作的焦点保护。
        chrome.setFocused(true);
      }}
    >
      <Each of={sources()} key={(url) => url}>
        {(url) => {
          const src = url();
          let didLoad = false;
          let currentVideo: VideoRef | undefined;
          const current = () => props.src === src && !failure();
          cleanup(() => {
            if (video === currentVideo) video = undefined;
            currentVideo = undefined;
          });
          return (
            <Video
              ref={(ref) => {
                currentVideo = ref;
                if (ref || props.src === src) video = ref;
              }}
              testID="seekable-video"
              class={`absolute inset-0 size-full object-contain ${props.audioOnly ? "opacity-0" : ""}`}
              src={src}
              controls={false}
              focusable={false}
              paused={effectivePaused()}
              muted={playerAudioMuted() || !isActive()}
              volume={playerAudioVolume()}
              rate={rate()}
              onLoad={({ duration: seconds }) => {
                if (!current()) return;
                updateLength(seconds);
                loaded.set(true);
                const requestedSeek = pendingSeek;
                pendingSeek = null;
                if (requestedSeek !== null) seek(requestedSeek);
                else if (!didLoad && props.resume && props.resume > 0 && (duration() <= 0 || props.resume < duration() - 1)) seek(props.resume);
                didLoad = true;
              }}
              onProgress={({ currentTime, duration: seconds }) => { if (current()) updateClock(currentTime, seconds); }}
              onBuffer={({ isBuffering }) => { if (current()) buffering.set(isBuffering); }}
              onEnd={() => {
                if (!current() || !advanced()) return;
                if (props.repeat) { seek(0); return; }
                batch(() => { ended.set(true); paused.set(true); position.set(duration() || position()); });
                props.onEnded?.();
              }}
              onError={() => { if (current()) nativeFailure.set("Windows 播放器无法打开此媒体。"); }}
            />
          );
        }}
      </Each>
      <If when={!props.audioOnly}>{props.renderOverlay?.(clock)}</If>
      <If when={props.audioOnly && advanced() && !buffering() && !failure()}>
        <PlayerAudioOnlyIndicator testID="seekable-audio-only-indicator" />
      </If>
      <View class="absolute inset-0" accessible={false} focusable={false} onPress={({ clickCount }) => pressStage(clickCount)} />
      <If when={!failure() && (!props.src || buffering() || (!effectivePaused() && !advanced()))}>
        <LoadingIndicator label={buffering() ? "正在缓冲" : props.loadingLabel ?? "正在加载视频"} class="absolute inset-0" tone="media" size={24} />
      </If>
      <If when={failure()}>
        {(message) => <PlayerFailureCard title="视频播放失败" message={message()} onClose={back} onRetry={() => props.onRetry(position())} />}
      </If>
      <PlayerChromeBand edge="top" visible={chrome.visible()} onHoverChange={chrome.setHovered} testID="seekable-player-hud">
        <IconButton icon="chevron-left" label={fullScreen() ? "退出全屏" : props.windowFill ? "退出窗口全屏" : "返回"} placement="bottom" size="media" tone="media" onPress={back} />
        <If when={!fullScreen() && !props.windowFill}>{props.hudLeading}</If>
        <Text class="min-w-0 flex-1 truncate text-base font-semibold text-media-controls-foreground">{props.title}</Text>
        {props.hudActions}
      </PlayerChromeBand>
      <PlayerChromeBand edge="bottom" visible={chrome.visible()} onHoverChange={chrome.setHovered}>
        <View class="min-w-0 flex-1 gap-1">
          <MediaTimeline
            position={preview() ?? position()}
            duration={duration()}
            disabled={!loaded() || !available()}
            onPreview={preview.set}
            onSeek={(seconds) => { preview.set(null); seek(seconds); }}
            chapters={props.chapters}
            chaptersOpen={chaptersOpen()}
            onChaptersOpenChange={chaptersOpen.set}
            timelinePreview={props.timelinePreview}
          />
          <View class="min-w-0 flex-row items-center justify-between gap-2" testID="seekable-player-controls">
            <View class="flex-row items-center gap-1">
              <IconButton icon={paused() ? "play" : "pause"} label={paused() ? "播放" : "暂停"} size="media" tone="media" disabled={!available()} onPress={togglePause} />
              <If when={props.controls === "video"}><IconButton icon="chevron-right" label="下一集" size="media" disabled={!props.onNext} onPress={props.onNext} /></If>
              <IconButton icon="refresh-cw" label="刷新播放" size="media" tone="media" disabled={!props.src && !failure()} onPress={() => props.onRetry(position())} />
              <PlayerAudioControls scope="video" onOpenChange={audioOpen.set} />
            </View>
            <If when={props.centerAction}>
              <View class="min-w-0 flex-1 items-center">
                <View class="w-full max-w-80 min-w-0">{props.centerAction}</View>
              </View>
            </If>
            <View class="flex-row items-center gap-1">
              <If when={props.controls === "video"} else={
                <MediaHoverPopover
                  open={rateOpen()}
                  disabled={() => !available()}
                  onCancel={() => playbackSettingsTrigger?.focus()}
                  onOpenChange={({ open }) => rateOpen.set(open)}
                  placement="top"
                  radiusClass="rounded-xl"
                  popupClass="w-32 gap-1 p-2"
                  trigger={(events) => (
                    <Button
                      {...events}
                      variant="media"
                      size="compact"
                      label={`${rate()} 倍`}
                      accessibilityLabel="播放倍速"
                      disabled={!available()}
                    />
                  )}
                >
                  <View>
                    <View class="gap-1">
                      <Each of={RATES} key={(value) => value}>
                        {(value) => <Button variant="media" size="compact" label={`${value()} 倍`} selected={rate() === value()} onPress={() => { rate.set(value()); rateOpen.set(false); }} />}
                      </Each>
                    </View>
                  </View>
                </MediaHoverPopover>
              }>
                <MediaHoverMenu
                  disabled={() => !available()}
                  presentation="popover"
                  placement="top"
                  align="end"
                  offset={6}
                  margin={8}
                  accessibilityLabel="播放设置"
                  radiusClass="rounded-xl"
                  popupClass="w-64 gap-0.5 p-1"
                  onCancel={() => playbackSettingsTrigger?.focus()}
                  onOpenChange={({ open }) => rateOpen.set(open)}
                  trigger={(events) => (
                    <Button
                      {...events}
                      variant="media"
                      size="media"
                      accessibilityLabel="播放设置"
                      disabled={!available()}
                      class={rateOpen() ? "bg-media-control-hover" : undefined}
                      testID="seekable-player-playback-settings"
                      viewRef={(node) => { playbackSettingsTrigger = node; }}
                    >
                      <Icon name="media-settings" size={24} tone="media" />
                    </Button>
                  )}
                >
                  {props.playbackQualities}
                  <MediaMenuHeading label="播放倍速" />
                  <View role="group" accessibilityLabel="播放倍速" class="grid grid-cols-3 gap-0.5" testID="seekable-player-rate-options">
                    <Each of={RATES} key={(value) => value}>
                      {(value) => <MediaMenuOption size="compact" layout="tile" label={`${value()} 倍`} checked={rate() === value()} onSelect={() => rate.set(value())} />}
                    </Each>
                  </View>
                  <MediaMenuSeparator />
                  {props.playbackOptions}
                </MediaHoverMenu>
              </If>
              {props.overlayAction}
              <If when={props.onWindowFillChange && !fullScreen()}>
                <IconButton icon={props.windowFill ? "shrink" : "expand"} label={props.windowFill ? "退出窗口全屏" : "窗口全屏"} size="media" tone="media" testID="video-window-fill" disabled={!available() && !props.windowFill} onPress={() => props.onWindowFillChange?.(!props.windowFill)} />
              </If>
              <IconButton icon={fullScreen() ? "minimize-2" : props.onWindowFillChange ? "maximize-2" : "expand"} label={fullScreen() ? "退出全屏" : "全屏"} size="media" tone="media" disabled={!available() && !fullScreen()} onPress={toggleNativeFullScreen} />
              {props.panelAction}
            </View>
          </View>
        </View>
      </PlayerChromeBand>
    </View>
  );
}
