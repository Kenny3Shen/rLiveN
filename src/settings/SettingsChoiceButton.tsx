import { Text } from "nsh";
import { Button } from "../ui";

export function SettingsChoiceButton(props: {
  label: string;
  selected: boolean;
  onPress?: () => void;
  testID?: string;
  disabled?: boolean;
  grow?: boolean;
  accessibilityLabel?: string;
}) {
  return (
    <Button
      variant="secondary"
      size="compact"
      class={`flex h-7 ${
        props.grow ? "min-w-0 flex-1" : "min-w-7 shrink-0"
      } flex-row items-center justify-center rounded-[9.6px] border border-input bg-transparent px-2.5 outline-none transition-colors duration-150 ease-out hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 selected:bg-muted selected:text-foreground motion-reduce:transition-none`}
      selected={props.selected}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      testID={props.testID}
      onPress={props.onPress}
    >
      <Text class="text-[12.8px] font-medium leading-[19.2px] text-foreground">
        {props.label}
      </Text>
    </Button>
  );
}
