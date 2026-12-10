import { View } from "nsh";

export function Separator(props: { class?: string }) {
  return <View class={`h-px w-full bg-border/70 ${props.class ?? ""}`} />;
}
