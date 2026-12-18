import { reduceMotion, signal, split, Text, View } from "nsh";
import { Select as BaseSelect, type SelectProps } from "nsh/base";
import { Icon } from "./Icon";
import { colorMotion } from "./motion";
import { anchoredMotion } from "./overlayMotion";
import { backdropClass, disabledClass, fieldClass, focusClass, optionClass, popupClass } from "./styles";
import { isMobile } from "../shell/device";

/** 原生 Select props，加上默认字段 trigger 的 class 扩展点。 */
export type AppSelectProps = SelectProps & {
  highlighted?: boolean;
  /** 仅样式化默认 trigger；自定义 trigger 使用自己的 class/style。 */
  triggerClass?: string;
};
export type { SelectProps, SelectItem, SelectEntry, SelectGroup } from "nsh/base";

/** 单值选择；原生负责弹层、搜索、键盘与焦点，默认 trigger 跟随原生选择。 */
export function Select(props: AppSelectProps) {
  const [own, native] = split(props, [
    "class", "trigger", "triggerClass", "popupClass", "popupStartingClass", "popupEndingClass",
    "popupStyle", "popupStartingStyle", "popupEndingStyle",
    "backdropClass", "listClass", "itemClass", "groupClass", "searchClass", "clearButtonClass",
    "clearButton", "onChange", "highlighted",
  ]);
  // 只镜像非受控值以显示标题；不接管 BaseSelect 的选择状态。
  const initialValue = signal(props.defaultValue ?? null);
  const value = () => props.value === undefined ? initialValue() : props.value;
  const title = () => props.items?.find((item) => item.value === value())?.title ?? props.placeholder ?? "";
  const motion = () => anchoredMotion(native.placement ?? "bottom", native.align ?? "start");
  return (
    <BaseSelect
      {...native}
      class={`relative min-w-0 ${own.class ?? ""}`}
      popupClass={`${popupClass} p-1 ${own.popupClass ?? ""}`}
      popupStyle={[own.popupStyle, motion().style]}
      popupStartingClass={own.popupStartingClass}
      popupStartingStyle={reduceMotion() ? own.popupStartingStyle : [own.popupStartingStyle, motion().startingStyle]}
      popupEndingClass={own.popupEndingClass}
      popupEndingStyle={reduceMotion() ? own.popupEndingStyle : [own.popupEndingStyle, motion().endingStyle]}
      backdropClass={`${backdropClass} ${own.backdropClass ?? ""}`}
      listClass={`min-h-0 ${own.listClass ?? ""}`}
      itemClass={`${optionClass} selected:bg-secondary selected:text-secondary-foreground selected:font-medium ${focusClass} ${disabledClass} ${colorMotion} ${own.itemClass ?? ""}`}
      groupClass={`px-3 py-1 text-xs font-medium text-muted-foreground ${own.groupClass ?? ""}`}
      searchClass={`${fieldClass} ${isMobile ? "min-h-12 text-base" : ""} placeholder:text-muted-foreground ${focusClass} ${disabledClass} ${colorMotion} ${own.searchClass ?? ""}`}
      clearButtonClass={`absolute inset-y-0 right-7 w-6 items-center justify-center rounded-md hover:bg-muted active:bg-muted/80 ${focusClass} ${disabledClass} ${colorMotion} ${own.clearButtonClass ?? ""}`}
      clearButton={own.clearButton === undefined ? <Icon name="x" size={14} tone="muted" /> : own.clearButton}
      onChange={(event) => {
        if (props.value === undefined) initialValue.set(event.value);
        own.onChange?.(event);
      }}
      trigger={own.trigger === undefined ? (
        <View class={`${fieldClass} ${isMobile ? "min-h-12 text-base" : ""} flex-row items-center gap-2 hover:bg-muted/50 active:bg-muted aria-expanded:bg-muted ${focusClass} ${disabledClass} ${colorMotion} ${own.highlighted ? "border-primary/50" : ""} ${own.triggerClass ?? ""}`}>
          <Text class={`min-w-0 flex-1 truncate ${value() == null ? "text-muted-foreground" : own.highlighted ? "text-primary" : "text-foreground"}`}>{title()}</Text>
          <If when={props.cleanable && value() != null}><View class="w-6" /></If>
          <Icon name="chevron-down" size={14} tone="muted" />
        </View>
      ) : own.trigger}
    />
  );
}
