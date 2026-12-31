import {
  effect, keymap, linkedSignal, List, Scroll, split, Text, View,
  type GestureResponderEvent, type JSX, type ListProps, type ScrollEvent, type WheelEvent,
} from "nsh";
import { Icon } from "./Icon";
import { isMobile } from "../shell/device";
import { spinMotion } from "./motion";
import { popupSurfaceClass } from "./styles";

type RefreshProps = {
  refreshing?: boolean;
  refreshDisabled?: boolean;
  onRefresh?: () => void;
  onScroll?: (event: ScrollEvent) => void;
  onWheel?: (event: WheelEvent) => void;
};

const pullThreshold = 64;
const refreshHint = isMobile ? "在列表顶部下拉刷新" : "在列表顶部向上滚动滚轮或下拉，也可按 F5 刷新";
const wheelPauseMs = 200;
const preciseThreshold = 40;

export function createWheelRefresh() {
  let lastWheel = -Infinity;
  let distance = 0;
  let blocked = false;

  return ({ delta, deltaMode, modifiers }: WheelEvent, ready: boolean, now = Date.now()) => {
    if (now - lastWheel >= wheelPauseMs) {
      distance = 0;
      blocked = false;
    }
    lastWheel = now;
    if (!ready || delta.y >= -Math.abs(delta.x) || modifiers.control || modifiers.shift || modifiers.alt || modifiers.platform) {
      blocked = true;
    }
    if (blocked) return false;
    distance -= delta.y;
    if (deltaMode === "points" && distance < preciseThreshold) return false;
    blocked = true;
    return true;
  };
}

function createRefresh(props: RefreshProps, initialOffset = 0) {
  let atTop = initialOffset <= 0;
  let start: GestureResponderEvent | undefined;
  const wheelRefresh = createWheelRefresh();
  const enabled = () => !!props.onRefresh && !props.refreshDisabled && !props.refreshing;
  const prompt = linkedSignal(() => {
    enabled();
    return "";
  });
  let source: "desktop" | "native" | undefined;
  const manual = linkedSignal(() => props.refreshing ? source : undefined);
  const showingProgress = () => manual() === "desktop";

  function cancel() {
    start = undefined;
    prompt.set("");
  }

  function refresh(origin: "desktop" | "native" = "desktop") {
    cancel();
    if (!enabled()) return;
    source = origin;
    props.onRefresh?.();
    manual.set(origin);
  }

  effect(() => {
    if (!props.refreshing) source = undefined;
    if (!enabled()) {
      start = undefined;
      return;
    }
    return keymap.bind("f5", () => refresh());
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
    onWheel(event: WheelEvent) {
      if (wheelRefresh(event, atTop && !start && enabled())) refresh();
      props.onWheel?.(event);
    },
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
        <If when={showingProgress() || !!prompt()}>
          <View class="absolute inset-x-0 top-2 items-center" style={{ pointerEvents: "none" }}>
            <View class={`${popupSurfaceClass} flex-row items-center gap-2 rounded-full px-3 py-1 shadow-sm`}>
              <Icon name="refresh-cw" size={14} tone="muted" class={showingProgress() ? spinMotion : undefined} />
              <Text accessibilityLiveRegion="polite" class="text-sm text-popover-foreground">
                {showingProgress() ? "正在刷新" : prompt()}
              </Text>
            </View>
          </View>
        </If>
      </View>
    );
  }

  return {
    frame, refresh: () => refresh("native"), onScroll,
    onWheel: mouse.onWheel,
    refreshing: () => manual() === "native" && !!props.refreshing,
  };
}

export function RefreshList<T>(props: Omit<ListProps<T>, "each" | "onWheel"> & RefreshProps & { each: readonly T[] }) {
  const [own, list] = split(props, ["refreshDisabled", "onRefresh", "onScroll", "onWheel", "refreshing", "children"]);
  const pull = createRefresh(own, props.contentOffset?.y);
  return pull.frame(
    <List
      {...list}
      smoothWheel
      onWheel={pull.onWheel}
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
      onWheel={pull.onWheel}
      accessibilityHint={refreshHint}
      refreshing={pull.refreshing()}
      onRefresh={pull.refresh}
      onScroll={pull.onScroll}
    >
      {props.children}
    </Scroll>,
  );
}
