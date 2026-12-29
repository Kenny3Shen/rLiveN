import { cleanup, reduceMotion, signal, Text, View } from "nsh";
import { Select, type SelectItem } from "nsh/base";
import { Icon } from "./Icon";
import { colorMotion, controlMotion } from "./motion";
import { anchoredMotion } from "./overlayMotion";

const mediaSelectMotion = anchoredMotion("top", "start");

export function MediaSelect(props: {
  label: string;
  items: SelectItem[];
  value: string | null;
  placeholder?: string;
  disabled?: boolean;
  testID?: string;
  fullWidth?: boolean;
  onChange: (value: string) => void;
  onOpenChange?: (open: boolean) => void;
}) {
  const open = signal(false);
  const title = () => props.items.find((item) => item.value === props.value)?.title ?? props.value ?? props.placeholder;
  cleanup(() => { if (open()) props.onOpenChange?.(false); });

  return (
    <Select
      items={props.items}
      value={props.value}
      disabled={props.disabled}
      accessibilityLabel={props.label}
      testID={props.testID}
      class={props.fullWidth ? "w-full" : undefined}
      placement="top"
      offset={4}
      margin={8}
      popupClass="rounded-md border border-media-controls-foreground/16 bg-media-popover p-1 text-media-controls-foreground shadow-lg"
      popupStyle={mediaSelectMotion.style}
      popupStartingStyle={reduceMotion() ? undefined : mediaSelectMotion.startingStyle}
      popupEndingStyle={reduceMotion() ? undefined : mediaSelectMotion.endingStyle}
      itemClass={`rounded-sm px-2 py-1.5 text-sm text-media-controls-foreground hover:bg-media-control-hover focus:bg-media-control-hover active:bg-media-control-hover selected:bg-media-control-hover selected:font-medium focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 ${colorMotion}`}
      onChange={({ value }) => {
        if (value !== null && value !== props.value) props.onChange(value);
      }}
      onOpenChange={({ open: next }) => {
        open.set(next);
        props.onOpenChange?.(next);
      }}
      trigger={
        <View class={`min-h-7 ${props.fullWidth ? "w-full" : "w-32"} flex-row items-center gap-1 rounded-md border border-media-controls-foreground/15 px-2 hover:bg-media-control-hover active:bg-media-control-hover focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 ${open() ? "bg-media-control-hover" : "bg-transparent"} ${controlMotion}`}>
          <Text class="min-w-0 flex-1 truncate text-sm text-media-controls-foreground">{title()}</Text>
          <Icon name="chevron-down" size={14} tone="media" />
        </View>
      }
    />
  );
}
