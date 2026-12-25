import {
  batch,
  cleanup,
  computed,
  createAnimatedValue,
  Easing,
  effect,
  keymap,
  linkedSignal,
  reduceMotion,
  safeArea,
  signal,
  Text,
  untracked,
  Video,
  View,
  type JSX,
  type VideoRef,
  type ViewRef,
} from "nsh";
import { Slider } from "nsh/base";
import type { VideoCard } from "rlive-native";
import { Button, Icon, IconButton, LoadingIndicator } from "../ui";
import { MediaHoverMenu, MediaHoverPopover, MediaMenuHeading, MediaMenuOption, MediaMenuSeparator } from "../ui/MediaPopup";
import { formatMediaTime } from "../ui/MediaTimeline";
import { fadeMotion, motionDuration } from "../ui/motion";
import { isMobile } from "../shell/device";
import { holdDisplayAwake } from "../player/displayAwake";
import { bindPlayerMediaSession } from "../player/mediaSession";
import { createPlayerFullscreen, mobileFullscreenActive } from "../player/fullscreen";
import { PlayerAudioControls } from "../player/PlayerAudioControls";
import { PlayerFailureCard } from "../player/PlayerFailureCard";
import { playerAudioMuted, playerAudioVolume, togglePlayerAudioMute } from "../player/playerAudioPreference";
import type { PlaybackClock } from "../player/SeekablePlayer";

const RATES = [0.5, 1, 1.25, 1.5, 2, 3];
const START_TIMEOUT = 30_000;
const SNAP_SPRING = { stiffness: 360, damping: 34, mass: 1 } as const;
const RETURN_SPRING = { stiffness: 460, damping: 38, mass: 1 } as const;
const VERTICAL_PAN = { activeOffsetY: 12, failOffsetX: 12 } as const;
const MOBILE_RAIL_CLEARANCE = 84;
const MOBILE_INFO_CLEARANCE = 76;

