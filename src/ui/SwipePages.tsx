import {
  batch, cleanup, computed, context, createAnimatedValue, effect, reduceMotion, safeArea, signal,
  untracked, View, windowSize, type GestureResponderEvent, type JSX, type PanDirection, type PanEvent, type ViewStyle,
} from "nsh";
import { isMobile } from "../shell/device";
import { adjacentSwipeIndex, horizontalSwipeAllowedStart, horizontalSwipeStep, singleSwipePointer, swipeActivation, swipeTranslation } from "./horizontalSwipe";
import { revealSpring, type createTabTransition } from "./motion";

type SwipePagesProps = {
  index: number;
  count: number;
  enabled?: boolean;
  direction?: PanDirection;
  onIndexChange: (index: number) => void;
  transition: ReturnType<typeof createTabTransition>;
  class?: string;
  hidden?: boolean;
  testID?: string;
  children: JSX.Element;
  preview?: (index: number) => JSX.Element;
  contentClass?: string;
};

function createPager(props: SwipePagesProps) {
  const width = signal(0);
  const moving = signal(false);
  const enabled = () => props.enabled !== false && !props.hidden && props.count > 1 && props.index >= 0 && width() > 0;
  const offset = createAnimatedValue(0);
  const positions = computed(() => {
    const span = Math.max(1, width());
    const shift = offset.interpolate(swipeTranslation(span, props.index, props.count));
    return [shift.add(-span), shift, shift.add(span)];
  });
  let generation = 0;
  let dragging = false;
  let singlePointer = false;

  function reset() {
    generation++;
    dragging = false;
    offset.set(0);
    moving.set(false);
  }

  effect(() => {
    props.index;
    props.count;
    props.direction;
    enabled();
    width();
    reduceMotion();
    if (dragging || untracked(moving)) untracked(reset);
  });
  cleanup(() => { generation++; });

  function touchStart({ touches, pointerType }: GestureResponderEvent) {
    singlePointer = singleSwipePointer(pointerType, touches.length);
  }

  function start({ origin }: PanEvent) {
    generation++;
    const insets = safeArea();
    dragging = singlePointer && enabled() && horizontalSwipeAllowedStart({
      originX: origin.x, surfaceWidth: windowSize().width,
      leftGutter: insets.left + 8, rightGutter: insets.right + 8,
    });
    moving.set(dragging && !reduceMotion());
  }

  function land(next: number | null) {
    batch(() => {
      reset();
      if (next === null) return;
      props.transition.finishSwipe(next);
      props.onIndexChange(next);
    });
  }

  function end({ cancelled, translation, value, velocity }: PanEvent) {
    if (!dragging || !enabled()) return reset();
    dragging = false;
    const interrupted = cancelled || !singlePointer;
    const step = interrupted ? null : horizontalSwipeStep({
      dx: value?.x ?? translation.x, dy: translation.y, velocityX: velocity.x, surfaceWidth: width(),
    });
    const next = step === null || (props.direction === "left" && step !== 1) || (props.direction === "right" && step !== -1)
      ? null : adjacentSwipeIndex(props.index, props.count, step);
    if (reduceMotion()) return land(next);
    const current = generation;
    const target = next === null ? 0 : (props.index - next) * width();
    void offset.spring(target, { ...revealSpring, velocity: interrupted ? 0 : velocity.x }).then(({ finished }) => {
      if (finished && current === generation) land(next);
    });
  }

  function style(index: number): ViewStyle {
    const distance = index - props.index;
    if (!moving() || Math.abs(distance) > 1) return { display: distance ? "none" : "flex" };
    return { translate: [positions()[distance + 1], 0], pointerEvents: distance ? "none" : "auto" };
  }

  return { width, enabled, touchStart, start, end, offset, moving, style };
}

const Pages = context<{
  index: () => number;
  moving: () => boolean;
  style: (index: number) => ViewStyle;
} | null>(null);

export function SwipePage(props: { index: number; label?: string; keepMounted?: boolean; children: JSX.Element }) {
  const pages = Pages()!;
  const active = () => pages.index() === props.index;
  const adjacent = () => pages.moving() && Math.abs(pages.index() - props.index) === 1;
  return (
    <If when={props.keepMounted || active() || adjacent()}>
      <View class={isMobile ? "absolute inset-0 min-h-0 min-w-0 overflow-hidden" : "relative min-h-0 min-w-0 flex-1"}
        role={props.label ? "tabpanel" : undefined} accessibilityLabel={props.label}
        style={pages.style(props.index)} disabled={!active()} accessibilityElementsHidden={!active()}
        importantForAccessibility={active() ? "auto" : "no-hide-descendants"}>
        {props.children}
      </View>
    </If>
  );
}

export function SwipePages(props: SwipePagesProps) {
  const pager = isMobile ? createPager(props) : undefined;
  const pages = {
    index: () => props.index,
    moving: () => pager?.moving() ?? false,
    style: (index: number): ViewStyle => pager?.style(index) ?? { display: index === props.index ? "flex" : "none" },
  };
  const previews = computed(() => pages.moving() && props.preview
    ? [props.index - 1, props.index + 1].filter((index) => index >= 0 && index < props.count) : []);
  return (
    <View class={`relative min-h-0 min-w-0 flex-1 ${props.class ?? ""}`} classList={{ hidden: props.hidden, "overflow-hidden": isMobile }}
      testID={props.testID} style={props.transition()}
      onLayout={pager ? ({ bounds }) => pager.width.set(bounds.size.width) : undefined}
      onTouchStartCapture={pager?.enabled() ? pager.touchStart : undefined}
      pan={pager?.enabled() && !reduceMotion() ? { x: pager.offset } : undefined}
      panActivation={pager?.enabled() ? { ...swipeActivation, direction: props.direction } : undefined}
      onPanStart={pager?.enabled() ? pager.start : undefined}
      onPanEnd={pager?.enabled() ? pager.end : undefined}>
      <Pages.Provider value={pages}>
        <If when={Boolean(props.preview)} else={props.children}>
          <View class={`min-h-0 min-w-0 flex-1 ${props.contentClass ?? ""}`} style={pager?.style(props.index)}>{props.children}</View>
          <Each of={previews()}>
            {(index) => <SwipePage index={index()}>
              <View class={`min-h-0 min-w-0 flex-1 ${props.contentClass ?? ""}`}>{props.preview?.(index())}</View>
            </SwipePage>}
          </Each>
        </If>
      </Pages.Provider>
    </View>
  );
}
