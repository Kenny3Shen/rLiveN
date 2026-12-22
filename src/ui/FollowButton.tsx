import { platform } from "nsh";
import { Button } from "./Button";
import { SwapIcon } from "./Icon";
import { mediaIconSize } from "./IconButton";
import { spinMotion } from "./motion";
import { TooltipHint } from "./Tooltip";

export function FollowButton(props: {
  label: string;
  followed: boolean;
  disabled?: boolean;
  busy?: boolean;
  hint?: string;
  size: "sidebar" | "card" | "media";
  testID: string;
  class?: string;
  onPress: () => void;
}) {
  const media = () => props.size === "media";
  return (
    <Button
      variant="followPlain"
      size={media() ? "media" : "iconSm"}
      class={`${props.size === "sidebar" && platform.desktop ? "size-7" : ""} ${props.class ?? ""}`}
      selected={props.followed}
      disabled={props.disabled}
      loading={props.busy}
      accessibilityLabel={props.label}
      accessibilityHint={props.hint}
      tooltip={<TooltipHint label={props.label} placement={media() ? "bottom" : "left"} />}
      testID={props.testID}
      onPress={props.onPress}
    >
      <SwapIcon
        name={props.busy ? "loader-circle" : props.followed ? "heart-filled" : "follow"}
        size={media() ? mediaIconSize() : 16}
        tone="follow-foreground"
        class={props.busy ? spinMotion : undefined}
      />
    </Button>
  );
}
