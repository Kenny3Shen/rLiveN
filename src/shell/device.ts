import { platform } from "nsh";

/** Android 与 iOS 使用原生系统页签；Windows 等桌面目标保持现有外壳。 */
export const isMobile = platform.os === "android" || platform.os === "ios";

export const mobileTouchTarget = 48;
