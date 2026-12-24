import { batch, cleanup, computed, createAnimatedValue, effect, keymap, linkedSignal, platform, signal, Text, token, untracked, Video, View, type JSX, type VideoRef, type ViewRef } from "nsh";
import { BackHandler } from "nsh/mobile";
import type { VideoChapter, VideoTimelinePreview } from "rlive-native";
import { Button, Icon, IconButton, LoadingIndicator, mediaIconSize } from "../ui";
import { EntryImage, ImageTransition } from "../ui/imageTransition";
import { MediaHoverMenu, MediaHoverPopover, MediaMenuHeading, MediaMenuOption, MediaMenuSeparator } from "../ui/MediaPopup";
import { formatMediaTime, MediaTimeline } from "../ui/MediaTimeline";
import { createPlayerChrome, PlayerChromeBand } from "./chrome";
import { holdDisplayAwake } from "./displayAwake";
import { bindPlayerMediaSession } from "./mediaSession";
import { createPlayerFullscreen, isPortraitMediaSize } from "./fullscreen";
import { mobilePortrait } from "./mobileLayout";
import { PlayerAudioControls } from "./PlayerAudioControls";
import { PlayerAudioOnlyIndicator } from "./PlayerAudioOnly";
import { PlayerFailureCard } from "./PlayerFailureCard";
import { PlayerTouchFeedback } from "./PlayerTouchFeedback";
import { PlayerLockButton } from "./PlayerLockButton";
import { PlayerTouchSurface } from "./PlayerTouchSurface";
import { createStageTap } from "./touch";
import { playerAudioMuted, playerAudioVolume, playerAudioVolumePercent, setPlayerAudioVolume, togglePlayerAudioMute } from "./playerAudioPreference";

export type PlaybackClock = { position: number; duration: number; rate: number; advanced: boolean; running: boolean; seeking: boolean };

const RATES = [0.5, 1, 1.25, 1.5, 2, 3];
const START_TIMEOUT = 30_000;

