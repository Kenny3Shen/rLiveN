import type { DanmakuAppearance } from "rlive-native";
import { isMobile } from "../shell/device";

export function defaultDanmakuAppearance(mobile: boolean): DanmakuAppearance {
  return {
    opacity: 0.8,
    fontSize: mobile ? 12 : 20,
    speed: 100,
    area: 0.25,
    fontStroke: mobile ? 1 : 0,
  };
}

export const DEFAULT_DANMAKU_APPEARANCE = defaultDanmakuAppearance(isMobile);
