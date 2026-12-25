import { reduceMotion, signal, split, type Placement } from "nsh";
import { ContextMenu as BaseContextMenu, type ContextMenuProps } from "nsh/base";
import { menuPopupClass, menuPresentation } from "./Menu";
import { anchoredMotion } from "./overlayMotion";
import { backdropClass, focusClass, grabberClass } from "./styles";

export type { ContextMenuProps } from "nsh/base";

export function ContextMenu(props: ContextMenuProps) {
  const [own, native] = split(props, [
    "presentation", "grabber",
    "popupClass", "popupStartingClass", "popupEndingClass",
    "popupStyle", "popupStartingStyle", "popupEndingStyle",
    "backdropClass", "grabberClass",
  ]);
  const placed = signal<Placement | null>(null);
  const motion = () => anchoredMotion(placed() ?? "bottom", "start");
  const usesSheet = () => (own.presentation ?? menuPresentation) === "sheet";
  return (
    <BaseContextMenu
      {...native}
      presentation={own.presentation ?? menuPresentation}
      grabber={own.grabber ?? usesSheet()}
      popupClass={`${menuPopupClass(usesSheet())} ${own.popupClass ?? ""}`}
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
