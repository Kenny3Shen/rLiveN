import { Canvas, cleanup, computed, createAnimatedValue, Easing, effect, reduceMotion, safeArea, signal, Text, token, untracked, View, type AnimatedNode, type CanvasNumber, type CanvasRenderingContext2D } from "nsh";
import type { DanmakuAppearance, VideoDanmakuItem } from "rlive-native";
import { danmakuCanvasFont, fitCanvasText, paintCanvasText } from "../live/danmakuCanvasText";
import type { PlaybackClock } from "../player/SeekablePlayer";
import { createVideoDanmakuClock, planVideoDanmakuRamp } from "./videoDanmakuClock";
import { createVideoDanmakuTimeline, type VideoDanmakuPlacement } from "./videoDanmakuTimeline";
import { isMobile } from "../shell/device";
import { mobileFullscreenActive } from "../player/fullscreen";

type CaptionCue = { start: number; end: number; text: string };

function clockSeconds(time: string): number {
  return time.replace(",", ".").split(":").reduce((result, part) => result * 60 + Number(part), 0);
}

export function readCaptionCues(source: string): CaptionCue[] {
  if (!source || source.length > 2 * 1024 * 1024) return [];
  if (source.trimStart().startsWith("{")) {
    try {
      const parsed: { body?: { from: number; to: number; content: string }[] } = JSON.parse(source);
      return (parsed.body ?? []).filter((cue) => typeof cue.content === "string" && Number.isFinite(cue.from) && cue.to > cue.from)
        .map((cue) => ({ start: cue.from, end: cue.to, text: cue.content }));
    } catch { return []; }
  }
  const cues: CaptionCue[] = [];
  for (const block of source.trim().split(/\r?\n\s*\r?\n/)) {
    const lines = block.split(/\r?\n/);
    const timeIndex = lines.findIndex((line) => line.includes("-->"));
    if (timeIndex < 0) continue;
    const [startText, endText] = lines[timeIndex].trim().split(/\s+-->\s+/);
    if (!startText || !endText) continue;
    const start = clockSeconds(startText);
    const end = clockSeconds(endText.split(/\s+/)[0]);
    const text = lines.slice(timeIndex + 1).join("\n").replace(/<[^>]*>/g, "");
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && text) cues.push({ start, end, text });
  }
  return cues;
}

const STEP_END = Easing.steps(1, "end");

type DanmakuWindow = { positionMs: number; throughMs: number };
type DanmakuPaint = { opacity: number; alpha: AnimatedNode; offsetX: CanvasNumber };

