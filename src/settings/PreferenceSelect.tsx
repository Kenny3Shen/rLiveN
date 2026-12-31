import { Text, View } from "nsh";
import { Icon, Select } from "../ui";
import { selectTriggerClass } from "../ui/styles";
import { isMobile } from "../shell/device";

type PreferenceSelectProps = {
  label: string;
  testID: string;
  items: { value: string; title: string }[];
  value: string;
  disabled: boolean;
  compact?: boolean;
  wide?: boolean;
  onChange: (value: string) => void;
};

export function PreferenceSelect(props: PreferenceSelectProps) {
  const title = () => props.items.find((item) => item.value === props.value)?.title ?? props.value;
  return (
    <Select
      items={props.items}
      value={props.value}
      onChange={({ value }) => {
        if (value !== null) props.onChange(value);
      }}
      disabled={props.disabled}
      accessibilityLabel={`${props.label}，当前 ${title()}`}
      testID={props.testID}
      offset={4}
      popupClass="min-w-40"
      itemClass={isMobile ? "min-h-10 rounded-sm px-2.5 py-2" : "rounded-sm px-2.5 py-2"}
      trigger={
        <View class={`${selectTriggerClass} flex-row items-center gap-1.5 rounded-(--radius) px-2.5 ${isMobile ? (props.compact ? "h-8 min-w-28 max-w-full text-xs" : "h-9 min-w-32 max-w-full text-sm") : props.wide ? "h-8 w-48 text-sm" : props.compact ? "h-8 w-32 text-sm" : "h-8 w-40 text-sm"}`}>
          <Text class={`min-w-0 flex-1 truncate text-foreground ${isMobile && props.compact ? "text-xs" : "text-sm"}`}>{title()}</Text>
          <Icon name="chevron-down" size={14} tone="muted" />
        </View>
      }
    />
  );
}