export function ShortsStage(props: {
  active: boolean;
  currentItem?: VideoCard;
  previousItem?: VideoCard;
  nextItem?: VideoCard;
  hasPrevious: boolean;
  src?: string;
  previousSrc?: string;
  nextSrc?: string;
  resume?: number;
  error?: string | null;
  loadingLabel?: string;
  clean: boolean;
  onToggleClean: () => void;
  showDanmaku: boolean;
  onToggleDanmaku: () => void;
  fullscreen: ReturnType<typeof createPlayerFullscreen>;
  dialogOpen?: boolean;
  onDialogOpenChange?: (open: boolean) => void;
  onBack: () => void;
  onRetry: (position: number) => void;
  onStep: (direction: -1 | 1) => void;
  onStepReady?: (trigger: (direction: -1 | 1) => void) => void;
  onClock?: (clock: PlaybackClock) => void;
  onSeekReady?: (seek: (position: number) => void) => void;
  hudActions?: JSX.Element;
  mediaInfo?: JSX.Element;
  actionRail?: JSX.Element;
  stepControls?: JSX.Element;
  statusBanner?: JSX.Element;
  centerAction?: JSX.Element;
  renderOverlay?: (clock: () => PlaybackClock) => JSX.Element;
}) {
  const mobile = isMobile;
  const position = linkedSignal(() => { props.src; return 0; });
  const length = linkedSignal(() => { props.src; return 0; });
  const preview = linkedSignal<number | null>(() => { props.src; return null; });
  const paused = linkedSignal(() => { props.currentItem?.id; return false; });
  const advanced = linkedSignal(() => { props.src; return false; });
  const loaded = linkedSignal(() => { props.src; return false; });
  const buffering = linkedSignal(() => { props.src; return false; });
  const nativeFailure = linkedSignal<string | null>(() => { props.src; return null; });
  const rate = signal(1);
  const autoNext = signal(false);
  const audioOpen = signal(false);
  const seekPending = linkedSignal(() => { props.src; return false; });
  const focused = signal(false);
  const stageHeight = signal(640);
  const incoming = signal<VideoCard | undefined>();

  const drag = createAnimatedValue(0);
  const dampedDown = drag.interpolate({
    inputRange: [-4000, 0, 200, 600],
    outputRange: [-4000, 0, 64, 110],
    extrapolate: "clamp",
  });
  const pauseBadgeProgress = createAnimatedValue(0);
  const pauseBadgeScale = pauseBadgeProgress.interpolate({ inputRange: [0, 1], outputRange: [0.84, 1] });

  const isActive = () => props.active;
  const effectivePaused = () => paused() || !isActive();
  const duration = () => length() || props.currentItem?.duration || 0;
  const failure = () => props.error || nativeFailure();
  const available = () => Boolean(props.src && !failure());
  const rateOpen = linkedSignal(() => { available(); return false; });
  const ownPopupOpen = () => audioOpen() || rateOpen();
  const popupOpen = () => ownPopupOpen() || props.dialogOpen === true;
  const running = computed(() => isActive() && advanced() && !paused() && !buffering() && !seekPending() && available());
  const holdingSpeed = linkedSignal(() => {
    props.currentItem?.id;
    return false;
  });
  const accelerated = computed(() => holdingSpeed() && running() && !popupOpen());
  const playbackRate = () => accelerated() ? 3 : rate();
  const clock = computed((): PlaybackClock => ({
    position: position(),
    duration: duration(),
    rate: playbackRate(),
    advanced: advanced(),
    seeking: seekPending(),
    running: running(),
  }));

  const { fullScreen, toggleFullScreen, restoreWindowMode } = props.fullscreen;
  holdDisplayAwake(running);

  let video: VideoRef | undefined;
  let stage: ViewRef | undefined;
  let rateTrigger: ViewRef | null = null;
  let lastClock: number | null = null;
  let seeking: number | null = null;
  let pendingSeek: number | null = null;
  let pendingStep: -1 | 1 | null = null;
  let pendingStepFrame: number | undefined;
  let seekUntil = 0;
  let disposed = false;

  const sources = computed(() => [props.previousSrc, failure() ? undefined : props.src, props.nextSrc]
    .filter((src): src is string => Boolean(src)));
  const waiting = computed(() => isActive() && !failure() && (!props.src || buffering() || (!paused() && !advanced())));
  const showLoading = linkedSignal(() => { waiting(); props.currentItem; return false; });

  effect(() => {
    if (!waiting()) return;
    props.currentItem;
    const timer = setTimeout(() => showLoading.set(true), motionDuration.slow);
    return () => clearTimeout(timer);
  });

  function toggleNativeFullScreen() {
    if (fullScreen() || available()) toggleFullScreen();
  }

  function back() {
    if (fullScreen()) restoreWindowMode(true);
    else props.onBack();
  }

  function seek(seconds: number) {
    if (!Number.isFinite(seconds) || failure()) return;
    const target = Math.max(0, duration() > 0 ? Math.min(duration(), seconds) : seconds);
    if (!video || !loaded()) {
      pendingSeek = target;
      return;
    }
    seeking = target;
    seekUntil = Date.now() + 2000;
    lastClock = null;
    seekPending.set(true);
    video.seek(target);
  }

  function togglePause() {
    if (!available()) return;
    paused.update((value) => !value);
  }

  bindPlayerMediaSession({
    active: () => isActive() && available() && advanced(),
    paused,
    title: () => props.currentItem?.title ?? "",
    artist: () => props.currentItem?.author,
    album: () => "哔哩哔哩短视频",
    onPlay: () => { if (paused()) togglePause(); },
    onPause: () => { if (!paused()) togglePause(); },
    onStop: () => { if (!paused()) togglePause(); },
  });

  function updateLength(seconds: number) {
    if (Number.isFinite(seconds) && seconds > 0) length.set(seconds);
  }

  function updateClock(seconds: number, total: number) {
    const item = props.currentItem;
    const src = props.src;
    if (!item || !src || !loaded() || !Number.isFinite(seconds) || seconds < 0) return;
    updateLength(total);
    if (seeking !== null && Math.abs(seconds - seeking) > 1.5 && Date.now() < seekUntil) return;
    batch(() => {
      seeking = null;
      if (props.currentItem === item && props.src === src && !paused() && lastClock !== null && seconds > lastClock + 0.01) advanced.set(true);
      lastClock = seconds;
      if (props.currentItem === item && props.src === src) {
        position.set(seconds);
        seekPending.set(false);
      }
    });
  }

  function springBack() {
    if (reduceMotion()) drag.set(0);
    else void drag.spring(0, RETURN_SPRING);
  }

  function animateStep(direction: -1 | 1, velocityY?: number) {
    if (!isActive() || popupOpen() || incoming()) return;
    const destination = direction === 1 ? props.nextItem : props.previousItem;
    if (!destination) {
      springBack();
      if (direction === 1) props.onStep(1);
      return;
    }
    if (reduceMotion()) {
      batch(() => {
        props.onStep(direction);
        drag.set(0);
      });
      return;
    }

    incoming.set(destination);
    const target = direction === 1 ? -stageHeight() : stageHeight();
    const anim = velocityY !== undefined
      ? drag.spring(target, { ...SNAP_SPRING, velocity: velocityY })
      : drag.timing(target, { duration: motionDuration.base, easing: Easing.out(Easing.cubic) });

    void anim.then(({ finished }) => {
      if (disposed) return;
      batch(() => {
        if (finished && isActive() && !popupOpen() && destination === (direction === 1 ? props.nextItem : props.previousItem)) {
          props.onStep(direction);
        }
        incoming.set(undefined);
        drag.set(0);
      });
    });
  }

  effect(() => {
    if (!isActive()) {
      pendingStep = null;
      return;
    }
    const direction = pendingStep;
    if (popupOpen() || direction === null) return;
    pendingStep = null;
    untracked(() => animateStep(direction));
  });

  function stepFromMenu(direction: -1 | 1) {
    rateOpen.set(false);
    pendingStep = direction;
    if (pendingStepFrame !== undefined) cancelAnimationFrame(pendingStepFrame);
    pendingStepFrame = requestAnimationFrame(() => {
      pendingStepFrame = undefined;
      const pending = pendingStep;
      if (disposed || !isActive() || pending === null || popupOpen()) return;
      pendingStep = null;
      animateStep(pending);
    });
  }

  function pressStage(clickCount: number) {
    if (!clickCount || popupOpen()) return;
    stage?.focus();
    if (clickCount === 1) togglePause();
  }

  effect(() => {
    props.currentItem?.id;
    pendingSeek = null;
    if (isActive()) stage?.focus();
  });

  effect(() => {
    const show = paused() && available() && !failure();
    if (reduceMotion()) pauseBadgeProgress.set(show ? 1 : 0);
    else void pauseBadgeProgress.timing(show ? 1 : 0, { duration: motionDuration.fast, easing: "easeOut" });
  });

  effect(() => {
    props.src;
    lastClock = null;
    seeking = null;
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
  effect(() => { props.onStepReady?.((dir) => animateStep(dir)); });
  effect(() => {
    const open = ownPopupOpen();
    untracked(() => props.onDialogOpenChange?.(open));
  });

  effect(() => {
    if (!isActive() || !focused() || popupOpen()) return;
    const buttons = keymap.bind({
      space: togglePause,
      k: togglePause,
      m: togglePlayerAudioMute,
      f: toggleNativeFullScreen,
    }, { when: "notEditing" });
    const arrows = keymap.bind({
      left: () => seek((seeking ?? position()) - 5),
      right: () => seek((seeking ?? position()) + 5),
      up: () => animateStep(-1),
      down: () => animateStep(1),
    }, { when: "notEditing", repeat: true });
    return () => {
      buttons();
      arrows();
    };
  });

  cleanup(() => {
    disposed = true;
    if (pendingStepFrame !== undefined) cancelAnimationFrame(pendingStepFrame);
    video = undefined;
    stage = undefined;
    rateTrigger = null;
  });

  const displayPosition = () => preview() ?? position();

  return (
    <View
      testID="seekable-player"
      ref={(node) => { stage = node; }}
      focusable
      accessibilityLabel="短视频播放画面"
      accessibilityHint={mobile
        ? "上下滑动换片，轻点暂停或继续，长按画面临时三倍速"
        : "上下方向键或滚轮换片，空格或 K 暂停，长按画面临时三倍速，M 静音，F 全屏"}
      class="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-media-stage"
      onFocus={() => focused.set(true)}
      onBlur={() => focused.set(false)}
      onLayout={({ bounds }) => {
        if (bounds.size.height > 0) stageHeight.set(bounds.size.height);
      }}
    >
      {/* 三槽位垂直滑动轨道：上一条 / 当前 / 下一条 */}
      <View
        class="absolute inset-0"
        style={{ translate: [0, props.hasPrevious ? drag : dampedDown] }}
      >
        <Each of={sources()} key={(url) => url}>
          {(url) => {
            const src = url();
            const current = computed(() => props.src === src);
            const offset = () => current() ? 0 : props.previousSrc === src ? -1 : 1;
            const entering = () => Boolean(incoming() && incoming() === (offset() < 0 ? props.previousItem : props.nextItem));
            let ref: VideoRef | undefined;
            let metadata: number | undefined;
            let failed = false;
            let played = false;
            let removed = false;

            function activate() {
              if (removed || !current() || !ref) return;
              if (failed) {
                props.onRetry(0);
                return;
              }
              video = ref;
              if (metadata === undefined || loaded()) return;
              updateLength(metadata);
              loaded.set(true);
              const target = pendingSeek ?? props.resume;
              pendingSeek = null;
              if (target && target > 0 && (duration() <= 0 || target < duration() - 1)) seek(target);
            }

            effect(() => {
              if (current()) {
                played = true;
                untracked(activate);
              } else if (entering()) {
                played = true;
              } else if (played) {
                played = false;
                if (video === ref) video = undefined;
                if (metadata !== undefined) ref?.seek(0);
              }
            });
            cleanup(() => {
              removed = true;
              if (video === ref) video = undefined;
              ref = undefined;
            });

            return (
              <View
                testID={current() ? "shorts-slot-current" : offset() < 0 ? "shorts-slot-prev" : "shorts-slot-next"}
                class="absolute inset-x-0 overflow-hidden bg-media-stage"
                style={{ top: offset() * stageHeight(), height: stageHeight() }}
                accessibilityElementsHidden={!current()}
              >
                <Video
                  ref={(node) => { ref = node; }}
                  testID={current() ? "seekable-video" : offset() < 0 ? "shorts-video-prev" : "shorts-video-next"}
                  class="absolute inset-0 size-full object-contain"
                  src={src}
                  controls={false}
                  focusable={false}
                  paused={current() ? effectivePaused() : !isActive() || !entering()}
                  muted={!current() || !isActive() || playerAudioMuted()}
                  volume={playerAudioVolume()}
                  rate={current() ? playbackRate() : 1}
                  progressUpdateInterval={current() && !advanced() ? 80 : 250}
                  onLoad={({ duration: seconds }) => {
                    metadata = seconds;
                    activate();
                  }}
                  onProgress={({ currentTime, duration: seconds }) => {
                    if (!removed && current() && !effectivePaused()) updateClock(currentTime, seconds);
                  }}
                  onBuffer={({ isBuffering }) => {
                    if (!removed && current()) untracked(() => {
                      if (current() && !effectivePaused()) buffering.set(isBuffering);
                    });
                  }}
                  onEnd={() => {
                    if (removed || !current() || !advanced()) return;
                    if (autoNext() && !popupOpen() && !incoming()) animateStep(1);
                    else seek(0);
                  }}
                  onError={() => {
                    if (removed) return;
                    if (current()) nativeFailure.set("播放器无法打开此媒体。");
                    else failed = true;
                  }}
                />
              </View>
            );
          }}
        </Each>
        <View class="absolute inset-0" style={{ pointerEvents: "none" }}>
          {props.renderOverlay?.(clock)}
        </View>
      </View>

      {/* 顶部与底部柔和可读性渐变遮罩 */}
      <View
        accessible={false}
        class="absolute inset-x-0 top-0 h-24 bg-linear-to-b from-media-stage/65 via-media-stage/20 to-transparent"
        style={{ pointerEvents: "none" }}
      />
      <View
        accessible={false}
        class={`absolute inset-x-0 bottom-0 bg-linear-to-t from-media-stage/85 via-media-stage/40 via-45% to-transparent ${props.clean ? "h-24" : "h-60"}`}
        style={{ pointerEvents: "none" }}
      />

      {/* 舞台手势层：单击暂停、长按 3x、滚轮切条、跟手上下拖拽 */}
      <ShortsGestures
        drag={drag}
        disabled={() => !isActive() || popupOpen() || Boolean(incoming())}
        onPress={pressStage}
        onStep={(dir, velocityY) => animateStep(dir, velocityY)}
        onCancelDrag={springBack}
        onHold={holdingSpeed.set}
      />

      {/* 暂停居中半透明播放图标 */}
      <View
        testID="shorts-pause-indicator"
        class="absolute inset-0 items-center justify-center"
        style={{ pointerEvents: "none", opacity: pauseBadgeProgress, scale: pauseBadgeScale }}
        accessibilityElementsHidden
      >
        <View class="size-16 items-center justify-center rounded-full bg-media-stage/55 pl-1">
          <Icon name="play" size={32.4} tone="media" />
        </View>
      </View>

      {/* 长按 3 倍速提示 */}
      <If when={accelerated()}>
        <View class="absolute inset-x-0 top-14 items-center" style={{ pointerEvents: "none" }}>
          <View class="flex-row items-center gap-1.5 rounded-full bg-media-stage/70 px-3.5 py-1.5">
            <Text class="text-xs font-medium text-media-controls-foreground">3 倍速播放中</Text>
          </View>
        </View>
      </If>

      {/* 加载与缓冲指示 */}
      <If when={showLoading() && waiting()}>
        <LoadingIndicator
          label={buffering() ? "正在缓冲" : props.loadingLabel ?? "正在加载短视频"}
          class="absolute inset-0"
          tone="media"
          size={24}
        />
      </If>

      {/* 播放失败卡片 */}
      <If when={failure()}>
        {(message) => <PlayerFailureCard title="视频播放失败" message={message()} onClose={back} onRetry={() => props.onRetry(position())} />}
      </If>

      {/* 顶部通知/等待横幅 */}
      {props.statusBanner}

      {/* 顶部 HUD：左侧返回，右侧竖屏/混合页签 */}
      <View
        testID="seekable-player-hud"
        class="absolute inset-x-0 top-0 z-20 flex-row items-center justify-between gap-2 px-3 pb-2 pt-2"
        style={{
          pointerEvents: "box-none",
          ...(mobileFullscreenActive() ? {
            paddingTop: Math.max(8, safeArea().top),
            paddingLeft: Math.max(12, safeArea().left),
            paddingRight: Math.max(12, safeArea().right),
          } : {}),
        }}
      >
        <IconButton
          icon="chevron-left"
          label={fullScreen() ? "退出全屏" : "返回"}
          placement="bottom"
          size="media"
          tone="media"
          class="bg-media-stage/40"
          onPress={back}
        />
        <View class="flex-row items-center gap-2" style={{ pointerEvents: "box-none" }}>
          {props.hudActions}
        </View>
      </View>

      {/* 右侧竖排互动栏（清屏时淡出） */}
      <View
        class={`absolute z-20 items-center ${mobile ? "bottom-[84px] right-3" : "bottom-20 right-16"} ${fadeMotion} ${props.clean ? "opacity-0" : "opacity-100"}`}
        style={{
          pointerEvents: props.clean ? "none" : "box-none",
          ...(mobile && mobileFullscreenActive() ? {
            bottom: MOBILE_RAIL_CLEARANCE + safeArea().bottom,
            right: 12 + safeArea().right,
          } : {}),
        }}
        accessibilityElementsHidden={props.clean}
      >
        {props.actionRail}
      </View>

      {/* 最右侧垂直居中的上下切换胶囊（清屏时淡出） */}
      <If when={!mobile}>
        <View
          class={`absolute inset-y-0 right-4 z-20 justify-center ${fadeMotion} ${props.clean ? "opacity-0" : "opacity-100"}`}
          style={{ pointerEvents: props.clean ? "none" : "box-none" }}
          accessibilityElementsHidden={props.clean}
        >
          {props.stepControls}
        </View>
      </If>

      {/* 左下悬浮信息区（清屏时淡出） */}
      <View
        class={`absolute z-20 ${mobile ? "bottom-[76px] left-3 right-20" : "bottom-16 left-5 right-36"} ${fadeMotion} ${props.clean ? "opacity-0" : "opacity-100"}`}
        style={{
          pointerEvents: props.clean ? "none" : "box-none",
          ...(mobile && mobileFullscreenActive() ? {
            bottom: MOBILE_INFO_CLEARANCE + safeArea().bottom,
            left: 12 + safeArea().left,
            right: 80 + safeArea().right,
          } : {}),
        }}
        accessibilityElementsHidden={props.clean}
      >
        {props.mediaInfo}
      </View>

      {/* 底部极细进度条 + 紧凑控制栏 */}
      <View
        testID="shorts-bottom-bar"
        class="absolute inset-x-0 bottom-0 z-20 px-3 pb-2"
        style={{
          pointerEvents: "box-none",
          ...(mobileFullscreenActive() ? {
            paddingBottom: Math.max(8, safeArea().bottom),
            paddingLeft: Math.max(12, safeArea().left),
            paddingRight: Math.max(12, safeArea().right),
          } : {}),
        }}
      >
        <Slider
          testID="media-timeline"
          accessibilityLabel="播放进度"
          class="group w-full"
          trackClass="h-4 w-full justify-center"
          indicatorClass="h-[3px] rounded-full bg-media-controls-foreground/25 group-hover:h-[5px]"
          rangeClass="rounded-full bg-media-controls-foreground/90"
          thumbClass={`size-3 rounded-full bg-media-controls-foreground opacity-0 group-hover:opacity-100 active:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring ${fadeMotion}`}
          min={0}
          max={Math.max(0.1, duration())}
          value={displayPosition()}
          step={0.1}
          disabled={!loaded() || !available() || duration() <= 0}
          onChange={({ value }) => { if (typeof value === "number") preview.set(value); }}
          onChangeEnd={({ value }) => {
            preview.set(null);
            if (typeof value === "number") seek(value);
          }}
        />

        <View class="min-w-0 flex-row items-center justify-between gap-2 pt-0.5" testID="seekable-player-controls">
          <View class={`${mobile ? "min-w-0 flex-1" : "shrink-0"} flex-row items-center gap-1`}>
            <IconButton
              icon={paused() ? "play" : "pause"}
              label={paused() ? "播放" : "暂停"}
              size="media"
              tone="media"
              disabled={!available()}
              onPress={togglePause}
            />
            <If when={!mobile}>
              <Text class="min-w-0 shrink px-1 text-xs tabular-nums text-media-controls-foreground/85">
                {`${formatMediaTime(displayPosition())} / ${formatMediaTime(duration())}`}
              </Text>
              <IconButton
                icon="refresh-cw"
                label="刷新播放"
                size="media"
                tone="media"
                disabled={!props.src && !failure()}
                onPress={() => props.onRetry(position())}
              />
              <PlayerAudioControls scope="video" onOpenChange={audioOpen.set} />
            </If>
            <If when={mobile && Boolean(props.centerAction)}>
              <View class="min-w-0 flex-1">{props.centerAction}</View>
            </If>
          </View>

          <If when={!mobile && Boolean(props.centerAction)}>
            <View class="min-w-0 flex-1 items-center px-2">
              <View class="w-full max-w-72 min-w-0">{props.centerAction}</View>
            </View>
          </If>

          <If when={!mobile}>
            <View class="shrink-0 flex-row items-center gap-1">
              <MediaHoverPopover
                open={rateOpen()}
                disabled={() => !available()}
                onCancel={() => rateTrigger?.focus()}
                onOpenChange={({ open }) => rateOpen.set(open)}
                placement="top"
                radiusClass="rounded-xl"
                popupClass="w-28 gap-0.5 p-1.5"
                trigger={(events) => (
                  <Button
                    {...events}
                    variant="media"
                    size="compact"
                    testID="shorts-rate-toggle"
                    label={rate() === 1 ? "倍速" : `${rate()}x`}
                    accessibilityLabel={`播放倍速 ${rate()} 倍`}
                    disabled={!available()}
                    viewRef={(node) => { rateTrigger = node; }}
                  />
                )}
              >
                <View class="gap-0.5">
                  <Each of={RATES} key={(value) => value}>
                    {(value) => (
                      <Button
                        variant="media"
                        size="compact"
                        label={`${value()}x`}
                        selected={rate() === value()}
                        onPress={() => {
                          rate.set(value());
                          rateOpen.set(false);
                        }}
                      />
                    )}
                  </Each>
                </View>
              </MediaHoverPopover>

              <Button
                variant="media"
                size="compact"
                testID="shorts-autonext-toggle"
                label={autoNext() ? "连播" : "循环"}
                accessibilityLabel={autoNext() ? "播完自动连播，点击切换单集循环" : "单集循环，点击切换自动连播"}
                selected={autoNext()}
                onPress={() => autoNext.update((value) => !value)}
              />

              <Button
                variant="media"
                size="compact"
                testID="shorts-clean-toggle"
                label={props.clean ? "显示界面" : "清屏"}
                accessibilityLabel={props.clean ? "退出清屏，显示视频信息与互动栏" : "清屏，隐藏视频信息与互动栏"}
                selected={props.clean}
                onPress={props.onToggleClean}
              />

              <IconButton
                icon={fullScreen() ? "minimize-2" : "expand"}
                label={fullScreen() ? "退出全屏" : "全屏"}
                size="media"
                tone="media"
                disabled={!available() && !fullScreen()}
                onPress={toggleNativeFullScreen}
              />
            </View>
          </If>

          <If when={mobile}>
            <View class="shrink-0 flex-row items-center gap-1">
              <IconButton
                icon={props.showDanmaku ? "message-square-text" : "message-square-off"}
                label={props.showDanmaku ? "关闭飘屏" : "开启飘屏"}
                size="media"
                tone="media"
                swap
                selected={props.showDanmaku}
                testID="shorts-danmaku-toggle"
                onPress={props.onToggleDanmaku}
              />
              <MediaHoverMenu
                open={rateOpen()}
                disabled={() => !available()}
                onCancel={() => rateTrigger?.focus()}
                onOpenChange={({ open }) => rateOpen.set(open)}
                placement="top"
                accessibilityLabel="播放设置"
                radiusClass="rounded-xl"
                popupClass="w-64 gap-1 p-2"
                trigger={(events) => (
                  <IconButton
                    {...events}
                    icon="media-settings"
                    label="播放设置"
                    size="media"
                    tone="media"
                    testID="shorts-playback-settings"
                    disabled={!available()}
                    viewRef={(node) => { rateTrigger = node; }}
                  />
                )}
              >
                <MediaMenuHeading label="播放倍速" />
                <View role="group" accessibilityLabel="播放倍速" class="grid grid-cols-3 gap-1">
                  <Each of={RATES} key={(value) => value}>
                    {(value) => (
                      <MediaMenuOption
                        label={`${value()} 倍`}
                        layout="tile"
                        checked={rate() === value()}
                        onSelect={() => {
                          rate.set(value());
                          rateOpen.set(false);
                        }}
                      />
                    )}
                  </Each>
                </View>

                <MediaMenuSeparator />
                <MediaMenuHeading label="播放方式" />
                <View role="group" accessibilityLabel="播放方式" class="grid grid-cols-2 gap-1">
                  <MediaMenuOption
                    label="自动连播"
                    toggle
                    checked={autoNext()}
                    onSelect={() => {
                      autoNext.update((value) => !value);
                      rateOpen.set(false);
                    }}
                  />
                  <MediaMenuOption
                    label="清屏"
                    toggle
                    checked={props.clean}
                    onSelect={() => {
                      rateOpen.set(false);
                      props.onToggleClean();
                    }}
                  />
                </View>

                <MediaMenuSeparator />
                <MediaMenuHeading label="切换与播放" />
                <View role="group" accessibilityLabel="切换与播放" class="grid grid-cols-2 gap-1">
                  <MediaMenuOption
                    label="上一条短视频"
                    disabled={!props.hasPrevious}
                    onSelect={() => stepFromMenu(-1)}
                  />
                  <MediaMenuOption
                    label="下一条短视频"
                    onSelect={() => stepFromMenu(1)}
                  />
                </View>
                <MediaMenuOption
                  label={playerAudioMuted() ? "取消静音" : "静音"}
                  onSelect={() => {
                    togglePlayerAudioMute();
                    rateOpen.set(false);
                  }}
                />
                <MediaMenuOption
                  label="刷新播放"
                  disabled={!props.src && !failure()}
                  onSelect={() => {
                    rateOpen.set(false);
                    props.onRetry(position());
                  }}
                />
                <MediaMenuOption
                  label={fullScreen() ? "退出全屏" : "全屏"}
                  disabled={!available() && !fullScreen()}
                  onSelect={() => {
                    rateOpen.set(false);
                    toggleNativeFullScreen();
                  }}
                />
              </MediaHoverMenu>
            </View>
          </If>
        </View>
      </View>
    </View>
  );
}

function ShortsGestures(props: {
  drag: ReturnType<typeof createAnimatedValue>;
  disabled: () => boolean;
  onPress: (count: number) => void;
  onStep: (direction: -1 | 1, velocityY?: number) => void;
  onCancelDrag: () => void;
  onHold: (held: boolean) => void;
}) {
  let lastWheel = 0;
  let deltaY = 0;
  let switched = false;
  let held = false;
  let longPressConsumed = false;

  return (
    <View
      class="absolute inset-0"
      testID="shorts-gestures"
      accessible={false}
      focusable={false}
      onPressDown={() => { held = false; longPressConsumed = false; }}
      onLongPress={() => {
        if (props.disabled()) return;
        held = true;
        longPressConsumed = true;
        props.onHold(true);
      }}
      onPressUp={() => { held = false; props.onHold(false); }}
      onPress={({ clickCount }) => {
        if (!held && !longPressConsumed && !props.disabled()) props.onPress(clickCount);
      }}
      onWheel={({ delta, deltaMode, modifiers }) => {
        if (props.disabled()) return;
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
      pan={{ y: props.drag }}
      panActivation={VERTICAL_PAN}
      onPanStart={() => { held = false; props.onHold(false); }}
      onPanEnd={({ cancelled, translation, velocity }) => {
        held = false;
        props.onHold(false);
        if (props.disabled()) {
          props.onCancelDrag();
          return;
        }
        const distance = Math.abs(translation.y);
        if (cancelled || distance <= Math.abs(translation.x)) {
          props.onCancelDrag();
          return;
        }
        if (distance >= 60 || (distance >= 18 && Math.abs(velocity.y) >= 550)) {
          props.onStep(translation.y < 0 ? 1 : -1, velocity.y);
        } else {
          props.onCancelDrag();
        }
      }}
    />
  );
}
