import { reduceMotion, split } from "nsh";
import { Popover as BasePopover, type PopoverProps } from "nsh/base";
import { popupMotion } from "./motion";

type AppPopoverProps = Omit<PopoverProps, "popupClass" | "popupStartingClass" | "popupEndingClass"> & {
  variant?: "plain" | "inset" | "media";
};

export function Popover(props: AppPopoverProps) {
  const [own, native] = split(props, ["variant"]);
  const surface = () => own.variant === "media"
    ? "overflow-hidden rounded-(--radius) border border-media-controls-foreground/15 bg-media-popover-glass p-2 shadow-xl backdrop-blur-[14px]"
    : `rounded-(--radius) border border-border bg-popover shadow-lg ${own.variant === "inset" ? "p-2" : "overflow-hidden"}`;
  return (
    <BasePopover
      {...native}
      popupClass={`${surface()} ${popupMotion}`}
      popupStartingClass={reduceMotion() ? undefined : "opacity-0"}
      popupEndingClass={reduceMotion() ? undefined : "opacity-0"}
    />
  );
}
