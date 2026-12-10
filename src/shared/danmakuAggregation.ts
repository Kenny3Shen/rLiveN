import type { DanmakuEvent } from "./types/live";

export const DANMAKU_MERGE_WINDOW_SECONDS_MIN = 0;
export const DANMAKU_MERGE_WINDOW_SECONDS_MAX = 30;
export const DANMAKU_MERGE_WINDOW_SECONDS_DEFAULT = 10;
export const DANMAKU_COUNT_SLOT_CH = 5.25;
const MAX_CONTENT_AGGREGATION_KEYS = 512;
const MAX_DISPLAY_COUNT = 9_999;

type ContentEvent = Pick<DanmakuEvent, "kind" | "content" | "is_self">;
type TimedContentEvent = ContentEvent & Pick<DanmakuEvent, "ts">;

export function parseDanmakuMergeWindowSeconds(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DANMAKU_MERGE_WINDOW_SECONDS_DEFAULT;
  return Math.min(DANMAKU_MERGE_WINDOW_SECONDS_MAX, Math.max(DANMAKU_MERGE_WINDOW_SECONDS_MIN, Math.round(value)));
}

export function danmakuContentAggregationKey(event: ContentEvent): string | null {
  if (event.kind !== "chat") return null;
  const content = event.content.trim();
  return content ? `${event.is_self === true ? "self" : "other"}\u0000${content}` : null;
}

export function aggregatedDanmakuText(content: string, count: number): string {
  const normalized = content.trim();
  return count > 1 ? `${normalized} ×${count}` : normalized;
}

export function danmakuCountSuffix(count: number): string {
  const whole = Math.floor(count);
  if (whole <= 1) return "";
  return whole > MAX_DISPLAY_COUNT ? ` ×${MAX_DISPLAY_COUNT}+` : ` ×${whole}`;
}

export function createDanmakuContentAggregator(
  enabled: boolean,
  windowMs = DANMAKU_MERGE_WINDOW_SECONDS_DEFAULT * 1_000,
) {
  const entries = new Map<string, { at: number; count: number }>();
  const safeWindowMs = Math.min(
    DANMAKU_MERGE_WINDOW_SECONDS_MAX * 1_000,
    Math.max(1_000, Number.isFinite(windowMs) ? Math.round(windowMs) : DANMAKU_MERGE_WINDOW_SECONDS_DEFAULT * 1_000),
  );

  return {
    aggregate(event: TimedContentEvent): { key: string | null; count: number } {
      const key = enabled ? danmakuContentAggregationKey(event) : null;
      if (!key) return { key: null, count: 1 };

      const at = Number.isFinite(event.ts) ? event.ts : Date.now();
      const previous = entries.get(key);
      const count =
        previous && at >= previous.at && at - previous.at <= safeWindowMs ? previous.count + 1 : 1;
      entries.delete(key);
      entries.set(key, { at, count });
      if (entries.size > MAX_CONTENT_AGGREGATION_KEYS) entries.delete(entries.keys().next().value!);
      return { key, count };
    },
    forget: (key: string) => { entries.delete(key); },
    clear: () => { entries.clear(); },
  };
}
