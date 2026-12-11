import { Overlay, signal, split, windowSize, type Bounds, type ViewStyle } from "nsh";
import { Menu, Popover, type MenuProps, type PopoverProps } from "nsh/base";
import { currentWindow } from "nsh/desktop";

const glassClass = "border border-media-controls-foreground/16 bg-media-popover-glass";
const glassStyle: ViewStyle = {
  backdropFilter: "blur(14px) saturate(140%)",
  boxShadow: [
    { x: 0, y: 8, blur: 32, color: "#00000066" },
    { x: 0, y: 1, blur: 0, color: "#ffffff1a", inset: true },
  ],
};

type MediaPopupProps = {
  radiusClass: string;
};

type PopupLifecycle = Pick<PopoverProps, "onPosition" | "onClose">;

function createMediaPopup(props: MediaPopupProps & PopupLifecycle) {
  const hostWindow = currentWindow();
  const bounds = signal<Bounds | null>(null);
  const fitsWindow = () => {
    const frame = bounds();
    if (!frame) return false;
    const { width, height } = hostWindow.state()?.contentBounds.size ?? windowSize();
    return frame.origin.x >= 0 && frame.origin.y >= 0
      && frame.origin.x + frame.size.width <= width
      && frame.origin.y + frame.size.height <= height;
  };

  const popupClass = (layout: string | null | undefined) =>
    `${layout ?? ""} ${props.radiusClass} border text-media-controls-foreground ${fitsWindow() ? "border-transparent bg-transparent" : "border-media-controls-foreground/16 bg-media-popover shadow-lg"}`;

  const onPosition: NonNullable<PopoverProps["onPosition"]> = (event) => {
    bounds.set(event.bounds);
    props.onPosition?.(event);
  };

  const onClose = () => {
    bounds.set(null);
    props.onClose?.();
  };

  const Glass = () => (
    <Overlay
      class={`${props.radiusClass} ${glassClass}`}
      style={{
        ...glassStyle,
        display: fitsWindow() ? "flex" : "none",
        top: bounds()?.origin.y ?? 0,
        left: bounds()?.origin.x ?? 0,
        width: bounds()?.size.width ?? 0,
        height: bounds()?.size.height ?? 0,
        pointerEvents: "none",
      }}
      accessibilityElementsHidden
    />
  );

  return { popupClass, onPosition, onClose, Glass };
}

export function MediaPopover(props: PopoverProps & MediaPopupProps) {
  const [surface, native] = split(props, ["radiusClass", "popupClass", "onClose", "onPosition"]);
  const { Glass, popupClass, onClose, onPosition } = createMediaPopup(surface);
  return (
    <>
      <Glass />
      <Popover {...native} popupClass={popupClass(surface.popupClass)} onPosition={onPosition} onClose={onClose} />
    </>
  );
}

export function MediaMenu(props: MenuProps & MediaPopupProps) {
  const [surface, native] = split(props, ["radiusClass", "popupClass", "onClose", "onPosition"]);
  const { Glass, popupClass, onClose, onPosition } = createMediaPopup(surface);
  return (
    <>
      <Glass />
      <Menu {...native} popupClass={popupClass(surface.popupClass)} onPosition={onPosition} onClose={onClose} />
    </>
  );
}
