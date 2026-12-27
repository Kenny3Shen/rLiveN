import { platform, split } from "nsh";
import { Switch as BaseSwitch, type SwitchProps } from "nsh/base";
import { colorMotion, thumbMotion } from "./motion";
import { disabledClass, focusClass } from "./styles";

export type { SwitchProps } from "nsh/base";

/** 即时生效的布尔选择；checked 与 onChange 完整保留原生受控契约。 */
export function Switch(props: SwitchProps) {
  const [own, native] = split(props, ["class", "trackClass", "thumbClass"]);
  return (
    <BaseSwitch
      {...native}
      hitSlop={platform.desktop ? native.hitSlop : 16}
      class={`shrink-0 flex-row items-center gap-2 rounded-(--radius) text-sm text-foreground ${focusClass} ${disabledClass} ${own.class ?? ""}`}
      trackClass={`w-8 shrink-0 rounded-full bg-input p-0.5 hover:bg-muted-foreground/50 active:bg-muted-foreground/60 checked:bg-primary checked:hover:bg-primary-hover checked:active:bg-primary-pressed ${colorMotion} ${own.trackClass ?? ""}`}
      thumbClass={`size-4 rounded-full bg-primary-foreground checked:translate-x-3 ${thumbMotion} ${own.thumbClass ?? ""}`}
    />
  );
}
