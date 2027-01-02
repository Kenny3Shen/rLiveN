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
  View,
  type JSX,
  type VideoRef,
  type ViewRef,
} from "nsh";
import { Slider } from "nsh/base";
import type { VideoCard } from "rlive-native";
import { Button, Icon, IconButton, LoadingIndicator, MediaActionTile } from "../ui";
import { MediaHoverPopover, MediaPanel } from "../ui/MediaPopup";
import { formatMediaTime } from "../ui/MediaTimeline";
import { fadeMotion, motionDuration } from "../ui/motion";
import { isMobile } from "../shell/device";
import { playerControlGroupClass } from "../player/chrome";
import { holdDisplayAwake } from "../player/displayAwake";
import { bindPlayerMediaSession } from "../player/mediaSession";
import { createPlayerFullscreen, mobileFullscreenActive } from "../player/fullscreen";
import { PlayerAudioControls } from "../player/PlayerAudioControls";
import { PlayerFailureCard } from "../player/PlayerFailureCard";
import { playerAudioMuted, playerAudioVolume, togglePlayerAudioMute } from "../player/playerAudioPreference";
import type { PlaybackClock } from "../player/SeekablePlayer";
import { PlaybackVideo } from "../player/PlaybackVideo";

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
  waitingForNext: boolean;
  src?: string;
  previousSrc?: string;
  nextSrc?: string;
  resume?: number;
  error?: string | null;
  loadingLabel?: string;
  clean: boolean;
  onToggleClean: () => void;
  fullscreen: ReturnType<typeof createPlayerFullscreen>;
  dialogOpen?: boolean;
  onDialogOpenChange?: (open: boolean) => void;
  onBack: () => void;
  onOpenDetail: () => void;
  onRetry: (position: number) => void;
  onStep: (direction: -1 | 1) => void;
  onClock?: (clock: PlaybackClock) => void;
  onSeekReady?: (seek: (position: number) => void) => void;
  renderMediaInfo: (item: () => VideoCard) => JSX.Element;
  renderActionRail: (item: () => VideoCard, current: () => boolean) => JSX.Element;
  statusBanner?: JSX.Element;
  renderCenterAction: (current: () => boolean) => JSX.Element;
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
  const seekTarget = linkedSignal<number | null>(() => { props.src; return null; });
  const timelinePosition = () => seekTarget() ?? position();
  const focused = signal(false);
  const stageHeight = signal(640);
  const incoming = signal<VideoCard | undefined>();

  const drag = createAnimatedValue(0);
  const dampedDown = drag.interpolate({
    inputRange: [-4000, 0, 200, 600],
    outputRange: [-4000, 0, 64, 110],
    extrapolate: "clamp",
  });
  const slideY = () => !props.currentItem || reduceMotion() ? 0 : props.hasPrevious ? drag : dampedDown;
  const overlays = computed(() => {
    const current = props.currentItem;
    if (!current || !mobile || reduceMotion()) return [current];
    return [props.previousItem, current, props.nextItem].filter((item): item is VideoCard => Boolean(item));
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
  const running = computed(() => isActive() && advanced() && !paused() && !buffering() && seekTarget() === null && available());
  const holdingSpeed = linkedSignal(() => {
    props.currentItem?.id;
    props.active;
    return false;
  });
  const accelerated = computed(() => holdingSpeed() && advanced() && available() && !effectivePaused() && !popupOpen());
  const infoHidden = () => props.clean || accelerated();
  const playbackRate = () => accelerated() ? 3 : rate();
  const clock = computed((): PlaybackClock => ({
    position: position(),
    duration: duration(),
    rate: playbackRate(),
    advanced: advanced(),
    seeking: seekTarget() !== null,
    running: running(),
  }));

  const { fullScreen, toggleFullScreen, restoreWindowMode } = props.fullscreen;
  holdDisplayAwake(running);

  let video: VideoRef | undefined;
  let stage: ViewRef | undefined;
  let rateTrigger: ViewRef | null = null;
  let lastClock: number | null = null;
  let pendingSeek: number | null = null;
  let afterActionsClose: (() => void) | undefined;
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
    seekUntil = Date.now() + 2000;
    lastClock = null;
    seekTarget.set(target);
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
    const target = seekTarget();
    if (target !== null && Math.abs(seconds - target) > 1.5 && Date.now() < seekUntil) return;
    batch(() => {
      if (props.currentItem === item && props.src === src && !paused() && lastClock !== null && seconds > lastClock + 0.01) advanced.set(true);
      lastClock = seconds;
      if (props.currentItem === item && props.src === src) {
        position.set(seconds);
        seekTarget.set(null);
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

  function moreAction(action: () => void) {
    if (!rateOpen()) return;
    afterActionsClose = action;
    rateOpen.set(false);
  }

  function finishAction() {
    const action = afterActionsClose;
    afterActionsClose = undefined;
    if (!disposed && isActive() && !rateOpen()) action?.();
  }

  function pressStage(clickCount: number) {
    if (!clickCount || popupOpen()) return;
    stage?.focus();
    if (props.clean) props.onToggleClean();
    else if (clickCount === 1) togglePause();
  }

  effect(() => {
    if (isActive() && props.clean && !popupOpen()) return keymap.bind("escape", props.onToggleClean);
  });

  effect(() => {
    props.currentItem?.id;
    pendingSeek = null;
    if (isActive()) stage?.focus();
  });

  effect(() => {
    const show = paused() && available();
    if (reduceMotion()) pauseBadgeProgress.set(show ? 1 : 0);
    else void pauseBadgeProgress.timing(show ? 1 : 0, { duration: motionDuration.fast, easing: "easeOut" });
  });

  effect(() => {
    props.src;
    lastClock = null;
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
      left: () => seek(timelinePosition() - 5),
      right: () => seek(timelinePosition() + 5),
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
    afterActionsClose = undefined;
    video = undefined;
    stage = undefined;
    rateTrigger = null;
  });

  const displayPosition = () => preview() ?? timelinePosition();

  function mobileMoreActions() {
    return (
      <MediaPanel title="播放操作" open={rateOpen()} onClose={finishAction}
        onOpenChange={(open) => {
          if (open) afterActionsClose = undefined;
          rateOpen.set(open);
        }}
        placement="bottom" popupClass="w-[512px] p-1.5"
        trigger={(onPress) => (
          <IconButton icon="ellipsis" label="更多操作" placement="bottom" size="media" tone="media"
            selected={rateOpen()} class={rateOpen() ? "bg-media-control-hover" : undefined}
            testID="shorts-more-actions" disabled={!available() || Boolean(incoming())} onPress={onPress} />
        )}
      >
        <View role="group" accessibilityLabel="播放操作" class="mt-2 grid w-full grid-cols-3 gap-1">
          <MediaActionTile testID="shorts-more-auto" icon={autoNext() ? "list-video" : "repeat-1"}
            label="自动连播" accessibleName="自动连播" selected={autoNext()}
            onPress={() => moreAction(() => autoNext.update((value) => !value))} />
          <MediaActionTile testID="shorts-more-mute" icon={playerAudioMuted() ? "volume-2" : "volume-x"}
            label={playerAudioMuted() ? "取消静音" : "静音"} accessibleName={playerAudioMuted() ? "取消静音" : "静音"}
            selected={playerAudioMuted()} onPress={() => moreAction(togglePlayerAudioMute)} />
          <MediaActionTile testID="shorts-more-prev" icon="chevron-up" label="上一条" accessibleName="上一条短视频"
            disabled={!props.hasPrevious} onPress={() => moreAction(() => animateStep(-1))} />
          <MediaActionTile testID="shorts-more-next" icon="chevron-down" label="下一条" accessibleName="下一条短视频"
            disabled={props.waitingForNext} onPress={() => moreAction(() => animateStep(1))} />
          <MediaActionTile testID="shorts-more-refresh" icon="refresh-cw" label="刷新播放" accessibleName="刷新播放"
            onPress={() => moreAction(() => props.onRetry(position()))} />
          <MediaActionTile testID="shorts-more-fullscreen" icon={fullScreen() ? "minimize-2" : "expand"}
            label={fullScreen() ? "退出全屏" : "全屏"} accessibleName={fullScreen() ? "退出全屏" : "全屏"}
            selected={fullScreen()} onPress={() => moreAction(toggleNativeFullScreen)} />
        </View>
        <Text role="header" class="my-2 text-sm font-semibold text-media-controls-foreground">播放倍速</Text>
        <View role="group" accessibilityLabel="播放倍速" class="grid w-full grid-cols-3 gap-1">
          <Each of={RATES} key={(value) => value}>
            {(value) => (
              <Button variant="media" size="touch" label={`${value()} 倍`} selected={rate() === value()}
                class="selected:bg-media-control-hover" onPress={() => moreAction(() => rate.set(value()))} />
            )}
          </Each>
        </View>
      </MediaPanel>
    );
  }

  function bottomBar(current: () => boolean) {
    return (
      <View
        testID={current() ? "shorts-bottom-bar" : "shorts-bottom-preview"}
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
          max={current() ? Math.max(0.1, duration()) : 0.1}
          value={current() ? displayPosition() : 0}
          step={0.1}
          disabled={!current() || !loaded() || !available() || duration() <= 0}
          onChange={({ value }) => { if (typeof value === "number") preview.set(value); }}
          onChangeEnd={({ value }) => {
            preview.set(null);
            if (typeof value === "number") seek(value);
          }}
        />

        <View class="min-w-0 flex-row items-center justify-between gap-2 pt-0.5" testID="seekable-player-controls">
          <View class={`${mobile ? "min-w-0 flex-1" : "shrink-0"} flex-row items-center gap-1`}>
            <If when={!mobile}>
              <IconButton
                icon={paused() ? "play" : "pause"}
                label={paused() ? "播放" : "暂停"}
                size="media"
                tone="media"
                disabled={!available()}
                onPress={togglePause}
              />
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
            <If when={mobile}>
              <View class="min-w-0 flex-1">{props.renderCenterAction(current)}</View>
            </If>
          </View>

          <If when={!mobile}>
            <View class="min-w-0 flex-1 items-center px-2">
              <View class="w-full max-w-72 min-w-0">{props.renderCenterAction(current)}</View>
            </View>
          </If>

          <View class={`shrink-0 ${playerControlGroupClass}`}>
            <IconButton
              icon={props.clean ? "eye" : "eye-off"}
              label={props.clean ? "显示界面" : "隐藏界面"}
              accessibilityHint={props.clean ? "显示视频信息和互动栏" : "隐藏视频信息和互动栏"}
              selected={props.clean}
              size="media"
              testID="shorts-clean-toggle"
              onPress={props.onToggleClean}
            />
            <If when={!mobile}>
              <MediaHoverPopover
                open={rateOpen()}
                disabled={() => !available()}
                onCancel={() => rateTrigger?.focus()}
                onOpenChange={({ open }) => rateOpen.set(open)}
                placement="top"
                radiusClass="rounded-xl"
                popupClass="w-28 gap-0.5 p-1.5"
                trigger={(events) => (
                  <IconButton
                    {...events}
                    icon="gauge"
                    size="media"
                    testID="shorts-rate-toggle"
                    label={`播放倍速 ${rate()} 倍`}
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
                        class="selected:bg-media-control-hover"
                        onPress={() => {
                          rate.set(value());
                          rateOpen.set(false);
                        }}
                      />
                    )}
                  </Each>
                </View>
              </MediaHoverPopover>

              <IconButton
                icon={autoNext() ? "list-video" : "repeat-1"}
                size="media"
                testID="shorts-autonext-toggle"
                label={autoNext() ? "播完自动连播，点击切换单集循环" : "单集循环，点击切换自动连播"}
                tooltip={autoNext() ? "切换为单集循环" : "切换为自动连播"}
                selected={autoNext()}
                onPress={() => autoNext.update((value) => !value)}
              />

              <IconButton
                icon={fullScreen() ? "minimize-2" : "expand"}
                label={fullScreen() ? "退出全屏" : "全屏"}
                size="media"
                tone="media"
                disabled={!available() && !fullScreen()}
                onPress={toggleNativeFullScreen}
              />
            </If>
            <If when={mobile}>
              <IconButton
                icon="external-link"
                label="返回详情页"
                size="media"
                testID="shorts-detail-button"
                disabled={!props.currentItem || Boolean(incoming())}
                onPress={props.onOpenDetail}
              />
            </If>
          </View>
        </View>
      </View>
    );
  }

  return (
    <View
      testID="seekable-player"
      ref={(node) => { stage = node; }}
      focusable
      accessibilityLabel="短视频播放画面"
      accessibilityActions={props.clean ? [{ name: "activate", label: "显示界面" }]
        : mobile && available() ? [{ name: "activate", label: paused() ? "继续播放" : "暂停" }] : undefined}
      onAccessibilityAction={({ actionName }) => {
        if ((mobile || props.clean) && actionName === "activate" && isActive()) pressStage(1);
      }}
      accessibilityHint={props.clean ? "轻点画面或按 Escape 显示界面" : mobile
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
        style={{ translate: [0, slideY()] }}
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
                <PlaybackVideo
                  mode="short"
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

      {/* 舞台手势层：单击暂停、长按 3x、滚轮切条、跟手上下拖拽 */}
      <ShortsGestures
        drag={drag}
        disabled={() => !isActive() || !props.currentItem || popupOpen() || Boolean(incoming())}
        onPress={pressStage}
        onStep={(dir, velocityY) => animateStep(dir, velocityY)}
        onCancelDrag={springBack}
        onHold={holdingSpeed.set}
      />

      <View testID="shorts-ui-track" class="absolute inset-0"
        style={{ pointerEvents: "box-none", translate: [0, mobile ? slideY() : 0] }}>
        <Each of={overlays()} key={(item) => item?.id ?? ""}>
          {(item) => {
            const current = () => item() === props.currentItem;
            const offset = () => current() ? 0 : item() === props.previousItem ? -1 : 1;
            return (
              <View class="absolute inset-x-0"
                testID={current() ? "shorts-ui-current" : offset() < 0 ? "shorts-ui-prev" : "shorts-ui-next"}
                disabled={!current()} accessibilityElementsHidden={!current()}
                importantForAccessibility={current() ? "auto" : "no-hide-descendants"}
                style={{ top: offset() * stageHeight(), height: stageHeight(), pointerEvents: current() ? "box-none" : "none" }}>
                {/* 顶部与底部柔和可读性渐变遮罩 */}
                <View
                  accessible={false}
                  class="absolute inset-x-0 top-0 h-24 bg-linear-to-b from-media-stage/65 via-media-stage/20 to-transparent"
                  style={{ pointerEvents: "none" }}
                />
                <View
                  accessible={false}
                  class={`absolute inset-x-0 bottom-0 bg-linear-to-t from-media-stage/85 via-media-stage/40 via-45% to-transparent ${infoHidden() ? "h-24" : "h-60"}`}
                  style={{ pointerEvents: "none" }}
                />

                <View
                  testID="seekable-player-hud"
                  class={`absolute inset-x-0 top-0 z-20 flex-row items-center ${mobile ? "pb-3 pl-3 pr-1.5 pt-[3px]" : "px-3 py-2"}`}
                  style={{
                    pointerEvents: "box-none",
                    ...(mobileFullscreenActive() ? {
                      paddingTop: Math.max(3, safeArea().top),
                      paddingLeft: Math.max(12, safeArea().left),
                      paddingRight: Math.max(6, safeArea().right),
                    } : {}),
                  }}
                >
                  <IconButton
                    icon="chevron-left"
                    label={fullScreen() ? "退出全屏" : "返回"}
                    placement="bottom"
                    size="media"
                    tone="media"
                    class={mobile ? undefined : "bg-media-stage/40"}
                    onPress={back}
                  />
                  <View class="min-w-0 flex-1" style={{ pointerEvents: "none" }} />
                  <If when={mobile} else={
                    <View class={playerControlGroupClass}>
                      <IconButton icon="chevron-up" label="上一条短视频" tooltip="上一条短视频 (↑)" size="media" placement="bottom"
                        disabled={!props.hasPrevious || Boolean(incoming())} onPress={() => animateStep(-1)} />
                      <IconButton icon="chevron-down" label="下一条短视频" tooltip="下一条短视频 (↓)" size="media" placement="bottom"
                        disabled={!props.currentItem || props.waitingForNext || Boolean(incoming())} onPress={() => animateStep(1)} />
                      <IconButton testID="shorts-detail-button" icon="external-link" label="打开视频详情" size="media" placement="bottom"
                        disabled={!props.currentItem || Boolean(incoming())} onPress={props.onOpenDetail} />
                    </View>
                  }>
                    <If when={current()} else={
                      <IconButton icon="ellipsis" label="更多操作" size="media" placement="bottom" />
                    }>
                      {mobileMoreActions()}
                    </If>
                  </If>
                </View>

                <View class={`absolute inset-0 ${fadeMotion} ${infoHidden() ? "opacity-0" : "opacity-100"}`}
                  disabled={infoHidden()} accessibilityElementsHidden={infoHidden()}
                  importantForAccessibility={infoHidden() ? "no-hide-descendants" : "auto"}
                  style={{ pointerEvents: infoHidden() ? "none" : "box-none" }}>
                  {/* 右侧竖排互动栏（清屏时淡出） */}
                  <View
                    class={`absolute z-20 items-center ${mobile ? "bottom-[84px] right-3" : "bottom-20 right-4"}`}
                    style={{
                      pointerEvents: "box-none",
                      ...(mobile && mobileFullscreenActive() ? {
                        bottom: MOBILE_RAIL_CLEARANCE + safeArea().bottom,
                        right: 12 + safeArea().right,
                      } : {}),
                    }}
                  >
                    <If when={item()}>{(card) => props.renderActionRail(card, current)}</If>
                  </View>

                  {/* 左下悬浮信息区（清屏时淡出） */}
                  <View
                    class={`absolute z-20 ${mobile ? "bottom-[76px] left-3 right-20" : "bottom-16 left-5 right-20"}`}
                    style={{
                      pointerEvents: "box-none",
                      ...(mobile && mobileFullscreenActive() ? {
                        bottom: MOBILE_INFO_CLEARANCE + safeArea().bottom,
                        left: 12 + safeArea().left,
                        right: 80 + safeArea().right,
                      } : {}),
                    }}
                  >
                    <If when={item()}>{(card) => props.renderMediaInfo(card)}</If>
                  </View>
                </View>
                <If when={mobile}>{bottomBar(current)}</If>
              </View>
            );
          }}
        </Each>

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
      </View>
      <If when={!mobile}>{bottomBar(() => true)}</If>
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
      onTouchCancel={() => { held = false; props.onHold(false); }}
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
