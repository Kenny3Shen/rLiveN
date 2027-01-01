import { effect, platform } from "nsh";
import { BackHandler } from "nsh/mobile";

export function bindPlayerBackHandler(back: () => void, popupOpen: () => boolean, active?: () => boolean) {
  if (platform.os !== "android") return;
  effect(() => {
    if (active && !active()) return;
    return BackHandler.on("press", () => {
      if (popupOpen()) return false;
      back();
      return true;
    });
  });
}
