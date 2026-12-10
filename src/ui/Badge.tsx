import { Text, View } from "nsh";

const badgeTones = {
  default: { surface: "border-border bg-card", text: "text-foreground" },
  primary: { surface: "border-primary/25 bg-primary/12", text: "text-primary" },
  muted: { surface: "border-border bg-muted", text: "text-muted-foreground" },
  danger: { surface: "border-destructive/30 bg-destructive/10", text: "text-destructive" },
  outline: { surface: "border-border", text: "text-foreground" },
  secondary: { surface: "border-transparent bg-secondary", text: "text-secondary-foreground" },
} as const;

export type BadgeTone = keyof typeof badgeTones;

export function Badge(props: { label: string; tone?: BadgeTone; pill?: boolean; testID?: string }) {
  const tone = () => badgeTones[props.tone ?? "default"];
  return (
    <View
      testID={props.testID}
      class={`border ${props.pill ? "h-5 self-center justify-center rounded-full px-2" : "self-start rounded-md px-1.5 py-0.5"} ${tone().surface}`}
    >
      <Text class={`text-xs font-medium ${tone().text}`}>{props.label}</Text>
    </View>
  );
}
