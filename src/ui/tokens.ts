import { token } from "nsh";
import theme from "../../theme.json";

export const liveContentTextStyle = { fontFamily: theme.cssVars.theme["font-live-content"] };

/** Dimensions shared by the Windows shell and its controls. */
export const layout = {
  sidebarWidth: 68,
  titleBarHeight: 36,
  navItemSize: 52,
  navItemGap: 8,
  navIconSize: 20,
  appearanceButtonSize: 32,
} as const;

const iconToneTokens = {
  foreground: "foreground",
  muted: "muted-foreground",
  primary: "primary",
  accent: "accent",
  "primary-foreground": "primary-foreground",
  "control-active-foreground": "control-active-foreground",
  "follow-foreground": "follow-foreground",
  destructive: "destructive",
  success: "success",
  media: "media-controls-foreground",
  "media-inverse": "media-stage",
  "media-heat": "media-heat",
  popover: "popover-foreground",
  sidebar: "sidebar-foreground",
  "selection-foreground": "selection-foreground",
} as const;

export type IconTone = keyof typeof iconToneTokens;

/** Resolves an icon tone through the active NSH theme. */
export function iconToneColor(tone: IconTone) {
  return token(iconToneTokens[tone]);
}
