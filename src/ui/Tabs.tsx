import { split } from "nsh";
import { Tab as BaseTab, Tabs as BaseTabs, type TabProps, type TabsProps } from "nsh/base";
import { colorMotion } from "./motion";
import { disabledClass, focusClass } from "./styles";

export type { TabProps, TabsProps } from "nsh/base";

/** 页签组；选择值与内容仍由调用方所有，原生指示底板随选中项移动。 */
export function Tabs(props: TabsProps) {
  const [own, native] = split(props, ["class", "indicatorClass"]);
  return (
    <BaseTabs
      {...native}
      class={`relative min-w-0 ${props.orientation === "vertical" ? "flex-col" : "flex-row"} gap-1 rounded-(--radius) bg-muted p-1 ${own.class ?? ""}`}
      indicatorClass={`${props.orientation === "vertical" ? "inset-x-1" : "inset-y-1"} rounded-lg bg-selection shadow-sm ${own.indicatorClass ?? ""}`}
    />
  );
}

/** 页签项；保留 selected、键盘激活、无障碍描述及原生事件。 */
export function Tab(props: TabProps) {
  const [own, native] = split(props, ["class"]);
  return (
    <BaseTab
      {...native}
      class={`group min-h-8 min-w-0 flex-row items-center justify-center gap-2 rounded-lg px-3 py-1 text-sm font-medium text-muted-foreground hover:bg-interactive-hover hover:text-foreground active:bg-interactive-pressed selected:text-selection-foreground ${focusClass} ${disabledClass} ${colorMotion} ${own.class ?? ""}`}
    />
  );
}
