import { effect, fontScale, Scroll, signal, Text, View, type JSX, type ViewRef } from "nsh";
import { Tab, Tabs } from "nsh/base";
import { Button } from "./Button";
import { Icon, type IconName } from "./Icon";
import { IconButton } from "./IconButton";
import { IndicatorBadge } from "./IndicatorBadge";
import { colorMotion } from "./motion";
import { isMobile } from "../shell/device";

export function PageHeader(props: {
  children?: JSX.Element;
  leading?: JSX.Element;
  trailing?: JSX.Element;
  trailingPair?: boolean;
  fitDesktopActions?: boolean;
}) {
  const trailingWidth = signal(0);
  const actionPadding = () => {
    if (!isMobile) return fontScale() > 1.25 ? "px-36" : "px-28";
    const left = Boolean(props.leading);
    if (props.trailingPair) return left ? "pl-14 pr-28" : "pl-3 pr-28";
    const right = Boolean(props.trailing);
    if (left && right) return "px-14";
    if (left) return "pl-14 pr-3";
    if (right) return "pl-3 pr-14";
    return "";
  };
  const desktopPadding = () => !props.fitDesktopActions || !props.trailing ? undefined : {
    paddingLeft: trailingWidth() + 24,
    paddingRight: trailingWidth() + 24,
  };
  return (
    <View class={`relative h-14 shrink-0 flex-row items-stretch justify-center border-b border-border-subtle bg-card ${actionPadding()}`}
      style={isMobile ? undefined : desktopPadding()}>
      {props.children}
      <If when={props.leading}>
        <View class={`absolute inset-y-0 z-10 flex-row items-center ${isMobile ? "left-1" : "left-5"}`}>{props.leading}</View>
      </If>
      <If when={props.trailing}>
        <View class={`absolute inset-y-0 z-10 flex-row items-center ${isMobile ? "right-1" : "right-5"}`}
          onLayout={!isMobile && props.fitDesktopActions ? ({ bounds }) => trailingWidth.set(bounds.size.width) : undefined}>
          {props.trailing}
        </View>
      </If>
    </View>
  );
}

export function PageAction(props: {
  icon: IconName;
  label: string;
  accessibilityLabel?: string;
  quiet?: boolean;
  testID: string;
  viewRef: (node: ViewRef | null) => void;
  onPress: () => void;
}) {
  return isMobile ? (
    <IconButton
      icon={props.icon}
      size="touchIcon"
      tone="foreground"
      label={props.accessibilityLabel ?? props.label}
      testID={props.testID}
      viewRef={props.viewRef}
      onPress={props.onPress}
    />
  ) : (
    <Button
      variant={props.quiet ? "ghost" : "secondary"}
      size="sm"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      testID={props.testID}
      viewRef={props.viewRef}
      onPress={props.onPress}
    >
      <Icon name={props.icon} size={16} tone="foreground" />
      <Text maxFontSizeMultiplier={2} class="text-sm font-medium leading-5 text-foreground">{props.label}</Text>
    </Button>
  );
}

export function PageTabs(props: {
  label: string;
  indicatorColor?: string;
  compact?: boolean;
  equalWidth?: boolean;
  children?: JSX.Element;
}) {
  const tabs = (
    <Tabs
      accessibilityLabel={props.label}
      orientation="horizontal"
      class={`h-full min-w-0 flex-row items-stretch justify-center ${props.equalWidth ? "w-full px-2" : "mx-auto shrink-0 gap-1"}`}
      indicatorClass={`bottom-0 h-0.5 ${props.equalWidth ? "bg-foreground" : `rounded-full bg-primary ${props.compact ? "mx-2" : "mx-3"}`}`}
      indicatorStyle={props.indicatorColor ? { backgroundColor: props.indicatorColor } : undefined}
    >
      {props.children}
    </Tabs>
  );
  return !props.equalWidth ? (
    <Scroll horizontal fadingEdgeLength={12} scrollbar={false} class="h-full min-w-0 flex-1" contentClass="h-full grow flex-row">
      {tabs}
    </Scroll>
  ) : tabs;
}

export function PageTab(props: {
  label: string;
  count?: string;
  badge?: string;
  selected: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  accessibilityDescription?: string;
  icon?: JSX.Element;
  compact?: boolean;
  equalWidth?: boolean;
  testID?: string;
  onPress?: () => void;
}) {
  const spacing = () => {
    if (props.equalWidth) return "flex-1 gap-1.5 px-1";
    if (props.compact) return "gap-1.5 px-2";
    return isMobile ? "gap-1.5 px-2.5" : "gap-2 px-4";
  };
  let tab: ViewRef | null = null;
  effect(() => {
    if (props.selected && !props.equalWidth) tab?.reveal({ horizontal: "nearest", animated: false });
  });
  return (
    <Tab
      ref={(node) => { tab = node; }}
      selected={props.selected}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityDescription={props.accessibilityDescription}
      testID={props.testID}
      class={`group h-full min-w-0 flex-row items-center justify-center hover:bg-interactive-hover active:bg-interactive-pressed focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-45 ${spacing()} ${colorMotion}`}
      onPress={props.onPress}
    >
      {props.icon}
      <Text class={`${props.equalWidth ? "min-w-0 shrink truncate" : "shrink-0"} text-sm font-medium leading-5 text-muted-foreground group-hover:text-foreground group-selected:text-foreground ${colorMotion}`}>
        {props.label}
      </Text>
      <If when={props.count}>
        <Text class="shrink-0 text-xs leading-5 tabular-nums text-muted-foreground group-selected:text-foreground">{props.count}</Text>
      </If>
      <If when={props.badge}>
        <IndicatorBadge label={props.badge} testID={props.testID && `${props.testID}-badge`} />
      </If>
    </Tab>
  );
}