export function VideoOverlays(props: {
  clock: () => PlaybackClock;
  danmaku: readonly VideoDanmakuItem[];
  appearance: DanmakuAppearance;
  captions: readonly CaptionCue[];
}) {
  const cue = computed(() => {
    const clock = props.clock();
    return clock.advanced && !clock.seeking ? props.captions.find(({ start, end }) => start <= clock.position && clock.position < end)?.text : undefined;
  });
  const playhead = createAnimatedValue(0);
  const updateClock = createVideoDanmakuClock();
  const window = signal<DanmakuWindow | null>(null);
  const paints = new WeakMap<VideoDanmakuPlacement, DanmakuPaint>();
  let generation = 0;
  let startMs = 0;
  let targetMs = 0;
  let layout: { width: number; height: number; topInset?: number; font: string; area: number; speed: number; reduced: boolean; collect: ReturnType<typeof createVideoDanmakuTimeline> } | undefined;

  function reset(positionMs: number) {
    playhead.set(positionMs);
    startMs = targetMs = positionMs;
    layout = undefined;
  }

  cleanup(() => {
    generation += 1;
    playhead.set(0);
  });

  effect(() => {
    const enabled = props.danmaku.length > 0 && props.appearance.opacity > 0;
    const currentClock = enabled ? props.clock() : undefined;
    const reduced = reduceMotion();
    untracked(() => {
      const update = updateClock(currentClock, reduced, performance.now());
      if (!update) return;
      const currentGeneration = ++generation;
      if (update.kind === "clear") {
        reset(0);
        window.set(null);
        return;
      }
      if (update.kind === "snap") {
        if (update.reset) reset(update.positionMs);
        else playhead.set(update.positionMs);
        window.set({ positionMs: update.positionMs, throughMs: update.positionMs });
        return;
      }
      if (update.kind === "freeze") {
        void playhead.stop().then(({ value }) => {
          if (currentGeneration !== generation) return;
          targetMs = value;
          window.set({ positionMs: value, throughMs: value });
        });
        return;
      }

      const follow = (positionMs: number) => {
        if (currentGeneration !== generation) return;
        const ramp = planVideoDanmakuRamp(update, positionMs, performance.now());
        if (ramp) {
          targetMs = ramp.targetMs;
          void playhead.timing(targetMs, { duration: ramp.durationMs, easing: "linear" });
        }
        window.set({ positionMs, throughMs: targetMs });
      };
      if (update.anchorMs !== undefined) {
        reset(update.anchorMs);
        follow(update.anchorMs);
      } else if (update.retime || Math.min(update.durationLimitMs, update.projectionMs) < targetMs) {
        void playhead.stop().then(({ value }) => {
          if (currentGeneration !== generation) return;
          targetMs = value;
          follow(value);
        });
      } else {
        void playhead.getValue().then(follow);
      }
    });
  });

  function draw(context: CanvasRenderingContext2D, width: number, height: number) {
    const range = window();
    const entries = props.danmaku;
    const appearance = props.appearance;
    if (!range || !entries.length || appearance.opacity <= 0) return;
    const reduced = reduceMotion();
    const font = danmakuCanvasFont(appearance.fontSize);
    const { fontSize, area, speed, opacity } = appearance;
    const topInset = isMobile
      ? mobileFullscreenActive() ? Math.max(0, safeArea().top) : 0
      : undefined;
    context.font = font;
    context.textBaseline = "middle";
    context.lineJoin = "round";
    if (layout?.width !== width || layout.height !== height || layout.topInset !== topInset || layout.font !== font || layout.area !== area || layout.speed !== speed || layout.reduced !== reduced) {
      layout = { width, height, topInset, font, area, speed, reduced, collect: createVideoDanmakuTimeline({ width, height, fontSize, area, speed, topInset }, reduced, startMs) };
    }
    const placements = layout.collect(entries, range.positionMs, range.throughMs, (item) => {
      const maxWidth = width * 0.9;
      const textWidth = context.measureText(item.content).width;
      if (textWidth <= maxWidth) return { text: item.content, width: textWidth };
      const text = fitCanvasText(context, item.content, maxWidth);
      return text ? { text, width: context.measureText(text).width } : null;
    });
    const foreground = token("media-controls-foreground");
    for (const placement of placements) {
      const { item, text, width: textWidth, centerY, endMs, direction } = placement;
      let paint = paints.get(placement);
      if (paint?.opacity !== opacity) {
        const start = item.progressMs;
        const alpha = playhead.interpolate({ inputRange: [start - 1000, start, endMs], outputRange: [0, opacity, 0], easing: STEP_END });
        const offsetX = direction === 0 ? (width - textWidth) / 2 : playhead.interpolate({
          inputRange: [start, endMs], outputRange: direction === -1 ? [width, -textWidth] : [-textWidth, width],
        });
        paint = { opacity, alpha, offsetX };
        paints.set(placement, paint);
      }
      const color = Number.isInteger(item.color) && item.color >= 0 && item.color < 0xffffff ? `#${item.color.toString(16).padStart(6, "0")}` : foreground;
      context.save();
      context.globalAlpha = paint.alpha;
      context.translate(paint.offsetX, 0);
      paintCanvasText(context, text, 0, centerY, appearance.fontStroke, color);
      context.restore();
    }
  }

  return (
    <View class="absolute inset-0 overflow-hidden" style={{ pointerEvents: "none" }} accessibilityElementsHidden>
      <Canvas class="absolute inset-0" draw={(context, { width, height }) => draw(context, width, height)} />
      <If when={cue()}>
        {(text) => <View class="absolute inset-x-8 bottom-20 items-center"><Text class="line-clamp-3 rounded-md bg-media-stage/80 px-3 py-1 text-center text-lg text-media-controls-foreground">{text()}</Text></View>}
      </If>
    </View>
  );
}
