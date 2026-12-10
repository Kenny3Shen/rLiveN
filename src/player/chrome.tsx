import { cleanup, effect, signal, View, type JSX } from "nsh";

type ChromeEdge = "top" | "bottom";
const CHROME_IDLE_MS = 2_000;

export function createPlayerChrome(options: {
  canAutoHide: () => boolean;
  windowMode: () => string | null;
}) {
  const visible = signal(true);
  const hovered = new Set<ChromeEdge>();
  let focused = false;
  let lastActivity = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function held() {
    return !options.canAutoHide() || focused || hovered.size > 0;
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

  function reveal() {
    lastActivity = Date.now();
    visible.set(true);
    if (held()) clearTimer();
    else if (timer === undefined) timer = setTimeout(hideWhenIdle, CHROME_IDLE_MS);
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

  effect(() => {
    options.windowMode();
    reveal();
  });
  cleanup(clearTimer);

  return { visible, reveal, leaveStage, setHovered, setFocused };
}

export function PlayerChromeBand(props: {
  edge: ChromeEdge;
  visible: boolean;
  onHoverChange: (edge: ChromeEdge, hovered: boolean) => void;
  testID?: string;
  children: JSX.Element;
}) {
  const top = () => props.edge === "top";
  return (
    <View
      class={`absolute inset-x-0 z-20 transition-opacity duration-150 ease-out motion-reduce:transition-none ${top() ? "top-0" : "bottom-0"}`}
      style={{ opacity: props.visible ? 1 : 0, pointerEvents: props.visible ? "box-none" : "none" }}
      accessibilityElementsHidden={!props.visible}
      onMouseEnter={() => props.onHoverChange(props.edge, true)}
      onMouseLeave={() => props.onHoverChange(props.edge, false)}
    >
      <View
        accessible={false}
        class={
          top()
            ? "absolute inset-x-0 top-0 h-[95px] bg-linear-to-b from-media-stage/72 via-media-stage/24 via-66% to-transparent"
            : "absolute inset-x-0 bottom-0 h-[68px] bg-linear-to-t from-media-stage/50 via-media-stage/30 via-25% to-transparent"
        }
        style={{ pointerEvents: "none" }}
      />
      <View
        testID={props.testID}
        class={
          top()
            ? "flex-row items-center gap-2 pb-3 pl-3 pr-1.5 pt-[3px]"
            : "flex-row items-center justify-between gap-2 px-[10.8px] py-[3.6px]"
        }
        style={{ pointerEvents: "box-none" }}
      >
        {props.children}
      </View>
    </View>
  );
}
