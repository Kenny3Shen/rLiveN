import { Text, View } from "nsh";
import { Icon } from "../ui";

export type IptvFollowFeedbackState = {
  kind: "success" | "error";
  text: string;
};

export function IptvFollowFeedback(props: {
  kind: IptvFollowFeedbackState["kind"];
  text: string;
  testID?: string;
}) {
  const error = () => props.kind === "error";

  return (
    <View
      testID={props.testID ?? "iptv-follow-feedback"}
      class={`flex-row items-center gap-2 rounded-(--radius) border px-3 py-2 ${
        error() ? "border-destructive/35 bg-destructive/10" : "border-border bg-card"
      }`}
    >
      <Icon name="follow" size={16} tone={error() ? "destructive" : "primary"} />
      <Text
        role={error() ? "alert" : undefined}
        accessibilityLiveRegion={error() ? "assertive" : "polite"}
        class={`min-w-0 flex-1 text-sm ${
          error() ? "text-destructive" : "text-muted-foreground"
        }`}
      >
        {props.text}
      </Text>
    </View>
  );
}
