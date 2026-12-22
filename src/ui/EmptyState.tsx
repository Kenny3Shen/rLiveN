import type { JSX } from "nsh";
import { Text, View, windowSize } from "nsh";
import { isMobile } from "../shell/device";
import { Icon, type IconName } from "./Icon";
import { createEntrance } from "./motion";

export function EmptyState(props: {
  title: string;
  description?: string;
  icon?: IconName;
  action?: JSX.Element;
  testID?: string;
  collection?: boolean;
  class?: string;
}) {
  const reveal = createEntrance("up");
  const compact = () => props.collection && isMobile && windowSize().height < 500;
  return (
    <View
      style={reveal}
      testID={props.testID}
      class={`items-center justify-center ${compact() ? "shrink-0 gap-2 px-4 py-2" : props.collection ? "min-h-64 shrink-0 gap-4 p-8" : "flex-1 gap-3 p-8"} ${props.class ?? ""}`}
      accessibilityLabel={props.title}
    >
      <If when={compact() ? undefined : props.icon}>
        {(icon) => props.collection ? (
          <View class="size-8 items-center justify-center rounded-(--radius) bg-muted">
            <Icon name={icon()} size={16} tone="foreground" />
          </View>
        ) : <Icon name={icon()} size={24} tone="muted" />}
      </If>
      <View class={`items-center ${props.collection ? "max-w-full gap-2" : "gap-1"}`}>
        <Text role="header" class={`font-medium text-foreground ${props.collection ? "text-sm leading-5" : "text-base"}`}>
          {props.title}
        </Text>
        {props.description ? (
          <Text class={`text-center text-sm text-muted-foreground ${props.collection ? "max-w-60 leading-5" : "max-w-80"}`}>
            {props.description}
          </Text>
        ) : null}
      </View>
      {props.action}
    </View>
  );
}
