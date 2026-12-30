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
import { IconButton, indicatorCountLabel, layout } from "../ui";
import { NavigationButton } from "../ui/NavigationButton";
import { motionDuration } from "../ui/motion";
import { setThemePreference } from "../settings/themePreference";
import { hasWindowBackdrop } from "../settings/windowBackdrop";
import {
  footerNavigation,
  historyNavigation,
  primaryNavigation,
  type ShellDestination,
  type SidebarNavigationItem,
} from "./navigation";

const itemStep = layout.navItemSize + layout.navItemGap;
const fixedFooterHeight =
  layout.appearanceButtonSize +
  (1 + footerNavigation.length) * itemStep;

function SidebarItem(props: {
  item: SidebarNavigationItem;
  selected: boolean;
  badge?: string;
  dot?: boolean;
  accessibilityDescription?: string;
  onPress: () => void;
}) {
  return (
    <NavigationButton
      icon={props.item.icon}
      label={props.item.label}
      selected={props.selected}
      disabled={!props.item.available}
      disabledReason={props.item.available ? undefined : `${props.item.label}，尚未迁移`}
      badge={props.badge}
      dot={props.dot}
      accessibilityDescription={props.accessibilityDescription}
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
  updateAvailable?: boolean;
  settingsDescription?: string;
  recordingActiveCount?: () => number;
  downloadActiveCount?: () => number;
  onOpenUpdate?: () => void;
}) {
  const activeTaskCount = () => (props.recordingActiveCount?.() ?? 0) + (props.downloadActiveCount?.() ?? 0);
  const followBadge = () => {
    const count = activeTaskCount();
    return count > 0 ? indicatorCountLabel(count) : undefined;
  };
  const followDescription = () => {
    const count = activeTaskCount();
    return count > 0 ? `${count} 个进行中任务` : undefined;
  };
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
    if (primaryIndex >= 0) return primaryIndex * itemStep;

    let offset = layout.appearanceButtonSize + layout.navItemGap;
    if (historyNavigation.available && historyNavigation.destination === destination) {
      return height - fixedFooterHeight + offset;
    }
    offset += itemStep;
    for (const item of footerNavigation) {
      if (item.available && item.destination === destination) {
        return height - fixedFooterHeight + offset;
      }
      offset += itemStep;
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
      class={`h-full shrink-0 flex-col items-center border-r border-border-subtle py-3 ${hasWindowBackdrop() ? "bg-sidebar/20" : "bg-sidebar"}`}
    >
      <View
        role="navigation"
        accessibilityLabel="主导航"
        testID="sidebar-primary"
        class="relative flex w-full flex-1 flex-col items-center"
        style={{ rowGap: layout.navItemGap }}
        onLayout={({ bounds }) => {
          if (bounds.size.height !== navHeight()) navHeight.set(bounds.size.height);
        }}
      >
        <View
          accessible={false}
          class="pointer-events-none absolute rounded-(--radius) bg-selection"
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
              badge={item().id === "follow" ? followBadge() : undefined}
              accessibilityDescription={item().id === "follow" ? followDescription() : undefined}
              onPress={() => {
                const destination = item().destination;
                if (destination) props.onSelect(destination);
              }}
            />
          )}
        </Each>
        <View testID="sidebar-footer" class="mt-auto flex flex-col items-center" style={{ rowGap: layout.navItemGap }}>
          <If when={props.updateAvailable}>
            <NavigationButton
              icon="download"
              label="升级"
              selected={false}
              dot={props.updateAvailable}
              accessibilityDescription="发现新版本"
              testID="nav-update"
              onPress={props.onOpenUpdate}
            />
          </If>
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
                dot={item().id === "settings" && Boolean(props.settingsDescription)}
                accessibilityDescription={item().id === "settings" ? props.settingsDescription : undefined}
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
