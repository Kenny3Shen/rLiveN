import { fontScale, platform } from "nsh";
import { isMobile } from "../shell/device";

export const browseWidthClass = isMobile ? "mx-auto w-full max-w-[1600px]" : "w-full";
export const coverTitleClass = "text-(length:--text-cover-title) font-medium leading-snug";
export const coverTitleHeight = () => isMobile ? 2 * Math.ceil(18 * fontScale()) : undefined;
export const listCardTitleClass = isMobile ? coverTitleClass : "text-sm font-medium";
export const cardMetaClass = isMobile ? "text-xs" : "text-[11px]";

/** 共享键盘焦点；调用方以同名状态 class 覆盖默认值。 */
export const focusClass = "outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** 原生 disabled 状态负责阻止交互，这里只统一视觉反馈。 */
export const disabledClass = "disabled:opacity-40";

/** 输入框及默认 Select trigger 的字段外观。 */
export const fieldClass =
  "min-h-8 min-w-0 rounded-(--radius) border border-input bg-background px-3 py-1 text-sm text-foreground focus:border-ring";

/** 锚定浮层共用的语义表面，不约束原生定位与宽度。 */
export const popupClass =
  "rounded-(--radius) border border-border bg-popover text-popover-foreground shadow-lg";

/** 菜单与选项列表的行反馈，不缩放热区。 */
export const optionClass =
  `${platform.desktop ? "min-h-8" : "min-h-12"} flex-row items-center gap-2 rounded-md px-3 py-1.5 text-sm text-popover-foreground hover:bg-muted focus:bg-muted active:bg-muted/80`;

/** 模态遮罩的透明度来自明暗主题共用 token。 */
export const backdropClass = "bg-overlay";

/** Sheet、Select、Menu 可选的原生 grabber。 */
export const grabberClass = "my-2 h-1 w-8 self-center rounded-full bg-muted-foreground/40";
