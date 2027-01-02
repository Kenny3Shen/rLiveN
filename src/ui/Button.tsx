import { platform, split, Text, type ViewRef } from "nsh";
import { Button as BaseButton, type ButtonProps as BaseButtonProps } from "nsh/base";
import { colorMotion, controlMotion, iconMotion } from "./motion";

export type ButtonVariant = "primary" | "commit" | "follow" | "followPlain" | "secondary" | "tinted" | "ghost" | "row" | "media" | "mediaPlain" | "danger" | "card";
export type ButtonSize = "touch" | "touchIcon" | "compact" | "sm" | "md" | "icon" | "iconSm" | "iconXs" | "searchIcon" | "media" | "mediaCompact" | "fab";

function variantClass(variant: ButtonVariant) {
  switch (variant) {
    case "primary":
      return "bg-primary text-primary-foreground hover:bg-primary-hover active:bg-primary-pressed";
    case "commit":
      return "bg-control-active text-control-active-foreground hover:bg-control-active/85 active:bg-control-active/75";
    case "follow":
      return "bg-follow text-follow-foreground hover:bg-follow-hover active:bg-follow-pressed";
    case "followPlain":
      return "bg-transparent text-follow-foreground hover:opacity-85 active:opacity-70";
    case "secondary":
      return "border border-border bg-card text-foreground hover:bg-interactive-hover active:bg-interactive-pressed";
    case "tinted":
      return "bg-selection text-selection-foreground hover:bg-primary/20 active:bg-primary/30";
    case "danger":
      return "border border-destructive/35 bg-destructive/10 text-destructive hover:bg-destructive/15 active:bg-destructive/20";
    case "ghost":
      return "text-muted-foreground hover:bg-interactive-hover hover:text-foreground active:bg-interactive-pressed active:text-foreground selected:bg-selection selected:text-selection-foreground";
    case "row":
      return "border border-transparent text-foreground hover:bg-interactive-hover active:bg-interactive-pressed selected:bg-selection selected:text-selection-foreground";
    case "media":
      return "bg-transparent text-media-controls-foreground hover:bg-media-control-hover active:bg-media-controls-foreground/25";
    case "mediaPlain":
      return "bg-transparent text-media-controls-foreground drop-shadow-sm drop-shadow-media-title-shadow hover:opacity-85 active:opacity-70";
    case "card":
      return "bg-transparent focus-visible:ring-inset";
  }
}

function sizeClass(size: ButtonSize) {
  switch (size) {
    case "touch":
      return "min-h-12 min-w-12 rounded-(--radius) px-4";
    case "touchIcon":
      return "size-12 rounded-(--radius) p-0";
    case "compact":
      return platform.desktop ? "h-7 rounded-lg px-2.5" : "h-8 rounded-lg px-2.5";
    case "sm":
      return platform.desktop ? "min-h-8 rounded-lg px-3" : "min-h-9 rounded-lg px-3";
    case "md":
      return platform.desktop ? "min-h-9 rounded-lg px-4" : "min-h-10 rounded-lg px-4";
    case "icon":
      return platform.desktop ? "size-10 rounded-xl p-0" : "size-10 rounded-xl p-0";
    case "iconSm":
      return platform.desktop ? "size-8 rounded-lg p-0" : "size-9 rounded-lg p-0";
    case "iconXs":
      return "size-6 rounded-lg p-0";
    case "searchIcon":
      return "h-8 w-10 rounded-lg p-0";
    case "media":
      return platform.desktop ? "size-[32.4px] rounded-full p-0" : "size-9 rounded-full p-0";
    case "mediaCompact":
      return platform.desktop ? "size-7 rounded-md p-0" : "size-8 rounded-md p-0";
    case "fab":
      return platform.desktop ? "size-11 rounded-full p-0 shadow-md shadow-media-stage/30" : "size-12 rounded-full p-0 shadow-md shadow-media-stage/30";
  }
}

function mobileHitSlop(size: ButtonSize) {
  switch (size) {
    case "touch":
    case "touchIcon":
      return 0;
    case "compact":
      return { top: 8, bottom: 8, left: 4, right: 4 };
    case "sm":
      return { top: 6, bottom: 6, left: 4, right: 4 };
    case "md":
      return { top: 4, bottom: 4, left: 2, right: 2 };
    case "icon":
      return 4;
    case "iconSm":
      return 6;
    case "iconXs":
      return 12;
    case "searchIcon":
      return { top: 8, bottom: 8, left: 4, right: 4 };
    case "media":
      return 6;
    case "mediaCompact":
      return 8;
    case "fab":
      return 0;
  }
}

function labelColor(variant: ButtonVariant) {
  switch (variant) {
    case "primary":
      return "text-primary-foreground";
    case "commit":
      return "text-control-active-foreground";
    case "follow":
    case "followPlain":
      return "text-follow-foreground";
    case "danger":
      return "text-destructive";
    case "tinted":
      return "text-selection-foreground";
    case "media":
    case "mediaPlain":
      return "text-media-controls-foreground";
    case "secondary":
    case "ghost":
    case "row":
    case "card":
      return "text-foreground";
  }
}

/** 完整原生 Button props，加上应用已有的外观、文字及加载 API。 */
export type ButtonProps = BaseButtonProps & {
  /** 简单文字内容，非空时优先于 children。 */
  label?: string;
  /** 应用语义外观，默认 secondary。 */
  variant?: ButtonVariant;
  /** 应用尺寸，默认 md。 */
  size?: ButtonSize;
  /** 加载时合并 busy 与 disabled，不丢弃原生 busy。 */
  loading?: boolean;
  /** 兼容现有调用；同时传入原生 ref 时，以原生 ref 为准。 */
  viewRef?: (view: ViewRef | null) => void;
};

/** 应用按钮外观；未接管的原生 props/events 保持响应式透传。 */
export function Button(props: ButtonProps) {
  const [own, native] = split(props, ["label", "variant", "size", "loading", "viewRef", "class", "children"]);
  const variant = () => own.variant ?? "secondary";
  const size = () => own.size ?? "md";
  const motion = () => {
    if (variant() === "row" || variant() === "card") return colorMotion;
    return size() === "compact" || size() === "sm" || size() === "md" || size() === "touch" ? controlMotion : iconMotion;
  };
  return (
    <BaseButton
      {...native}
      ref={native.ref ?? own.viewRef}
      hitSlop={native.hitSlop ?? (platform.desktop ? undefined : mobileHitSlop(size()))}
      class={`flex shrink-0 flex-row items-center justify-center gap-2 outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 ${sizeClass(size())} ${variantClass(variant())} ${motion()} ${own.class ?? ""}`}
      disabled={own.loading ? true : native.disabled}
      busy={own.loading ? true : native.busy}
    >
      {own.label ? <Text class={`${size() === "touch" ? "text-base" : "text-sm"} font-medium ${labelColor(variant())}`}>{own.label}</Text> : own.children}
    </BaseButton>
  );
}
