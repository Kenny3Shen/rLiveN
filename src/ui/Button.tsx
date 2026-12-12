import type { ContextMenuEvent, JSX, ViewRef } from "nsh";
import { Text } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { colorMotion, controlMotion } from "./motion";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "row" | "media" | "danger" | "card";
export type ButtonSize = "compact" | "sm" | "md" | "icon" | "iconSm" | "iconXs" | "media" | "mediaCompact" | "fab";

function variantClass(variant: ButtonVariant) {
  switch (variant) {
    case "primary":
      return "bg-primary text-primary-foreground hover:bg-primary/85 active:bg-primary/75";
    case "secondary":
      return "border border-border bg-card text-foreground hover:bg-muted active:bg-muted/80";
    case "danger":
      return "border border-destructive/35 bg-destructive/10 text-destructive hover:bg-destructive/15 active:bg-destructive/20";
    case "ghost":
      return "text-muted-foreground hover:bg-muted/70 hover:text-foreground active:bg-muted active:text-foreground selected:bg-primary/12 selected:text-primary selected:ring-1 selected:ring-primary/15";
    case "row":
      return "border border-transparent text-foreground hover:bg-muted active:bg-muted selected:bg-secondary selected:text-secondary-foreground";
    case "media":
      return "bg-transparent text-media-controls-foreground hover:bg-media-control-hover active:bg-media-control-hover";
    case "card":
      return "bg-transparent focus-visible:ring-inset";
  }
}

function sizeClass(size: ButtonSize) {
  switch (size) {
    case "compact":
      return "h-7 rounded-lg px-2.5";
    case "sm":
      return "min-h-8 rounded-lg px-3";
    case "md":
      return "min-h-9 rounded-lg px-4";
    case "icon":
      return "size-10 rounded-xl p-0";
    case "iconSm":
      return "size-8 rounded-lg p-0";
    case "iconXs":
      return "size-6 rounded-lg p-0";
    case "media":
      return "size-[32.4px] rounded-full p-0";
    case "mediaCompact":
      return "size-7 rounded-md p-0";
    case "fab":
      return "size-11 rounded-full p-0 shadow-md shadow-media-stage/30";
  }
}

function labelClass(variant: ButtonVariant) {
  switch (variant) {
    case "primary":
      return "text-sm font-medium text-primary-foreground";
    case "danger":
      return "text-sm font-medium text-destructive";
    case "media":
      return "text-sm font-medium text-media-controls-foreground";
    case "secondary":
    case "ghost":
    case "row":
    case "card":
      return "text-sm font-medium text-foreground";
  }
}

export function Button(props: {
  children?: JSX.Element;
  label?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  selected?: boolean;
  disabled?: boolean;
  loading?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  tooltip?: JSX.Element;
  class?: string;
  testID?: string;
  viewRef?: (view: ViewRef | null) => void;
  onPress?: () => void;
  onContextMenu?: (event: ContextMenuEvent) => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}) {
  const variant = () => props.variant ?? "secondary";
  const size = () => props.size ?? "md";
  const motion = () => variant() === "card" ? colorMotion : controlMotion;
  return (
    <BaseButton
      ref={(node) => props.viewRef?.(node)}
      class={`flex shrink-0 flex-row items-center justify-center gap-2 outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 ${sizeClass(size())} ${variantClass(variant())} ${motion()} ${props.class ?? ""}`}
      selected={props.selected}
      disabled={!!props.disabled || !!props.loading}
      busy={props.loading}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityHint={props.accessibilityHint}
      tooltip={props.tooltip}
      testID={props.testID}
      onPress={props.onPress}
      onContextMenu={props.onContextMenu}
      onMouseEnter={props.onMouseEnter}
      onMouseLeave={props.onMouseLeave}
    >
      {props.label ? <Text class={labelClass(variant())}>{props.label}</Text> : props.children}
    </BaseButton>
  );
}
