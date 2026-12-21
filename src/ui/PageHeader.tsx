import { effect, Scroll, Text, View, type JSX, type ViewRef } from "nsh";
import { Tab, Tabs } from "nsh/base";
import { colorMotion } from "./motion";
import { isMobile } from "../shell/device";

export function PageHeader(props: {
  children?: JSX.Element;
  leading?: JSX.Element;
  trailing?: JSX.Element;
}) {
  const mobilePadding = () => {
    if (!isMobile) return "";
    const left = Boolean(props.leading);
    const right = Boolean(props.trailing);
    if (left && right) return "px-12";
    if (left) return "pl-12 pr-3";
    if (right) return "pl-3 pr-12";
    return "";
  };
  return (
    <View class={`relative h-14 shrink-0 flex-row items-stretch justify-center border-b border-border-subtle ${mobilePadding()}`}>
      {props.children}
      <If when={props.leading}>
        <View class={`absolute inset-y-0 z-10 flex-row items-center ${isMobile ? "left-2" : "left-5"}`}>{props.leading}</View>
      </If>
      <If when={props.trailing}>
        <View class={`absolute inset-y-0 z-10 flex-row items-center ${isMobile ? "right-2" : "right-5"}`}>{props.trailing}</View>
      </If>
    </View>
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
      class={`h-full min-w-0 flex-row items-stretch justify-center ${isMobile && !props.equalWidth ? "mx-auto shrink-0" : ""} ${props.equalWidth ? "w-full px-2" : "gap-1"}`}
      indicatorClass={`bottom-0 h-0.5 ${props.equalWidth ? "bg-foreground" : `rounded-full bg-primary ${props.compact ? "mx-2" : "mx-3"}`}`}
      indicatorStyle={props.indicatorColor ? { backgroundColor: props.indicatorColor } : undefined}
    >
      {props.children}
    </Tabs>
  );
  return isMobile && !props.equalWidth ? (
    <Scroll horizontal class="h-full min-w-0 flex-1" contentClass="h-full grow flex-row">
      {tabs}
    </Scroll>
  ) : tabs;
}

export function PageTab(props: {
  label: string;
  count?: string;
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
  let tab: ViewRef | null = null;
  if (isMobile) {
    effect(() => {
      if (props.selected && !props.equalWidth) tab?.reveal({ horizontal: "nearest", animated: false });
    });
  }
  return (
    <Tab
      ref={(node) => { tab = node; }}
      selected={props.selected}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityDescription={props.accessibilityDescription}
      testID={props.testID}
      class={`group h-full min-w-0 flex-row items-center justify-center hover:bg-muted/45 active:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-45 ${props.equalWidth ? "flex-1 gap-1.5 px-1" : isMobile ? `gap-1.5 ${props.compact ? "px-2" : "px-2.5"}` : `gap-2 ${props.compact ? "px-3" : "px-4"}`} ${colorMotion}`}
      onPress={props.onPress}
    >
      {props.icon}
      <Text class={`${props.equalWidth ? "min-w-0 shrink truncate" : "shrink-0"} text-sm font-medium leading-5 text-muted-foreground group-hover:text-foreground group-selected:text-foreground ${colorMotion}`}>
        {props.label}
      </Text>
      <If when={props.count}>
        <Text class="shrink-0 text-xs leading-5 tabular-nums text-muted-foreground group-selected:text-foreground">{props.count}</Text>
      </If>
    </Tab>
  );
}
