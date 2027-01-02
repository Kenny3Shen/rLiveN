import { computed, createAnimatedValue, createMotion, Easing, effect, reduceMotion, safeArea, signal, untracked, windowSize, type PanEvent, type ViewStyle } from "nsh";
import { tabTransitionPreference } from "./tabTransitionPreference";

export const motionDuration = { press: 80, instant: 120, fast: 180, base: 240, slow: 320 } as const;
export const motionDistance = { small: 4, medium: 8, large: 16, tab: 64 } as const;
export const motionScale = { button: 0.97, icon: 0.95, glyph: 0.64 } as const;
export const revealSpring = { stiffness: 720, damping: 53, mass: 1 } as const;

const settle = "ease-[cubic-bezier(0.22,1,0.36,1)]";
const instant = `duration-[${motionDuration.instant}ms] ease-out motion-reduce:transition-none`;
const fast = `duration-[${motionDuration.fast}ms] ${settle} motion-reduce:transition-none`;
const press = `transition ${fast} motion-safe:active:duration-[${motionDuration.press}ms]`;

export const controlMotion = `${press} motion-safe:active:scale-[${motionScale.button}]`;
export const iconMotion = `${press} motion-safe:active:scale-[${motionScale.icon}]`;
export const colorMotion = `transition-colors ${instant}`;
export const fadeMotion = `transition-opacity ${instant}`;
export const popupMotion = `transition-opacity ${fast}`;
export const thumbMotion = `transition-transform ${fast}`;
export const coverMotion = `transition-transform duration-[${motionDuration.base}ms] ease-out motion-safe:group-hover:scale-[1.015] motion-reduce:transition-none`;
export const markMotion = `transition ${fast} motion-safe:scale-75 group-checked:scale-100`;
export const spinMotion = "animate-spin motion-reduce:animate-none";
export const skeletonMotion = "animate-pulse motion-reduce:animate-none";

export function chromeMotion(edge: "top" | "bottom", visible: boolean, grouped = false) {
  const shift = edge === "top" ? "-translate-y-1" : "translate-y-1";
  const reveal = grouped ? "group-hover:translate-y-0 group-focus-within:translate-y-0 group-hover:opacity-100 group-focus-within:opacity-100" : "";
  return visible
    ? `transition ${fast} opacity-100 translate-y-0`
    : `transition ${instant} opacity-0 motion-safe:${shift} ${reveal}`;
}

type Entrance = "forward" | "back" | "up" | "fade";

function entranceSpec(direction: Entrance) {
  const translateX = direction === "forward" ? motionDistance.medium : direction === "back" ? -motionDistance.medium : 0;
  const translateY = direction === "up" ? motionDistance.small : 0;
  return {
    duration: motionDuration.base,
    easing: Easing.out(Easing.cubic),
    keyframes: [{ opacity: 0, translateX, translateY }, { opacity: 1, translateX: 0, translateY: 0 }],
  };
}

export function createEntrance(direction: Entrance) {
  return createMotion({ enter: entranceSpec(direction) }).style;
}

export function createPageTransition() {
  const motion = createMotion();
  return {
    style: motion.style,
    play(direction: Entrance) {
      if (reduceMotion()) motion.reset();
      else void motion.play(entranceSpec(direction));
    },
  };
}

