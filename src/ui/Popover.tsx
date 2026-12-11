import { reduceMotion, split } from "nsh";
import { Popover as BasePopover, type PopoverProps } from "nsh/base";
import { popupMotion } from "./motion";

type AppPopoverProps = Omit<PopoverProps, "popupClass" | "popupStartingClass" | "popupEndingClass"> & {
  variant?: "plain" | "inset";
};

export function Popover(props: AppPopoverProps) {
  const [own, native] = split(props, ["variant"]);
  return (
    <BasePopover
      {...native}
      popupClass={`rounded-(--radius) border border-border bg-popover shadow-lg ${own.variant === "inset" ? "p-2" : "overflow-hidden"} ${popupMotion}`}
      popupStartingClass={reduceMotion() ? undefined : "opacity-0"}
      popupEndingClass={reduceMotion() ? undefined : "opacity-0"}
    />
  );
}
