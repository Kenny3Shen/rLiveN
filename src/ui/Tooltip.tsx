import { reduceMotion, Text, View } from "nsh";
import { Tooltip } from "nsh/base";
import { colorMotion } from "./motion";
import { anchoredMotion } from "./overlayMotion";

export type TooltipPlacement = "top" | "right" | "bottom" | "left";

/** The app's tooltip bubble, while `Tooltip` keeps the behavior. */
export function TooltipHint(props: {
  label: string;
  placement?: TooltipPlacement;
}) {
  const placement = () => props.placement ?? "top";
  const motion = () => anchoredMotion(placement(), "center");
  return (
    <Tooltip
      placement={placement()}
      align="center"
      delay={350}
      style={motion().style}
      startingStyle={reduceMotion() ? undefined : motion().startingStyle}
      endingStyle={reduceMotion() ? undefined : motion().endingStyle}
    >
      <View
        class={`rounded-md border border-border bg-popover px-2 py-1 shadow-md ${colorMotion}`}
      >
        <Text class="text-xs text-popover-foreground">{props.label}</Text>
      </View>
    </Tooltip>
  );
}