export function createTabTransition(active: () => unknown, position: () => number | readonly number[]) {
  const progress = createAnimatedValue(1);
  let swipedTo: number | undefined;
  const fromRight = progress.interpolate({ inputRange: [0, 1], outputRange: [motionDistance.tab, 0] });
  const fromLeft = fromRight.mul(-1);
  const slideOpacity = progress.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] });
  type Change = { key: unknown; path: readonly number[]; direction: number; animate: boolean };
  const change = computed<Change>((last: Change | undefined) => {
    const key = active();
    const index = position();
    const path = typeof index === "number" ? [index] : index;
    if (reduceMotion() || !last) return { key, path, direction: 0, animate: false };
    if (key === last.key) return { ...last, path, animate: false };
    if (path[0] === swipedTo) return { key, path, direction: 0, animate: false };
    const level = path.findIndex((value, depth) => value !== last.path[depth]);
    const slide = level >= 0 && path[level] >= 0 && last.path[level] >= 0 && untracked(tabTransitionPreference) === "slide";
    const direction = slide ? Math.sign(path[level] - last.path[level]) : 0;
    return { key, path, direction, animate: true };
  });
  effect(() => {
    const { animate, direction } = change();
    if (reduceMotion()) return progress.set(1);
    if (!animate) return;
    progress.set(0);
    void progress.timing(1, {
      duration: direction ? motionDuration.base : motionDuration.fast,
      easing: Easing.out(Easing.cubic),
    });
  });
  function style(): ViewStyle {
    const { direction } = change();
    if (!direction) return { opacity: progress };
    return { opacity: slideOpacity, translate: [direction > 0 ? fromRight : fromLeft, 0] };
  }
  return Object.assign(style, {
    finishSwipe(index: number) {
      progress.set(1);
      swipedTo = index;
      queueMicrotask(() => { swipedTo = undefined; });
    },
  });
}

export function createSidebarReveal(visible: () => boolean): ViewStyle {
  const progress = createAnimatedValue(0);
  const offset = progress.interpolate({ inputRange: [0, 1], outputRange: [motionDistance.medium, 0] });
  effect(() => {
    if (!visible() || reduceMotion()) progress.set(visible() ? 1 : 0);
    else void progress.timing(1, { duration: motionDuration.base, easing: "easeOut" });
  });
  return { opacity: progress, translate: [offset, 0] };
}

const drawerPan = { activeOffsetX: 18, failOffsetY: 12, direction: "right" } as const;

export function createDrawerMotion(options: {
  enabled: () => boolean;
  visible: () => boolean;
  canSwipe: () => boolean;
  onClose: () => void;
}) {
  const width = computed(() => {
    const { left, right } = safeArea();
    return Math.max(1, Math.min(360, (windowSize().width - left - right) * 0.88));
  });
  const open = computed(() => options.enabled() && options.visible());
  const offset = createAnimatedValue(open() ? 0 : width());
  const moving = computed(() => {
    const span = width();
    const translate = offset.interpolate({ inputRange: [0, span], outputRange: [0, span] });
    const opacity = offset.interpolate({ inputRange: [0, span], outputRange: [1, 0] });
    return { style: { translate: [translate, 0] } satisfies ViewStyle, backdropStyle: { opacity } };
  });
  type Change = { open: boolean; enabled: boolean; animate: boolean; width: number };
  const change = computed<Change>((previous: Change | undefined) => {
    const enabled = options.enabled();
    const span = width();
    const visible = open();
    const animate = !reduceMotion() && enabled && previous?.enabled === true && previous.width === span && previous.open !== visible;
    return { open: visible, enabled, animate, width: span };
  });
  const finishedExit = signal<Change>();
  let releaseVelocity = 0;
  effect(() => {
    const state = change();
    const target = state.open ? 0 : state.width;
    const velocity = releaseVelocity;
    releaseVelocity = 0;
    if (!state.animate) return offset.set(target);
    let active = true;
    void offset.spring(target, { ...revealSpring, velocity }).then(({ finished }) => {
      if (active && finished && !state.open) finishedExit.set(state);
    });
    return () => { active = false; };
  });

  function onPanEnd({ cancelled, translation, velocity }: PanEvent) {
    if (!open()) return;
    if (!cancelled && options.canSwipe() && translation.x > Math.abs(translation.y) * 1.25 &&
        (translation.x > 40 || (translation.x > drawerPan.activeOffsetX && velocity.x > 650))) {
      releaseVelocity = velocity.x;
      options.onClose();
    } else if (reduceMotion()) offset.set(0);
    else void offset.spring(0, { ...revealSpring, velocity: cancelled ? 0 : velocity.x });
  }

  const swipe = () => open() && options.canSwipe();
  return {
    rendered: () => open() || (change().animate && finishedExit() !== change()),
    style: () => moving().style,
    backdropStyle: () => moving().backdropStyle,
    pan: () => swipe() && !reduceMotion() ? { x: offset } : undefined,
    panActivation: () => swipe() ? drawerPan : undefined,
    onPanEnd: () => swipe() ? onPanEnd : undefined,
  };
}
