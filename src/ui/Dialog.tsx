import { reduceMotion, split } from "nsh";
import { Dialog as BaseDialog, type DialogProps } from "nsh/base";
import { isMobile } from "../shell/device";
import { backdropClass, popupClass } from "./styles";

export type { DialogProps, DialogChangeReason } from "nsh/base";

/** 居中短表单或决策弹窗；原生负责模态焦点、关闭策略与生命周期。 */
export function Dialog(props: DialogProps) {
  const [own, native] = split(props, ["class", "backdropClass", "animation"]);
  return (
    <BaseDialog
      {...native}
      animation={reduceMotion() ? "none" : own.animation ?? (isMobile ? "slide" : "fade")}
      class={`${popupClass} ${own.class ?? ""}`}
      backdropClass={`${backdropClass} ${own.backdropClass ?? ""}`}
    />
  );
}
