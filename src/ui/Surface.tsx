import type { JSX } from "nsh";
import { View } from "nsh";

export function Surface(props: { children?: JSX.Element; class?: string; testID?: string }) {
  return (
    <View
      testID={props.testID}
      class={`rounded-xl border border-border bg-card ${props.class ?? ""}`}
    >
      {props.children}
    </View>
  );
}
