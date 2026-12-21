import {
  batch,
  Clipboard,
  cleanup,
  effect,
  Image,
  keymap,
  Overlay,
  platform,
  reduceMotion,
  resource,
  signal,
  Text,
  token,
  untracked,
  Video,
  View,
  windowSize,
} from "nsh";
import type { ClipboardWrite, ViewRef } from "nsh";
import { NavPage, Toast, ToastManager, type ToastEntry } from "nsh/base";
import { currentWindow } from "nsh/desktop";
import { BackHandler } from "nsh/mobile";
import { Settings } from "rlive-native";
import { reportFailure } from "../diagnostics";
import { anchorDisplayName } from "../follow/anchorFollowModel";
import { AnchorAvatar } from "../follow/AnchorAvatar";
import { RoomEntryImage, RoomTransition } from "./roomTransition";
import type { AnchorFollowApi } from "../follow/types";
import { createPlayerChrome, PlayerChromeBand } from "../player/chrome";
import { createPlayerFullscreen, isPortraitMediaSize } from "../player/fullscreen";
import { createPlayerSidebar, mobilePortrait, portraitStageHeight } from "../player/mobileLayout";
import { PlayerFailureCard } from "../player/PlayerFailureCard";
import { PlayerAudioOnlyButton, PlayerAudioOnlyIndicator } from "../player/PlayerAudioOnly";
import { PlayerAudioControls } from "../player/PlayerAudioControls";
import { holdDisplayAwake } from "../player/displayAwake";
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
import { supportsLiveSuperChat } from "../shared/superChat";
import type {
  LiveApi,
  LiveChatMessage,
  LivePreparedRoom,
  LiveRoomItem,
  LiveRoomSession,
  LiveRoomTarget,
  LiveSiteId,
} from "./types";
import {
  LIVE_SITE_LABELS,
  errorMessage,
  formatOnline,
  livePlayerAccessibilityLabel,
  normalizePublicRoomUrl,
  nextLiveMediaPosition,
  targetKey,
} from "./liveModel";
import { Button, EmptyState, Icon, IconButton, LoadingIndicator } from "../ui";
import { toastMotion, toastStackMotion } from "../ui/overlayMotion";
import { createLiveAutoDanmakuSend } from "./LiveAutoDanmakuSend";
import { LiveChatPanel } from "./LiveChatPanel";
import { createLiveChatSession } from "./liveChatSession";
import { createLiveCoverSource } from "./liveCoverSource";
import { LiveDanmakuComposer } from "./LiveDanmakuComposer";
import { LiveDanmakuOverlay } from "./LiveDanmakuOverlay";
import { createLiveDanmakuSendSession } from "./liveDanmakuSendSession";
import { LiveDurationClock } from "./LiveDurationClock";
import { LiveCaptionConsentDialog } from "./LiveCaptionConsentDialog";
import { LiveCaptionOverlay } from "./LiveCaptionOverlay";
import { LiveCaptionControls } from "./LiveCaptionControls";
import { createLiveCaptionConsent } from "./liveCaptionConsent";
import { createLiveCaptionSession } from "./liveCaptionSession";
import { LivePlaybackSettings } from "./LivePlaybackSettings";
import { LiveRoomFollowDialog } from "./LiveRoomFollowDialog";
import { LiveRoomFollowPanel } from "./LiveRoomFollowPanel";
import type { LiveRoomPrefetch } from "./liveRoomPrefetch";
import { LiveRoomSettingsPanel } from "./LiveRoomSettingsPanel";
import {
  LiveRoomHostCard,
  LiveRoomSidebar,
  type LiveRoomSideTab,
  type LiveRoomSidebarOverlay,
} from "./LiveRoomSidebar";
import { createLiveRoomSleepTimer } from "./LiveRoomSleepTimer";
import { LiveRoomLinkBar, LiveRoomMoreActions } from "./LiveRoomTools";
import { LiveSuperChatOverlay } from "./LiveSuperChatOverlay";

type RoomStatus = "preparing" | "opening" | "ready" | "request-error";
type StreamRequestMode = "open" | "quality" | "source" | "reconnect";
type CopyLinkKind = "room" | "playback";
type CopyFeedback = {
  kind: "success" | "info" | "error";
  text: string;
  icon?: "clipboard-check" | "check";
};

const AUTO_RECONNECT_STABLE_SECONDS = 5;
const PLAYER_VOLUME_KEY_STEP = 5;
const LIVE_CONTROL_SIDE_STYLE = { minWidth: 216, pointerEvents: "box-none" } as const;
const COPY_TOAST_ID = "copy-link";
const COPY_TOAST_TIMEOUT_MS = 3200;
const EMPTY_CHAT_MESSAGES: readonly LiveChatMessage[] = [];

function clipboardFeedback(result: ClipboardWrite, label: string): CopyFeedback {
  switch (result) {
    case "written":
      return { kind: "success", text: `${label}已复制` };
    case "requested":
      return { kind: "info", text: "复制请求已发送，请确认剪贴板内容" };
    case "failed":
      return { kind: "error", text: `复制${label}失败，请重试。` };
  }
}

function createCopyLinkToast() {
  const manager = new ToastManager(toastStackMotion);
  const entry = signal<ToastEntry | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function sync() {
    entry.set(manager.entries()[0] ?? null);
    schedule();
  }

  function schedule() {
    const needsAdvance = manager.entries().some(
      (entry) => entry.status !== "present" || (entry.value as CopyFeedback).kind !== "error",
    );
    if (needsAdvance && timer === undefined) timer = setTimeout(advance, 50);
  }

  function advance() {
    timer = undefined;
    if (manager.advance().changed) sync();
    else schedule();
  }

  cleanup(() => {
    if (timer !== undefined) clearTimeout(timer);
    manager.dispose();
  });

  return {
    clear() {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      manager.dismissAll();
      entry.set(null);
    },
    dismiss() {
      if (manager.dismiss(COPY_TOAST_ID)) sync();
    },
    entry,
    show(feedback: CopyFeedback) {
      manager.push(COPY_TOAST_ID, feedback, {
        timeout: feedback.kind === "error" ? null : COPY_TOAST_TIMEOUT_MS,
      });
      sync();
    },
  };
}

