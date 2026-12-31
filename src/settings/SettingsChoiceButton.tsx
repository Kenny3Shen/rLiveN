import { Text } from "nsh";
import { Button } from "../ui";
import { fieldSurfaceClass } from "../ui/styles";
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
      } rounded-[9.6px] ${fieldSurfaceClass} disabled:pointer-events-none selected:border-foreground/20 selected:bg-selection selected:hover:bg-primary/20 selected:active:bg-primary/25 selected:shadow-sm`}
      selected={props.selected}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      testID={props.testID}
      onPress={props.onPress}
    >
      <Text class={`${isMobile && props.compact ? "text-xs leading-4" : "text-[12.8px] leading-[19.2px]"} font-medium ${props.selected ? "text-selection-foreground" : "text-muted-foreground"}`}>
        {props.label}
      </Text>
    </Button>
  );
}
