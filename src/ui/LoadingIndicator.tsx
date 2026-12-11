import { View } from "nsh";
import { Icon, type IconSize } from "./Icon";

export function LoadingIndicator(props: {
  label: string;
  testID?: string;
  class?: string;
  size?: IconSize;
  tone?: "muted" | "media";
}) {
  return (
    <View
      accessible
      role="progressbar"
      accessibilityLabel={props.label}
      accessibilityState={{ busy: true }}
      accessibilityLiveRegion="polite"
      testID={props.testID}
      class={`shrink-0 items-center justify-center ${props.class ?? ""}`}
      style={{ pointerEvents: "none" }}
    >
      <View class="animate-spin motion-reduce:animate-none">
        <Icon name="loader-circle" size={props.size} tone={props.tone} />
      </View>
    </View>
  );
}
