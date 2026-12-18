import { split } from "nsh";
import { Input as BaseInput, type InputProps } from "nsh/base";
import { colorMotion } from "./motion";
import { disabledClass, fieldClass, focusClass } from "./styles";
import { isMobile } from "../shell/device";

export type { InputProps } from "nsh/base";

/** 原生文本字段；保留输入、选择、提交、粘贴与 ref 契约。 */
export function Input(props: InputProps) {
  const [own, native] = split(props, ["class"]);
  return (
    <BaseInput
      {...native}
      class={`${fieldClass} ${isMobile && !own.class?.includes("min-h-0") ? "min-h-12 text-base" : ""} placeholder:text-muted-foreground ${focusClass} ${disabledClass} ${colorMotion} ${own.class ?? ""}`}
    />
  );
}
