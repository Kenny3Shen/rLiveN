import { reduceMotion, Text, View } from "nsh";
import { Tooltip } from "nsh/base";
import { colorMotion } from "./motion";

export type TooltipPlacement = "top" | "right" | "bottom" | "left";

/** The app's tooltip bubble, while `Tooltip` keeps the behavior. */
export function TooltipHint(props: {
  label: string;
  placement?: TooltipPlacement;
}) {
  return (
    <Tooltip
      placement={props.placement ?? "top"}
      delay={350}
      startingClass={reduceMotion() ? undefined : "opacity-0"}
      endingClass={reduceMotion() ? undefined : "opacity-0"}
    >
      <View
        class={`rounded-md border border-border bg-popover px-2 py-1 shadow-md ${colorMotion}`}
      >
        <Text class="text-xs text-popover-foreground">{props.label}</Text>
      </View>
    </Tooltip>
  );
}
