import { cleanup, platform, signal, View } from "nsh";
import { Slider } from "nsh/base";
import { Button, mediaIconSize, SwapIcon } from "../ui";
import { colorMotion } from "../ui/motion";
import { MediaPopover } from "../ui/MediaPopup";
import {
  playerAudioMuted,
  playerAudioRestoreVolumePercent,
  playerAudioVolume,
  playerAudioVolumePercent,
  setPlayerAudioVolume,
  togglePlayerAudioMute,
} from "./playerAudioPreference";

const MIN_VOLUME = 0;
const MAX_VOLUME = 100;
const VOLUME_STEP = 5;

export { playerAudioMuted, playerAudioVolume, togglePlayerAudioMute };

export function PlayerAudioControls(props: {
  scope: "live" | "iptv" | "recording" | "video";
  onOpenChange?: (open: boolean) => void;
}) {
  const mobile = !platform.desktop;
  const open = signal(false);
  let disposed = false;
  let reportedOpen = false;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const reportOpen = (open: boolean) => {
    if (disposed || reportedOpen === open) return;
    reportedOpen = open;
    props.onOpenChange?.(open);
  };

  const clearOpenTimer = () => {
    if (openTimer === undefined) return;
    clearTimeout(openTimer);
    openTimer = undefined;
  };

  const clearCloseTimer = () => {
    if (closeTimer === undefined) return;
    clearTimeout(closeTimer);
    closeTimer = undefined;
  };

  const setMenuOpen = (next: boolean) => {
    if (disposed || open() === next) return;
    open.set(next);
  };

  const openNow = () => {
    clearOpenTimer();
    clearCloseTimer();
    setMenuOpen(true);
  };

  const scheduleOpen = () => {
    clearCloseTimer();
    if (open() || openTimer !== undefined) return;
    openTimer = setTimeout(() => {
      openTimer = undefined;
      setMenuOpen(true);
    }, 200);
  };

  const scheduleClose = () => {
    clearOpenTimer();
    if (!open() || closeTimer !== undefined) return;
    closeTimer = setTimeout(() => {
      closeTimer = undefined;
      setMenuOpen(false);
    }, 100);
  };

  cleanup(() => {
    disposed = true;
    clearOpenTimer();
    clearCloseTimer();
    if (!reportedOpen) return;
    reportedOpen = false;
    props.onOpenChange?.(false);
  });

  const toggleLabel = () => (playerAudioMuted() ? "取消静音" : "静音");
  const toggleHint = () => {
    const restoreVolume = playerAudioRestoreVolumePercent();
    if (playerAudioMuted()) return `恢复 ${restoreVolume}% 音量`;
    return `将音量设为静音，再次点击恢复 ${restoreVolume}%`;
  };
  const volumeLabel = () =>
    playerAudioMuted()
      ? "音量，已静音"
      : `音量 ${playerAudioVolumePercent()}%`;
  const scopeLabel = () => ({ live: "直播", iptv: "频道", recording: "回放", video: "视频" })[props.scope];

  return (
    <View
      testID={`${props.scope}-audio-controls`}
      class="flex-row items-center"
      accessibilityLabel={`${scopeLabel()}音量控制`}
      onMouseEnter={scheduleOpen}
      onMouseLeave={scheduleClose}
      onFocusIn={mobile ? undefined : openNow}
      onFocusOut={mobile ? undefined : scheduleClose}
    >
      <MediaPopover
        open={open()}
        placement="top"
        align="center"
        offset={10.8}
        margin={8}
        radiusClass="rounded-full"
        popupClass={mobile ? "w-16 px-1 py-2" : "w-[30.8px] px-0 py-[10.8px]"}
        onOpenChange={({ open: next, reason }) => {
          if (reason === "triggerPress") {
            if (mobile) setMenuOpen(next);
            else togglePlayerAudioMute();
            return;
          }
          setMenuOpen(next);
        }}
        onOpen={() => reportOpen(true)}
        onClose={() => reportOpen(false)}
        trigger={
          <Button
            variant="media"
            size="media"
            accessibilityLabel={volumeLabel()}
            accessibilityHint={toggleHint()}
            testID={`${props.scope}-volume-toggle`}
          >
            <SwapIcon
              name={playerAudioMuted() ? "volume-x" : "volume-2"}
              size={mediaIconSize()}
              tone="media"
            />
          </Button>
        }
      >
        <View
          class="flex-col items-center"
          onMouseEnter={openNow}
          onMouseLeave={scheduleClose}
          onFocusIn={mobile ? undefined : openNow}
          onFocusOut={mobile ? undefined : scheduleClose}
        >
          <Slider
            value={playerAudioVolumePercent()}
            min={MIN_VOLUME}
            max={MAX_VOLUME}
            step={VOLUME_STEP}
            axis="vertical"
            onChange={({ value }) => {
              if (typeof value === "number") setPlayerAudioVolume(value);
            }}
            accessibilityLabel={`${scopeLabel()}音量`}
            testID={`${props.scope}-audio-volume`}
            class={mobile ? "h-20 w-12" : "h-[64.8px] w-[28.8px]"}
            trackClass="h-full w-full cursor-pointer items-center py-1.5"
            indicatorClass="h-full w-1.5 rounded-full bg-media-controls-foreground/20"
            rangeClass="rounded-full bg-media-controls-foreground"
            thumbClass={`size-[10.8px] rounded-full border border-media-controls-foreground/20 bg-media-controls-foreground shadow-sm hover:bg-media-controls-foreground active:bg-media-controls-foreground focus-visible:ring-2 focus-visible:ring-ring ${colorMotion}`}
          />
          <If when={mobile}>
            <Button
              variant="media"
              size="media"
              accessibilityLabel={toggleLabel()}
              accessibilityHint={toggleHint()}
              onPress={togglePlayerAudioMute}
            >
              <SwapIcon name={playerAudioMuted() ? "volume-x" : "volume-2"} size={mediaIconSize()} tone="media" />
            </Button>
          </If>
        </View>
      </MediaPopover>
    </View>
  );
}
