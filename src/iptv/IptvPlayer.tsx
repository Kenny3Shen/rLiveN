import { cleanup, effect, keymap, linkedSignal, platform, signal, Text, token, View, type VideoRef, type ViewRef } from "nsh";
import { BackHandler } from "nsh/mobile";
import { Badge, Button, FollowButton, Icon, IconButton, type BadgeTone } from "../ui";
import { spinMotion } from "../ui/motion";
import { createPlayerChrome, PlayerChromeBand } from "../player/chrome";
import { RecordingButton } from "../recording/RecordingButton";
import type { RecordingController } from "../recording/recordingController";
import { createPlayerFullscreen, isPortraitMediaSize } from "../player/fullscreen";
import { PlayerFailureCard } from "../player/PlayerFailureCard";
import { PlayerTouchSurface } from "../player/PlayerTouchSurface";
import { PlayerAudioOnlyButton, PlayerAudioOnlyIndicator } from "../player/PlayerAudioOnly";
import { holdDisplayAwake } from "../player/displayAwake";
import { bindPlayerMediaSession } from "../player/mediaSession";
import { createStageTap } from "../player/touch";
import { PlaybackVideo } from "../player/PlaybackVideo";
import {
  PlayerAudioControls,
  playerAudioMuted,
  playerAudioVolume,
  togglePlayerAudioMute,
} from "../player/PlayerAudioControls";
import { LiveCaptionConsentDialog } from "../live/LiveCaptionConsentDialog";
import { LiveCaptionOverlay } from "../live/LiveCaptionOverlay";
import { LiveCaptionControls } from "../live/LiveCaptionControls";
import { createLiveCaptionConsent } from "../live/liveCaptionConsent";
import { createLiveCaptionSession } from "../live/liveCaptionSession";
import { IptvChannelSidebar } from "./IptvChannelSidebar";
import { createIptvPlaybackSession } from "./iptvPlaybackSession";
import { directPlaybackSupport, iptvPlaybackSupport } from "./playback";
import type { IptvChannel, IptvPageProps } from "./types";

function captionChannelKey(channel: IptvChannel): string {
  return `${channel.id}\u0000${channel.url}`;
}

