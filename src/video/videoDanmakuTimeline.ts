import type { DanmakuAppearance, VideoDanmakuItem } from "rlive-native";

const MAX_LIFETIME_MS = 16_000;
const STATIC_LIFETIME_MS = 2_000;
const TOP_INSET = 36;
const BOTTOM_INSET = 72;
const LANE_GAP = 16;

type Geometry = Pick<DanmakuAppearance, "fontSize" | "area" | "speed"> & {
  width: number;
  height: number;
  topInset?: number;
};
type MeasuredText = { text: string; width: number };

export type VideoDanmakuPlacement = MeasuredText & {
  item: VideoDanmakuItem;
  lane: number;
  centerY: number;
  endMs: number;
  direction: -1 | 0 | 1;
};

export function danmakuKey(item: VideoDanmakuItem): string {
  return `${item.id}:${item.progressMs}:${item.content}`;
}

export function danmakuIndexAt(entries: readonly VideoDanmakuItem[], milliseconds: number): number {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (entries[middle].progressMs < milliseconds) low = middle + 1;
    else high = middle;
  }
  return low;
}

function hasEntry(entries: readonly VideoDanmakuItem[], item: VideoDanmakuItem): boolean {
  for (let index = danmakuIndexAt(entries, item.progressMs); index < entries.length; index += 1) {
    const candidate = entries[index];
    if (candidate.progressMs !== item.progressMs) break;
    if (candidate.id === item.id && candidate.content === item.content) return true;
  }
  return false;
}

export function createVideoDanmakuTimeline({ width, height, fontSize, area, speed, topInset = TOP_INSET }: Geometry, reduced: boolean, startMs: number) {
  const insetTop = Math.max(0, Number.isFinite(topInset) ? topInset : TOP_INSET);
  const lineHeight = Math.ceil(fontSize * 1.35);
  const totalLanes = Math.max(0, Math.floor((height - insetTop - BOTTOM_INSET) / lineHeight));
  const laneCount = Math.min(totalLanes, Math.floor(height * area / lineHeight));
  const pixelsPerMs = Math.max(50, speed, width * 1.9 / (MAX_LIFETIME_MS / 1000)) / 1000;
  let source: readonly VideoDanmakuItem[] | undefined;
  let placements: VideoDanmakuPlacement[] = [];
  let cursor = 0;

  return (entries: readonly VideoDanmakuItem[], nowMs: number, throughMs: number, measure: (item: VideoDanmakuItem) => MeasuredText | null) => {
    if (laneCount < 1 || width <= 0) return [];
    const changed = entries !== source;
    const earliestMs = Math.max(startMs, nowMs - (reduced ? STATIC_LIFETIME_MS : MAX_LIFETIME_MS));
    if (changed) cursor = danmakuIndexAt(entries, source ? Math.max(earliestMs, nowMs) : earliestMs);
    else if (entries[cursor]?.progressMs < earliestMs) cursor = danmakuIndexAt(entries, earliestMs);
    source = entries;

    placements = placements.filter(({ endMs, item }) => endMs > nowMs && (!changed || hasEntry(entries, item)));
    const retained = changed ? new Set(placements.map(({ item }) => danmakuKey(item))) : undefined;
    const lanes: ({ direction: number; freeAt: number; endAt: number } | undefined)[] = Array(totalLanes);
    function occupy(placement: VideoDanmakuPlacement) {
      const { direction, lane, width, endMs, item } = placement;
      const endAt = Math.max(endMs, lanes[lane]?.endAt ?? 0);
      lanes[lane] = { direction, endAt, freeAt: direction === 0 ? endAt : item.progressMs + (width + LANE_GAP) / pixelsPerMs };
    }
    for (const placement of placements) occupy(placement);

    for (; cursor < entries.length && entries[cursor].progressMs <= throughMs; cursor += 1) {
      const item = entries[cursor];
      if (retained?.has(danmakuKey(item))) continue;
      const direction = reduced || item.mode === 4 || item.mode === 5 ? 0 : item.mode === 6 ? 1 : -1;
      const at = item.progressMs;
      for (let index = 0; index < laneCount; index += 1) {
        const lane = item.mode === 4 ? totalLanes - 1 - index : index;
        const previous = lanes[lane];
        if (previous && (direction !== 0 && previous.direction === direction ? previous.freeAt : previous.endAt) > at) continue;
        const text = measure(item);
        if (!text) break;
        const lifetimeMs = direction === 0 ? (reduced ? STATIC_LIFETIME_MS : 4_000) : (width + text.width) / pixelsPerMs;
        const placement: VideoDanmakuPlacement = { item, ...text, lane, direction, centerY: insetTop + (lane + 0.5) * lineHeight, endMs: at + lifetimeMs };
        occupy(placement);
        if (placement.endMs > nowMs) placements.push(placement);
        break;
      }
    }
    return placements;
  };
}
