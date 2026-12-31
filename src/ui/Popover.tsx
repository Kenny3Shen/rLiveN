import { reduceMotion, signal, split, type Placement } from "nsh";
import { Popover as BasePopover, type PopoverProps } from "nsh/base";
import { anchoredMotion } from "./overlayMotion";
import { popupClass } from "./styles";

type AppPopoverProps = Omit<PopoverProps, "popupClass" | "popupStartingClass" | "popupEndingClass"> & {
  variant?: "plain" | "inset";
};

export function Popover(props: AppPopoverProps) {
  const [own, native] = split(props, ["variant", "popupStyle", "popupStartingStyle", "popupEndingStyle"]);
  const placed = signal<Placement | null>(null);
  const placement = () => placed() ?? props.placement ?? "bottom";
  const motion = () => anchoredMotion(placement(), props.align ?? "center");
  return (
    <BasePopover
      {...native}
      popupClass={`${popupClass} ${own.variant === "inset" ? "p-2" : "overflow-hidden"}`}
      popupStyle={[own.popupStyle, motion().style]}
      popupStartingStyle={reduceMotion() ? own.popupStartingStyle : [own.popupStartingStyle, motion().startingStyle]}
      popupEndingStyle={reduceMotion() ? own.popupEndingStyle : [own.popupEndingStyle, motion().endingStyle]}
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
