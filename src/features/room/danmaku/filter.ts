import { hasValidDanmakuContentSpans } from "../../../shared/danmakuContent";
import { shouldShowValidatedInDanmakuPanel } from "../../../shared/danmakuFilter";
import type { DanmakuEvent, DanmakuKind } from "../../../shared/types/live";

export {
  createBlockedUserMatcher,
  createShieldMatcher,
  shouldShowValidatedInDanmakuPanel,
} from "../../../shared/danmakuFilter";
export {
  aggregatedDanmakuText,
  createDanmakuContentAggregator,
  danmakuContentAggregationKey,
} from "../../../shared/danmakuAggregation";

const DANMAKU_KINDS: readonly DanmakuKind[] = [
  "chat",
  "gift",
  "enter",
  "social",
  "super_chat",
  "system",
];

/**
 * 外部事件不受 TypeScript 类型约束。把畸形负载当作一条被丢弃的消息，
 * 而不是让繁忙的监听器抛异常。
 */
export function isDanmakuEvent(value: unknown): value is DanmakuEvent {
  if (!value || typeof value !== "object") return false;
  const event = value as Partial<DanmakuEvent>;
  return (
    typeof event.kind === "string" &&
    DANMAKU_KINDS.includes(event.kind as DanmakuKind) &&
    typeof event.user === "string" &&
    typeof event.content === "string" &&
    typeof event.ts === "number" &&
    Number.isFinite(event.ts) &&
    (event.is_self === undefined || typeof event.is_self === "boolean") &&
    (event.color === null || typeof event.color === "string") &&
    (event.spans === undefined || event.spans === null || hasValidDanmakuContentSpans(event.spans))
  );
}

/** 悬浮轨道文本：只显示内容。Super chat 保留简短的 SC 标记以示强调。 */
export function floatingDanmakuText(event: DanmakuEvent): string {
  const content = event.content.trim();
  if (!content) return "";
  if (event.kind === "super_chat") {
    return content.startsWith("【SC】") ? content : `【SC】${content}`;
  }
  return content;
}

export function shouldShowValidatedOnFloatingDanmaku(
  event: DanmakuEvent,
  filterGifts = false,
): boolean {
  if (!shouldShowValidatedInDanmakuPanel(event, filterGifts)) return false;
  if (event.kind === "system") return false;
  return true;
}
