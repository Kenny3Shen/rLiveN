import { cleanup, createAnimatedValue, Easing, reduceMotion, View, type JSX, type ViewStyle } from "nsh";
import { motionDistance, motionDuration } from "./motion";

const REVEAL_LIMIT = 10;
const REVEAL_STAGGER = 40;

export type CollectionMotion = {
  claim: (index: number) => ViewStyle | undefined;
};

export function createCollectionMotion(columns = () => 1, animateFirstBatch = true): CollectionMotion {
  const rows = new Map<number, ViewStyle>();
  let open = animateFirstBatch;
  let timer: ReturnType<typeof setTimeout> | undefined;

  cleanup(() => {
    open = false;
    if (timer !== undefined) clearTimeout(timer);
  });

  return {
    claim(index: number) {
      if (!open) return;
      if (timer === undefined) {
        timer = setTimeout(() => {
          open = false;
          rows.clear();
          timer = undefined;
        }, 0);
      }
      const row = Math.floor(index / Math.max(1, columns()));
      if (row < 0 || row >= REVEAL_LIMIT || reduceMotion()) return;
      const existing = rows.get(row);
      if (existing) return existing;
      const progress = createAnimatedValue(0);
      const offset = progress.interpolate({ inputRange: [0, 1], outputRange: [motionDistance.medium, 0] });
      const style: ViewStyle = { opacity: progress, translate: [0, offset] };
      rows.set(row, style);
      void progress.timing(1, {
        duration: motionDuration.slow,
        delay: row * REVEAL_STAGGER,
        easing: Easing.out(Easing.cubic),
      });
      return style;
    },
  };
}

export function CollectionRevealItem(props: {
  reveal: CollectionMotion;
  index: () => number;
  children: JSX.Element;
}) {
  const index = props.index();
  const style = props.reveal.claim(index);
  if (!style) return props.children;
  return (
    <View class="min-w-0 w-full" style={props.index() === index && !reduceMotion() ? style : undefined}>
      {props.children}
    </View>
  );
}
