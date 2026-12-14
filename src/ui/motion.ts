import { createAnimatedValue, createMotion, Easing, effect, reduceMotion, type ViewStyle } from "nsh";

export const motionDuration = { press: 80, instant: 120, fast: 180, base: 240, slow: 320 } as const;
export const motionDistance = { small: 4, medium: 8, large: 16 } as const;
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

export function createEntrance(direction: "forward" | "back" | "up" | "fade") {
  const translateX = direction === "forward" ? motionDistance.medium : direction === "back" ? -motionDistance.medium : 0;
  const translateY = direction === "up" ? motionDistance.small : 0;
  return createMotion({
    enter: {
      duration: motionDuration.base,
      easing: Easing.out(Easing.cubic),
      keyframes: [{ opacity: 0, translateX, translateY }, { opacity: 1, translateX: 0, translateY: 0 }],
    },
  }).style;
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
