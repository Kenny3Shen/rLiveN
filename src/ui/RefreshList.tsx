import {
  effect, keymap, List, Scroll, signal, split, Text, View,
  type GestureResponderEvent, type JSX, type ListProps, type ScrollEvent,
} from "nsh";
import { Icon } from "./Icon";

type RefreshProps = {
  refreshing?: boolean;
  refreshDisabled?: boolean;
  onRefresh?: () => void;
  onScroll?: (event: ScrollEvent) => void;
};

const pullThreshold = 64;
const refreshHint = "在列表顶部下拉或按 F5 刷新";

function createRefresh(props: RefreshProps, initialOffset = 0) {
  let atTop = initialOffset <= 0;
  let start: GestureResponderEvent | undefined;
  const prompt = signal("");
  const manual = signal(false);
  const enabled = () => !!props.onRefresh && !props.refreshDisabled && !props.refreshing;

  function cancel() {
    start = undefined;
    prompt.set("");
  }

  function refresh() {
    cancel();
    if (!enabled()) return;
    props.onRefresh?.();
    manual.set(!!props.refreshing);
  }

  effect(() => {
    if (!props.refreshing) manual.set(false);
    if (!enabled()) return cancel();
    return keymap.bind("f5", refresh);
  });

  function onScroll(event: ScrollEvent) {
    atTop = event.offset.y <= 0;
    if (!atTop && start) cancel();
    props.onScroll?.(event);
  }

  function distance(event: GestureResponderEvent) {
    if (!start || event.identifier !== start.identifier) return 0;
    const down = event.pageY - start.pageY;
    return down > Math.abs(event.pageX - start.pageX) ? down : 0;
  }

  const mouse = {
    onTouchStartCapture(event: GestureResponderEvent) {
      if (atTop && enabled() && event.pointerType === "mouse") start = event;
    },
    onTouchMoveCapture(event: GestureResponderEvent) {
      if (!start) return;
      const down = distance(event);
      prompt.set(down >= pullThreshold ? "松开刷新" : down > 8 ? "下拉刷新" : "");
    },
    onTouchEndCapture(event: GestureResponderEvent) {
      if (distance(event) >= pullThreshold) refresh();
      else cancel();
    },
    onTouchCancelCapture: cancel,
  };

  function frame(content: JSX.Element) {
    return (
      <View class="relative min-h-0 flex-1" {...mouse}>
        {content}
        <If when={prompt()}>
          <View class="absolute inset-x-0 top-2 items-center" style={{ pointerEvents: "none" }}>
            <View class="flex-row items-center gap-2 rounded-full border border-border bg-popover px-3 py-1 shadow-sm">
              <Icon name="refresh-cw" size={14} tone="muted" />
              <Text accessibilityLiveRegion="polite" class="text-sm text-popover-foreground">{prompt()}</Text>
            </View>
          </View>
        </If>
      </View>
    );
  }

  return { frame, refresh, onScroll, refreshing: () => manual() && !!props.refreshing };
}

export function RefreshList<T>(props: Omit<ListProps<T>, "each"> & RefreshProps & { each: readonly T[] }) {
  const [own, list] = split(props, ["refreshDisabled", "onRefresh", "onScroll", "refreshing", "children"]);
  const pull = createRefresh(own, props.contentOffset?.y);
  return pull.frame(
    <List
      {...list}
      smoothWheel
      accessibilityHint={refreshHint}
      refreshing={pull.refreshing()}
      onRefresh={pull.refresh}
      onScroll={pull.onScroll}
    >
      {own.children}
    </List>,
  );
}

export function RefreshEmpty(props: RefreshProps & { testID?: string; children?: JSX.Element }) {
  const pull = createRefresh(props);
  return pull.frame(
    <Scroll
      class="min-h-0 flex-1"
      contentClass="grow"
      testID={props.testID}
      smoothWheel
      accessibilityHint={refreshHint}
      refreshing={pull.refreshing()}
      onRefresh={pull.refresh}
      onScroll={pull.onScroll}
    >
      {props.children}
    </Scroll>,
  );
}
