import { reduceMotion, split, Text } from "nsh";
import { Combobox as BaseCombobox, type ComboboxProps } from "nsh/base";
import { isMobile } from "../shell/device";
import { Icon } from "./Icon";
import { anchoredMotion } from "./overlayMotion";
import { popupClass, selectItemClass, selectTriggerClass } from "./styles";

export type { ComboboxProps, ComboboxRef } from "nsh/base";

export function Combobox(props: ComboboxProps) {
  const [own, native] = split(props, [
    "class", "inputClass", "triggerButton", "clearButton", "clearButtonClass",
    "popupClass", "popupStyle", "popupStartingClass", "popupStartingStyle",
    "popupEndingClass", "popupEndingStyle", "itemClass", "empty",
  ]);
  const motion = () => anchoredMotion(native.placement ?? "bottom", native.align ?? "start");
  return (
    <BaseCombobox
      {...native}
      class={`relative min-w-0 flex-row items-center gap-1.5 rounded-(--radius) px-2.5 ${selectTriggerClass} focus-within:ring-2 focus-within:ring-ring ${isMobile ? "min-h-12 text-base" : "h-8 text-sm"} ${own.class ?? ""}`}
      inputClass={`min-w-0 flex-1 bg-transparent p-0 text-foreground placeholder:text-muted-foreground outline-none ${own.inputClass ?? ""}`}
      triggerButton={own.triggerButton ?? (
        <Icon name="chevron-down" size={14} tone="muted" />
      )}
      clearButton={own.clearButton ?? <Icon name="x" size={14} tone="muted" />}
      clearButtonClass={`w-6 shrink-0 items-center justify-center rounded-md hover:bg-interactive-hover active:bg-interactive-pressed disabled:opacity-40 ${own.clearButtonClass ?? ""}`}
      popupClass={`${popupClass} p-1 ${own.popupClass ?? ""}`}
      popupStyle={[own.popupStyle, motion().style]}
      popupStartingClass={own.popupStartingClass}
      popupStartingStyle={reduceMotion() ? own.popupStartingStyle : [own.popupStartingStyle, motion().startingStyle]}
      popupEndingClass={own.popupEndingClass}
      popupEndingStyle={reduceMotion() ? own.popupEndingStyle : [own.popupEndingStyle, motion().endingStyle]}
      itemClass={`${selectItemClass} ${own.itemClass ?? ""}`}
      empty={own.empty ?? <Text class="px-3 py-2 text-sm text-muted-foreground">没有匹配选项</Text>}
    />
  );
}
