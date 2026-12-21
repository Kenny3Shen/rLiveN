import { Text } from "nsh";
import { Button } from "./Button";
import { Icon, type IconName } from "./Icon";
import { colorMotion } from "./motion";
import { TooltipHint } from "./Tooltip";
import { layout } from "./tokens";

export function NavigationButton(props: {
  icon: IconName;
  label: string;
  selected: boolean;
  disabled?: boolean;
  disabledReason?: string;
  testID?: string;
  onPress?: () => void;
}) {
  return (
    <Button
      variant="row"
      size="compact"
      selected={props.selected}
      disabled={props.disabled}
      accessibilityLabel={props.label}
      accessibilityHint={props.disabledReason}
      tooltip={props.disabledReason ? <TooltipHint label={props.disabledReason} placement="right" /> : undefined}
      testID={props.testID}
      style={{ width: layout.navItemSize, height: layout.navItemSize }}
      class="min-w-0 flex-col items-center justify-center gap-1 rounded-(--radius) p-0 selected:bg-transparent"
      onPress={props.onPress}
    >
      <Icon
        name={props.icon}
        size={layout.navIconSize}
        tone={props.selected ? "selection-foreground" : "muted"}
        testID={props.testID && `${props.testID}-icon`}
      />
      <Text
        maxFontSizeMultiplier={1.35}
        class={`w-full truncate text-center text-xs font-medium leading-4 ${props.selected ? "text-selection-foreground" : "text-muted-foreground"} ${colorMotion}`}
      >
        {props.label}
      </Text>
    </Button>
  );
}
