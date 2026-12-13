import { split } from "nsh";
import { Sheet as BaseSheet, type SheetProps } from "nsh/base";
import { backdropClass, focusClass, grabberClass, popupClass } from "./styles";

export type { SheetProps, SheetDetent } from "nsh/base";

/** 屏幕边缘辅助面板；保留原生 side、detents、footer 与减少动态效果支持。 */
export function Sheet(props: SheetProps) {
  const [own, native] = split(props, ["popupClass", "backdropClass", "grabberClass", "footerClass"]);
  const sideClass = () => {
    switch (props.side ?? "bottom") {
      case "left": return "w-96 max-w-full rounded-l-none";
      case "right": return "w-96 max-w-full rounded-r-none";
      case "top": return "max-h-full rounded-t-none";
      case "bottom": return "max-h-full rounded-b-none";
    }
  };
  return (
    <BaseSheet
      {...native}
      popupClass={`${popupClass} ${sideClass()} ${own.popupClass ?? ""}`}
      backdropClass={`${backdropClass} ${own.backdropClass ?? ""}`}
      grabberClass={`${grabberClass} ${focusClass} ${own.grabberClass ?? ""}`}
      footerClass={`gap-2 border-t border-border pt-3 ${own.footerClass ?? ""}`}
    />
  );
}
