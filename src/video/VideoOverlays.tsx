import { Canvas, computed, effect, reduceMotion, signal, Text, token, View, type CanvasRenderingContext2D } from "nsh";
import type { DanmakuAppearance, VideoDanmakuItem } from "rlive-native";
import { danmakuCanvasFont, fitCanvasText, paintCanvasText } from "../live/danmakuCanvasText";
import type { PlaybackClock } from "../player/SeekablePlayer";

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

const MAX_LIFETIME_MS = 16_000;
const TOP_INSET = 36;
const BOTTOM_INSET = 72;

type Placement = { item: VideoDanmakuItem; text: string; width: number; y: number; lifetime: number; direction: number };

function layoutDanmaku(
  context: CanvasRenderingContext2D,
  entries: readonly VideoDanmakuItem[],
  width: number,
  height: number,
  appearance: DanmakuAppearance,
  reduced: boolean,
) {
  const lineHeight = Math.ceil(appearance.fontSize * 1.35);
  const usable = height - TOP_INSET - BOTTOM_INSET;
  const totalLanes = Math.floor(usable / lineHeight);
  const count = Math.min(totalLanes, Math.floor(height * appearance.area / lineHeight));
  if (count < 1 || width <= 0) return [];
  const lanes = Array.from({ length: totalLanes }, () => ({ freeAt: 0, endAt: 0, direction: 0 }));
  const speed = Math.max(50, appearance.speed, width * 1.9 / (MAX_LIFETIME_MS / 1000));
  const placements: Placement[] = [];

  for (const item of entries) {
    const fixed = reduced || item.mode === 4 || item.mode === 5;
    const lower = item.mode === 4;
    const direction = fixed ? 0 : item.mode === 6 ? 1 : -1;
    const at = item.progressMs;
    const text = fitCanvasText(context, item.content, width * 0.9);
    if (!text) continue;
    const textWidth = context.measureText(text).width;
    const lifetime = fixed ? (reduced ? 2_000 : 4_000) : (width + textWidth) / speed * 1000;
    for (let index = 0; index < count; index += 1) {
      const lane = lower ? totalLanes - 1 - index : index;
      const previous = lanes[lane];
      const freeAt = !fixed && previous.direction === direction ? previous.freeAt : previous.endAt;
      if (freeAt > at) continue;
      const endAt = Math.max(previous.endAt, at + lifetime);
      lanes[lane] = { direction, endAt, freeAt: fixed ? endAt : at + (textWidth + 16) / speed * 1000 };
      const y = TOP_INSET + (lane + 0.5) * lineHeight;
      placements.push({ item, text, width: textWidth, y, lifetime, direction });
      break;
    }
  }
  return placements;
}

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
  const frame = signal(0);
  let anchorTime = performance.now();
  let cache: { entries: readonly VideoDanmakuItem[]; width: number; height: number; appearance: DanmakuAppearance; reduced: boolean; placements: Placement[] } | undefined;

  effect(() => {
    const clock = props.clock();
    anchorTime = performance.now();
    if (!clock.running || reduceMotion() || !props.danmaku.length || props.appearance.opacity <= 0) return;
    let handle = requestAnimationFrame(function tick() {
      frame.update((value) => value + 1);
      handle = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(handle);
  });

  function draw(context: CanvasRenderingContext2D, width: number, height: number) {
    frame();
    const clock = props.clock();
    const entries = props.danmaku;
    const appearance = props.appearance;
    if (!clock.advanced || clock.seeking || (clock.duration > 0 && clock.position >= clock.duration) || !entries.length || appearance.opacity <= 0) return;
    const reduced = reduceMotion();
    const now = clock.position * 1000 + (clock.running && !reduced ? Math.min(250, performance.now() - anchorTime) * clock.rate : 0);
    context.font = danmakuCanvasFont(appearance.fontSize);
    context.textBaseline = "middle";
    context.lineJoin = "round";
    context.globalAlpha = appearance.opacity;
    if (cache?.entries !== entries || cache.width !== width || cache.height !== height || cache.appearance !== appearance || cache.reduced !== reduced) {
      cache = { entries, width, height, appearance, reduced, placements: layoutDanmaku(context, entries, width, height, appearance, reduced) };
    }
    const firstTime = now - MAX_LIFETIME_MS;
    const placements = cache.placements;
    let low = 0;
    let high = placements.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (placements[middle].item.progressMs < firstTime) low = middle + 1;
      else high = middle;
    }
    const foreground = token("media-controls-foreground");
    for (let index = low; index < placements.length; index += 1) {
      const { item, text, width: textWidth, y, lifetime, direction } = placements[index];
      const age = now - item.progressMs;
      if (age < 0) break;
      if (age >= lifetime) continue;
      const travel = age / lifetime * (width + textWidth);
      const x = direction === -1 ? width - travel : direction === 1 ? travel - textWidth : (width - textWidth) / 2;
      const color = Number.isInteger(item.color) && item.color >= 0 && item.color < 0xffffff ? `#${item.color.toString(16).padStart(6, "0")}` : foreground;
      paintCanvasText(context, text, x, y, appearance.fontStroke * 2, color);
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
