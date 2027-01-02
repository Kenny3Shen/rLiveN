import { fontScale, platform } from "nsh";
import { isMobile } from "../shell/device";
import { colorMotion } from "./motion";

export const browseWidthClass = isMobile ? "mx-auto w-full max-w-[1600px]" : "w-full";
export const skeletonGridClass = "grid w-full min-h-0 flex-1 auto-rows-max overflow-hidden pl-px pt-px";
export const coverTitleClass = "text-(length:--text-cover-title) font-medium leading-snug";
export const coverTitleHeight = () => isMobile ? 2 * Math.ceil(18 * fontScale()) : undefined;
export const listCardTitleClass = isMobile ? coverTitleClass : "text-sm font-medium";
export const cardMetaClass = isMobile ? "text-xs" : "text-[11px]";

/** 共享键盘焦点；调用方以同名状态 class 覆盖默认值。 */
export const focusClass = "outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** 原生 disabled 状态负责阻止交互，这里只统一视觉反馈。 */
export const disabledClass = "disabled:opacity-40";

export const fieldSurfaceClass = "border border-input bg-field";

export const searchFrameClass =
  `min-w-0 flex-row items-center rounded-(--radius) ${fieldSurfaceClass} focus-within:ring-2 focus-within:ring-ring ${colorMotion}`;

export const browseSearchRowClass =
  `min-w-0 flex-row items-center gap-2 ${isMobile ? "h-10" : ""}`;

export const browseSearchFrameClass =
  `${searchFrameClass} h-8 flex-1 pr-1 ${isMobile ? "gap-2 pl-2" : "gap-1 pl-3"}`;

export const searchHitSlop = isMobile ? { top: 8, bottom: 8 } : undefined;

export const selectTriggerClass =
  `${fieldSurfaceClass} hover:bg-interactive-hover active:bg-interactive-pressed aria-expanded:bg-interactive-hover ${focusClass} ${disabledClass} ${colorMotion}`;

export const filterTriggerClass =
  `${selectTriggerClass} w-full flex-row items-center gap-1.5 rounded-[9.6px] px-2.5 ${isMobile ? "h-12" : "h-7"}`;

const fieldLayoutClass = "min-h-8 min-w-0 rounded-(--radius) px-3 py-1 text-sm text-foreground focus:border-ring";
export const fieldClass = `${fieldLayoutClass} ${fieldSurfaceClass}`;
export const defaultSelectTriggerClass = `${fieldLayoutClass} ${selectTriggerClass} flex-row items-center gap-2`;

/** 锚定浮层共用的语义表面，不约束原生定位与宽度。 */
export const popupSurfaceClass = "border border-popup-border bg-popover text-popover-foreground";
export const popupClass = `rounded-(--radius) ${popupSurfaceClass} shadow-lg`;
export const dialogFooterClass = "flex-row flex-wrap justify-end gap-2 border-t border-border bg-muted/50 p-4";

/** 菜单与选项列表的行反馈，不缩放热区。 */
export const optionClass =
  `${platform.desktop ? "min-h-8" : "min-h-12"} flex-row items-center gap-2 rounded-md px-3 py-1.5 text-sm text-popover-foreground hover:bg-interactive-hover focus:bg-interactive-hover active:bg-interactive-pressed`;

export const selectItemClass =
  `group ${optionClass} selected:bg-selection selected:focus:bg-selection selected:active:bg-primary/25 selected:text-selection-foreground selected:font-medium ${focusClass} ${disabledClass} ${colorMotion}`;

export const backdropClass = "bg-overlay";

/** Sheet、Select、Menu 可选的原生 grabber。 */
export const grabberClass = "my-2 h-1 w-8 self-center rounded-full bg-muted-foreground/40";
