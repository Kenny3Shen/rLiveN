import { signal, Text, type ViewRef } from "nsh";
import { MenuItem, MenuSeparator } from "nsh/base";
import { Button, Icon } from "../ui";
import { MediaHoverMenu } from "../ui/MediaPopup";
import { colorMotion } from "../ui/motion";
import type { LiveRoomSession } from "./types";

function PlaybackOption(props: { label: string; selected: boolean; onSelect: () => void }) {
  return (
    <MenuItem
      accessibilityLabel={props.label}
      role="menuitemradio"
      checked={props.selected}
      onSelect={props.onSelect}
      class={`h-7 flex-row items-center justify-between gap-2 rounded-lg px-2.5 checked:bg-media-control-hover hover:bg-media-control-hover focus:bg-media-control-hover focus-visible:ring-2 focus-visible:ring-ring ${colorMotion}`}
    >
      <Text class="min-w-0 flex-1 truncate text-sm font-medium text-media-controls-foreground">{props.label}</Text>
      <If when={props.selected}>
        <Icon name="check" size={14} tone="media" />
      </If>
    </MenuItem>
  );
}

export function LivePlaybackSettings(props: {
  session: LiveRoomSession;
  disabled: boolean;
  onChooseQuality: (value: string) => void;
  onChooseSource: (value: string) => void;
  onOpenChange?: (open: boolean) => void;
}) {
  const open = signal(false);
  let trigger: ViewRef | null = null;

  const qualities = () => props.session.qualities;
  const sources = () => props.session.sources;
  const heading = "px-2.5 py-1 text-xs text-media-controls-foreground/70";

  return (
    <MediaHoverMenu
      disabled={() => props.disabled}
      presentation="popover"
      placement="top"
      align="end"
      offset={6}
      margin={8}
      accessibilityLabel="播放设置"
      radiusClass="rounded-xl"
      popupClass="w-44 gap-0.5 p-1"
      onCancel={() => trigger?.focus()}
      onOpenChange={({ open: next }) => {
        open.set(next);
        props.onOpenChange?.(next);
      }}
      trigger={(events) => (
        <Button
          {...events}
          variant="media"
          size="media"
          accessibilityLabel="播放设置"
          disabled={props.disabled}
          class={open() ? "bg-media-control-hover" : undefined}
          testID="live-playback-settings"
          viewRef={(node) => { trigger = node; }}
        >
          <Icon name="media-settings" size={24} tone="media" />
        </Button>
      )}
    >
      <If when={qualities().length > 0}>
        <Text testID="live-quality-options" role="header" class={heading}>清晰度</Text>
        <Each of={qualities()} key={(quality) => quality}>
          {(quality) => <PlaybackOption label={quality()} selected={quality() === props.session.selectedQuality} onSelect={() => props.onChooseQuality(quality())} />}
        </Each>
      </If>
      <If when={qualities().length > 0 && sources().length > 0}>
        <MenuSeparator class="my-1 h-px bg-media-controls-foreground/15" />
      </If>
      <If when={sources().length > 0}>
        <Text testID="live-line-options" role="header" class={heading}>线路</Text>
        <Each of={sources()} key={(source) => source.id}>
          {(source) => <PlaybackOption label={source().label} selected={source().id === props.session.selectedSourceId} onSelect={() => props.onChooseSource(source().id)} />}
        </Each>
      </If>
    </MediaHoverMenu>
  );
}