export function IptvPlayer(props: {
  mediaPreview: IptvPageProps["mediaPreview"];
  recording?: RecordingController;
  channel: IptvChannel;
  channels: readonly IptvChannel[];
  sourceLabel: string;
  direct?: boolean;
  onSelect: (channel: IptvChannel) => void;
  onBack: () => void;
  onWindowFillChange?: (filled: boolean) => void;
  favorite?: {
    selected: boolean;
    disabled: boolean;
    pending: boolean;
    onPress: () => void;
  };
  onMediaProgress?: IptvPageProps["onMediaProgress"];
}) {
  const channel = () => props.channel;
  const channels = () => props.channels;
  const sourceLabel = () => props.sourceLabel;
  const favorite = () => props.favorite;
  const direct = () => props.direct === true;
  props.recording?.trackPlayback(() => direct() ? null : { kind: "iptv", channel: channel() });
  const support = () =>
    direct() ? directPlaybackSupport(channel().url) : iptvPlaybackSupport(channel());
  const playable = () => support().playable;
  const supportReason = () => {
    const current = support();
    return current.playable ? "" : current.reason;
  };
  const channelName = () => channel().name || "未命名频道";
  const displayTitle = () => (direct() ? "直链播放" : channelName());
  const favoriteControl = () => (direct() ? undefined : favorite());
  const playerTestID = (suffix: string) =>
    direct() ? `direct-player-${suffix}` : `iptv-player-${suffix}`;
  const playerTestIDRoot = () => (direct() ? "direct-player" : "iptv-player");
  const nativeVideoTestID = () => (direct() ? "direct-native-video" : "iptv-native-video");

  let revealChrome = () => {};
  const playback = createIptvPlaybackSession({
    channel,
    preview: () => props.mediaPreview,
    playable,
    autoReconnect: () => !direct(),
    onMediaProgress: (event) => props.onMediaProgress?.(event),
    onActivity: () => revealChrome(),
  });
  const { status, media, mediaIssue, reconnectAttempt, position, started, paused, canControl, canRetry } = playback;
  const captionsAvailable = () => !direct() && channel().protocol === "hls";
  const captionMedia = () => {
    const current = media();
    return captionsAvailable() && current?.channel === channel() ? current : null;
  };
  const captionsRunnable = () =>
    captionMedia() !== null &&
    started() &&
    !paused() &&
    mediaIssue() === null &&
    reconnectAttempt() === 0;
  const liveCaptions = createLiveCaptionSession({
    sourceKey: () => `iptv:${captionChannelKey(channel())}`,
    sourceTitle: () => channel().name,
    playbackUrl: () => captionMedia()?.url ?? null,
    canRun: captionsRunnable,
  });
  const captionConsent = createLiveCaptionConsent({
    session: liveCaptions,
    eligibleKey: () => captionsRunnable() ? captionMedia()?.id ?? null : null,
    reveal: () => chrome.reveal(),
  });
  const audioOnly = signal(false);
  const videoGeneration = signal(0);
  let recreateMediaId: number | null = null;
  let resumePosition: number | null = null;
  let resumeMediaId: number | null = null;
  holdDisplayAwake(
    () =>
      status() === "playing" &&
      !paused() &&
      !audioOnly() &&
      mediaIssue() === null &&
      media() !== null,
    () => {
      const current = media();
      recreateMediaId = null;
      if (current === null || mediaIssue() !== null || audioOnly()) return;
      if (paused()) {
        resumePosition = position();
        resumeMediaId = current.id;
        videoGeneration.update((value) => value + 1);
      } else {
        recreateMediaId = current.id;
      }
    },
  );
  const audioPopoverOpen = signal(false);
  const captionMenuOpen = signal(false);
  const captionToolbarActive = signal(false);
  const mobile = !platform.desktop;
  const windowFill = signal(false);
  const stageFocused = signal(false);
  const failureDismissed = linkedSignal(() => {
    captionChannelKey(channel());
    mediaIssue();
    return false;
  });
  let stageRef: ViewRef | undefined;
  const recordingDialogOpen = signal(false);
  const popupOpen = () => audioPopoverOpen() || captionMenuOpen() || captionToolbarActive() || captionConsent.busy() || recordingDialogOpen() ||
    Boolean(props.recording?.leaveRequest());
  const mediaNodes = () => {
    const current = media();
    return current ? [{
      session: current,
      generation: videoGeneration(),
      resumePosition: current.id === resumeMediaId ? resumePosition : null,
      renderKey: `${current.id}:${videoGeneration()}`,
    }] : [];
  };
  const connectionErrorText = () => {
    if (status() !== "error") return null;
    if (mediaIssue() === "backend") return "播放器初始化失败，请检查 libmpv 运行库和音视频设备后重试";
    const reason = mediaIssue() === "open" ? "无法打开媒体连接" : "播放失败";
    return direct() ? `${reason}，请手动重试` : `${reason}，自动重连失败，请手动重连`;
  };
  const loadingText = () => {
    switch (status()) {
      case "connecting": return direct() ? "正在连接直链…" : "正在连接频道…";
      case "reconnecting": return "正在重新连接频道…";
      case "buffering": return "正在缓冲…";
      default: return null;
    }
  };

  const statusLabel = () => {
    switch (status()) {
      case "unsupported":
        return "暂不支持";
      case "connecting":
        return "连接中";
      case "reconnecting":
        return "重连中";
      case "ready":
        return "已就绪";
      case "playing":
        return null;
      case "paused":
        return "已暂停";
      case "buffering":
        return "缓冲中";
      case "ended":
        return "播放已结束";
      case "error":
        return "播放失败";
    }
  };

  const statusTone = (): BadgeTone => {
    switch (status()) {
      case "error":
        return "danger";
      case "paused":
      case "unsupported":
      case "ended":
        return "secondary";
      default:
        return "outline";
    }
  };
  function setWindowFill(filled: boolean) {
    if (windowFill() === filled) return;
    windowFill.set(filled);
    props.onWindowFillChange?.(filled);
    chrome.reveal();
  }

  function toggleWindowFill() {
    setWindowFill(!windowFill());
  }

  function togglePause() {
    if (!canControl()) return;
    playback.togglePause();
    chrome.reveal();
  }

  bindPlayerMediaSession({
    active: () => started() && media() !== null && mediaIssue() === null && status() !== "ended",
    paused,
    title: displayTitle,
    artist: () => (direct() ? undefined : channel().group?.trim() || undefined),
    album: () => (direct() ? "IPTV" : sourceLabel() || "IPTV"),
    onPlay: () => { if (paused()) togglePause(); },
    onPause: () => { if (!paused()) togglePause(); },
    onStop: () => { if (!paused()) togglePause(); },
  });

  function toggleAudioOnly() {
    if (!canControl() || direct()) return;
    audioOnly.update((active) => !active);
    chrome.reveal();
  }

  function handleBack() {
    if (fullScreen()) {
      fullscreen.restoreWindowMode(true);
      chrome.reveal();
    } else if (!mobile && windowFill()) {
      setWindowFill(false);
    } else {
      if (props.recording) props.recording.guardLeave(props.onBack);
      else props.onBack();
    }
  }

  function selectChannel(next: IptvChannel) {
    if (captionChannelKey(next) === captionChannelKey(channel())) return;
    const change = () => {
      captionConsent.reset();
      props.onSelect(next);
      revealChrome();
    };
    if (props.recording) props.recording.guardLeave(change);
    else change();
  }

  const mediaSize = linkedSignal<{ width: number; height: number } | null>(() => {
    playback.media()?.id;
    return null;
  });
  const fullscreen = createPlayerFullscreen({
    canEnter: canControl,
    popupOpen,
    onEscape: handleBack,
    mobileOrientation: () => (isPortraitMediaSize(mediaSize()) ? "portrait" : "landscape"),
  });
  effect(() => {
    if (platform.os !== "android") return;
    return BackHandler.on("press", () => {
      if (popupOpen()) return false;
      handleBack();
      return true;
    });
  });
  const fullScreen = () => fullscreen.fullScreen();
  const immersive = () => mobile || windowFill() || fullScreen();

  const chrome = createPlayerChrome({
    canAutoHide: () => status() === "playing" && !popupOpen(),
    canHide: () => started() && mediaIssue() === null && !popupOpen(),
  });
  revealChrome = chrome.reveal;
  const pressStage = createStageTap(chrome.toggle, togglePause);

  effect(() => {
    if (!stageFocused() || popupOpen()) return;
    const reveal = () => chrome.reveal();
    return keymap.bind(
      {
        space: () => {
          togglePause();
          reveal();
        },
        k: () => {
          togglePause();
          reveal();
        },
        m: () => {
          togglePlayerAudioMute();
          reveal();
        },
        f: () => {
          fullscreen.toggleFullScreen();
          reveal();
        },
      },
      { when: "notEditing", overFocused: "pointer" },
    );
  });

  cleanup(() => {
    if (windowFill()) props.onWindowFillChange?.(false);
  });

  const stageClass = () =>
    immersive()
      ? "relative min-h-0 min-w-0 flex-1 overflow-hidden bg-media-stage"
      : "relative w-full shrink-0 aspect-video max-h-[70%] overflow-hidden bg-media-stage lg:aspect-auto lg:h-full lg:max-h-full lg:min-w-0 lg:flex-1";
  const windowedChrome = () => !immersive();

  return (
    <View
      testID={playerTestIDRoot()}
      role="region"
      accessibilityLabel={direct() ? "直链播放页" : "IPTV 播放页"}
      class="min-h-0 flex-1 flex-col bg-player-page"
    >
      <View class="min-h-0 flex-1 flex-col bg-player-frame lg:flex-row">
        <View
          testID={playerTestID("stage")}
          accessibilityLabel={direct() ? "直链播放器" : `${channelName()} 播放器`}
          accessibilityHint={mobile ? "轻点显示或隐藏控制栏，双击暂停或继续" : "按空格或 K 暂停或继续，M 静音，F 全屏"}
          ref={(node) => { stageRef = node; }}
          focusable
          onFocus={() => stageFocused.set(true)}
          onBlur={() => stageFocused.set(false)}
          onFocusIn={() => chrome.setFocused(true)}
          onFocusOut={() => chrome.setFocused(false)}
          onMouseEnter={chrome.reveal}
          onMouseMove={chrome.reveal}
          onMouseLeave={chrome.leaveStage}
          onMouseUp={() => chrome.setFocused(false)}
          onPress={({ clickCount }) => {
            if (!mobile || clickCount !== 0 || popupOpen()) return;
            chrome.setFocused(false);
            chrome.reveal();
          }}
          class={stageClass()}
        >
          <Each of={mediaNodes()} key={(entry) => entry.renderKey}>
            {(entry) => {
              const node = entry();
              const current = node.session;
              let videoRef: VideoRef | undefined;
              let didSeek = false;
              const isCurrent = () => media()?.id === current.id && videoGeneration() === node.generation;
              const mediaLabel = () => {
                const seconds = position();
                const player = direct() ? "直链播放器" : "频道播放器";
                return seconds === null
                  ? player
                  : `${player}，播放位置 ${Math.floor(seconds)} 秒`;
              };
              return (
                <PlaybackVideo
                  mode="iptv"
                  ref={(ref) => { videoRef = ref; }}
                  testID={nativeVideoTestID()}
                  accessibilityLabel={mediaLabel()}
                  accessibilityElementsHidden={audioOnly()}
                  src={current.url}
                  progressUpdateInterval={started() ? 250 : 50}
                  controls={false}
                  paused={paused()}
                  muted={playerAudioMuted()}
                  volume={playerAudioVolume()}
                  onLoad={({ duration, size }) => {
                    if (!isCurrent()) return;
                    mediaSize.set(size);
                    current.onLoad();
                    if (!didSeek && duration > 0 && Number.isFinite(duration) && node.resumePosition !== null && node.resumePosition > 0) {
                      videoRef?.seek(Math.min(node.resumePosition, duration));
                      didSeek = true;
                    }
                  }}
                  onProgress={(event) => {
                    if (!isCurrent()) return;
                    current.onProgress(event);
                    if (recreateMediaId !== current.id) return;
                    recreateMediaId = null;
                    resumePosition = Number.isFinite(event.duration) && event.duration > 0 ? event.currentTime : null;
                    resumeMediaId = current.id;
                    videoGeneration.update((value) => value + 1);
                  }}
                  onBuffer={(event) => { if (isCurrent()) current.onBuffer(event); }}
                  onEnd={() => { if (isCurrent()) current.onEnd(); }}
                  onError={({ code }) => { if (isCurrent()) current.onError(code); }}
                  class={`absolute inset-0 size-full bg-media-stage object-contain ${audioOnly() ? "opacity-0" : ""}`}
                />
              );
            }}
          </Each>

          <PlayerTouchSurface
            testID={playerTestID("surface")}
            feedbackTestID={playerTestID("touch-feedback")}
            onActivity={chrome.reveal}
            locked={popupOpen}
            onPress={(event) => {
              if (event.clickCount === 0 || popupOpen()) return;
              if (mobile) return pressStage(event);
              stageRef?.focus();
              if (event.clickCount === 2) fullscreen.toggleFullScreen();
              chrome.reveal();
            }}
          />

          <If when={liveCaptions.enabled() && !audioOnly() && captionsAvailable()}>
            <LiveCaptionOverlay
              session={liveCaptions}
              phase={liveCaptions.phase}
              text={liveCaptions.text}
              message={liveCaptions.message}
              speakerId={liveCaptions.speakerId}
              fontSize={liveCaptions.fontSize}
              retryDisabled={() => !captionsRunnable()}
              onRetry={liveCaptions.retry}
              onClose={() => { captionToolbarActive.set(false); liveCaptions.disable(); }}
              onInteractionChange={captionToolbarActive.set}
              onFontSizeChange={liveCaptions.setFontSize}
            />
          </If>

          <If when={audioOnly() && (status() === "playing" || status() === "paused")}>
            <PlayerAudioOnlyIndicator testID={playerTestID("audio-only-indicator")} />
          </If>

          <If when={loadingText()}>
            {(text) => (
              <View
                class="absolute inset-0 items-center justify-center gap-[7.2px]"
                style={{ pointerEvents: "none" }}
              >
                <If when={status() !== "buffering"}>
                  <Icon name="loader-circle" size={18} tone="media" class={spinMotion} />
                </If>
                <Text
                  testID={reconnectAttempt() ? "iptv-player-recovering" : undefined}
                  accessibilityLabel={reconnectAttempt() ? `${text()} 第 ${reconnectAttempt()} 次` : undefined}
                  accessibilityLiveRegion="polite"
                  class="text-sm leading-5 text-media-controls-foreground"
                >
                  {text()}
                </Text>
              </View>
            )}
          </If>

          <If when={!playable()}>
            <View class="absolute inset-0 items-center justify-center gap-2 bg-media-stage/85 px-6">
              <Icon name="iptv" size={24} tone="media" />
              <Text role="header" class="text-base font-medium text-media-controls-foreground">
                {direct() ? "该直链暂不支持原生播放" : "此频道暂不支持原生播放"}
              </Text>
              <Text class="max-w-[420px] text-center text-sm text-media-controls-foreground/70">
                {supportReason()}
              </Text>
            </View>
          </If>

          <If when={connectionErrorText()}>
            {(message) => (
              <View
                testID={playerTestID("connection-error")}
                role="alert"
                accessibilityLiveRegion="polite"
                accessibilityLabel={message()}
                class="absolute inset-x-[10.8px] bottom-[57.6px] z-10 flex-row items-start gap-[7.2px] rounded-(--radius) bg-popover/90 p-[10.8px] shadow-lg backdrop-blur-sm"
                style={{ pointerEvents: "none" }}
              >
                <Icon name="circle-alert" size={14.4} tone="destructive" class="mt-[1.8px]" />
                <Text class="min-w-0 flex-1 text-sm leading-5 text-popover-foreground">{message()}</Text>
              </View>
            )}
          </If>

          <If when={mediaIssue() === "ended" && !failureDismissed()}>
            <PlayerFailureCard
              title="播放已结束"
              retryLabel={direct() ? "重新播放直链" : "重新播放频道"}
              retryTestID={playerTestID("retry")}
              onClose={() => failureDismissed.set(true)}
              onRetry={playback.retry}
            />
          </If>

          <PlayerChromeBand
            edge="top"
            visible={chrome.visible()}
            onHoverChange={chrome.setHovered}
            testID={playerTestID("hud")}
          >
            <IconButton
              icon="chevron-left"
              label={fullScreen() ? "退出全屏" : windowFill() ? "退出窗口全屏" : direct() ? "返回设置" : "返回频道列表"}
              size="media"
              placement="bottom"
              testID={playerTestID("back")}
              onPress={handleBack}
            />
            <View
              class="min-w-0 flex-1 flex-row items-center pl-[2.8px]"
              style={{ pointerEvents: "none" }}
            >
              <Text
                testID={playerTestID("title")}
                role="header"
                accessibilityLevel={1}
                class="relative -top-[1.5px] min-w-0 shrink truncate text-base font-semibold leading-6 text-media-controls-foreground"
                style={{
                  textShadow: [{ x: 0, y: 1, blur: 3, color: token("media-title-shadow") }],
                }}
              >
                {displayTitle()}
              </Text>
            </View>
            <If when={favoriteControl()}>
              {(currentFavorite) => (
                <FollowButton
                  label={currentFavorite().selected ? "取消关注频道" : "关注频道"}
                  size="media"
                  followed={currentFavorite().selected}
                  disabled={currentFavorite().disabled}
                  busy={currentFavorite().pending}
                  hint={currentFavorite().pending ? "正在更新关注" : undefined}
                  testID={playerTestID("favorite")}
                  onPress={currentFavorite().onPress}
                />
              )}
            </If>
            <If when={!direct() ? props.recording : undefined}>
              {(recording) => (
                <RecordingButton
                  controller={recording()}
                  target={playable() ? { kind: "iptv", channel: channel() } : null}
                  testID="iptv-recording"
                  onDialogOpenChange={recordingDialogOpen.set}
                />
              )}
            </If>
            <If when={!direct()}>
              <PlayerAudioOnlyButton
                active={audioOnly()}
                disabled={!canControl()}
                testID={playerTestID("audio-only-toggle")}
                onPress={toggleAudioOnly}
              />
            </If>
          </PlayerChromeBand>

          <PlayerChromeBand
            edge="bottom"
            visible={chrome.visible()}
            onHoverChange={chrome.setHovered}
            testID={playerTestID("controls")}
          >
            <View
              class="min-w-0 flex-1 flex-row items-center gap-[3.6px]"
              style={{ pointerEvents: "box-none" }}
            >
              <IconButton
                icon={paused() ? "play" : "pause"}
                label={paused() ? "继续播放" : "暂停播放"}
                size="media"
                disabled={!canControl()}
                testID={playerTestID("pause")}
                onPress={togglePause}
              />
              <If when={!mobile}>
                <IconButton
                  icon="refresh-cw"
                  label={connectionErrorText() ? direct() ? "重新播放直链" : "重新播放频道" : "刷新播放"}
                  size="media"
                  disabled={!canRetry()}
                  testID={playerTestID(connectionErrorText() ? "retry" : "refresh")}
                  onPress={playback.retry}
                />
              </If>
              <PlayerAudioControls scope="iptv" onOpenChange={audioPopoverOpen.set} />
            </View>
            <View
              class="shrink-0 flex-row items-center gap-[3.6px]"
              style={{ pointerEvents: "box-none" }}
            >
              <If when={captionsAvailable()}>
                <LiveCaptionControls
                  session={liveCaptions}
                  disabled={captionConsent.disabled()}
                  testID={playerTestID("captions-toggle")}
                  onToggle={captionConsent.toggle}
                  onOpenChange={captionMenuOpen.set}
                />
              </If>
              <If when={!mobile && !fullScreen()}>
                <IconButton
                  icon={windowFill() ? "shrink" : "expand"}
                  label={windowFill() ? "退出窗口全屏" : "窗口全屏"}
                  size="media"
                  testID={playerTestID("window-fill")}
                  onPress={toggleWindowFill}
                />
              </If>
              <IconButton
                icon={fullScreen() ? "minimize-2" : "maximize-2"}
                label={fullScreen() ? "退出全屏" : "全屏"}
                size="media"
                disabled={!fullScreen() && !canControl()}
                testID={playerTestID("fullscreen")}
                onPress={() => fullscreen.toggleFullScreen()}
              />
            </View>
          </PlayerChromeBand>
        </View>

        <If when={windowedChrome() && !direct()}>
          <View
            testID="iptv-player-channels"
            role="region"
            accessibilityLabel="IPTV 频道侧栏"
            class="min-h-0 flex-1 flex-col border-t border-border/80 bg-sidebar lg:w-[320px] lg:flex-none lg:border-t-0 lg:border-l xl:w-[340px]"
          >
            <IptvChannelSidebar
              channels={channels}
              current={channel}
              sourceLabel={sourceLabel}
              onSelect={selectChannel}
            />
          </View>
        </If>
      </View>

      <If when={windowedChrome()}>
        <View
          testID={playerTestID("statusbar")}
          role="group"
          accessibilityLabel={direct() ? "直链播放状态" : "频道信息"}
          class="h-[37px] shrink-0 flex-row items-center gap-2 border-t border-border/80 bg-sidebar px-3"
        >
          <Badge label={sourceLabel()} tone="outline" pill />
          <If when={!direct()}>
            <If when={channel().group}>
              <Badge label={channel().group} tone="secondary" pill />
            </If>
          </If>
          <If when={statusLabel()}>
            {(label) => (
              <View accessibilityLiveRegion="polite" accessibilityLabel={`播放状态：${label()}`}>
                <Badge
                  label={label()}
                  tone={statusTone()}
                  testID={playerTestID("status-badge")}
                  pill
                />
              </View>
            )}
          </If>
          <View class="min-w-0 flex-1" />
          <Icon name="iptv" size={16} tone="muted" />
        </View>
      </If>
      <LiveCaptionConsentDialog
        open={captionConsent.open()}
        onCancel={captionConsent.cancel}
        onEnable={captionConsent.confirm}
      />
    </View>
  );
}
