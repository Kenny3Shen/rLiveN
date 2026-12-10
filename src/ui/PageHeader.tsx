import { Text, View, type JSX } from "nsh";
import { Tab, Tabs } from "nsh/base";
import { colorMotion } from "./motion";

export function PageHeader(props: {
  children?: JSX.Element;
  leading?: JSX.Element;
  trailing?: JSX.Element;
}) {
  return (
    <View class="relative h-14 shrink-0 flex-row items-stretch justify-center border-b border-border-subtle">
      {props.children}
      <If when={props.leading}>
        <View class="absolute inset-y-0 left-5 z-10 flex-row items-center">{props.leading}</View>
      </If>
      <If when={props.trailing}>
        <View class="absolute inset-y-0 right-5 z-10 flex-row items-center">{props.trailing}</View>
      </If>
    </View>
  );
}

export function PageTabs(props: {
  label: string;
  indicatorColor?: string;
  compact?: boolean;
  children?: JSX.Element;
}) {
  return (
    <Tabs
      accessibilityLabel={props.label}
      orientation="horizontal"
      class="h-full min-w-0 flex-row items-stretch justify-center gap-1"
      indicatorClass={`bottom-0 h-0.5 rounded-full bg-primary ${props.compact ? "mx-2" : "mx-3"}`}
      indicatorStyle={props.indicatorColor ? { backgroundColor: props.indicatorColor } : undefined}
    >
      {props.children}
    </Tabs>
  );
}

export function PageTab(props: {
  label: string;
  selected: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  accessibilityDescription?: string;
  icon?: JSX.Element;
  compact?: boolean;
  testID?: string;
  onPress?: () => void;
}) {
  return (
    <Tab
      selected={props.selected}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityDescription={props.accessibilityDescription}
      testID={props.testID}
      class={`group h-full min-w-0 flex-row items-center justify-center gap-2 hover:bg-muted/45 active:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-45 ${props.compact ? "px-3" : "px-4"} ${colorMotion}`}
      onPress={props.onPress}
    >
      {props.icon}
      <Text class="shrink-0 text-sm font-medium leading-5 text-muted-foreground group-hover:text-foreground group-selected:text-foreground">
        {props.label}
      </Text>
    </Tab>
  );
}
