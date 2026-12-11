import type { IconName } from "../ui";

export type ShellDestination = "history" | "iptv" | "follow" | "live" | "settings" | "video" | "multi-room";

export type SidebarNavigationItem = {
  id: string;
  label: string;
  icon: IconName;
  available: boolean;
  destination?: ShellDestination;
};

/** The rLive main destinations, kept in the product's visual order. */
export const primaryNavigation: SidebarNavigationItem[] = [
  { id: "live", label: "直播", icon: "live", available: true, destination: "live" },
  { id: "follow", label: "关注", icon: "follow", available: true, destination: "follow" },
  { id: "video", label: "视频", icon: "video", available: true, destination: "video" },
  { id: "iptv", label: "IPTV", icon: "iptv", available: true, destination: "iptv" },
  { id: "multi-room", label: "多画面", icon: "panels", available: true, destination: "multi-room" },
];

export const historyNavigation: SidebarNavigationItem = {
  id: "history",
  label: "历史",
  icon: "history",
  available: true,
  destination: "history",
};

export const footerNavigation: SidebarNavigationItem[] = [
  {
    id: "settings",
    label: "设置",
    icon: "settings",
    available: true,
    destination: "settings",
  },
];
