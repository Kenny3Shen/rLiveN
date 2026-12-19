import { reduceMotion, signal, split, type Placement } from "nsh";
import {
  Menu as BaseMenu, MenuItem as BaseMenuItem, MenuSeparator as BaseMenuSeparator,
  type MenuProps, type MenuItemProps, type MenuSeparatorProps,
} from "nsh/base";
import { Icon } from "./Icon";
import { colorMotion } from "./motion";
import { anchoredMotion } from "./overlayMotion";
import { backdropClass, disabledClass, focusClass, grabberClass, optionClass, popupClass } from "./styles";

export type { MenuProps, MenuItemProps, MenuSeparatorProps } from "nsh/base";
export { Submenu, type SubmenuProps } from "nsh/base";

/** 命令菜单；定位、子菜单继承、键盘、关闭及焦点归还均由原生负责。 */
export function Menu(props: MenuProps) {
  const [own, native] = split(props, [
    "popupClass", "popupStartingClass", "popupEndingClass",
    "popupStyle", "popupStartingStyle", "popupEndingStyle",
    "backdropClass", "grabberClass",
  ]);
  const placed = signal<Placement | null>(null);
  const placement = () => placed() ?? props.placement ?? "bottom";
  const motion = () => anchoredMotion(placement(), props.align ?? "start");
  const usesSheet = () => props.presentation === "sheet";
  return (
    <BaseMenu
      {...native}
      popupClass={`${popupClass} min-w-40 p-1 ${own.popupClass ?? ""}`}
      popupStyle={usesSheet() ? own.popupStyle : [own.popupStyle, motion().style]}
      popupStartingClass={own.popupStartingClass}
      popupStartingStyle={usesSheet() || reduceMotion() ? own.popupStartingStyle : [own.popupStartingStyle, motion().startingStyle]}
      popupEndingClass={own.popupEndingClass}
      popupEndingStyle={usesSheet() || reduceMotion() ? own.popupEndingStyle : [own.popupEndingStyle, motion().endingStyle]}
      backdropClass={`${backdropClass} ${own.backdropClass ?? ""}`}
      grabberClass={`${grabberClass} ${focusClass} ${own.grabberClass ?? ""}`}
      onPosition={(event) => {
        placed.set(event.placement);
        props.onPosition?.(event);
      }}
      onClose={() => {
        placed.set(null);
        props.onClose?.();
      }}
    />
  );
}

/** 命令或可勾选菜单项，indicator 内容及样式均可替换。 */
export function MenuItem(props: MenuItemProps) {
  const [own, native] = split(props, ["class", "indicatorClass", "indicator"]);
  return (
    <BaseMenuItem
      {...native}
      class={`group ${optionClass} checked:bg-secondary checked:text-secondary-foreground data-destructive:text-destructive data-destructive:hover:bg-destructive/10 data-destructive:focus:bg-destructive/10 data-destructive:active:bg-destructive/20 ${focusClass} ${disabledClass} ${colorMotion} ${own.class ?? ""}`}
      indicatorClass={`size-4 shrink-0 items-center justify-center opacity-0 checked:opacity-100 ${colorMotion} ${own.indicatorClass ?? ""}`}
      indicator={own.indicator === undefined
        ? props.checked == null ? undefined : <Icon name="check" size={14} tone="popover" />
        : own.indicator}
    />
  );
}

/** 菜单分组的语义分隔线，保留原生 host props。 */
export function MenuSeparator(props: MenuSeparatorProps) {
  const [own, native] = split(props, ["class"]);
  return <BaseMenuSeparator {...native} class={`my-1 h-px bg-border ${own.class ?? ""}`} />;
}
