import {
  batch,
  cleanup,
  computed,
  effect,
  Image,
  keymap,
  linkedSignal,
  platform,
  reduceMotion,
  signal,
  Text,
  token,
  untracked,
  Video,
  View,
} from "nsh";
import type { ViewRef } from "nsh";
import { NavPage } from "nsh/base";
import { currentWindow } from "nsh/desktop";
import { BackHandler } from "nsh/mobile";
import { anchorDisplayName } from "../follow/anchorFollowModel";
import { AnchorAvatar } from "../follow/AnchorAvatar";
import { RoomEntryImage, RoomTransition } from "./roomTransition";
import type { AnchorFollowApi } from "../follow/types";
import { createPlayerChrome, PlayerChromeBand } from "../player/chrome";
import { createPlayerFullscreen, isPortraitMediaSize } from "../player/fullscreen";
import { createPlayerSidebar, mobilePortrait, portraitStageHeight } from "../player/mobileLayout";
import { PlayerFailureCard } from "../player/PlayerFailureCard";
import { PlayerTouchFeedback } from "../player/PlayerTouchFeedback";
import { PlayerLockButton } from "../player/PlayerLockButton";
import { PlayerTouchSurface } from "../player/PlayerTouchSurface";
import { PlayerAudioOnlyButton, PlayerAudioOnlyIndicator } from "../player/PlayerAudioOnly";
import { PlayerAudioControls } from "../player/PlayerAudioControls";
import { holdDisplayAwake } from "../player/displayAwake";
import { bindPlayerMediaSession } from "../player/mediaSession";
import { createStageTap } from "../player/touch";
import { RecordingButton } from "../recording/RecordingButton";
import type { RecordingController, RecordingTarget } from "../recording/recordingController";
import {
  playerAudioMuted,
  playerAudioVolume,
  playerAudioVolumePercent,
  setPlayerAudioVolume,
  togglePlayerAudioMute,
} from "../player/playerAudioPreference";
import { SiteLogo } from "../ui/SiteLogo";
import type { LiveApi, LiveRoomTarget } from "./types";
import {
  LIVE_SITE_LABELS,
  formatOnline,
  livePlayerAccessibilityLabel,
  targetKey,
} from "./liveModel";
import { Button, EmptyState, Icon, IconButton, LoadingIndicator } from "../ui";
import { LiveChatPanel } from "./LiveChatPanel";
import { createLiveCoverSource } from "./liveCoverSource";
import { LiveDanmakuComposer } from "./LiveDanmakuComposer";
import { LiveDanmakuOverlay } from "./LiveDanmakuOverlay";
import { LiveDurationClock } from "./LiveDurationClock";
import { LiveCaptionConsentDialog } from "./LiveCaptionConsentDialog";
import { LiveCaptionOverlay } from "./LiveCaptionOverlay";
import { LiveCaptionControls } from "./LiveCaptionControls";
import { createLiveCaptionConsent } from "./liveCaptionConsent";
import { createLiveCaptionSession } from "./liveCaptionSession";
import { LivePlaybackSettings } from "./LivePlaybackSettings";
import { createLiveRoomFeedback, LiveRoomFeedback } from "./LiveRoomFeedback";
import { LiveRoomFollowDialog } from "./LiveRoomFollowDialog";
import { LiveRoomFollowPanel } from "./LiveRoomFollowPanel";
import { createLiveRoomChat } from "./liveRoomChat";
import { createLiveRoomFollowSession } from "./liveRoomFollowSession";
import { createLiveRoomPlayback } from "./liveRoomPlayback";
import type { LiveRoomPrefetch } from "./liveRoomPrefetch";
import { LiveRoomSettingsPanel } from "./LiveRoomSettingsPanel";
import {
  LiveRoomHostCard,
  LiveRoomSidebar,
  type LiveRoomSideTab,
  type LiveRoomSidebarOverlay,
} from "./LiveRoomSidebar";
import { createLiveRoomSleepTimer } from "./LiveRoomSleepTimer";
import { createLiveRoomLinks, LiveRoomLinkBar, LiveRoomMoreActions } from "./LiveRoomTools";
import { LiveSuperChatOverlay } from "./LiveSuperChatOverlay";

const PLAYER_VOLUME_KEY_STEP = 5;
const LIVE_CONTROL_SIDE_STYLE = { minWidth: 216, pointerEvents: "box-none" } as const;

function RoomNotice(props: {
  testID: string;
  message: string;
  error?: boolean;
  retry?: { testID: string; label: string; disabled?: boolean; onPress: () => void };
}) {
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.message}
      class="flex-row items-center gap-3 rounded-lg bg-media-popover px-3 py-2"
    >
      <Text
        role={props.error ? "alert" : undefined}
        accessibilityLiveRegion="polite"
        class="min-w-0 flex-1 text-sm text-media-controls-foreground"
      >
        {props.message}
      </Text>
      <If when={props.retry}>
        {(retry) => (
          <Button
            label="重试"
            variant="media"
            size="sm"
            accessibilityLabel={retry().label}
            disabled={retry().disabled}
            testID={retry().testID}
            onPress={retry().onPress}
          />
        )}
      </If>
    </View>
  );
}

