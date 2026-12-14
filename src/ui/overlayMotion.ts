import type { Align, Placement, ViewStyle } from "nsh";
import { motionDistance, motionDuration } from "./motion";

const enterEase = "cubic-bezier(0.22,1,0.36,1)" as const;
const exitEase = "cubic-bezier(0.4,0,1,1)" as const;
const popupScale = 0.97;
const restTranslate: [number, number] = [0, 0];

export type AnchoredMotion = {
  style: ViewStyle;
  startingStyle: ViewStyle;
  endingStyle: ViewStyle;
};

export function popupOrigin(placement: Placement, align: Align = "center"): string {
  const horizontal = align === "start" ? "left" : align === "end" ? "right" : "center";
  const vertical = align === "start" ? "top" : align === "end" ? "bottom" : "center";
  switch (placement) {
    case "top": return `bottom ${horizontal}`;
    case "bottom": return `top ${horizontal}`;
    case "left": return `right ${vertical}`;
    case "right": return `left ${vertical}`;
  }
}

export function popupOffset(placement: Placement, distance = motionDistance.medium): [number, number] {
  switch (placement) {
    case "top": return [0, distance];
    case "bottom": return [0, -distance];
    case "left": return [distance, 0];
    case "right": return [-distance, 0];
  }
}

export function anchoredMotion(placement: Placement, align: Align = "center"): AnchoredMotion {
  const transformOrigin = popupOrigin(placement, align);
  const translate = popupOffset(placement);
  return {
    style: {
      opacity: 1,
      translate: restTranslate,
      scale: 1,
      transformOrigin,
      transitionProperty: "opacity, transform",
      transitionDuration: motionDuration.base,
      transitionTimingFunction: enterEase,
    },
    startingStyle: {
      opacity: 0,
      translate,
      scale: popupScale,
      transformOrigin,
    },
    endingStyle: {
      opacity: 0,
      translate,
      scale: popupScale,
      transformOrigin,
      transitionDuration: motionDuration.fast,
      transitionTimingFunction: exitEase,
    },
  };
}

export const toastMotion = {
  base: `translate-x-0 transition duration-[${motionDuration.base}ms] ease-[${enterEase}] motion-reduce:transition-none`,
  starting: `opacity-0 translate-x-[${motionDistance.large}px]`,
  ending: `opacity-0 translate-x-[${motionDistance.medium}px] duration-[${motionDuration.fast}ms] ease-[${exitEase}]`,
  swiping: "transition-none",
} as const;

export const toastStackMotion = {
  duration: motionDuration.base,
  exitDuration: motionDuration.fast,
  expandedGap: motionDistance.medium,
};
