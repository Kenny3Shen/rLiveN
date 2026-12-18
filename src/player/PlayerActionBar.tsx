import { platform, Text, View, type JSX } from "nsh";
import { Button, Icon, type IconName } from "../ui";

export function PlayerActionBar(props: {
  testID?: string;
  leading?: JSX.Element;
  children: JSX.Element;
}) {
  return (
    <View testID={props.testID} class={`${platform.desktop ? "h-[41px] px-3" : "min-h-12 px-2"} shrink-0 flex-row items-center gap-1.5 border-t border-border-subtle bg-sidebar`}>
      <View class="min-w-0 flex-1 flex-row items-center">{props.leading}</View>
      <View class="shrink-0 flex-row items-center gap-1.5">{props.children}</View>
    </View>
  );
}

export function PlayerActionButton(props: {
  icon: IconName;
  label: string;
  disabled?: boolean;
  testID?: string;
  onPress: () => void;
}) {
  return (
    <Button variant="ghost" size="compact" class={platform.desktop ? undefined : "min-h-12"} accessibilityLabel={props.label} disabled={props.disabled} testID={props.testID} onPress={props.onPress}>
      <Icon name={props.icon} size={14} tone="foreground" />
      <Text class="text-[12.8px] font-medium text-foreground">{props.label}</Text>
    </Button>
  );
}