export function SeekablePlayer(props: {
  controls: "video" | "offline" | "shorts";
  itemKey?: string;
  onStep?: (direction: -1 | 1) => void;
  stageActions?: JSX.Element;
  mediaInfo?: JSX.Element;
  title: string;
  mediaArtist?: string;
  mediaAlbum?: string;
  src?: string;
  resume?: number;
  duration?: number;
  error?: string | null;
  loadingLabel?: string;
  onBack: () => void;
  onRetry: (position: number) => void;
  onClock?: (clock: PlaybackClock) => void;
  onMediaSize?: (size: { width: number; height: number } | null) => void;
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
  const mobile = !platform.desktop;
  const mobileVideo = mobile && props.controls === "video";
  const position = linkedSignal(() => { props.src; return 0; });
  const length = linkedSignal(() => { props.src; return 0; });
  const preview = linkedSignal<number | null>(() => { props.src; return null; });
  const paused = linkedSignal(() => { if (props.controls === "shorts") props.itemKey; return false; });
  const ended = linkedSignal(() => { props.src; return false; });
  const advanced = linkedSignal(() => { props.src; return false; });
  const loaded = linkedSignal(() => { props.src; return false; });
  const mediaSize = linkedSignal<{ width: number; height: number } | null>(() => { props.src; return null; });
  const buffering = linkedSignal(() => { props.src; return false; });
  const nativeFailure = linkedSignal<string | null>(() => { props.src; return null; });
  const rate = signal(1);
  const brightness = signal(100);
  const verticalAdjustment = signal<string | null>(null);
  const shorts = props.controls === "shorts";
  const audioOpen = signal(false);
  const chaptersOpen = signal(false);
  const seekPending = linkedSignal(() => { props.src; return false; });
  const focused = signal(false);
  const isActive = () => props.active !== false;
  const effectivePaused = () => paused() || !isActive();
  const duration = () => length() || props.duration || 0;
  const failure = () => props.error || nativeFailure();
  const transition = props.controls === "video" ? ImageTransition() : null;
  const cover = transition?.current();
  const hasCover = () => cover?.video && transition?.current() === cover;
  if (cover?.video && transition) {
    effect(() => {
      if (failure()) untracked(() => transition.discardEntry(cover));
    });
  }
  const available = () => Boolean(props.src && !failure());
  const rateOpen = linkedSignal(() => { available(); return false; });
  const popupOpen = () => audioOpen() || rateOpen() || chaptersOpen() || props.dialogOpen === true;
  // 控制栏休眠与显示常亮只跟随播放状态，媒体进度更新不算用户活动。
  const running = computed(() => isActive() && advanced() && !paused() && !buffering() && !seekPending() && available());
  const accelerated = linkedSignal(() => {
    if (shorts) props.itemKey;
    running();
    return false;
  });
  const playbackRate = () => accelerated() ? 3 : rate();
  const clock = computed((): PlaybackClock => ({
    position: position(), duration: duration(), rate: playbackRate(), advanced: advanced(), seeking: seekPending(),
    running: running(),
  }));
  const { fullScreen, toggleFullScreen, restoreWindowMode } = props.fullscreen ?? createPlayerFullscreen({
    canEnter: () => isActive() && available(),
    popupOpen: () => !isActive() || popupOpen(),
    onEscape: () => props.onBack(),
    canEscapeWindowed: isActive,
    mobileOrientation: () => (isPortraitMediaSize(mediaSize()) ? "portrait" : "landscape"),
  });
  const locked = linkedSignal(() => {
    fullScreen();
    return false;
  });
  function toggleNativeFullScreen() {
    if (fullScreen() || available()) toggleFullScreen();
  }
  function back() {
    if (mobile) {
      if (props.fullscreen) props.onBack();
      else if (fullScreen()) restoreWindowMode(true);
      else props.onBack();
    } else if (fullScreen()) restoreWindowMode(true);
    else if (props.windowFill) props.onWindowFillChange?.(false);
    else props.onBack();
  }
  const chrome = createPlayerChrome({
    canAutoHide: () => !shorts && running() && !popupOpen() && preview() === null,
    canHide: mobileVideo ? () => advanced() && available() && !buffering() && !popupOpen() && preview() === null : undefined,
  });
  const tap = createStageTap(chrome.toggle, togglePause);
  holdDisplayAwake(running);

  let video: VideoRef | undefined;
  let stage: ViewRef | undefined;
  let playbackSettingsTrigger: ViewRef | null = null;
  let lastClock: number | null = null;
  let tapTimer: ReturnType<typeof setTimeout> | undefined;
  let adjustmentTimer: ReturnType<typeof setTimeout> | undefined;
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

  bindPlayerMediaSession({
    active: () => isActive() && available() && advanced(),
    paused: () => paused() || ended(),
    title: () => props.title,
    artist: () => props.mediaArtist,
    album: () => props.mediaAlbum,
    onPlay: () => { if (paused() || ended()) togglePause(); },
    onPause: () => { if (!paused() && !ended()) togglePause(); },
    onStop: () => { if (!paused() && !ended()) togglePause(); },
  });

  function resetSourcePlayback() {
    lastClock = null;
    seeking = null;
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
    if (mobile) {
      if (shorts) {
        if (clickCount === 1) togglePause();
      } else if (clickCount === 2) togglePause();
      else chrome.toggle();
      return;
    }
    stage?.focus();
    // 空白舞台保留快捷键焦点，但不因此阻止控制栏休眠。
    chrome.setFocused(false);
    chrome.reveal();
    if (shorts) {
      if (clickCount === 1) togglePause();
      return;
    }
    clearTap();
    if (clickCount === 2) toggleNativeFullScreen();
    else if (clickCount === 1) tapTimer = setTimeout(() => {
      tapTimer = undefined;
      if (focused() && !popupOpen()) togglePause();
    }, 220);
  }

  function step(direction: -1 | 1) {
    if (isActive() && !popupOpen()) props.onStep?.(direction);
  }

  if (shorts) {
    effect(() => {
      props.itemKey;
      pendingSeek = null;
      if (isActive()) stage?.focus();
    });
  }

  effect(() => {
    props.src;
    resetSourcePlayback();
  });
  effect(() => {
    if (platform.os !== "android" || !isActive()) return;
    return BackHandler.on("press", () => {
      if (popupOpen()) return false;
      back();
      return true;
    });
  });
  effect(() => {
    if (!isActive() || !available() || advanced() || paused()) return;
    const timer = setTimeout(() => nativeFailure.set("媒体时钟未推进，请重试。"), START_TIMEOUT);
    return () => clearTimeout(timer);
  });
  effect(() => {
    const current = clock();
    untracked(() => props.onClock?.(current));
  });
  effect(() => { props.onSeekReady?.(seek); });
  effect(() => {
    const open = popupOpen();
    untracked(() => props.onDialogOpenChange?.(open));
  });
  effect(() => {
    if (!isActive() || !focused() || popupOpen()) return;
    const wake = (action: () => void) => () => { chrome.reveal(); action(); };
    const buttons = keymap.bind({
      space: wake(togglePause), k: wake(togglePause), m: wake(togglePlayerAudioMute), f: wake(toggleNativeFullScreen),
    }, { when: "notEditing" });
    const arrows = keymap.bind({
      left: wake(() => seek((seeking ?? position()) - 5)), right: wake(() => seek((seeking ?? position()) + 5)),
      up: wake(() => shorts ? step(-1) : setPlayerAudioVolume((playerAudioMuted() ? 0 : playerAudioVolumePercent()) + 5)),
      down: wake(() => shorts ? step(1) : setPlayerAudioVolume((playerAudioMuted() ? 0 : playerAudioVolumePercent()) - 5)),
    }, { when: "notEditing", repeat: true });
    return () => { buttons(); arrows(); };
  });
  cleanup(() => {
    if (adjustmentTimer) clearTimeout(adjustmentTimer);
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
      accessibilityHint={mobile
        ? (shorts ? "上下滑动换片，轻点暂停，长按画面临时三倍速" : "轻点显示或隐藏控制栏，双击暂停或继续")
        : (shorts ? "上下方向键换片，空格或 K 暂停，长按画面临时三倍速" : "空格暂停，左右方向键跳转，上下方向键调音量，M 静音，F 全屏")}
      class={`relative min-h-0 min-w-0 flex-1 ${hasCover() && transition?.moving() ? "" : "overflow-hidden"} bg-media-stage`}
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
      <View class={shorts ? "relative min-h-0 flex-1 overflow-hidden" : "absolute inset-0"} style={{ pointerEvents: "box-none" }}>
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
              rate={playbackRate()}
              onLoad={({ duration: seconds, size }) => {
                if (!current()) return;
                mediaSize.set(size);
                props.onMediaSize?.(size);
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
              onError={() => { if (current()) nativeFailure.set("播放器无法打开此媒体。"); }}
            />
          );
        }}
      </Each>
      <If when={hasCover()}><EntryImage finished={advanced() || !!props.audioOnly} /></If>
      <If when={!props.audioOnly}>{props.renderOverlay?.(clock)}</If>
      <If when={mobileVideo && brightness() !== 100}>
        <View
          testID="video-brightness-overlay"
          class="absolute inset-0"
          style={{
            pointerEvents: "none",
            backgroundColor: brightness() < 100 ? token("media-stage") : token("media-controls-foreground"),
            opacity: Math.min(0.5, Math.abs(brightness() - 100) / 100),
          }}
        />
      </If>
      <If when={props.audioOnly && advanced() && !buffering() && !failure()}>
        <PlayerAudioOnlyIndicator testID="seekable-audio-only-indicator" />
      </If>
      <If when={mobileVideo}>
        <PlayerTouchSurface
          testID="video-touch-surface"
          onPress={(event) => { if (!popupOpen()) tap(event); }}
          canSeek={() => isActive() && available() && loaded() && duration() > 0 && !popupOpen()}
          canHold={() => running() && !popupOpen()}
          position={position} duration={duration} onPreview={preview.set} onSeek={seek}
          onHold={accelerated.set} onActivity={chrome.reveal}
          locked={locked}
          onVerticalAdjust={(side, delta) => {
            if (side === "brightness") {
              brightness.update((value) => Math.max(25, Math.min(150, value + delta * 0.55)));
              verticalAdjustment.set(`亮度 ${Math.round(brightness())}%`);
            } else {
              setPlayerAudioVolume(playerAudioVolumePercent() + delta * 0.55);
              verticalAdjustment.set(`音量 ${playerAudioVolumePercent()}%`);
            }
            if (adjustmentTimer) clearTimeout(adjustmentTimer);
            adjustmentTimer = setTimeout(() => verticalAdjustment.set(null), 900);
          }}
        />
        <PlayerTouchFeedback testID="video-touch-feedback" message={() => verticalAdjustment() ?? (accelerated() ? "3 倍速播放中"
          : preview() !== null ? `${formatMediaTime(preview()!)} / ${formatMediaTime(duration())}` : null)} />
      </If>
      <If when={!mobileVideo && !shorts}>
        <View class="absolute inset-0" accessible={false} focusable={false} onPress={({ clickCount }) => pressStage(clickCount)} />
      </If>
      <If when={shorts}>
        <ShortsGestures locked={locked} onPress={pressStage} onStep={step} onHold={(held) => accelerated.set(held && running() && !popupOpen())} />
        <If when={accelerated()}>
          <View class="absolute inset-x-0 top-14 items-center" style={{ pointerEvents: "none" }}>
            <Text class="rounded-lg bg-media-stage/70 px-3 py-1 text-sm text-media-controls-foreground">3 倍速播放中</Text>
          </View>
        </If>
      </If>
      <If when={!failure() && (!props.src || buffering() || (!effectivePaused() && !advanced()))}>
        <LoadingIndicator label={buffering() ? "正在缓冲" : props.loadingLabel ?? "正在加载视频"} class="absolute inset-0" tone="media" size={24} />
      </If>
      <If when={failure()}>
        {(message) => <PlayerFailureCard title="视频播放失败" message={message()} onClose={back} onRetry={() => props.onRetry(position())} />}
      </If>
      {props.stageActions}
      </View>
      <PlayerChromeBand edge="top" visible={chrome.visible() && !locked()} onHoverChange={chrome.setHovered} testID="seekable-player-hud">
        <IconButton icon="chevron-left" label={fullScreen() ? "退出全屏" : props.windowFill ? "退出窗口全屏" : "返回"} placement="bottom" size="media" tone="media" onPress={back} />
        <If when={!fullScreen() && !props.windowFill}>{props.hudLeading}</If>
        <Text class="min-w-0 flex-1 truncate text-base font-semibold text-media-controls-foreground">{props.title}</Text>
        {props.hudActions}
      </PlayerChromeBand>
      <PlayerChromeBand edge="bottom" inFlow={shorts} visible={chrome.visible() && !locked() && !(mobileVideo && failure())} onHoverChange={chrome.setHovered}>
        <View class={shorts ? "mx-auto min-w-0 max-w-xl flex-1 gap-1" : "min-w-0 flex-1 gap-1"}>
          {props.mediaInfo}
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
              <If when={!mobile && props.controls === "video"}><IconButton icon="chevron-right" label="下一集" size="media" disabled={!props.onNext} onPress={props.onNext} /></If>
              <If when={!mobile}><IconButton icon="refresh-cw" label="刷新播放" size="media" tone="media" disabled={!props.src && !failure()} onPress={() => props.onRetry(position())} /></If>
              <PlayerAudioControls scope="video" onOpenChange={audioOpen.set} />
            </View>
            <If when={!mobile && props.centerAction}>
              <View class="min-w-0 flex-1 items-center">
                <View class="w-full max-w-80 min-w-0">{props.centerAction}</View>
              </View>
            </If>
            <View class="flex-row items-center gap-1">
              <If when={!shorts}>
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
                  open={rateOpen()}
                  disabled={() => !available()}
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
                      <Icon name="media-settings" size={mediaIconSize()} tone="media" />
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
              </If>
              {props.overlayAction}
              <If when={!mobile && props.onWindowFillChange && !fullScreen()}>
                <IconButton icon={props.windowFill ? "shrink" : "expand"} label={props.windowFill ? "退出窗口全屏" : "窗口全屏"} size="media" tone="media" testID="video-window-fill" disabled={!available() && !props.windowFill} onPress={() => props.onWindowFillChange?.(!props.windowFill)} />
              </If>
              <If when={!mobile || (!shorts && (!mobileVideo || !mobilePortrait()))}>
                <IconButton icon={fullScreen() ? "minimize-2" : props.onWindowFillChange ? "maximize-2" : "expand"} label={fullScreen() ? "退出全屏" : "全屏"} size="media" tone="media" testID="seekable-player-fullscreen" disabled={!available() && !fullScreen()} onPress={toggleNativeFullScreen} />
              </If>
              {props.panelAction}
            </View>
          </View>
        </View>
      </PlayerChromeBand>
      <If when={fullScreen()}>
        <PlayerLockButton
          locked={locked()}
          testID="seekable-player-lock"
          onPress={() => {
            if (locked()) {
              locked.set(false);
              chrome.reveal();
            } else {
              locked.set(true);
              chrome.toggle();
            }
          }}
        />
      </If>
    </View>
  );
}

function ShortsGestures(props: {
  locked: () => boolean;
  onPress: (count: number) => void;
  onStep: (direction: -1 | 1) => void;
  onHold: (held: boolean) => void;
}) {
  const drag = createAnimatedValue(0);
  let lastWheel = 0;
  let deltaY = 0;
  let switched = false;
  let held = false;

  return <View class="absolute inset-0" testID="shorts-gestures" accessible={false} focusable={false}
    onPressDown={() => { held = false; }}
    onLongPress={() => { if (props.locked()) return; held = true; props.onHold(true); }}
    onPressUp={() => props.onHold(false)}
    onPress={({ clickCount }) => { if (!held && !props.locked()) props.onPress(clickCount); }}
    onWheel={({ delta, deltaMode, modifiers }) => {
      if (props.locked()) return;
      if (modifiers.control || modifiers.shift || Math.abs(delta.y) <= Math.abs(delta.x)) return;
      const now = Date.now();
      if (now - lastWheel > (deltaMode === "points" ? 160 : 120) || deltaY * delta.y < 0) {
        deltaY = 0;
        switched = false;
      }
      lastWheel = now;
      deltaY += delta.y;
      if (switched || (deltaMode === "points" && Math.abs(deltaY) < 40)) return;
      switched = true;
      props.onStep(deltaY > 0 ? 1 : -1);
    }}
    pan={{ y: drag }}
    onPanStart={() => props.onHold(false)}
    onPanEnd={({ cancelled, translation, velocity }) => {
      drag.set(0);
      props.onHold(false);
      if (props.locked()) return;
      const distance = Math.abs(translation.y);
      if (cancelled || distance <= Math.abs(translation.x)) return;
      if (distance >= 60 || (distance >= 18 && Math.abs(velocity.y) >= 550)) props.onStep(translation.y < 0 ? 1 : -1);
    }} />;
}
