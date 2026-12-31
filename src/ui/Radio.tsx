import { split, View, type JSX } from "nsh";
import { Radio as BaseRadio, RadioGroup as BaseRadioGroup, type RadioProps, type RadioGroupProps } from "nsh/base";
import { colorMotion, markMotion } from "./motion";
import { disabledClass, fieldSurfaceClass, focusClass } from "./styles";

/** 原生 Radio props，加上 app-owned 圆点指示器的呈现扩展点。 */
export type AppRadioProps = RadioProps & {
  /** 替换默认圆点；children 仍是原生内容槽，可传入 null 省略默认指示器。 */
  indicator?: JSX.Element;
  /** 默认圆环的 class，追加在默认值之后。 */
  indicatorClass?: string;
  /** 默认圆点的 class，追加在默认值之后。 */
  dotClass?: string;
};
export type { RadioProps, RadioGroupProps } from "nsh/base";

/** 单选项；原生 Radio 没有 indicator part，圆环与圆点由 ui 内容组合。 */
export function Radio(props: AppRadioProps) {
  const [own, native] = split(props, ["class", "children", "indicator", "indicatorClass", "dotClass"]);
  return (
    <BaseRadio
      {...native}
      class={`group min-h-8 flex-row items-center gap-2 rounded-lg px-2 py-1 text-sm text-foreground hover:bg-interactive-hover active:bg-interactive-pressed ${focusClass} ${disabledClass} ${colorMotion} ${own.class ?? ""}`}
    >
      {own.indicator !== undefined ? own.indicator : (
        <View accessible={false} class={`size-4 shrink-0 items-center justify-center rounded-full ${fieldSurfaceClass} group-checked:border-primary ${colorMotion} ${own.indicatorClass ?? ""}`}>
          <View class={`size-2 rounded-full bg-primary opacity-0 group-checked:opacity-100 ${markMotion} ${own.dotClass ?? ""}`} />
        </View>
      )}
      {own.children}
    </BaseRadio>
  );
}

/** 单选集合；不创建选择状态，axis 仅沿用原生键盘方向语义。 */
export function RadioGroup(props: RadioGroupProps) {
  const [own, native] = split(props, ["class"]);
  return <BaseRadioGroup {...native} class={`${props.axis === "horizontal" ? "flex-row" : "flex-col"} gap-2 ${own.class ?? ""}`} />;
}
