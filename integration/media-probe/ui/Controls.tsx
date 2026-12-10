import { Text } from "nsh";
import { Button, Input } from "nsh/base";

export function ControlButton(props: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
}) {
  const surface = () =>
    props.primary
      ? "bg-primary hover:bg-primary/85 active:bg-primary/70"
      : "bg-muted hover:bg-accent active:bg-accent/70";
  return (
    <Button
      class={`min-h-8 shrink-0 justify-center rounded-md px-3 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${surface()}`}
      disabled={props.disabled}
      onPress={props.onPress}
    >
      <Text
        class={
          props.primary
            ? "text-sm font-medium text-primary-foreground"
            : "text-sm font-medium text-foreground"
        }
      >
        {props.label}
      </Text>
    </Button>
  );
}

export function SourceInput(props: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
}) {
  return (
    <Input
      class="min-h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      accessibilityLabel="视频地址"
      placeholder="粘贴 HTTP 或 HTTPS 视频地址"
      autoCorrect={false}
      autoCapitalize="none"
      value={props.value}
      onChange={({ value }) => props.onChange(value)}
      onSubmit={props.onSubmit}
    />
  );
}
