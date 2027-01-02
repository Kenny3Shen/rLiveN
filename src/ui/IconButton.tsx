import { platform, type ViewRef } from "nsh";
import { Button } from "./Button";
import { Icon, SwapIcon, type IconName, type IconSize } from "./Icon";
import { TooltipHint, type TooltipPlacement } from "./Tooltip";
import type { IconTone } from "./tokens";

export const mediaIconSize = () => (platform.desktop ? 24 : 18) as IconSize;

const iconSizes = { touchIcon: 20, icon: 20, iconSm: 16, iconXs: 16, searchIcon: 16, media: 24, mediaCompact: 16 } as const;

export function IconButton(props: {
  icon: IconName;
  label: string;
  tooltip?: string;
  placement?: TooltipPlacement;
  tone?: IconTone;
  iconSize?: IconSize;
  size?: keyof typeof iconSizes;
  selected?: boolean;
  disabled?: boolean;
  accessibilityHint?: string;
  testID?: string;
  class?: string;
  iconClass?: string;
  swap?: boolean;
  viewRef?: (view: ViewRef | null) => void;
  onPress?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}) {
  const media = () => props.size === "media" || props.size === "mediaCompact";
  const tone = () => {
    if (media()) return props.tone ?? "media";
    if (props.disabled) return "muted";
    if (props.selected) return "primary";
    return props.tone ?? "muted";
  };
  const resolvedIconSize = () => {
    if (props.iconSize !== undefined) return props.iconSize;
    const size = props.size ?? "icon";
    return size === "media" ? mediaIconSize() : iconSizes[size];
  };
  return (
    <Button
      variant={media() ? "media" : "ghost"}
      size={props.size ?? "icon"}
      selected={props.selected}
      disabled={props.disabled}
      accessibilityLabel={props.label}
      accessibilityHint={props.accessibilityHint}
      tooltip={
        <TooltipHint
          label={props.tooltip ?? props.label}
          placement={props.placement ?? (media() ? "top" : "right")}
        />
      }
      testID={props.testID}
      class={props.class}
      viewRef={props.viewRef}
      onPress={props.onPress}
      onMouseEnter={props.onMouseEnter}
      onMouseLeave={props.onMouseLeave}
    >
      <If when={props.swap ?? media()}
        else={<Icon name={props.icon} size={resolvedIconSize()} tone={tone()} class={props.iconClass} />}>
        <SwapIcon name={props.icon} size={resolvedIconSize()} tone={tone()} class={props.iconClass} />
      </If>
    </Button>
  );
}
