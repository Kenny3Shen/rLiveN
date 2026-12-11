import { colorScheme, computed, View } from "nsh";
import type { HomeEntryControls } from "../settings/homeEntryPreference";
import { IconButton, layout } from "../ui";
import { setThemePreference } from "../settings/themePreference";
import {
  footerNavigation,
  historyNavigation,
  primaryNavigation,
  type ShellDestination,
  type SidebarNavigationItem,
} from "./navigation";

function SidebarItem(props: {
  item: SidebarNavigationItem;
  selected: boolean;
  onPress: () => void;
}) {
  const tooltip = () =>
    props.item.available ? props.item.label : `${props.item.label}，尚未迁移`;
  return (
    <IconButton
      icon={props.item.icon}
      label={props.item.label}
      tooltip={tooltip()}
      placement="right"
      selected={props.selected}
      disabled={!props.item.available}
      accessibilityHint={props.item.available ? undefined : "尚未迁移"}
      testID={`nav-${props.item.id}`}
      onPress={props.onPress}
    />
  );
}

function AppearanceToggle() {
  const isDark = () => colorScheme() === "dark";
  const label = () => (isDark() ? "切换为浅色模式" : "切换为深色模式");
  return (
    <IconButton
      icon={isDark() ? "sun" : "moon"}
      label={label()}
      tooltip={label()}
      placement="right"
      tone="foreground"
      size="iconSm"
      testID="appearance-toggle"
      onPress={() => setThemePreference(isDark() ? "light" : "dark")}
    />
  );
}

export function Sidebar(props: {
  destination: ShellDestination;
  onSelect: (destination: ShellDestination) => void;
  homeEntry: HomeEntryControls;
  multiRoomAvailable?: boolean;
}) {
  const primaryItems = computed(() =>
    primaryNavigation
      .filter((item) => (
        (item.id !== "iptv" || props.homeEntry.iptv.visible()) &&
        (item.id !== "video" || (props.homeEntry.video?.visible() ?? true))
      ))
      .map((item) => (
        (item.id === "multi-room" && !props.multiRoomAvailable) || (item.id === "video" && !props.homeEntry.video)
          ? { ...item, available: false, destination: undefined }
          : item
      )),
  );

  return (
    <View
      testID="app-sidebar"
      style={{ width: layout.sidebarWidth }}
      class="h-full shrink-0 flex-col items-center border-r border-border-subtle bg-sidebar/95 py-3"
    >
      <View
        role="navigation"
        accessibilityLabel="主导航"
        testID="sidebar-primary"
        class="flex w-full flex-1 flex-col items-center gap-2"
      >
        <Each of={primaryItems()} key={(item) => item.id}>
          {(item) => (
            <SidebarItem
              item={item()}
              selected={item().destination === props.destination}
              onPress={() => {
                const destination = item().destination;
                if (destination) props.onSelect(destination);
              }}
            />
          )}
        </Each>
        <View testID="sidebar-footer" class="mt-auto flex flex-col items-center gap-2">
          <AppearanceToggle />
          <SidebarItem
            item={historyNavigation}
            selected={props.destination === "history"}
            onPress={() => props.onSelect("history")}
          />
          <Each of={footerNavigation} key={(item) => item.id}>
            {(item) => (
              <SidebarItem
                item={item()}
                selected={item().destination === props.destination}
                onPress={() => {
                  const destination = item().destination;
                  if (destination) props.onSelect(destination);
                }}
              />
            )}
          </Each>
        </View>
      </View>
    </View>
  );
}
