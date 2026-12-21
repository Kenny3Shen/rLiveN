import { Text } from "nsh";
import { Button } from "./Button";
import { SwapIcon, type IconName } from "./Icon";

/** 媒体更多操作浮层中共用的图标操作砖。 */
export function MediaActionTile(props: {
  label: string;
  accessibleName: string;
  icon: IconName;
  variant?: "media" | "follow";
  disabled?: boolean;
  selected?: boolean;
  testID: string;
  onPress: () => void;
}) {
  return (
    <Button
      variant={props.variant ?? "media"}
      size="compact"
      disabled={props.disabled}
      selected={props.selected}
      accessibilityLabel={props.accessibleName}
      testID={props.testID}
      class={`h-16 w-full min-w-0 max-w-[120px] flex-col gap-1.5 rounded-xl border border-transparent px-1 py-2.5 ${
        props.variant === "follow" ? "" : "selected:bg-media-controls-foreground/18 selected:text-media-controls-foreground"
      }`}
      onPress={props.onPress}
    >
      <SwapIcon name={props.icon} size={20} tone={props.variant === "follow" ? "follow-foreground" : "media"} />
      <Text class={`max-w-full truncate text-xs leading-4 font-normal ${props.variant === "follow" ? "text-follow-foreground" : "text-media-controls-foreground"}`}>
        {props.label}
      </Text>
    </Button>
  );
}