export function LiveRoomView(props: {
  inStack?: boolean;
  api: LiveApi;
  prefetch?: LiveRoomPrefetch;
  follows?: AnchorFollowApi;
  recording?: RecordingController;
  target: () => LiveRoomTarget;
  disabledSiteIds?: () => readonly string[];
  onOpenRoom?: (target: LiveRoomTarget) => void;
  onBack: () => void;
  onBrowse?: () => void;
  onWindowFillChange?: (filled: boolean) => void;
}) {
  const playback = createLiveRoomPlayback({ api: props.api, prefetch: props.prefetch });
  const {
    session, details, currentRoom, status, pendingKind, offline, playbackUrl, playableUrl,
    playerError, failureDismissed, paused, audioOnly, buffering, mediaLoaded, playbackConfirmed,
  } = playback;
  const stageFocused = signal(false);
  const feedback = createLiveRoomFeedback(playback.target);
  const links = createLiveRoomLinks({ playback, playbackLink: props.api.playbackLink, notify: feedback.show });
  const mobile = !platform.desktop;
  const { open: sidebarOpen, set: setSidebarOpen, defaultOpen: defaultSidebar } = createPlayerSidebar();
  const sideTab = signal<LiveRoomSideTab>("chat");
  const sidebarDialogOpen = signal(false);
  const sidebarOverlay = signal<LiveRoomSidebarOverlay | null>(null);
  const pickerOpen = signal(false);
  const volumePopoverOpen = signal(false);
  const settingsPopoverOpen = linkedSignal(() => {
    session();
    pendingKind();
    return false;
  });
  const captionMenuOpen = signal(false);
  const captionToolbarActive = signal(false);
  const moreActionsOpen = signal(false);
  const superChatMenuOpen = signal(false);
  const recordingDialogOpen = signal(false);
  const recordingTarget = (): RecordingTarget | null => {
    const current = session();
    if (!current?.playbackUrl || !current.selectedQuality || !current.selectedSourceId) return null;
    return {
      kind: "live", room: props.target(), canonicalRoomId: current.room.roomId,
      quality: current.selectedQuality, sourceId: current.selectedSourceId,
    };
  };
  props.recording?.trackPlayback(() => ({
    kind: "live",
    room: props.target(),
    canonicalRoomId: currentRoom()?.roomId,
  }));
  const exiting = signal(false);
  const windowFill = signal(false);
  const window = currentWindow();
  const fixedTracks = new Set<number>();
  const brightness = signal(100);
  const verticalAdjustment = signal<string | null>(null);

  let disposed = false;
  let followSwitchKey: string | null = null;
  let stageFocusRef: ViewRef | undefined;
  let adjustmentTimer: ReturnType<typeof setTimeout> | undefined;

  const roomKey = () => targetKey(props.target());
  const chat = createLiveRoomChat({
    api: props.api,
    playback,
    siteId: () => props.target().siteId,
    roomKey,
    sidebarOpen,
  });
  const liveCaptions = createLiveCaptionSession({
    sourceKey: roomKey,
    sourceTitle: () => currentRoom()?.title || currentRoom()?.userName || "直播字幕",
    playbackUrl,
    canRun: () =>
      !exiting() &&
      status() === "ready" &&
      currentRoom()?.liveStatus !== false &&
      playbackConfirmed() &&
      !paused() &&
      pendingKind() === null &&
      playerError() === null,
  });
  const captionConsent = createLiveCaptionConsent({
    session: liveCaptions,
    eligibleKey: () => exiting() || playableUrl() === null || playerError() !== null ? null : roomKey(),
    reveal: () => chrome.reveal(),
  });
  const followSession = createLiveRoomFollowSession({
    api: props.follows,
    siteId: () => playback.target()?.siteId ?? props.target().siteId,
    room: currentRoom,
    beforeDialog: () => {
      if (fullScreen()) restoreWindowMode(true);
      if (windowFill()) setWindowFill(false);
    },
  });
  const popupOpen = () =>
    volumePopoverOpen() || settingsPopoverOpen() || captionMenuOpen() || captionToolbarActive() || sidebarDialogOpen() || moreActionsOpen()
    || superChatMenuOpen() || pickerOpen() || captionConsent.busy() || recordingDialogOpen() || followSession.dialog() !== null
    || Boolean(props.recording?.leaveRequest());
  const { fullScreen, toggleFullScreen, restoreWindowMode } = createPlayerFullscreen({
    canEnter: () => !!playableUrl(),
    popupOpen,
    canEscapeWindowed: () => !mobile && !exiting() && !sidebarOverlay(),
    onEscape: handlePlayerBack,
    mobileOrientation: () => (isPortraitMediaSize(playback.mediaSize()) ? "portrait" : "landscape"),
  });
  const stackedPortrait = () => mobilePortrait() && sidebarOpen() && !fullScreen();
  if (mobile) {
    effect(() => BackHandler.on("press", () => {
      if (exiting()) return true;
      if (popupOpen()) return false;
      handlePlayerBack();
      return true;
    }));
    effect(() => {
      if (!popupOpen()) return keymap.bind("escape", handlePlayerBack, { scope: "app", when: "notEditing" });
    });
  }
  const immersive = () => fullScreen() || windowFill() || (mobilePortrait() && !sidebarOpen());
  const sleepTimer = createLiveRoomSleepTimer({
    roomKey,
    onExpire: () => void closeForSleepTimer(),
  });

  function stopRoomActivity() {
    sleepTimer.cancel();
    chat.autoSend.stop();
    captionConsent.reset();
  }

  async function closeForSleepTimer() {
    if (disposed || exiting()) return;
    try {
      await batch(() => {
        exiting.set(true);
        stopRoomActivity();
        return playback.closeForExit();
      });
    } finally {
      window.close();
    }
  }

  function selectSideTab(tab: LiveRoomSideTab) {
    sidebarDialogOpen.set(false);
    if (tab !== sideTab()) sidebarOverlay.set(null);
    sideTab.set(tab);
  }

  function closeSidebarOverlays() {
    sidebarDialogOpen.set(false);
    sidebarOverlay.set(null);
  }

  function toggleSidebar() {
    closeSidebarOverlays();
    setSidebarOpen(!sidebarOpen());
  }

  function restoreMobileLayout() {
    closeSidebarOverlays();
    setSidebarOpen(defaultSidebar());
    chrome.reveal();
  }

  function setWindowFill(filled: boolean) {
    if (filled === windowFill()) return;
    closeSidebarOverlays();
    windowFill.set(filled);
    props.onWindowFillChange?.(filled);
    chrome.reveal();
  }

  function handlePlayerBack() {
    if (mobile && sidebarOpen() !== defaultSidebar()) restoreMobileLayout();
    else if (fullScreen()) restoreWindowMode(true);
    else if (windowFill()) setWindowFill(false);
    else leaveRoom();
  }

  function openFollowRoom(next: LiveRoomTarget) {
    const key = targetKey(next);
    if (exiting() || playback.isCurrentTarget(key) || !props.onOpenRoom) return;
    const open = () => {
      followSwitchKey = key;
      props.onOpenRoom?.(next);
    };
    if (props.recording) props.recording.guardLeave(open);
    else open();
  }

  function toggleAudioOnly() {
    if (!playableUrl() || exiting()) return;
    playback.toggleAudioOnly();
    chrome.reveal();
  }

  effect(() => {
    const next = props.target();
    if (!next || exiting()) return;
    const key = targetKey(next);
    untracked(() => {
      if (playback.isCurrentTarget(key)) return;
      batch(() => {
        selectSideTab(followSwitchKey === key ? "follow" : "chat");
        followSwitchKey = null;
        setWindowFill(false);
        restoreWindowMode();
        setSidebarOpen(defaultSidebar());
        captionConsent.reset();
        playback.open(next);
      });
    });
  });

  cleanup(() => {
    disposed = true;
    if (adjustmentTimer) clearTimeout(adjustmentTimer);
    if (windowFill()) props.onWindowFillChange?.(false);
    sidebarOverlay.set(null);
    setSidebarOpen(false);
    captionConsent.reset();
  });

  function leaveRoom(onLeave = props.onBack) {
    if (disposed || exiting()) return;
    if (props.recording) props.recording.guardLeave(() => finishLeavingRoom(onLeave));
    else finishLeavingRoom(onLeave);
  }

  function finishLeavingRoom(onLeave: () => void) {
    if (disposed || exiting()) return;
    if (transition?.current()?.avatar && !sidebarVisible()) transition.reset();
    batch(() => {
      restoreWindowMode();
      sidebarOverlay.set(null);
      setSidebarOpen(false);
      stopRoomActivity();
      playback.stop();
    });
    onLeave();
  }

  const siteLabel = () => LIVE_SITE_LABELS[props.target().siteId];
  const coverSource = createLiveCoverSource(() => props.target().siteId, () => currentRoom()?.cover || "");
  const offlineCover = () => offline() ? coverSource() : null;
  const nativeVideoGeneration = signal(0);
  const mediaNodes = () => {
    const media = playback.stream();
    const url = playableUrl();
    return media && url ? [{ media, url, generation: nativeVideoGeneration() }] : [];
  };
  holdDisplayAwake(
    () =>
      !exiting() &&
      status() === "ready" &&
      playbackConfirmed() &&
      !paused() &&
      !audioOnly() &&
      playerError() === null &&
      playableUrl() !== null,
    () => {
      if (!exiting() && !audioOnly() && playerError() === null && playableUrl() !== null) {
        nativeVideoGeneration.update((value) => value + 1);
      }
    },
  );
  const liveVideoAccessibilityLabel = () => livePlayerAccessibilityLabel(playback.mediaPosition());
  const hudRoom = computed(() => {
    const target = props.target();
    const room = playback.isCurrentTarget(targetKey(target)) ? currentRoom() : null;
    return room ?? (target.summary ? { ...target.summary, roomId: target.roomId } : null);
  });
  const roomRequestPending = () => status() === "preparing" || status() === "opening";
  const loadingLabel = () => {
    if (status() === "preparing") return "正在读取房间资料";
    if (status() === "opening") return "正在加载直播流";
    if (!playableUrl() || playerError() || paused() || pendingKind() !== null) return null;
    if (!playbackConfirmed()) return "正在加载直播流";
    return buffering() ? "正在缓冲" : null;
  };
  const roomTitle = () => {
    if (loadingLabel()) return "";
    const room = hudRoom();
    if (room) return room.title?.trim() || (mobile && room.userName.trim()) || siteLabel();
    const id = props.target().roomId;
    return /^[@\w.-]+$/.test(id) ? `${siteLabel()} ${id}` : siteLabel();
  };
  const audience = () => {
    const room = hudRoom();
    return room && room.liveStatus !== false && room.online !== undefined && room.online > 0
      ? `${formatOnline(room.online)} 人观看`
      : null;
  };
  const controlStatus = () => {
    if (status() === "request-error") return "请求失败";
    if (status() !== "ready") return null;
    if (offline()) return "未开播";
    if (!playbackUrl()) return "无可用流";
    if (pendingKind() === "quality") return "正在切换画质";
    if (pendingKind() === "source") return "正在切换线路";
    if (pendingKind() === "reconnect") return "正在重新连接";
    if (playerError()) return "播放失败";
    if (paused()) return "已暂停";
    return null;
  };
  const requestErrorText = () => playback.requestError() ?? "请稍后重试。";
  const followName = () =>
    anchorDisplayName(
      currentRoom()?.userName ?? "",
      currentRoom()?.roomId ?? props.target().roomId,
    );
  const followAccessibilityLabel = () => {
    if (followSession.checking()) return `正在读取 ${followName()} 的关注状态`;
    if (followSession.followed() === null && followSession.error() !== null) return `重新读取 ${followName()} 的关注状态`;
    return followSession.followed() ? `取消关注 ${followName()}` : `关注 ${followName()}`;
  };
  const followDisabled = () =>
    props.follows === undefined || followSession.pending() || currentRoom() === null || followSession.checking();
  const castTarget = () => {
    const current = session();
    if (!current?.playbackUrl || !current.selectedQuality || !current.selectedSourceId ||
      pendingKind() !== null || exiting()) return null;
    return {
      siteId: props.target().siteId,
      roomId: current.room.roomId,
      quality: current.selectedQuality,
      sourceId: current.selectedSourceId,
    };
  };
  const sidebarVisible = () => sidebarOpen() && (!immersive() || (mobile && !mobilePortrait()));
  const sidebarMode = (): "sidebar" | "stacked" | "drawer" =>
    !mobile ? "sidebar" : stackedPortrait() ? "stacked" : "drawer";
  const followControl = () => props.follows ? {
    label: followAccessibilityLabel(),
    selected: followSession.followed() === true,
    disabled: followDisabled(),
    onPress: followSession.press,
  } : undefined;
  const sidebarButtonLabel = () => (sidebarOpen() ? "收起侧栏" : "打开侧栏");
  const fullScreenLabel = () => (fullScreen() ? "退出全屏" : "全屏");
  const locked = linkedSignal(() => {
    fullScreen();
    return false;
  });

  effect(() => {
    const visible = sidebarVisible();
    const tab = sideTab();
    const leaving = exiting();
    untracked(() => {
      if (!visible) sidebarOverlay.set(null);
      if (!visible || tab !== "follow" || leaving) props.prefetch?.cancel();
    });
  });

  const chrome = createPlayerChrome({
    canAutoHide: () =>
      !!playableUrl() && playbackConfirmed() &&
      !paused() && !buffering() && !playerError() && pendingKind() === null && !popupOpen(),
    canHide: () =>
      playbackConfirmed() && !buffering() && !playerError() && pendingKind() === null && !popupOpen(),
  });
  effect(() => {
    if (immersive()) untracked(closeSidebarOverlays);
  });
  const playbackUnavailable = () => !playableUrl() || playerError() !== null;
  const pressStage = createStageTap(chrome.toggle, togglePlaybackPause);

  function togglePlaybackPause() {
    if (playbackUnavailable()) return;
    playback.togglePause();
    chrome.reveal();
  }

  bindPlayerMediaSession({
    active: () =>
      !exiting() &&
      status() === "ready" &&
      playbackConfirmed() &&
      playerError() === null &&
      playableUrl() !== null,
    paused,
    title: () => hudRoom()?.title?.trim() || roomTitle() || siteLabel(),
    artist: () => hudRoom()?.userName?.trim() || undefined,
    album: siteLabel,
    onPlay: () => { if (paused()) togglePlaybackPause(); },
    onPause: () => { if (!paused()) togglePlaybackPause(); },
    onStop: () => { if (!paused()) togglePlaybackPause(); },
  });

  function stepPlaybackVolume(direction: 1 | -1) {
    if (playbackUnavailable()) return;
    const current = playerAudioMuted() ? 0 : playerAudioVolumePercent();
    setPlayerAudioVolume(current + direction * PLAYER_VOLUME_KEY_STEP);
    chrome.reveal();
  }

  effect(() => {
    if (!stageFocused() || popupOpen()) return;
    const unbindToggles = keymap.bind(
      {
        space: togglePlaybackPause,
        k: togglePlaybackPause,
        m: () => {
          togglePlayerAudioMute();
          chrome.reveal();
        },
        f: () => {
          toggleFullScreen();
          chrome.reveal();
        },
      },
      { when: "notEditing" },
    );
    const unbindVolume = keymap.bind(
      {
        up: () => stepPlaybackVolume(1),
        down: () => stepPlaybackVolume(-1),
      },
      { when: "notEditing", repeat: true },
    );
    return () => {
      unbindToggles();
      unbindVolume();
    };
  });

  const transition = RoomTransition();
  const stageWithSidebar = (
    <View
      class={stackedPortrait() ? "relative min-h-0 min-w-0 flex-1 flex-col" : "relative min-h-0 min-w-0 flex-1 flex-row"}
    >
      <View
        testID="live-player-stage"
        accessibilityLabel="直播画面"
        onKeyDown={() => chrome.setFocused(true)}
        onMouseEnter={chrome.reveal}
        onMouseMove={chrome.reveal}
        onMouseLeave={chrome.leaveStage}
        onMouseUp={() => chrome.setFocused(false)}
        class={`relative min-w-0 bg-media-stage ${stackedPortrait() ? "w-full shrink-0" : "min-h-0 flex-1"} ${transition?.moving() && !transition.current()?.avatar ? "" : "overflow-hidden"}`}
        style={stackedPortrait() ? { height: portraitStageHeight() } : undefined}
      >
        <If when={status() === "request-error"}>
          <EmptyState
            testID="live-room-error"
            title={currentRoom() ? "直播流加载失败" : "直播间请求失败"}
            description={requestErrorText()}
            action={
              <Button
                label="重试"
                size="sm"
                accessibilityLabel={currentRoom() ? "重试加载直播流" : "重试打开直播间"}
                testID="live-room-retry"
                onPress={playback.retryRequest}
              />
            }
          />
        </If>

        <If when={status() === "ready" && !playableUrl()}>
          <If when={offlineCover()}>
            {(cover) => (
              <Image
                src={cover()}
                accessible={false}
                accessibilityElementsHidden
                class="absolute inset-0 size-full object-cover opacity-10"
              />
            )}
          </If>
          <If when={!failureDismissed()}>
            <PlayerFailureCard
              testID={offline() ? "live-room-offline" : "live-room-no-stream"}
              title="播放不可用"
              message={offline() ? "该直播间当前未开播，无法获取播放地址。" : "没有可播放的直播流。"}
              retryLabel={offline() ? "重新载入直播间" : "重新载入直播间直播流"}
              retryTestID="live-room-reload"
              retryDisabled={pendingKind() !== null}
              onRetry={playback.reconnect}
              onClose={playback.dismissFailure}
            />
          </If>
        </If>

        <Each of={mediaNodes()} key={(entry) => `${entry.media.id}:${entry.generation}`}>
          {(entry) => {
            const { media, url, generation } = entry();
            const current = () => nativeVideoGeneration() === generation;
            return (
              <Video
                testID="live-native-video"
                accessibilityLabel={liveVideoAccessibilityLabel()}
                accessibilityElementsHidden={audioOnly()}
                src={url}
                progressUpdateInterval={playbackConfirmed() ? 250 : 50}
                poster={coverSource() ?? undefined}
                controls={false}
                paused={paused()}
                muted={playerAudioMuted()}
                volume={playerAudioVolume()}
                onLoadStart={() => { if (current()) media.onLoadStart(); }}
                onLoad={(event) => { if (current()) media.onLoad(event); }}
                onProgress={(event) => { if (current()) media.onProgress(event); }}
                onEnd={() => { if (current()) media.onEnd(); }}
                onError={(event) => { if (current()) media.onError(event); }}
                onBuffer={(event) => { if (current()) media.onBuffer(event); }}
                class={`size-full object-contain ${audioOnly() ? "opacity-0" : ""}`}
              />
            );
          }}
        </Each>

        <RoomEntryImage
          finished={playbackConfirmed() || !!playerError() || audioOnly() || (!roomRequestPending() && !playableUrl())}
        />
        <If when={playableUrl()}>
          <View
            ref={(node) => (stageFocusRef = node)}
            testID="live-player-stage-focus"
            accessibilityLabel="直播播放器"
            accessibilityHint={mobile ? "轻点显示或隐藏控制栏，双击暂停或继续" : "按空格或 K 暂停或继续，M 静音，F 全屏，上下方向键调节音量"}
            focusable
            onFocus={() => {
              stageFocused.set(true);
              chrome.setFocused(true);
            }}
            onBlur={() => {
              stageFocused.set(false);
              chrome.setFocused(false);
            }}
            onMouseUp={(event) => {
              if (mobile) return;
              if (event.button !== "left") return;
              setTimeout(() => {
                if (!disposed && playableUrl()) stageFocusRef?.focus();
              }, 0);
            }}
            class="absolute inset-0 z-0"
          />
        </If>
        <If when={mobile && playableUrl()}>
          <PlayerTouchSurface
            testID="live-player-touch-surface"
            onPress={(event) => { if (!popupOpen()) pressStage(event); }}
            canSeek={() => false}
            canHold={() => false}
            position={() => 0}
            duration={() => 0}
            onPreview={() => undefined}
            onSeek={() => undefined}
            onHold={() => undefined}
            onActivity={chrome.reveal}
            locked={locked}
            onVerticalAdjust={(side, delta) => {
              if (popupOpen()) return;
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
          <If when={brightness() !== 100}>
            <View
              testID="live-player-brightness-overlay"
              class="absolute inset-0"
              style={{
                pointerEvents: "none",
                backgroundColor: brightness() < 100 ? token("media-stage") : token("media-controls-foreground"),
                opacity: Math.min(0.5, Math.abs(brightness() - 100) / 100),
              }}
            />
          </If>
          <PlayerTouchFeedback testID="live-player-touch-feedback" message={() => verticalAdjustment()} />
        </If>

        <If when={chat.danmakuVisible()}>
          <LiveDanmakuOverlay
            fixedTracks={fixedTracks}
            messages={chat.messages}
            appearance={chat.appearance}
            mergeWindowSeconds={chat.session.mergeWindowSeconds}
          />
        </If>

        <If when={chat.superChatVisible()}>
          <LiveSuperChatOverlay
            fixedTracks={fixedTracks}
            messages={chat.superChatMessages}
            appearance={chat.appearance}
            playing={chat.playing}
            onMenuOpenChange={superChatMenuOpen.set}
          />
        </If>

        <If when={liveCaptions.enabled() && !audioOnly()}>
          <LiveCaptionOverlay
            session={liveCaptions}
            phase={liveCaptions.phase}
            text={liveCaptions.text}
            message={liveCaptions.message}
            speakerId={liveCaptions.speakerId}
            fontSize={liveCaptions.fontSize}
            retryDisabled={() => !playbackConfirmed() || paused() || pendingKind() !== null}
            onRetry={liveCaptions.retry}
            onClose={() => { captionToolbarActive.set(false); liveCaptions.disable(); }}
            onInteractionChange={captionToolbarActive.set}
            onFontSizeChange={liveCaptions.setFontSize}
          />
        </If>

        <If when={audioOnly() && (mediaLoaded() || playbackConfirmed()) && playerError() === null && !buffering() && !loadingLabel()}>
          <PlayerAudioOnlyIndicator testID="live-audio-only-indicator" />
        </If>

        <If when={loadingLabel()}>
          {(label) => (
            <LoadingIndicator
              label={label()}
              testID="live-room-loading"
              class="absolute inset-0"
              size={24}
              tone="media"
            />
          )}
        </If>

        <PlayerChromeBand edge="top" visible={chrome.visible() && !locked()} onHoverChange={chrome.setHovered} testID="live-player-hud">
          <IconButton
            icon="chevron-left"
            label={fullScreen() ? "退出全屏" : windowFill() ? "退出窗口全屏" : "返回"}
            size="media"
            placement="bottom"
            testID="live-back"
            onPress={handlePlayerBack}
          />
          <View class="min-w-0 flex-1 flex-row items-center gap-2" style={{ pointerEvents: "none" }}>
            <If when={!loadingLabel()}>
              <Text
                testID="live-room-title"
                role="header"
                accessibilityLevel={1}
                class="min-w-0 shrink truncate text-base font-semibold text-media-controls-foreground"
                style={{ textShadow: [{ x: 0, y: 1, blur: 3, color: token("media-title-shadow") }] }}
              >
                {roomTitle()}
              </Text>
              <If when={mobile ? null : hudRoom()}>
                {(room) => (
                  <View class="min-w-0 shrink flex-row items-center gap-2">
                    <AnchorAvatar
                      class="size-6"
                      name={() => room().userName}
                      face={() => room().userAvatar}
                      accessibilityLabel={`${room().userName.trim() || "未知主播"} 的头像`}
                    />
                    <Text class="min-w-0 shrink truncate text-sm font-medium text-media-controls-foreground/80">
                      {room().userName.trim() || "未知主播"}
                    </Text>
                    <View class="shrink-0 flex-row items-center gap-1 border-l border-media-controls-foreground/20 pl-2">
                      <SiteLogo siteId={props.target().siteId} className="size-3.5" tone="media" />
                      <Text class="text-xs text-media-controls-foreground/80 tabular-nums" accessibilityLabel={`${siteLabel()}房间号：${room().roomId}`}>
                        {room().roomId}
                      </Text>
                    </View>
                    <If when={audience()}>
                      {(label) => (
                        <View class="shrink-0 flex-row items-center gap-1 border-l border-media-controls-foreground/20 pl-2">
                          <Icon name="flame" size={14} tone="accent" />
                          <Text class="text-xs tabular-nums text-media-controls-foreground/80" accessibilityLabel={`当前热度：${label()}`}>{label()}</Text>
                        </View>
                      )}
                    </If>
                  </View>
                )}
              </If>
            </If>
          </View>
          <If when={props.recording}>
            {(recording) => (
              <RecordingButton
                controller={recording()}
                target={recordingTarget()}
                testID="live-recording"
                onDialogOpenChange={recordingDialogOpen.set}
              />
            )}
          </If>
          <PlayerAudioOnlyButton
            active={audioOnly()}
            disabled={!playableUrl() || exiting()}
            testID="live-audio-only-toggle"
            onPress={toggleAudioOnly}
          />
          <If
            when={currentRoom() !== null}
            else={
              <IconButton
                icon="ellipsis"
                label="更多房间操作"
                accessibilityHint={
                  roomRequestPending() ? "正在读取直播间资料" : "直播间资料不可用"
                }
                size="media"
                disabled
                testID="live-room-more-actions"
              />
            }
          >
            <LiveRoomMoreActions
              links={links}
              follow={followControl()}
              timer={sleepTimer}
              cast={props.api.cast}
              castTarget={castTarget()}
              autoDanmakuSend={chat.sender.supported() ? chat.autoSend : undefined}
              onOpenChange={moreActionsOpen.set}
            />
          </If>
        </PlayerChromeBand>

        <LiveRoomFeedback feedback={feedback} />

        <View class="absolute inset-x-3 top-12 z-20 gap-2" style={{ pointerEvents: "box-none" }}>
          <If when={followSession.dialog() === null ? followSession.error() : null}>
            {(message) => (
              <RoomNotice
                testID="live-room-follow-error"
                message={message()}
                error
                retry={{
                  testID: "live-room-follow-retry",
                  label: "重新读取主播关注状态",
                  disabled: followSession.checking() || followSession.pending(),
                  onPress: followSession.refresh,
                }}
              />
            )}
          </If>
          <If when={playback.qualityError()}>
            {(message) => (
              <RoomNotice
                testID="live-quality-error"
                message={`画质切换失败：${message()} 仍在使用原直播流。`}
                error
                retry={{
                  testID: "live-quality-retry",
                  label: "重试切换直播画质",
                  disabled: pendingKind() !== null,
                  onPress: playback.retryQuality,
                }}
              />
            )}
          </If>
          <If when={playback.sourceError()}>
            {(message) => (
              <RoomNotice
                testID="live-source-error"
                message={`线路切换失败：${message()} 仍在使用原直播线路。`}
                error
                retry={{
                  testID: "live-source-retry",
                  label: "重试切换直播线路",
                  disabled: pendingKind() !== null,
                  onPress: playback.retrySource,
                }}
              />
            )}
          </If>
        </View>

        <If when={failureDismissed() ? null : playerError()}>
          {(message) => (
            <PlayerFailureCard
              testID="live-player-error"
              title="播放不可用"
              message={message()}
              retryLabel="重新连接直播流"
              retryTestID="live-player-retry"
              retryDisabled={pendingKind() !== null}
              onRetry={playback.reconnect}
              onClose={playback.dismissFailure}
            />
          )}
        </If>

        <PlayerChromeBand edge="bottom" visible={chrome.visible() && !locked()} onHoverChange={chrome.setHovered} testID="live-player-controls">
          <View class={`min-w-0 flex-1 flex-row items-center gap-2 ${mobile ? "justify-between" : ""}`} style={{ pointerEvents: "box-none" }}>
            <View
              class={mobile ? "shrink-0 flex-row items-center gap-1" : "flex-1 flex-row items-center gap-[3.6px]"}
              style={mobile ? { pointerEvents: "box-none" } : LIVE_CONTROL_SIDE_STYLE}
            >
              <IconButton
                icon={paused() ? "play" : "pause"}
                label={paused() ? "继续播放" : "暂停播放"}
                size="media"
                disabled={playbackUnavailable()}
                testID="live-pause-toggle"
                onPress={togglePlaybackPause}
              />
              <If when={!mobile}>
                <IconButton
                  icon="refresh-cw"
                  label="刷新播放"
                  size="media"
                  disabled={!playableUrl() || pendingKind() !== null}
                  testID="live-refresh-playback"
                  onPress={playback.reconnect}
                />
              </If>
              <PlayerAudioControls scope="live" onOpenChange={volumePopoverOpen.set} />
              <If when={!mobile}><LiveDurationClock liveStartedAt={details()?.liveStartedAt} /></If>
              <If when={!mobile && controlStatus()}>
                {(label) => (
                  <Text
                    testID="live-playback-status"
                    accessibilityLabel={`播放状态：${label()}`}
                    accessibilityLiveRegion="polite"
                    class="shrink-0 text-xs text-media-controls-foreground/90"
                  >
                    {label()}
                  </Text>
                )}
              </If>
            </View>
            <If when={!mobile}><View class="min-w-0 w-full max-w-xl shrink items-center" style={{ pointerEvents: "box-none" }}>
              <If when={chat.sender.supported()}>
                <LiveDanmakuComposer
                  session={chat.sender}
                  siteId={() => props.target().siteId}
                  roomKey={roomKey}
                  picker={chat.picker}
                  onPickerOpenChange={pickerOpen.set}
                  onFocusChange={(focused) => {
                    if (focused) {
                      stageFocused.set(false);
                      chrome.setFocused(true);
                    }
                    else if (!stageFocused()) chrome.setFocused(false);
                  }}
                  onActivity={chrome.reveal}
                />
              </If>
            </View></If>
            <View
              class={mobile ? "shrink-0 flex-row items-center justify-end gap-1" : "flex-1 flex-row items-center justify-end gap-[3.6px]"}
              style={mobile ? { pointerEvents: "box-none" } : LIVE_CONTROL_SIDE_STYLE}
            >
              <LivePlaybackSettings
                session={session()}
                open={settingsPopoverOpen()}
                disabled={status() !== "ready" || pendingKind() !== null}
                onChooseQuality={playback.chooseQuality}
                onChooseSource={playback.chooseSource}
                onOpenChange={settingsPopoverOpen.set}
              />
              <If when={props.api.chat !== undefined}>
                <IconButton
                  icon={chat.danmakuOpen() ? "message-square-text" : "message-square-off"}
                  label={chat.danmakuOpen() ? "关闭飘屏弹幕" : "打开飘屏弹幕"}
                  size="media"
                  selected={chat.danmakuOpen() && chat.danmakuAvailable()}
                  disabled={!chat.danmakuAvailable()}
                  accessibilityHint="在直播画面上显示新弹幕，不发送消息"
                  testID="live-danmaku-toggle"
                  onPress={chat.toggleDanmaku}
                />
              </If>
              <LiveCaptionControls
                session={liveCaptions}
                disabled={exiting() || captionConsent.disabled()}
                testID="live-captions-toggle"
                onToggle={captionConsent.toggle}
                onOpenChange={captionMenuOpen.set}
              />
              <If when={!mobile && !fullScreen()}>
                <IconButton
                  icon={windowFill() ? "shrink" : "expand"}
                  label={windowFill() ? "退出窗口全屏" : "窗口全屏"}
                  size="media"
                  disabled={!windowFill() && !playableUrl()}
                  testID="live-window-fill"
                  onPress={() => setWindowFill(!windowFill())}
                />
              </If>
              <If when={!mobile}>
                <IconButton
                  icon={fullScreen() ? "minimize-2" : "maximize-2"}
                  label={fullScreenLabel()}
                  size="media"
                  disabled={!fullScreen() && !playableUrl()}
                  testID="live-fullscreen-toggle"
                  onPress={toggleFullScreen}
                />
              </If>
              <If when={(!mobile && !immersive()) || (mobile && !mobilePortrait())}>
                <IconButton
                  icon={sidebarOpen() ? "panel-right-close" : "panel-right-open"}
                  label={sidebarButtonLabel()}
                  size="media"
                  selected={sidebarOpen()}
                  testID="live-chat-toggle"
                  onPress={toggleSidebar}
                />
              </If>
              <If when={mobile}>
                <IconButton
                  icon={fullScreen() ? "minimize-2" : "maximize-2"}
                  label={fullScreen() ? "退出全屏" : "全屏观看"}
                  size="media"
                  disabled={!fullScreen() && !playableUrl()}
                  testID="live-mobile-fullscreen"
                  onPress={toggleFullScreen}
                />
              </If>
            </View>
          </View>
        </PlayerChromeBand>
        <If when={fullScreen()}>
          <PlayerLockButton
            locked={locked()}
            testID="live-player-lock"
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
        <LiveRoomSidebar
          visible={sidebarVisible()}
          mode={sidebarMode()}
          tab={sideTab()}
          onSelect={selectSideTab}
          onClose={restoreMobileLayout}
          overlay={sidebarOverlay()}
          host={
            <LiveRoomHostCard
              siteId={props.target().siteId}
              room={currentRoom()}
              loading={roomRequestPending()}
              follow={followControl()}
            />
          }
        >
          <If when={chat.available()}>
            <LiveChatPanel
              connection={chat.session}
              visible={sidebarVisible() && sideTab() === "chat"}
              onFavorite={chat.addFavorite}
              onRepeat={chat.sender.supported() ? chat.sender.send : undefined}
              repeatReady={chat.sender.ready() && !chat.sender.busy()}
              roomKey={roomKey()}
              onBlock={chat.blockUser}
            />
          </If>
          <If when={sideTab() === "chat" && !chat.available() && !roomRequestPending()}>
            <EmptyState title={offline() ? "主播尚未开播" : currentRoom() ? "当前房间没有公开弹幕" : "无法读取房间资料"} />
          </If>
          <If when={sideTab() === "follow"}>
            <If when={props.follows} else={<EmptyState title="无法读取关注列表" />}>
              {(api) => (
                <LiveRoomFollowPanel
                  recording={props.recording}
                  api={api()}
                  target={() => ({ siteId: props.target().siteId, roomId: currentRoom()?.roomId ?? props.target().roomId })}
                  disabledSiteIds={() => props.disabledSiteIds?.() ?? []}
                  revision={followSession.revision}
                  onOpen={openFollowRoom}
                  prefetch={props.prefetch}
                  onFollowChange={followSession.refresh}
                  onStatusCheckResult={feedback.show}
                  onBrowse={props.onBrowse ? () => leaveRoom(props.onBrowse) : undefined}
                />
              )}
            </If>
          </If>
          <If when={sideTab() === "settings"}>
            <LiveRoomSettingsPanel
              onCaptionSaved={(preferences) => liveCaptions.applyPreferences(preferences)}
              showSuperChat={chat.superChatSupported()}
              onAppearanceSaved={chat.setAppearance}
              onFilterSaved={chat.session.updateFilter}
              onDialogOpenChange={sidebarDialogOpen.set}
              onOverlayChange={sidebarOverlay.set}
            />
          </If>
        </LiveRoomSidebar>
    </View>
  );

  const content = (
    <View testID="live-room" class="min-h-0 min-w-0 flex-1 bg-background">
      {stageWithSidebar}
      <If when={!mobile && !immersive()}>
        <LiveRoomLinkBar links={links} />
      </If>
      <If when={followSession.dialog()}>
        {(kind) => <LiveRoomFollowDialog
          kind={kind()}
          name={currentRoom()?.userName || "主播"}
          api={props.follows!}
          pending={followSession.pending()}
          error={followSession.error()}
          onCancel={followSession.cancel}
          onConfirm={(groupId) => void followSession.confirm(groupId)}
        />}
      </If>
      <LiveCaptionConsentDialog
        open={captionConsent.open()}
        onCancel={captionConsent.cancel}
        onEnable={captionConsent.confirm}
      />
    </View>
  );

  if (!props.inStack) return content;
  return (
    <NavPage
      testID="live-room-page"
      title="直播间"
      headerVisible={false}
      animation={reduceMotion() ? "none" : transition?.current() ? "shared" : "fade"}
      popOnBack={false}
      onBackPress={() => {
        if (disposed || popupOpen() || sidebarOverlay()) return;
        handlePlayerBack();
      }}
      class="flex-1 bg-background"
    >
      {content}
    </NavPage>
  );
}
