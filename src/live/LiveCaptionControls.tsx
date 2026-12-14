import { signal, View, type ViewRef } from "nsh";
import { Button, SwapIcon } from "../ui";
import { MediaHoverMenu, MediaMenuOption } from "../ui/MediaPopup";
import type { LiveCaptionSession } from "./liveCaptionSession";

export function LiveCaptionControls(props: {
  session: LiveCaptionSession;
  disabled: boolean;
  testID: string;
  onToggle: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  const menuOpen = signal(false);
  let trigger: ViewRef | null = null;

  return (
    <View class="relative">
    <MediaHoverMenu
      presentation="popover"
      placement="top"
      align="end"
      offset={6}
      margin={8}
      radiusClass="rounded-xl"
      popupClass="w-72 p-1.5"
      accessibilityLabel="语音字幕菜单"
      onCancel={() => trigger?.focus()}
      onOpenChange={({ open }) => {
        menuOpen.set(open);
        props.onOpenChange(open);
      }}
      trigger={(events) => (
        <Button variant="media" size="media" accessibilityLabel="语音字幕"
          {...events}
          viewRef={(node) => { trigger = node; }}
          accessibilityHint="选择关闭字幕或使用本地字幕"
          selected={props.session.enabled()} testID={props.testID}
          class={menuOpen() ? "bg-media-control-hover" : undefined}>
          <SwapIcon name={props.session.enabled() ? "captions" : "captions-off"} size={24} tone="media" />
        </Button>
      )}
    >
      <MediaMenuOption label="关闭字幕" checked={!props.session.enabled()}
        testID={`${props.testID}-off`} onSelect={() => { if (props.session.enabled()) props.onToggle(); }} />
      <MediaMenuOption label="字幕（本地）" checked={props.session.enabled()}
        disabled={props.disabled && !props.session.enabled()} testID={`${props.testID}-local`}
        onSelect={() => { if (!props.session.enabled()) props.onToggle(); }} />
    </MediaHoverMenu>
    </View>
  );
}
