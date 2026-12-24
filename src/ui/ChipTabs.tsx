import { fontScale, platform, Scroll, Text, View, type JSX, type ViewRef } from "nsh";
import { Tab, Tabs } from "nsh/base";
import { colorMotion } from "./motion";

export function ChipTabs(props: { label: string; align?: "start" | "center"; compact?: boolean; children?: JSX.Element }) {
  const height = () => (props.compact ? (platform.desktop ? "h-7" : "h-8") : "h-full");
  const indicatorInset = () => (props.compact ? "inset-y-0" : platform.desktop ? "inset-y-2.5" : "inset-y-2");
  return (
    <Scroll horizontal fadingEdgeLength={12} scrollbar={false} class={`min-w-0 flex-1 ${height()}`} contentClass="h-full grow flex-row">
      <Tabs
        accessibilityLabel={props.label}
        orientation="horizontal"
        class={`h-full shrink-0 flex-row items-center gap-1 ${props.align === "start" ? "px-px" : "mx-auto px-0.5"}`}
        indicatorClass={`rounded-lg bg-selection ${indicatorInset()}`}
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
    if (!platform.desktop && props.fitLabel) return { minWidth: 56 };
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
        hitSlop={platform.desktop ? undefined : { top: 8, bottom: 8 }}
        class={`group ${platform.desktop ? "h-7" : "h-8"} ${!platform.desktop && props.fitLabel ? "px-3" : "px-2"} flex-row items-center justify-center rounded-lg hover:bg-interactive-hover active:bg-interactive-pressed focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${colorMotion}`}
        onPress={() => {
          reveal();
          props.onPress();
        }}
      >
        <Text
          testID={props.testID && `${props.testID}-label`}
          class={`${props.fitLabel ? "shrink-0 whitespace-nowrap" : "min-w-0 truncate"} text-center text-sm font-medium text-muted-foreground group-hover:text-foreground group-selected:text-selection-foreground ${colorMotion}`}
        >
          {props.label}
        </Text>
      </Tab>
    </View>
  );
}
