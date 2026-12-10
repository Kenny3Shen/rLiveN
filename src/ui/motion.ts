/**
 * Motion classes shared by controls.
 *
 * rLive's desktop press feedback is short on the way down and settles on the
 * way back. Reduced motion keeps the state change but removes movement.
 */
export const controlMotion =
  "transition duration-[220ms] ease-out active:duration-[80ms] active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100";

export const colorMotion = "transition-colors duration-150 ease-out motion-reduce:transition-none";

export const popupMotion = "transition-opacity duration-150 ease-out motion-reduce:transition-none";
