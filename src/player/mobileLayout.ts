import { safeArea, signal, windowSize, type PanEvent } from "nsh";
import { isMobile } from "../shell/device";

export function mobilePortrait() {
  return isMobile && windowSize().height >= windowSize().width;
}

export function portraitStageHeight() {
  const { width, height } = windowSize();
  const { top, bottom, left, right } = safeArea();
  return Math.max(0, Math.min((width - left - right) * 9 / 16, (height - top - bottom) * 0.45));
}

export function createPlayerSidebar() {
  const portrait = signal(true);
  const landscape = signal(false);
  const current = () => isMobile && !mobilePortrait() ? landscape : portrait;
  const defaultOpen = () => !isMobile || mobilePortrait();
  return {
    open: () => current()(),
    set: (open: boolean) => current().set(open),
    defaultOpen,
  };
}

export const drawerPan = { activeOffsetX: 18, failOffsetY: 12, direction: "right" } as const;

export function shouldCloseDrawer({ cancelled, translation, velocity }: PanEvent) {
  return !cancelled && translation.x > Math.abs(translation.y) * 1.25 &&
    (translation.x > 40 || (translation.x > drawerPan.activeOffsetX && velocity.x > 650));
}
