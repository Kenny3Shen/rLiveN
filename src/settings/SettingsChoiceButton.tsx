import { Text } from "nsh";
import { Button } from "../ui";
import { isMobile } from "../shell/device";

export function SettingsChoiceButton(props: {
  label: string;
  selected: boolean;
  onPress?: () => void;
  testID?: string;
  disabled?: boolean;
  grow?: boolean;
  compact?: boolean;
  accessibilityLabel?: string;
}) {
  return (
    <Button
      variant="secondary"
      size="compact"
      class={`flex ${isMobile ? (props.compact ? "h-7 min-w-0 px-2" : "h-8 min-w-0 px-2.5") : "h-7 px-2.5"} ${
        props.grow ? "min-w-0 flex-1" : isMobile ? "shrink-0" : "min-w-7 shrink-0"
      } flex-row items-center justify-center rounded-[9.6px] border border-input bg-transparent outline-none hover:bg-muted active:bg-secondary focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 selected:border-foreground/20 selected:bg-secondary selected:shadow-sm`}
      selected={props.selected}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      testID={props.testID}
      onPress={props.onPress}
    >
      <Text class={`${isMobile && props.compact ? "text-xs leading-4" : "text-[12.8px] leading-[19.2px]"} font-medium ${props.selected ? "text-foreground" : "text-muted-foreground"}`}>
        {props.label}
      </Text>
    </Button>
  );
}
