import { signal, type ViewRef } from "nsh";
import { Button, Icon } from "../ui";
import { MediaHoverMenu, MediaMenuHeading, MediaMenuOption, MediaMenuSeparator } from "../ui/MediaPopup";
import type { LiveRoomSession } from "./types";

export function LivePlaybackSettings(props: {
  session: LiveRoomSession | null;
  disabled: boolean;
  onChooseQuality: (value: string) => void;
  onChooseSource: (value: string) => void;
  onOpenChange?: (open: boolean) => void;
}) {
  const open = signal(false);
  let trigger: ViewRef | null = null;

  const qualities = () => props.session?.qualities ?? [];
  const sources = () => props.session?.sources ?? [];
  const disabled = () => props.disabled || (!qualities().length && sources().length < 2);

  return (
    <MediaHoverMenu
      disabled={disabled}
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
          disabled={disabled()}
          class={open() ? "bg-media-control-hover" : undefined}
          testID="live-playback-settings"
          viewRef={(node) => { trigger = node; }}
        >
          <Icon name="media-settings" size={24} tone="media" />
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
          {(source) => <MediaMenuOption size="compact" label={source().label} checked={source().id === props.session?.selectedSourceId} onSelect={() => props.onChooseSource(source().id)} />}
        </Each>
      </If>
    </MediaHoverMenu>
  );
}
