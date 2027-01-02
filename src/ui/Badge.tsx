import { Text, View } from "nsh";
import { isMobile } from "../shell/device";

const pillClass = `${isMobile ? "min-h-5" : "h-5"} self-center justify-center rounded-full px-2`;

const badgeTones = {
  media: { surface: "border-media-controls-foreground/15 bg-media-badge/60", text: "text-media-controls-foreground" },
  default: { surface: "border-border bg-card", text: "text-foreground" },
  primary: { surface: "border-primary/25 bg-primary/12", text: "text-primary" },
  muted: { surface: "border-border bg-muted", text: "text-muted-foreground" },
  danger: { surface: "border-destructive/30 bg-destructive/10", text: "text-destructive" },
  success: { surface: "border-transparent bg-success/15", text: "text-success-foreground" },
  outline: { surface: "border-border", text: "text-foreground" },
  secondary: { surface: "border-transparent bg-secondary", text: "text-secondary-foreground" },
} as const;

export type BadgeTone = keyof typeof badgeTones;

export function Badge(props: { label: string; tone?: BadgeTone; pill?: boolean; transparent?: boolean; class?: string; testID?: string }) {
  const tone = () => badgeTones[props.tone ?? "default"];
  return (
    <View
      testID={props.testID}
      class={`border ${props.pill ? pillClass : "self-start rounded-md px-1.5 py-0.5"} ${props.transparent ? "border-border" : tone().surface} ${props.class ?? ""}`}
    >
      <Text class={`text-xs font-medium ${tone().text}`}>{props.label}</Text>
    </View>
  );
}
