import { fontScale, platform, Scroll, Text, View, type JSX, type ViewRef } from "nsh";
import { Tab, Tabs } from "nsh/base";
import { colorMotion, controlMotion } from "./motion";

export function ChipTabs(props: { label: string; align?: "start" | "center"; children?: JSX.Element }) {
  return (
    <Scroll horizontal class="h-full min-w-0 flex-1" contentClass="h-full grow flex-row">
      <Tabs
        accessibilityLabel={props.label}
        orientation="horizontal"
        class={`h-full shrink-0 flex-row items-center gap-1 px-0.5 ${props.align === "start" ? "" : "mx-auto"}`}
        indicatorClass="inset-y-2.5 rounded-(--radius) bg-accent/20 ring-1 ring-accent/45"
      >
        {props.children}
      </Tabs>
    </Scroll>
  );
}

export function ChipTab(props: {
  label: string;
  compact?: boolean;
  fitLabel?: boolean;
  selected: boolean;
  testID?: string;
  onPress: () => void;
}) {
  let anchor: ViewRef | null = null;
  const reveal = () => anchor?.reveal({ horizontal: "nearest", animated: false });
  const sizing = () => {
    const width = props.compact ? Math.ceil(56 * fontScale()) + 16 : Math.max(88, Math.ceil(70 * fontScale()) + 16);
    return props.fitLabel ? { minWidth: width } : { width };
  };
  return (
    <View class="shrink-0" style={sizing()} ref={(node) => {
      anchor = node;
      if (node && props.selected) {
        void node.measure().then((layout) => {
          if (layout && anchor === node && props.selected) reveal();
        });
      }
    }}>
      <Tab
        selected={props.selected}
        accessibilityLabel={props.label}
        testID={props.testID}
        class={`group ${platform.desktop ? "h-7" : "h-12"} flex-row items-center justify-center rounded-(--radius) px-2 hover:bg-muted/60 active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${controlMotion}`}
        onPress={() => {
          reveal();
          props.onPress();
        }}
      >
        <Text
          testID={props.testID && `${props.testID}-label`}
          class={`${props.fitLabel ? "shrink-0 whitespace-nowrap" : "min-w-0 truncate"} text-center text-sm font-medium text-muted-foreground group-hover:text-foreground group-selected:text-foreground ${colorMotion}`}
        >
          {props.label}
        </Text>
      </Tab>
    </View>
  );
}
