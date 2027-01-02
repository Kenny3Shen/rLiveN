import { cleanup, computed, effect, linkedSignal, platform, safeArea, View, type JSX } from "nsh";
import { currentWindow } from "nsh/desktop";
import { chromeMotion } from "../ui/motion";
import { mobileFullscreenActive } from "./fullscreen";

type ChromeEdge = "top" | "bottom";
const CHROME_IDLE_MS = 2_000;

export const playerControlGroupClass = platform.desktop ? "flex-row items-center gap-1" : "flex-row items-center";

export function createPlayerChrome(options: {
  canAutoHide: () => boolean;
  canHide?: () => boolean;
}) {
  const canAutoHide = computed(options.canAutoHide);
  const canHide = computed(() => options.canHide?.() ?? canAutoHide());
  const visible = linkedSignal(() => { canAutoHide(); canHide(); return true; });
  const hovered = new Set<ChromeEdge>();
  let focused = false;
  let lastActivity = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function held() {
    return !canAutoHide() || focused || hovered.size > 0;
  }

  function clearTimer() {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  }

  function hideWhenIdle() {
    timer = undefined;
    if (held()) return;
    const remaining = CHROME_IDLE_MS - (Date.now() - lastActivity);
    if (remaining > 0) timer = setTimeout(hideWhenIdle, remaining);
    else visible.set(false);
  }

  function restartIdleTimer() {
    lastActivity = Date.now();
    if (held()) clearTimer();
    else if (timer === undefined) timer = setTimeout(hideWhenIdle, CHROME_IDLE_MS);
  }

  function reveal() {
    visible.set(true);
    restartIdleTimer();
  }

  function toggle() {
    focused = false;
    if (!canHide()) {
      reveal();
      return;
    }
    if (visible()) {
      clearTimer();
      visible.set(false);
    } else reveal();
  }

  function leaveStage() {
    hovered.clear();
    clearTimer();
    if (!held()) visible.set(false);
  }

  function setHovered(edge: ChromeEdge, value: boolean) {
    if (value) hovered.add(edge);
    else if (!hovered.delete(edge)) return;
    reveal();
  }

  function setFocused(value: boolean) {
    focused = value;
    reveal();
  }

  effect(restartIdleTimer);
  const stopModeChange = currentWindow().on("modeChange", reveal);
  cleanup(() => {
    stopModeChange();
    clearTimer();
  });

  return { visible, reveal, toggle, leaveStage, setHovered, setFocused };
}

export function PlayerChromeBand(props: {
  edge: ChromeEdge;
  inFlow?: boolean;
  visible: boolean;
  onHoverChange: (edge: ChromeEdge, hovered: boolean) => void;
  testID?: string;
  children: JSX.Element;
}) {
  const top = () => props.edge === "top";
  return (
    <View
      class={props.inFlow ? "shrink-0 bg-media-stage" : `absolute inset-x-0 z-20 ${chromeMotion(props.edge, props.visible)} ${top() ? "top-0" : "bottom-0"}`}
      style={{ pointerEvents: props.visible ? "box-none" : "none" }}
      accessibilityElementsHidden={!props.visible}
      onMouseEnter={() => props.onHoverChange(props.edge, true)}
      onMouseLeave={() => props.onHoverChange(props.edge, false)}
    >
      <If when={!props.inFlow}><View
        accessible={false}
        class={
          top()
            ? "absolute inset-x-0 top-0 h-[95px] bg-linear-to-b from-media-stage/72 via-media-stage/24 via-66% to-transparent"
            : "absolute inset-x-0 bottom-0 h-full min-h-[68px] bg-linear-to-t from-media-stage/50 via-media-stage/30 via-25% to-transparent"
        }
        style={{ pointerEvents: "none" }}
      /></If>
      <View
        testID={props.testID}
        class={
          top()
            ? `flex-row items-center ${platform.desktop ? "gap-2" : "gap-0.5"} pb-3 pl-3 pr-1.5 pt-[3px]`
            : "flex-row items-center justify-between gap-2 px-3 py-1"
        }
        style={mobileFullscreenActive()
          ? {
            pointerEvents: "box-none",
            paddingLeft: Math.max(12, safeArea().left),
            paddingRight: Math.max(top() ? 6 : 12, safeArea().right),
            ...(top()
              ? { paddingTop: Math.max(3, safeArea().top) }
              : { paddingBottom: Math.max(4, safeArea().bottom) }),
          }
          : { pointerEvents: "box-none" }}
      >
        {props.children}
      </View>
    </View>
  );
}
