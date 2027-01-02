import { cleanup, keyboardFrame, safeArea, Text, windowSize } from "nsh";
import { Input, type InputProps } from "nsh/base";
import { isMobile } from "../shell/device";
import { Input as Field } from "./Input";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { searchHitSlop } from "./styles";

export function compactSearchLayout() {
  return isMobile && keyboardFrame().height > 0 && windowSize().height - safeArea().top - keyboardFrame().height < 180;
}

export function createSearchLinkTimer() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cancel() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }
  cleanup(cancel);
  return {
    cancel,
    schedule(open: () => void) {
      cancel();
      timer = setTimeout(open, 500);
    },
  };
}

export function SearchInput(props: InputProps) {
  return (
    <Input
      {...props}
      hitSlop={searchHitSlop}
      class={`min-w-0 flex-1 bg-transparent text-foreground placeholder:text-muted-foreground focus-visible:outline-none ${isMobile ? "text-base" : "text-sm"}`}
    />
  );
}

export function SearchFilterToggle(props: {
  label: string;
  count: number;
  open: boolean;
  testID: string;
  onPress: () => void;
}) {
  const selected = () => props.open || props.count > 0;
  return (
    <Button
      size="compact"
      variant={selected() ? "ghost" : "secondary"}
      selected={selected()}
      class="w-14 gap-1 rounded-(--radius) px-1"
      testID={props.testID}
      accessibilityLabel={props.count ? `${props.label}，已选 ${props.count} 项` : props.label}
      accessibilityState={{ expanded: props.open }}
      onPress={props.onPress}
    >
      <Icon name="list-filter" size={18} tone={selected() ? "selection-foreground" : "foreground"} />
      <If when={props.count > 0}>
        <Text class="text-sm font-medium text-selection-foreground" maxFontSizeMultiplier={1.25}>{props.count}</Text>
      </If>
    </Button>
  );
}

export function SearchField(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  testID?: string;
}) {
  return (
    <Field
      accessibilityLabel={props.label}
      placeholder={props.label}
      testID={props.testID}
      value={props.value}
      maxLength={300}
      autoCorrect={false}
      class="h-8 flex-1"
      onChange={({ value }) => props.onChange(value)}
      onSubmit={props.onSubmit}
    />
  );
}
