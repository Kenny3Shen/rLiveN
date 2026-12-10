import { safeDanmuColor } from "./danmakuColor";
import type { DanmakuEvent, SiteId } from "./types/live";

/**
 * 悬浮层 SC 重连去重的键预算：覆盖在屏与一批重放负载。
 * 固定层的到期与同屏数量由渲染路径自行处理，这里只约束去重键集合。
 */
export const MAX_SUPER_CHAT_DEDUPE_KEYS = 240;

export const DEFAULT_SUPER_CHAT_DURATION_MS = 3_000;

export const SUPER_CHAT_MARKER = "【SC】";

/** 直播 SC 元数据；兼容旧 payload 的 snake_case 与原生桥的 camelCase。 */
export type SuperChatMetadata = {
  id?: string | null;
  price?: number | null;
  backgroundColor?: string | null;
  backgroundBottomColor?: string | null;
  background_color?: string | null;
  background_bottom_color?: string | null;
  duration?: number | null;
};

/** 金额分档色；价格未知或低于最低档时回退到平台下发色。 */
export const SUPER_CHAT_AMOUNT_TIERS = [
  { minimumPrice: 2_000, color: "#B81830" },
  { minimumPrice: 1_000, color: "#E54D4D" },
  { minimumPrice: 500, color: "#E09443" },
  { minimumPrice: 100, color: "#E2B52B" },
  { minimumPrice: 50, color: "#427D9E" },
  { minimumPrice: 30, color: "#2A60B2" },
] as const;

/** 其直播事件流目前提供已校验 SC 元数据的平台。 */
export function supportsLiveSuperChat(siteId: SiteId | null | undefined): boolean {
  return siteId === "bilibili" || siteId === "youtube";
}

/** 旧版命名，保留给现有调用方。 */
export function siteSupportsSuperChat(siteId: SiteId | null | undefined): boolean {
  return supportsLiveSuperChat(siteId);
}

/** 只返回站点事件流已校验的 SC 时长（秒）。 */
export function superChatDurationSeconds(
  info: SuperChatMetadata | null | undefined,
): number | null {
  const duration = info?.duration;
  if (
    typeof duration !== "number" ||
    !Number.isInteger(duration) ||
    duration < 1 ||
    duration > 86_400
  ) {
    return null;
  }
  return duration;
}

/** 把已校验的 SC 时长转换为毫秒，带安全的旧数据兜底。 */
export function superChatDurationMs(
  info: SuperChatMetadata | null | undefined,
): number {
  return (superChatDurationSeconds(info) ?? DEFAULT_SUPER_CHAT_DURATION_MS / 1_000) * 1_000;
}

/** 优先使用金额分档色，其次使用有效的平台下发背景色。 */
export function superChatAmountColor(
  info: SuperChatMetadata | null | undefined,
): string {
  const price = info?.price;
  if (typeof price === "number" && Number.isFinite(price)) {
    const tier = SUPER_CHAT_AMOUNT_TIERS.find(({ minimumPrice }) => price >= minimumPrice);
    if (tier) return tier.color;
  }
  return safeDanmuColor(
    info?.background_bottom_color ?? info?.backgroundBottomColor,
    safeDanmuColor(info?.background_color ?? info?.backgroundColor, "#2A60B2"),
  );
}

/** 悬浮层展示文本：保留裸内容时补上 `【SC】` 标记。 */
export function superChatDisplayText(content: string): string {
  const trimmed = content.trim();
  if (!trimmed) return "";
  return trimmed.startsWith(SUPER_CHAT_MARKER) ? trimmed : `${SUPER_CHAT_MARKER}${trimmed}`;
}

export type SuperChatDedupeFields = {
  ts: number;
  user: string;
  content: string;
  superChat?: SuperChatMetadata | null;
};

/** 优先使用平台提供的稳定 id；为旧负载保留保守兜底。 */
export function superChatDedupeKeyFrom(fields: SuperChatDedupeFields): string {
  const messageId = fields.superChat?.id;
  if (typeof messageId === "string" && messageId.trim()) return `id:${messageId.trim()}`;

  const price = typeof fields.superChat?.price === "number" ? fields.superChat.price : "";
  const duration = typeof fields.superChat?.duration === "number" ? fields.superChat.duration : "";
  return `fallback:${fields.ts}\u0000${fields.user}\u0000${fields.content}\u0000${price}\u0000${duration}`;
}

/** 旧版 SC 事件的去重键，输出保持不变。 */
export function superChatDedupeKey(event: DanmakuEvent): string {
  return superChatDedupeKeyFrom({
    ts: event.ts,
    user: event.user,
    content: event.content,
    superChat: event.super_chat,
  });
}
