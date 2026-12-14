import {
  cleanup,
  colorScheme,
  computed,
  createAnimatedValue,
  Easing,
  effect,
  reduceMotion,
  signal,
  View,
} from "nsh";
import type { HomeEntryControls } from "../settings/homeEntryPreference";
import { IconButton, layout } from "../ui";
import { motionDuration } from "../ui/motion";
import { setThemePreference } from "../settings/themePreference";
import {
  footerNavigation,
  historyNavigation,
  primaryNavigation,
  type ShellDestination,
  type SidebarNavigationItem,
} from "./navigation";

const NAV_GAP = 8;
const footerHeight =
  layout.appearanceButtonSize +
  (1 + footerNavigation.length) * (layout.navItemSize + NAV_GAP);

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
      class="selected:bg-transparent selected:ring-0"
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
      swap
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

  const navHeight = signal(0);
  const indicatorY = createAnimatedValue(0);
  const indicatorTarget = computed<number | null>(() => {
    const height = navHeight();
    if (height <= 0) return null;
    const destination = props.destination;
    const primaryIndex = primaryItems().findIndex(
      (item) => item.available && item.destination === destination,
    );
    if (primaryIndex >= 0) return primaryIndex * (layout.navItemSize + NAV_GAP);

    let offset = layout.appearanceButtonSize + NAV_GAP;
    if (historyNavigation.available && historyNavigation.destination === destination) {
      return height - footerHeight + offset;
    }
    offset += layout.navItemSize + NAV_GAP;
    for (const item of footerNavigation) {
      if (item.available && item.destination === destination) {
        return height - footerHeight + offset;
      }
      offset += layout.navItemSize + NAV_GAP;
    }
    return null;
  });

  let positioned = false;
  let lastDestination: ShellDestination | null = null;
  effect(() => {
    const destination = props.destination;
    const target = indicatorTarget();
    if (target === null) {
      lastDestination = destination;
      return;
    }
    if (!positioned || reduceMotion() || destination === lastDestination) {
      positioned = true;
      lastDestination = destination;
      indicatorY.set(target);
      return;
    }
    lastDestination = destination;
    void indicatorY.timing(target, {
      duration: motionDuration.base,
      easing: Easing.inOut(Easing.cubic),
    });
    return () => { void indicatorY.stop(); };
  });

  cleanup(() => {
    void indicatorY.stop();
  });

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
        class="relative flex w-full flex-1 flex-col items-center gap-2"
        onLayout={({ bounds }) => {
          if (bounds.size.height !== navHeight()) navHeight.set(bounds.size.height);
        }}
      >
        <View
          accessible={false}
          class="pointer-events-none absolute rounded-xl bg-primary/12 ring-1 ring-primary/15"
          style={{
            left: "50%",
            marginLeft: -layout.navItemSize / 2,
            top: 0,
            width: layout.navItemSize,
            height: layout.navItemSize,
            opacity: indicatorTarget() === null ? 0 : 1,
            transform: [{ translateY: indicatorY }],
          }}
        />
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