function CopyLinkToast(props: {
  entry: ToastEntry;
  onDismiss: () => void;
}) {
  const feedback = () => props.entry.value as CopyFeedback;
  const error = () => feedback().kind === "error";
  return (
    <Toast
      testID="live-copy-room-url-feedback"
      transitionStatus={props.entry.status}
      startingClass={reduceMotion() ? undefined : toastMotion.starting}
      endingClass={reduceMotion() ? undefined : toastMotion.ending}
      swipingClass={toastMotion.swiping}
      accessibilityLabel={feedback().text}
      class={`w-full flex-row items-center gap-2.5 rounded-xl border border-media-controls-foreground/16 bg-media-popover px-3 py-2 shadow-lg ${toastMotion.base}`}
      onDismissRequest={props.onDismiss}
    >
      <Icon
        name={feedback().icon ?? (feedback().kind === "success" ? "clipboard-check" : error() ? "circle-alert" : "info")}
        size={16}
        tone={error() ? "destructive" : "primary"}
      />
      <Text class="min-w-0 flex-1 text-sm leading-5 text-media-controls-foreground">
        {feedback().text}
      </Text>
      <If when={error()}>
        <IconButton
          icon="x"
          iconSize={14}
          label="关闭复制提示"
          size="iconXs"
          class="-mr-1 size-7"
          testID="live-copy-room-url-feedback-dismiss"
          onPress={props.onDismiss}
        />
      </If>
    </Toast>
  );
}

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
  const session = signal<LiveRoomSession | null>(null);
  const prepared = signal<LivePreparedRoom | null>(null);
  const playbackEpoch = signal(0);
  const status = signal<RoomStatus>(
    props.api.roomPreparation !== undefined ? "preparing" : "opening",
  );
  const requestError = signal<string | null>(null);
  const switchError = signal<string | null>(null);
  const failedQuality = signal<string | null>(null);
  const sourceError = signal<string | null>(null);
  const failedSourceId = signal<string | null>(null);
  const pendingKind = signal<"quality" | "source" | "reconnect" | null>(null);
  const playerError = signal<string | null>(null);
  const failureDismissed = signal(false);
  const paused = signal(false);
  const stageFocused = signal(false);
  const audioOnly = signal(false);
  const buffering = signal(false);
  const mediaLoaded = signal(false);
  const mediaSize = signal<{ width: number; height: number } | null>(null);
  const playbackConfirmed = signal(false);
  const mediaPosition = signal<number | null>(null);
  const followed = signal<boolean | null>(null);
  const followError = signal<string | null>(null);
  const followPending = signal(false);
  const followChecking = signal(false);
  const followDialog = signal<"add" | "remove" | null>(null);
  const followRevision = signal(0);
  const copyToast = createCopyLinkToast();
  const copyToastAnchor = signal<ViewRef | null>(null);
  const copyPending = signal(false);
  const mobile = !platform.desktop;
  const { open: sidebarOpen, set: setSidebarOpen, defaultOpen: defaultSidebar } = createPlayerSidebar();
  const sideTab = signal<LiveRoomSideTab>("chat");
  const sidebarDialogOpen = signal(false);
  const sidebarOverlay = signal<LiveRoomSidebarOverlay | null>(null);
  const favoritesApi = props.api.danmakuFavorites;
  const pickerOpen = signal(false);
  const historyApi = props.api.danmakuSendHistory;
  const danmakuPicker = historyApi && {
    favorites: favoritesApi,
    listHistory: historyApi.list,
    clearHistory: historyApi.clear,
  };
  const volumePopoverOpen = signal(false);
  const settingsPopoverOpen = signal(false);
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
    canonicalRoomId: (session() ?? prepared())?.room.roomId,
  }));
  const exiting = signal(false);
  const windowFill = signal(false);
  const window = currentWindow();
  const danmakuOpen = signal(true);
  const danmakuMessages = signal<readonly LiveChatMessage[]>(EMPTY_CHAT_MESSAGES);
  const fixedTracks = new Set<number>();
  const superChatMessages = signal<readonly LiveChatMessage[]>(EMPTY_CHAT_MESSAGES);
  const danmakuAppearance = resource(danmakuOpen, () => Settings.getDanmakuAppearance());

  let disposed = false;
  let requestSequence = 0;
  let activeUrl: string | null = null;
  let lastProgressTime: number | null = null;
  let progressAdvanceSeconds = 0;
  let rememberSourceOnProgress = false;
  let stableRequiredEpoch: number | null = null;
  let stoppedEpoch: number | null = null;
  let currentTarget = props.target();
  let currentTargetKey: string | null = null;
  let followSwitchKey: string | null = null;
  let watchRecorded = false;
  let followRoom: LiveRoomTarget | null = null;
  let followReadSequence = 0;
  let followWriteSequence = 0;
  let copySequence = 0;
  let stageFocusRef: ViewRef | undefined;

  const roomKey = () => targetKey(props.target());
  const offline = () => currentRoom()?.liveStatus === false;
  const playbackUrl = () => session()?.playbackUrl ?? null;
  const playableUrl = () => status() === "ready" && !offline() ? playbackUrl() : null;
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
  const popupOpen = () =>
    volumePopoverOpen() || settingsPopoverOpen() || captionMenuOpen() || captionToolbarActive() || sidebarDialogOpen() || moreActionsOpen()
    || superChatMenuOpen() || pickerOpen() || captionConsent.busy() || recordingDialogOpen() || followDialog() !== null
    || Boolean(props.recording?.leaveRequest());
  const { fullScreen, toggleFullScreen, restoreWindowMode } = createPlayerFullscreen({
    canEnter: () => !!playableUrl(),
    popupOpen,
    canEscapeWindowed: () => !mobile && !exiting() && !sidebarOverlay(),
    onEscape: handlePlayerBack,
    mobileOrientation: () => (isPortraitMediaSize(mediaSize()) ? "portrait" : "landscape"),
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
  const chatSession = createLiveChatSession({
    api: props.api.chat,
    siteId: () => props.target().siteId,
    chatRoomId: currentChatRoomId,
    publicRoomId: () => currentRoom()?.roomId,
    enabled: () => !exiting() && chatAvailable() && (sidebarOpen() || danmakuOpen()),
    loadFilter: () => Settings.getDanmakuFilter(),
    onDanmaku: receiveDanmakuMessages,
    onSuperChats: receiveSuperChatMessages,
  });
  const danmakuSend = createLiveDanmakuSendSession({
    api: props.api.danmakuSend,
    siteId: () => props.target().siteId,
    roomKey,
    roomId: danmakuSendRoomId,
    live: () => !exiting() && currentRoom()?.liveStatus === true,
    roomTitle: () => currentRoom()?.title ?? "",
    roomUserName: () => currentRoom()?.userName ?? "",
  });
  const autoDanmakuSend = createLiveAutoDanmakuSend({ roomKey, sender: danmakuSend });

  function resetPlaybackConfirmation() {
    lastProgressTime = null;
    progressAdvanceSeconds = 0;
    rememberSourceOnProgress = false;
    playbackConfirmed.set(false);
    mediaLoaded.set(false);
    mediaSize.set(null);
    buffering.set(false);
    playerError.set(null);
    mediaPosition.set(null);
  }

  effect(() => {
    playbackEpoch();
    if (!danmakuRenderable()) untracked(clearDanmakuMessages);
  });

  effect(() => {
    if (!superChatOverlayAvailable()) untracked(clearSuperChatMessages);
  });

  function releaseActiveUrl() {
    if (!activeUrl) return;
    const url = activeUrl;
    activeUrl = null;
    props.api.closeRoom(url);
  }

  function closeRelayLater(playbackUrl: string | null | undefined) {
    if (!playbackUrl) return;
    return Promise.resolve()
      .then(() => props.api.closeRoom(playbackUrl))
      .catch(() => undefined);
  }

  async function closeForSleepTimer() {
    if (disposed || exiting()) return;

    autoDanmakuSend.stop();
    requestSequence++;
    copySequence++;
    followReadSequence++;
    followWriteSequence++;
    const url = activeUrl;
    activeUrl = null;
    batch(() => {
      exiting.set(true);
      captionConsent.reset();
      danmakuOpen.set(false);
      clearDanmakuMessages();
      clearSuperChatMessages();
      session.set(null);
      prepared.set(null);
      copyToast.clear();
    });
    try {
      if (props.api.closeRoomsForExit) await props.api.closeRoomsForExit();
      else await closeRelayLater(url);
    } catch {
      await closeRelayLater(url);
    } finally {
      window.close();
    }
  }

  function recordWatch(target: LiveRoomTarget, room: LiveRoomItem) {
    if (watchRecorded) return;
    watchRecorded = true;
    const record = props.api.recordWatch;
    if (!record) return;
    void Promise.resolve()
      .then(() => record(target.siteId, room))
      .catch(() => undefined);
  }

  function rememberRoom(target: LiveRoomTarget, room: LiveRoomItem) {
    recordWatch(target, room);
    if (followRoom?.siteId === target.siteId && followRoom.roomId === room.roomId) return;
    followWriteSequence++;
    followPending.set(false);
    readFollowState(target.siteId, room.roomId);
  }

  function currentRoom(): LiveRoomItem | null {
    return session()?.room ?? prepared()?.room ?? null;
  }

  function currentChatRoomId(): string | null {
    const value = session()?.chatRoomId ?? prepared()?.chatRoomId;
    if (typeof value !== "string") return null;
    const normalized = value.trim();
    return normalized.length > 0 ? normalized : null;
  }

  function chatAvailable(): boolean {
    return (
      props.api.chat !== undefined &&
      currentRoom()?.liveStatus === true &&
      currentChatRoomId() !== null &&
      currentTargetKey === targetKey(props.target())
    );
  }

  function danmakuSendRoomId(): string | null {
    const room = currentRoom();
    if (!room || exiting() || currentTargetKey !== roomKey()) return null;
    const siteId = props.target().siteId;
    if (siteId === "bilibili") return currentChatRoomId();
    if (siteId === "douyu" || siteId === "huya" || siteId === "douyin") {
      const roomId = room.roomId.trim();
      return roomId.length > 0 ? roomId : null;
    }
    return null;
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
    if (exiting() || key === currentTargetKey || !props.onOpenRoom) return;
    const open = () => {
      followSwitchKey = key;
      props.onOpenRoom?.(next);
    };
    if (props.recording) props.recording.guardLeave(open);
    else open();
  }

  function clearDanmakuMessages() {
    danmakuMessages.set(EMPTY_CHAT_MESSAGES);
  }

  function clearSuperChatMessages() {
    superChatMessages.set(EMPTY_CHAT_MESSAGES);
    superChatMenuOpen.set(false);
  }

  function receiveDanmakuMessages(messages: readonly LiveChatMessage[]) {
    if (!danmakuRenderable()) {
      clearDanmakuMessages();
      return;
    }
    danmakuMessages.set(messages);
  }

  function receiveSuperChatMessages(messages: readonly LiveChatMessage[]) {
    if (!superChatOverlayAvailable()) {
      clearSuperChatMessages();
      return;
    }
    superChatMessages.set(messages);
  }

  function danmakuAvailable() {
    return chatAvailable() && !!playableUrl();
  }

  function danmakuRenderable() {
    const current = session();
    return (
      danmakuOpen() &&
      !audioOnly() &&
      !paused() &&
      status() === "ready" &&
      current !== null &&
      current.room.liveStatus !== false &&
      current.playbackUrl !== null &&
      (mediaLoaded() || playbackConfirmed()) &&
      !buffering() &&
      playerError() === null &&
      pendingKind() === null
    );
  }

  function superChatSupported() {
    return supportsLiveSuperChat(props.target().siteId);
  }

  function superChatOverlayAvailable() {
    const current = session();
    return (
      superChatSupported()
      && danmakuOpen()
      && !audioOnly()
      && !exiting()
      && status() === "ready"
      && current !== null
      && current.room.liveStatus !== false
      && playableUrl() !== null
      && pendingKind() === null
      && playerError() === null
      && (mediaLoaded() || playbackConfirmed())
    );
  }

  function superChatPlaying() {
    return (
      superChatOverlayAvailable()
      && !paused()
      && !buffering()
    );
  }

  function toggleDanmaku() {
    if (danmakuOpen()) {
      danmakuOpen.set(false);
      clearDanmakuMessages();
      clearSuperChatMessages();
      return;
    }
    if (!danmakuAvailable()) return;
    clearDanmakuMessages();
    clearSuperChatMessages();
    danmakuOpen.set(true);
  }

  function toggleAudioOnly() {
    if (!playableUrl() || exiting()) return;
    audioOnly.update((active) => !active);
    if (audioOnly()) clearSuperChatMessages();
    chrome.reveal();
  }

  function readFollowState(siteId: LiveSiteId, roomId: string) {
    const room: LiveRoomTarget = { siteId, roomId };
    const key = targetKey(room);
    const request = ++followReadSequence;
    const follows = props.follows;
    followRoom = room;
    if (!follows) {
      followed.set(false);
      followError.set(null);
      followChecking.set(false);
      return;
    }

    followChecking.set(true);
    followed.set(null);
    followError.set(null);
    void follows.list().then(
      (items) => {
        if (
          disposed ||
          request !== followReadSequence ||
          followRoom === null ||
          targetKey(followRoom) !== key
        ) {
          return;
        }
        followed.set(items.some((item) => item.siteId === siteId && item.roomId === roomId));
        followChecking.set(false);
      },
      (error) => {
        if (
          disposed ||
          request !== followReadSequence ||
          followRoom === null ||
          targetKey(followRoom) !== key
        ) {
          return;
        }
        followError.set(`关注状态读取失败：${errorMessage(error, "请稍后重试。")}`);
        followChecking.set(false);
      },
    );
  }

  function playbackEventCurrent(epoch: number): boolean {
    return !disposed && !exiting() && epoch === playbackEpoch() && session() !== null;
  }

  function watchRelayEnd(playbackUrl: string, epoch: number, roomKey: string | null) {
    const wait = props.api.waitForRoomEnd;
    if (!wait) return;
    let result: Promise<boolean>;
    try {
      result = wait.call(props.api, playbackUrl);
    } catch {
      return;
    }
    void Promise.resolve(result).then(
      (ended) => {
        if (!ended || !playbackEventCurrent(epoch)) return;
        if (activeUrl !== playbackUrl || currentTargetKey !== roomKey) return;
        handlePlaybackStop("本机直播中继已关闭。", epoch);
      },
      () => undefined,
    );
  }

  function requestStream(
    mode: StreamRequestMode,
    quality: string | null,
    sourceId?: string | null,
    automaticReconnect = false,
  ) {
    if (disposed || exiting()) return;
    failureDismissed.set(false);
    const target = currentTarget;
    const request = ++requestSequence;
    const preparation = mode === "open" ? props.api.roomPreparation : undefined;
    const isCurrent = () => !disposed && request === requestSequence;

    if (mode === "open") {
      status.set(preparation === undefined ? "opening" : "preparing");
      requestError.set(null);
      switchError.set(null);
      failedQuality.set(null);
      sourceError.set(null);
      failedSourceId.set(null);
      pendingKind.set(null);
      resetPlaybackConfirmation();
    } else {
      pendingKind.set(mode);
      clearSuperChatMessages();
      if (mode === "quality") {
        switchError.set(null);
        failedQuality.set(null);
      } else if (mode === "source") {
        sourceError.set(null);
        failedSourceId.set(null);
      } else {
        playerError.set(null);
      }
    }

    function failRequest(message: string) {
      pendingKind.set(null);
      if (mode === "open") {
        status.set("request-error");
        requestError.set(message);
        resetPlaybackConfirmation();
      } else if (mode === "quality") {
        switchError.set(message);
        failedQuality.set(quality);
      } else if (mode === "source") {
        sourceError.set(message);
        failedSourceId.set(sourceId ?? null);
      } else {
        playerError.set(message);
      }
    }

    async function fetchSession(): Promise<LiveRoomSession | null> {
      if (!preparation) {
        return sourceId == null
          ? props.api.openRoom(target, quality)
          : props.api.openRoom(target, quality, sourceId);
      }
      const prefetched = props.prefetch?.take(target);
      let next: LivePreparedRoom;
      try {
        next = await (prefetched ?? preparation.prepare(target));
      } catch (error) {
        if (prefetched === undefined) throw error;
        if (!isCurrent()) return null;
        next = await preparation.prepare(target);
      }
      if (!isCurrent()) {
        discardPreparedToken(next.playbackToken);
        return null;
      }
      batch(() => {
        prepared.set(next);
        status.set(next.playbackToken === null ? "ready" : "opening");
      });
      rememberRoom(target, next.room);
      if (next.playbackToken === null) return null;
      if (!isCurrent()) {
        discardPreparedToken(next.playbackToken);
        return null;
      }
      try {
        return await preparation.play(next.playbackToken, {
          siteId: target.siteId,
          roomId: next.room.roomId,
        });
      } catch (error) {
        discardPreparedToken(next.playbackToken);
        throw error;
      }
    }

    void fetchSession().then(
      (next) => {
        if (!next) return;
        if (!isCurrent()) {
          if (next.playbackUrl !== activeUrl) closeRelayLater(next.playbackUrl);
          return;
        }
        if (mode !== "open" && activeUrl && !next.playbackUrl) {
          failRequest("未取得新的播放地址。");
          return;
        }
        batch(() => {
          const previousUrl = activeUrl;
          const sameUrl = previousUrl !== null && previousUrl === next.playbackUrl;
          activeUrl = next.playbackUrl;
          playbackEpoch.update((value) => value + 1);
          session.set(next);
          prepared.set(null);
          status.set("ready");
          requestError.set(null);
          switchError.set(null);
          failedQuality.set(null);
          sourceError.set(null);
          failedSourceId.set(null);
          pendingKind.set(null);
          resetPlaybackConfirmation();
          rememberSourceOnProgress =
            mode === "source" && !!next.playbackUrl && next.selectedSourceId === sourceId;
          if (previousUrl && !sameUrl) closeRelayLater(previousUrl);
        });
        const installedEpoch = playbackEpoch();
        if (automaticReconnect) stableRequiredEpoch = installedEpoch;
        if (next.playbackUrl) {
          watchRelayEnd(next.playbackUrl, installedEpoch, currentTargetKey);
        }
        if (mode === "open" && !preparation) rememberRoom(target, next.room);
      },
      (error) => {
        if (!isCurrent()) return;
        const fallback = status() === "preparing" ? "读取直播间资料失败。" : "请求直播流失败。";
        failRequest(errorMessage(error, fallback));
      },
    );
  }

  function discardPreparedToken(token: string | null) {
    const preparation = props.api.roomPreparation;
    if (!preparation || token === null) return;
    try {
      preparation.discard(token);
    } catch {
      return;
    }
  }

  effect(() => {
    const next: LiveRoomTarget | null = props.target();
    if (!next || exiting()) return;
    const key = targetKey(next);
    if (key === currentTargetKey) return;

    untracked(() => {
      currentTarget = next;
      requestSequence++;
      const chosenTab = followSwitchKey === key ? "follow" : "chat";
      followSwitchKey = null;
      selectSideTab(chosenTab);
      setWindowFill(false);
      followDialog.set(null);
      danmakuOpen.set(true);
      captionConsent.reset();
      clearDanmakuMessages();
      clearSuperChatMessages();
      restoreWindowMode();
      releaseActiveUrl();
      batch(() => {
        session.set(null);
        prepared.set(null);
        currentTargetKey = key;
        status.set(props.api.roomPreparation !== undefined ? "preparing" : "opening");
      });
      setSidebarOpen(defaultSidebar());
      requestError.set(null);
      switchError.set(null);
      failedQuality.set(null);
      sourceError.set(null);
      failedSourceId.set(null);
      pendingKind.set(null);
      paused.set(false);
      audioOnly.set(false);
      watchRecorded = false;
      resetPlaybackConfirmation();
      followRoom = null;
      followReadSequence++;
      followWriteSequence++;
      followPending.set(false);
      followChecking.set(false);
      followed.set(null);
      followError.set(null);
      copySequence++;
      copyPending.set(false);
      copyToast.clear();
      requestStream("open", null);
    });
  });

  cleanup(() => {
    disposed = true;
    if (windowFill()) props.onWindowFillChange?.(false);
    requestSequence++;
    followReadSequence++;
    followWriteSequence++;
    copySequence++;
    sidebarOverlay.set(null);
    setSidebarOpen(false);
    danmakuOpen.set(false);
    captionConsent.reset();
    clearDanmakuMessages();
    clearSuperChatMessages();
    releaseActiveUrl();
  });

  async function toggleFollow(groupId: string | null) {
    const follows = props.follows;
    const current = followed();
    const room = followRoom;
    if (!follows || disposed || current === null || followPending() || !room) {
      return;
    }

    const key = targetKey(room);
    const request = ++followWriteSequence;
    const next = !current;
    const detail = currentRoom();

    followPending.set(true);
    followError.set(null);
    try {
      if (current) {
        await follows.remove(room.siteId, room.roomId);
      } else {
        await follows.add(room.siteId, room.roomId, detail?.userName ?? "", detail?.userAvatar, groupId);
      }
      if (!disposed) followRevision.update((value) => value + 1);
      if (
        disposed ||
        request !== followWriteSequence ||
        followRoom === null ||
        targetKey(followRoom) !== key
      ) {
        return;
      }
      followed.set(next);
      followDialog.set(null);
    } catch (error) {
      if (
        disposed ||
        request !== followWriteSequence ||
        followRoom === null ||
        targetKey(followRoom) !== key
      ) {
        return;
      }
      followError.set(`关注状态保存失败：${errorMessage(error, "请稍后重试。")}`);
    } finally {
      if (
        !disposed &&
        request === followWriteSequence &&
        followRoom !== null &&
        targetKey(followRoom) === key
      ) {
        followPending.set(false);
      }
    }
  }

  function retryFollowRead() {
    if (followRoom !== null) readFollowState(followRoom.siteId, followRoom.roomId);
  }

  function pressFollow() {
    const current = followed();
    if (current === null) {
      retryFollowRead();
      return;
    }
    if (fullScreen()) restoreWindowMode(true);
    if (windowFill()) setWindowFill(false);
    followError.set(null);
    followDialog.set(current ? "remove" : "add");
  }

  function leaveRoom(onLeave = props.onBack) {
    if (disposed || exiting()) return;
    if (props.recording) props.recording.guardLeave(() => finishLeavingRoom(onLeave));
    else finishLeavingRoom(onLeave);
  }

  function finishLeavingRoom(onLeave: () => void) {
    if (disposed || exiting()) return;
    if (transition?.current()?.avatar && !sidebarVisible()) transition.reset();
    autoDanmakuSend.stop();
    restoreWindowMode();
    requestSequence++;
    copySequence++;
    sidebarOverlay.set(null);
    setSidebarOpen(false);
    danmakuOpen.set(false);
    captionConsent.reset();
    clearDanmakuMessages();
    clearSuperChatMessages();
    releaseActiveUrl();
    session.set(null);
    prepared.set(null);
    onLeave();
  }

  function chooseQuality(quality: string | null) {
    if (!quality || disposed) return;
    const current = session();
    if (!current || quality === current.selectedQuality || pendingKind() !== null) return;
    requestStream("quality", quality);
  }

  function retryRequest() {
    requestStream("open", null);
  }

  function chooseSource(sourceId: string | null) {
    if (!sourceId || disposed) return;
    const current = session();
    if (!current || sourceId === current.selectedSourceId || pendingKind() !== null) return;
    requestStream("source", current.selectedQuality, sourceId);
  }

  function retrySource() {
    const sourceId = failedSourceId();
    const current = session();
    if (!sourceId || !current || disposed || pendingKind() !== null) return;
    requestStream("source", current.selectedQuality, sourceId);
  }

  function reconnectPlayer(automatic = false) {
    const current = session();
    if (pendingKind() !== null) return;
    if (!current) {
      if (prepared() !== null) requestStream("open", null);
      return;
    }
    requestStream("reconnect", current.selectedQuality, current.selectedSourceId, automatic);
  }

  function handleProgress(event: { currentTime: number; duration: number }, epoch: number) {
    if (!playbackEventCurrent(epoch) || stoppedEpoch === epoch) return;
    const currentTime = event.currentTime;
    if (!Number.isFinite(currentTime) || currentTime < 0) return;

    mediaPosition.update((position) => nextLiveMediaPosition(position, { currentTime }));
    if (lastProgressTime !== null && currentTime > lastProgressTime) {
      batch(() => {
        playbackConfirmed.set(true);
        buffering.set(false);
      });
      progressAdvanceSeconds += currentTime - lastProgressTime;
      if (rememberSourceOnProgress) {
        rememberSourceOnProgress = false;
        const current = session();
        if (current) props.api.rememberSource?.(currentTarget.siteId, current);
      }
    }
    lastProgressTime = currentTime;
  }

  function handleLoadStart(epoch: number) {
    if (!playbackEventCurrent(epoch) || stoppedEpoch === epoch) return;
    lastProgressTime = null;
    progressAdvanceSeconds = 0;
    playbackConfirmed.set(false);
    mediaLoaded.set(false);
    buffering.set(true);
    mediaPosition.set(null);
  }

  function handleLoad(epoch: number) {
    if (!playbackEventCurrent(epoch) || stoppedEpoch === epoch) return;
    mediaLoaded.set(true);
    buffering.set(false);
  }

  function stopPlayback(epoch: number): boolean {
    const reconnect =
      playbackConfirmed() &&
      (stableRequiredEpoch !== epoch ||
        progressAdvanceSeconds >= AUTO_RECONNECT_STABLE_SECONDS) &&
      pendingKind() === null &&
      playableUrl() !== null;
    playbackConfirmed.set(false);
    mediaLoaded.set(false);
    mediaSize.set(null);
    buffering.set(false);
    lastProgressTime = null;
    progressAdvanceSeconds = 0;
    mediaPosition.set(null);
    return reconnect;
  }

  function handlePlaybackStop(message: string, epoch: number, reason?: "decode") {
    if (!playbackEventCurrent(epoch) || stoppedEpoch === epoch) return;
    stoppedEpoch = epoch;
    if (reason === "decode") reportFailure("live-render");
    const reconnect = stopPlayback(epoch);
    if (reconnect) {
      playerError.set(null);
      reconnectPlayer(true);
      return;
    }
    playerError.set(message);
  }

  function handleBuffer(event: { isBuffering: boolean }, epoch: number) {
    if (!playbackEventCurrent(epoch) || stoppedEpoch === epoch) return;
    buffering.set(event.isBuffering);
  }

  const siteLabel = () => LIVE_SITE_LABELS[props.target().siteId];
  const coverSource = createLiveCoverSource(() => props.target().siteId, () => currentRoom()?.cover || "");
  const offlineCover = () => offline() ? coverSource() : null;
  const nativeVideoGeneration = signal(0);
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
  const liveVideoAccessibilityLabel = () => livePlayerAccessibilityLabel(mediaPosition());
  const roomTitle = () => {
    const room = currentRoom();
    return room?.title.trim() || room?.userName.trim() || props.target().roomId || "直播间";
  };
  const audience = () => {
    const room = currentRoom();
    return room && room.liveStatus !== false && room.online > 0
      ? `${formatOnline(room.online)} 人观看`
      : null;
  };
  const roomRequestPending = () => status() === "preparing" || status() === "opening";
  const loadingLabel = () => {
    if (status() === "preparing") return "正在读取房间资料";
    if (status() === "opening") return "正在加载直播流";
    if (!playableUrl() || playerError() || paused() || pendingKind() !== null) return null;
    if (!playbackConfirmed()) return "正在加载直播流";
    return buffering() ? "正在缓冲" : null;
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
  const requestErrorText = () => requestError() ?? "请稍后重试。";
  const followName = () =>
    anchorDisplayName(
      currentRoom()?.userName ?? "",
      currentRoom()?.roomId ?? props.target().roomId,
    );
  const followLoading = () => followChecking() && followed() === null;
  const followAccessibilityLabel = () => {
    if (followLoading()) return `正在读取 ${followName()} 的关注状态`;
    if (followed() === null && followError() !== null) return `重新读取 ${followName()} 的关注状态`;
    return followed() ? `取消关注 ${followName()}` : `关注 ${followName()}`;
  };
  const followDisabled = () =>
    props.follows === undefined || followPending() || currentRoom() === null || followChecking();
  const publicRoomUrl = () =>
    normalizePublicRoomUrl(session()?.roomUrl ?? prepared()?.roomUrl);
  const shareablePlayback = () =>
    session()?.canCopyPlaybackUrl && props.api.playbackLink && pendingKind() === null
      ? playableUrl()
      : null;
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
    selected: followed() === true,
    disabled: followDisabled(),
    onPress: pressFollow,
  } : undefined;
  const sidebarButtonLabel = () => (sidebarOpen() ? "收起侧栏" : "打开侧栏");
  const fullScreenLabel = () => (fullScreen() ? "退出全屏" : "全屏");

  effect(() => {
    const visible = sidebarVisible();
    const tab = sideTab();
    const leaving = exiting();
    untracked(() => {
      if (!visible) sidebarOverlay.set(null);
      if (!visible || tab !== "follow" || leaving) props.prefetch?.cancel();
    });
  });

  function lookupPlaybackLink(url: string): string | null {
    try {
      const value = normalizePublicRoomUrl(props.api.playbackLink?.(url));
      return value === url ? null : value;
    } catch {
      return null;
    }
  }

  async function copyLink(kind: CopyLinkKind) {
    const candidate = kind === "room" ? publicRoomUrl : shareablePlayback;
    const url = candidate();
    if (!url || copyPending() || disposed || exiting()) return;

    const request = ++copySequence;
    const isCurrent = () => !disposed && copySequence === request && candidate() === url;
    copyPending.set(true);
    copyToast.clear();
    try {
      const value = kind === "room" ? url : lookupPlaybackLink(url);
      if (!value) {
        copyToast.show({ kind: "error", text: "当前播放直链不可用，请刷新播放后重试。" });
        return;
      }
      const result = await Clipboard.writeText(value);
      if (isCurrent()) {
        copyToast.show(clipboardFeedback(result, kind === "room" ? "房间链接" : "播放直链"));
      }
    } catch {
      if (isCurrent()) copyToast.show({ kind: "error", text: "无法访问剪贴板，请重试。" });
    } finally {
      if (!disposed && request === copySequence) copyPending.set(false);
    }
  }

  const copyRoomDisabled = () => !publicRoomUrl() || copyPending();
  const copyDirectDisabled = () => !shareablePlayback() || copyPending();
  const copyRoomUrl = () => void copyLink("room");
  const copyPlaybackUrl = () => void copyLink("playback");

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
    paused.update((value) => !value);
    chrome.reveal();
  }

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
                onPress={retryRequest}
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
              onRetry={() => reconnectPlayer()}
              onClose={() => failureDismissed.set(true)}
            />
          </If>
        </If>

        <If when={playableUrl()}>
          {(url) => (
            <Each
              of={[{ epoch: playbackEpoch(), generation: nativeVideoGeneration() }]}
              key={(entry) => `${entry.epoch}:${entry.generation}`}
            >
              {(entry) => {
                const { epoch, generation } = entry();
                const current = () => nativeVideoGeneration() === generation;
                return (
                  <Video
                    testID="live-native-video"
                    accessibilityLabel={liveVideoAccessibilityLabel()}
                    accessibilityElementsHidden={audioOnly()}
                    src={url()}
                    progressUpdateInterval={playbackConfirmed() ? 250 : 50}
                    poster={coverSource() ?? undefined}
                    controls={false}
                    paused={paused()}
                    muted={playerAudioMuted()}
                    volume={playerAudioVolume()}
                    onLoadStart={() => { if (current()) handleLoadStart(epoch); }}
                    onLoad={({ size }) => {
                      if (!current()) return;
                      mediaSize.set(size);
                      handleLoad(epoch);
                    }}
                    onProgress={(event) => { if (current()) handleProgress(event, epoch); }}
                    onEnd={() => { if (current()) handlePlaybackStop("直播播放已结束。", epoch); }}
                    onError={(event) => {
                      if (current()) handlePlaybackStop(
                        event.message.trim() || "播放器无法播放此直播流。",
                        epoch,
                        "decode",
                      );
                    }}
                    onBuffer={(event) => { if (current()) handleBuffer(event, epoch); }}
                    class={`size-full object-contain ${audioOnly() ? "opacity-0" : ""}`}
                  />
                );
              }}
            </Each>
          )}
        </If>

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
            onPress={(event) => {
              if (mobile && !popupOpen()) pressStage(event);
            }}
            class="absolute inset-0 z-0"
          />
        </If>

        <If when={danmakuRenderable()}>
          <LiveDanmakuOverlay
            fixedTracks={fixedTracks}
            messages={danmakuMessages}
            appearance={danmakuAppearance}
            mergeWindowSeconds={chatSession.mergeWindowSeconds}
          />
        </If>

        <If when={superChatOverlayAvailable()}>
          <LiveSuperChatOverlay
            fixedTracks={fixedTracks}
            messages={superChatMessages}
            appearance={danmakuAppearance}
            playing={superChatPlaying}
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

        <PlayerChromeBand edge="top" visible={chrome.visible()} onHoverChange={chrome.setHovered} testID="live-player-hud">
          <IconButton
            icon="chevron-left"
            label={fullScreen() ? "退出全屏" : windowFill() ? "退出窗口全屏" : "返回"}
            size="media"
            placement="bottom"
            testID="live-back"
            onPress={handlePlayerBack}
          />
          <View class="min-w-0 flex-1 flex-row items-center gap-2" style={{ pointerEvents: "none" }}>
            <Text
              testID="live-room-title"
              role="header"
              accessibilityLevel={1}
              class="min-w-0 shrink truncate text-base font-semibold text-media-controls-foreground"
              style={{ textShadow: [{ x: 0, y: 1, blur: 3, color: token("media-title-shadow") }] }}
            >
              {roomTitle()}
            </Text>
            <If when={mobile ? null : currentRoom()}>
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
              roomDisabled={copyRoomDisabled()}
              directDisabled={copyDirectDisabled()}
              onCopyRoom={copyRoomUrl}
              onCopyDirect={copyPlaybackUrl}
              follow={followControl()}
              timer={sleepTimer}
              cast={props.api.cast}
              castTarget={castTarget()}
              autoDanmakuSend={danmakuSend.supported() ? autoDanmakuSend : undefined}
              onOpenChange={moreActionsOpen.set}
            />
          </If>
        </PlayerChromeBand>

        <View
          ref={copyToastAnchor.set}
          accessible={false}
          class="pointer-events-none absolute right-3 top-12 size-0"
        />
        <If when={copyToast.entry()}>
          {(entry) => (
            <Overlay
              anchor={copyToastAnchor()}
              placement="bottom"
              align="end"
              margin={12}
              class={mobile ? undefined : "w-[360px]"}
              style={{ pointerEvents: "box-none", width: mobile ? Math.max(240, windowSize().width - 32) : undefined }}
            >
              <CopyLinkToast entry={entry()} onDismiss={copyToast.dismiss} />
            </Overlay>
          )}
        </If>

        <View class="absolute inset-x-3 top-12 z-20 gap-2" style={{ pointerEvents: "box-none" }}>
          <If when={followDialog() === null ? followError() : null}>
            {(message) => (
              <RoomNotice
                testID="live-room-follow-error"
                message={message()}
                error
                retry={{
                  testID: "live-room-follow-retry",
                  label: "重新读取主播关注状态",
                  disabled: followChecking() || followPending(),
                  onPress: retryFollowRead,
                }}
              />
            )}
          </If>
          <If when={switchError()}>
            {(message) => (
              <RoomNotice
                testID="live-quality-error"
                message={`画质切换失败：${message()} 仍在使用原直播流。`}
                error
                retry={{
                  testID: "live-quality-retry",
                  label: "重试切换直播画质",
                  disabled: pendingKind() !== null,
                  onPress: () => chooseQuality(failedQuality()),
                }}
              />
            )}
          </If>
          <If when={sourceError()}>
            {(message) => (
              <RoomNotice
                testID="live-source-error"
                message={`线路切换失败：${message()} 仍在使用原直播线路。`}
                error
                retry={{
                  testID: "live-source-retry",
                  label: "重试切换直播线路",
                  disabled: pendingKind() !== null,
                  onPress: retrySource,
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
              onRetry={() => reconnectPlayer()}
              onClose={() => failureDismissed.set(true)}
            />
          )}
        </If>

        <PlayerChromeBand edge="bottom" visible={chrome.visible()} onHoverChange={chrome.setHovered} testID="live-player-controls">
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
                  onPress={() => reconnectPlayer()}
                />
              </If>
              <PlayerAudioControls scope="live" onOpenChange={volumePopoverOpen.set} />
              <If when={!mobile}><LiveDurationClock liveStartedAt={session()?.liveStartedAt ?? prepared()?.liveStartedAt} /></If>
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
              <If when={danmakuSend.supported()}>
                <LiveDanmakuComposer
                  session={danmakuSend}
                  siteId={() => props.target().siteId}
                  roomKey={roomKey}
                  picker={danmakuPicker}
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
                disabled={status() !== "ready" || pendingKind() !== null}
                onChooseQuality={chooseQuality}
                onChooseSource={chooseSource}
                onOpenChange={settingsPopoverOpen.set}
              />
              <If when={props.api.chat !== undefined}>
                <IconButton
                  icon={danmakuOpen() ? "message-square-text" : "message-square-off"}
                  label={danmakuOpen() ? "关闭飘屏弹幕" : "打开飘屏弹幕"}
                  size="media"
                  selected={danmakuOpen() && danmakuAvailable()}
                  disabled={!danmakuAvailable()}
                  accessibilityHint="在直播画面上显示新弹幕，不发送消息"
                  testID="live-danmaku-toggle"
                  onPress={toggleDanmaku}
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
          <If when={chatAvailable()}>
            <LiveChatPanel
              connection={chatSession}
              visible={sidebarVisible() && sideTab() === "chat"}
              onFavorite={favoritesApi ? (content) => favoritesApi.add(props.target().siteId, content) : undefined}
              onRepeat={danmakuSend.supported() ? danmakuSend.send : undefined}
              repeatReady={danmakuSend.ready() && !danmakuSend.busy()}
              roomKey={roomKey()}
              onBlock={async (userName) => chatSession.updateFilter(await Settings.blockDanmakuUser(userName))}
            />
          </If>
          <If when={sideTab() === "chat" && !chatAvailable() && !roomRequestPending()}>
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
                  revision={followRevision}
                  onOpen={openFollowRoom}
                  prefetch={props.prefetch}
                  onFollowChange={retryFollowRead}
                  onStatusCheckResult={copyToast.show}
                  onBrowse={props.onBrowse ? () => leaveRoom(props.onBrowse) : undefined}
                />
              )}
            </If>
          </If>
          <If when={sideTab() === "settings"}>
            <LiveRoomSettingsPanel
              onCaptionSaved={(preferences) => liveCaptions.applyPreferences(preferences)}
              showSuperChat={superChatSupported()}
              onAppearanceSaved={(appearance) => danmakuAppearance.mutate(appearance)}
              onFilterSaved={chatSession.updateFilter}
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
        <LiveRoomLinkBar
          roomDisabled={copyRoomDisabled()}
          directDisabled={copyDirectDisabled()}
          onCopyRoom={copyRoomUrl}
          onCopyDirect={copyPlaybackUrl}
        />
      </If>
      <If when={followDialog()}>
        {(kind) => <LiveRoomFollowDialog
          kind={kind()}
          name={currentRoom()?.userName || "主播"}
          api={props.follows!}
          pending={followPending()}
          error={followError()}
          onCancel={() => { followError.set(null); followDialog.set(null); }}
          onConfirm={(groupId) => void toggleFollow(groupId)}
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
