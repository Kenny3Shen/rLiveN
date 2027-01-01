import { computed, type ViewRef } from "nsh";
import { Button, Icon, mediaIconSize } from "../ui";
import { MediaHoverMenu, MediaMenuHeading, MediaMenuOption, MediaMenuSeparator } from "../ui/MediaPopup";
import type { LiveRoomSession } from "./types";

function lineBadge(source: LiveRoomSession["sources"][number]) {
  if (source.flvDirect || source.protocol === "flv") return "FLV";
  if (source.hlsFormat === "ts") return "HLS TS";
  if (source.hlsFormat === "fmp4") return "HLS fMP4";
  if (source.protocol === "hls") return "HLS";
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
    const entries = lines.map((line) => ({ ...line, badge: lineBadge(line) }));
    const flv = entries.filter((line) => line.badge === "FLV");
    const hls = [
      ...entries.filter((line) => line.badge === "HLS fMP4"),
      ...entries.filter((line) => line.badge === "HLS TS"),
      ...entries.filter((line) => line.badge === "HLS"),
    ];
    return [
      ...flv.map((line, index) => {
        const name = `线路${index + 1}`;
        if (!line.flvDirect) return { ...line, label: name, accessible: `${name} FLV` };
        return flv.length === 1
          ? { ...line, label: "直连", accessible: "FLV 直连" }
          : { ...line, label: `直连${index + 1}`, accessible: `${name} FLV 直连` };
      }),
      ...hls.map((line, index) => {
        const label = `线路${index + 1}`;
        return { ...line, label, accessible: `${label} ${line.badge}` };
      }),
      ...entries.filter((line) => !line.badge).map((line) => ({ ...line, accessible: line.label })),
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
      popupClass={sources().some((line) => line.badge) ? "w-52 gap-0.5 p-1" : "w-44 gap-0.5 p-1"}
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
              label={source().label}
              badge={source().badge}
              accessibilityLabel={source().accessible}
              checked={source().id === props.session?.selectedSourceId}
              onSelect={() => props.onChooseSource(source().id)}
            />
          )}
        </Each>
      </If>
    </MediaHoverMenu>
  );
}
