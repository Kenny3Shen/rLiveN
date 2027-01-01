import { computed, type ViewRef } from "nsh";
import { Button, Icon, mediaIconSize } from "../ui";
import { MediaHoverMenu, MediaMenuHeading, MediaMenuOption, MediaMenuSeparator } from "../ui/MediaPopup";
import type { LiveRoomSession } from "./types";

function lineBadge(source: LiveRoomSession["sources"][number]) {
  if (source.flvDirect) return "FLV";
  if (source.hlsFormat === "ts") return "HLS TS";
  if (source.hlsFormat === "fmp4") return "HLS fMP4";
  return undefined;
}

export function LivePlaybackSettings(props: {
  session: LiveRoomSession | null;
  open: boolean;
  disabled: boolean;
  onChooseQuality: (value: string) => void;
  onChooseSource: (value: string) => void;
  onOpenChange: (open: boolean) => void;
}) {
  let trigger: ViewRef | null = null;

  const qualities = () => props.session?.qualities ?? [];
  const sources = computed(() => {
    const lines = props.session?.sources ?? [];
    if (!lines.some(lineBadge)) return lines;
    const hls = [
      ...lines.filter((line) => line.hlsFormat === "fmp4"),
      ...lines.filter((line) => line.hlsFormat === "ts"),
    ];
    return [
      ...lines.filter((line) => line.flvDirect),
      ...hls.map((line, index) => ({ ...line, label: `线路${index + 1}` })),
      ...lines.filter((line) => !lineBadge(line)),
    ];
  });
  const disabled = () => props.disabled || (!qualities().length && sources().length < 2);

  return (
    <MediaHoverMenu
      open={props.open}
      disabled={disabled}
      placement="top"
      align="end"
      offset={6}
      margin={8}
      accessibilityLabel="播放设置"
      radiusClass="rounded-xl"
      popupClass={sources().some(lineBadge) ? "w-52 gap-0.5 p-1" : "w-44 gap-0.5 p-1"}
      onCancel={() => trigger?.focus()}
      onOpenChange={({ open }) => props.onOpenChange(open)}
      trigger={(events) => (
        <Button
          {...events}
          variant="media"
          size="media"
          accessibilityLabel="播放设置"
          disabled={disabled()}
          class={props.open ? "bg-media-control-hover" : undefined}
          testID="live-playback-settings"
          viewRef={(node) => { trigger = node; }}
        >
          <Icon name="media-settings" size={mediaIconSize()} tone="media" />
        </Button>
      )}
    >
      <If when={qualities().length > 0}>
        <MediaMenuHeading testID="live-quality-options" label="清晰度" />
        <Each of={qualities()} key={(quality) => quality}>
          {(quality) => <MediaMenuOption size="compact" label={quality()} checked={quality() === props.session?.selectedQuality} onSelect={() => props.onChooseQuality(quality())} />}
        </Each>
      </If>
      <If when={qualities().length > 0 && sources().length > 0}>
        <MediaMenuSeparator />
      </If>
      <If when={sources().length > 0}>
        <MediaMenuHeading testID="live-line-options" label="线路" />
        <Each of={sources()} key={(source) => source.id}>
          {(source) => (
            <MediaMenuOption
              size="compact"
              label={source().flvDirect ? "直连" : source().label}
              badge={lineBadge(source())}
              accessibilityLabel={source().hlsFormat ? `${source().label} ${lineBadge(source())}` : source().label}
              checked={source().id === props.session?.selectedSourceId}
              onSelect={() => props.onChooseSource(source().id)}
            />
          )}
        </Each>
      </If>
    </MediaHoverMenu>
  );
}
