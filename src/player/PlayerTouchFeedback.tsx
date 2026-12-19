import { Text, View } from "nsh";
import { fadeMotion } from "../ui/motion";

export function PlayerTouchFeedback(props: {
  testID: string;
  message: () => string | null;
}) {
  const visible = () => props.message() !== null;
  return (
    <View
      testID={props.testID}
      accessibilityElementsHidden={!visible()}
      class={`absolute inset-0 z-10 items-center justify-center ${fadeMotion} ${visible() ? "opacity-100" : "opacity-0"}`}
      style={{ pointerEvents: "none" }}
    >
      <View class="rounded-full bg-media-stage/80 px-4 py-2 shadow-sm">
        <Text accessibilityLiveRegion="polite" class="text-sm font-medium text-media-controls-foreground">
          {props.message() ?? ""}
        </Text>
      </View>
    </View>
  );
}
