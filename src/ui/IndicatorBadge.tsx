import { Text, View } from "nsh";

export function indicatorCountLabel(count: number): string {
  return count > 99 ? "99+" : String(count);
}

export function IndicatorBadge(props: {
  label?: string;
  dot?: boolean;
  ring?: "sidebar" | "card" | "none";
  testID?: string;
  class?: string;
}) {
  const ringClass = () => {
    if (props.ring === "sidebar") return "ring-2 ring-sidebar";
    if (props.ring === "card") return "ring-2 ring-card";
    return "";
  };
  const visible = () => props.dot === true || Boolean(props.label && props.label.length > 0);
  return (
    <If when={visible()}>
      <View
        accessible={false}
        accessibilityElementsHidden
        testID={props.testID}
        class={`${props.dot ? "h-2 w-2 rounded-full" : "h-[18px] min-w-[18px] items-center justify-center rounded-full px-1"} bg-primary ${ringClass()} ${props.class ?? ""}`}
      >
        <If when={!props.dot}>
          <Text class="text-[10px] font-semibold leading-[18px] text-primary-foreground tabular-nums">
            {props.label}
          </Text>
        </If>
      </View>
    </If>
  );
}
