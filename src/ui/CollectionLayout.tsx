import { Scroll, Text, View, windowSize, type JSX } from "nsh";
import { Button } from "./Button";
import { Icon, type IconName } from "./Icon";
import { layout } from "./tokens";

export function collectionColumns(minimumWidth = 272): number {
  const availableWidth = Math.min(windowSize().width - layout.sidebarWidth, 1600) - 40 - 208 - 16;
  return Math.max(1, Math.floor((availableWidth + 10) / (minimumWidth + 10)));
}

export function CollectionLayout(props: {
  sidebarLabel: string;
  sidebarTestID?: string;
  sidebar: JSX.Element;
  children?: JSX.Element;
}) {
  return (
    <View class="mx-auto min-h-0 w-full max-w-[1600px] flex-1 flex-row gap-4 px-5 pb-5 pt-5">
      <Scroll
        smoothWheel
        class="mt-3 min-h-0 w-52 shrink-0"
        contentClass="gap-1 border-r border-border pr-3"
        role="navigation"
        accessibilityLabel={props.sidebarLabel}
        testID={props.sidebarTestID}
        scrollbar={false}
      >
        {props.sidebar}
      </Scroll>
      <View class="min-w-0 flex-1 gap-2">{props.children}</View>
    </View>
  );
}

export function CollectionOption(props: {
  label: string;
  count: number;
  selected: boolean;
  icon?: IconName;
  testID?: string;
  onPress: () => void;
}) {
  return (
    <Button
      variant="row"
      size="compact"
      selected={props.selected}
      class="h-[30px] w-full justify-start gap-1.5 px-2.5"
      accessibilityLabel={`${props.label} ${props.count}`}
      testID={props.testID}
      onPress={props.onPress}
    >
      <If when={props.icon}>{(icon) => <Icon name={icon()} size={16} tone="foreground" />}</If>
      <Text class="min-w-0 flex-1 truncate text-[12.8px] font-medium leading-[19.2px] text-foreground">
        {props.label}
      </Text>
      <Text class="shrink-0 text-xs tabular-nums text-muted-foreground">{props.count}</Text>
    </Button>
  );
}
