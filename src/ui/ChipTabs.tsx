import { Text, View, type JSX, type ViewRef } from "nsh";
import { Tab, Tabs } from "nsh/base";
import { colorMotion, controlMotion } from "./motion";

export function ChipTabs(props: { label: string; children?: JSX.Element }) {
  return (
    <Tabs
      accessibilityLabel={props.label}
      orientation="horizontal"
      class="h-full shrink-0 flex-row items-center gap-1 px-0.5"
      indicatorClass="inset-y-2.5 rounded-(--radius) bg-accent/20 ring-1 ring-accent/45"
    >
      {props.children}
    </Tabs>
  );
}

export function ChipTab(props: {
  label: string;
  selected: boolean;
  testID?: string;
  onPress: () => void;
}) {
  let anchor: ViewRef | null = null;
  const reveal = () => anchor?.reveal({ horizontal: "nearest", animated: false });
  return (
    <View class="shrink-0" ref={(node) => {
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
        class={`group h-7 shrink-0 flex-row items-center rounded-(--radius) px-2.5 hover:bg-muted/60 active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${controlMotion}`}
        onPress={() => {
          reveal();
          props.onPress();
        }}
      >
        <Text class={`shrink-0 text-sm font-medium text-muted-foreground group-hover:text-foreground group-selected:text-foreground ${colorMotion}`}>
          {props.label}
        </Text>
      </Tab>
    </View>
  );
}
