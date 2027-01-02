import { cleanup, keyboardFrame, safeArea, windowSize } from "nsh";
import { Input, type InputProps } from "nsh/base";
import { isMobile } from "../shell/device";
import { Input as Field } from "./Input";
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
