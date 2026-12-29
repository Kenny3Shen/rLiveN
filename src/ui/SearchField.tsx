import { Input, type InputProps } from "nsh/base";
import { isMobile } from "../shell/device";

export function SearchInput(props: InputProps) {
  return (
    <Input
      {...props}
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
    <Input
      accessibilityLabel={props.label}
      placeholder={props.label}
      testID={props.testID}
      value={props.value}
      maxLength={300}
      autoCorrect={false}
      class="h-8 min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-ring focus-visible:ring-2 focus-visible:ring-ring"
      onChange={({ value }) => props.onChange(value)}
      onSubmit={props.onSubmit}
    />
  );
}
