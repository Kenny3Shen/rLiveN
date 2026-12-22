import { split } from "nsh";
import { Slider as BaseSlider, type SliderProps } from "nsh/base";
import { colorMotion } from "./motion";
import { disabledClass, focusClass } from "./styles";

export type { SliderProps, SliderValue, SliderScale, SliderThumbContext } from "nsh/base";

/** 数值或范围滑条；不缓动数值与位置，拖动及释放事件由原生完整透传。 */
export function Slider(props: SliderProps) {
  const [own, native] = split(props, ["class", "trackClass", "indicatorClass", "rangeClass", "thumbClass"]);
  const vertical = () => props.axis === "vertical";
  return (
    <BaseSlider
      {...native}
      class={`min-w-0 gap-2 text-sm text-foreground ${disabledClass} ${own.class ?? ""}`}
      trackClass={`${vertical() ? "h-32 w-6 items-center py-2" : "h-6 w-full justify-center px-2"} ${own.trackClass ?? ""}`}
      indicatorClass={`${vertical() ? "h-full w-1" : "h-1"} rounded-full bg-input ${own.indicatorClass ?? ""}`}
      rangeClass={`rounded-full bg-control-range ${own.rangeClass ?? ""}`}
      thumbClass={`size-3 rounded-full border border-primary bg-primary-foreground hover:bg-secondary active:bg-secondary ${focusClass} ${colorMotion} ${own.thumbClass ?? ""}`}
    />
  );
}
