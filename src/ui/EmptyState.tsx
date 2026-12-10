import type { JSX } from "nsh";
import { Text, View } from "nsh";
import { Icon, type IconName } from "./Icon";

export function EmptyState(props: {
  title: string;
  description?: string;
  icon?: IconName;
  action?: JSX.Element;
  testID?: string;
}) {
  return (
    <View
      testID={props.testID}
      class="flex-1 items-center justify-center gap-3 p-8"
      accessibilityLabel={props.title}
    >
      {props.icon ? <Icon name={props.icon} size={24} tone="muted" /> : null}
      <View class="items-center gap-1">
        <Text role="header" class="text-base font-medium text-foreground">
          {props.title}
        </Text>
        {props.description ? (
          <Text class="max-w-80 text-center text-sm text-muted-foreground">
            {props.description}
          </Text>
        ) : null}
      </View>
      {props.action}
    </View>
  );
}
