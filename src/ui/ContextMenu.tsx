import { reduceMotion, signal, split, type Placement } from "nsh";
import { ContextMenu as BaseContextMenu, type ContextMenuProps } from "nsh/base";
import { anchoredMotion } from "./overlayMotion";
import { backdropClass, focusClass, grabberClass, popupClass } from "./styles";

export type { ContextMenuProps } from "nsh/base";

export function ContextMenu(props: ContextMenuProps) {
  const [own, native] = split(props, [
    "popupClass", "popupStartingClass", "popupEndingClass",
    "popupStyle", "popupStartingStyle", "popupEndingStyle",
    "backdropClass", "grabberClass",
  ]);
  const placed = signal<Placement | null>(null);
  const motion = () => anchoredMotion(placed() ?? "bottom", "start");
  const usesSheet = () => props.presentation === "sheet";
  return (
    <BaseContextMenu
      {...native}
      popupClass={`${popupClass} min-w-48 p-1 ${own.popupClass ?? ""}`}
      popupStyle={usesSheet() ? own.popupStyle : [own.popupStyle, motion().style]}
      popupStartingClass={own.popupStartingClass}
      popupStartingStyle={usesSheet() || reduceMotion() ? own.popupStartingStyle : [own.popupStartingStyle, motion().startingStyle]}
      popupEndingClass={own.popupEndingClass}
      popupEndingStyle={usesSheet() || reduceMotion() ? own.popupEndingStyle : [own.popupEndingStyle, motion().endingStyle]}
      backdropClass={`${backdropClass} ${own.backdropClass ?? ""}`}
      grabberClass={`${grabberClass} ${focusClass} ${own.grabberClass ?? ""}`}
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
