import { reduceMotion, signal, split, Text, type Placement } from "nsh";
import {
  Menu as BaseMenu, MenuItem as BaseMenuItem, MenuSeparator as BaseMenuSeparator,
  type MenuProps, type MenuItemProps, type MenuSeparatorProps,
} from "nsh/base";
import { isMobile } from "../shell/device";
import { Icon, type IconName } from "./Icon";
import { colorMotion } from "./motion";
import { anchoredMotion } from "./overlayMotion";
import { backdropClass, disabledClass, focusClass, grabberClass, optionClass, popupClass } from "./styles";

export type { MenuProps, MenuItemProps, MenuSeparatorProps } from "nsh/base";
export { Submenu, type SubmenuProps } from "nsh/base";

export const menuPresentation = isMobile ? "sheet" : "popover";

export function menuPopupClass(sheet: boolean) {
  return sheet
    ? `${popupClass} rounded-t-2xl rounded-b-none p-1 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]`
    : `${popupClass} min-w-48 p-1`;
}

/** 命令菜单；定位、子菜单继承、键盘、关闭及焦点归还均由原生负责。 */
export function Menu(props: MenuProps) {
  const [own, native] = split(props, [
    "presentation", "grabber",
    "popupClass", "popupStartingClass", "popupEndingClass",
    "popupStyle", "popupStartingStyle", "popupEndingStyle",
    "backdropClass", "grabberClass",
  ]);
  const placed = signal<Placement | null>(null);
  const placement = () => placed() ?? props.placement ?? "bottom";
  const motion = () => anchoredMotion(placement(), props.align ?? "start");
  const usesSheet = () => (own.presentation ?? menuPresentation) === "sheet";
  return (
    <BaseMenu
      {...native}
      presentation={own.presentation ?? menuPresentation}
      grabber={own.grabber ?? usesSheet()}
      popupClass={`${menuPopupClass(usesSheet())} ${own.popupClass ?? ""}`}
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
      class={`group ${optionClass} checked:bg-selection checked:focus:bg-selection checked:active:bg-primary/25 checked:text-selection-foreground data-destructive:text-destructive data-destructive:hover:bg-destructive/10 data-destructive:focus:bg-destructive/10 data-destructive:active:bg-destructive/20 ${focusClass} ${disabledClass} ${colorMotion} ${own.class ?? ""}`}
      indicatorClass={`size-4 shrink-0 items-center justify-center opacity-0 checked:opacity-100 ${colorMotion} ${own.indicatorClass ?? ""}`}
      indicator={own.indicator === undefined
        ? props.checked == null ? undefined : <Icon name="check" size={14} tone="popover" />
        : own.indicator}
    />
  );
}

export function ContextMenuItem(props: Pick<MenuItemProps,
  "accessibilityLabel" | "checked" | "destructive" | "disabled" | "onSelect" | "testID"
> & { icon: IconName; label: string; submenu?: boolean }) {
  const [own, native] = split(props, ["icon", "label", "submenu", "accessibilityLabel"]);
  return (
    <MenuItem
      {...native}
      accessibilityLabel={own.accessibilityLabel ?? own.label}
      class="rounded-lg"
      indicator={null}
    >
      <Icon name={own.icon} size={isMobile ? 20 : 16} tone={props.destructive ? "destructive" : "popover"} />
      <Text class={`min-w-0 flex-1 truncate text-left ${isMobile ? "text-base" : "text-sm"} ${props.destructive ? "text-destructive" : "text-popover-foreground group-checked:text-selection-foreground"}`}>
        {own.label}
      </Text>
      <If when={own.submenu}><Icon name="chevron-right" size={16} /></If>
      <If when={props.checked}><Icon name="check" size={16} tone="popover" /></If>
    </MenuItem>
  );
}

/** 菜单分组的语义分隔线，保留原生 host props。 */
export function MenuSeparator(props: MenuSeparatorProps) {
  const [own, native] = split(props, ["class"]);
  return <BaseMenuSeparator {...native} class={`my-1 h-px bg-border ${own.class ?? ""}`} />;
}
