import type { DanmakuContentSpan } from "./types/live";

const MAX_DANMAKU_CONTENT_SPANS = 32;
const MAX_DANMAKU_IMAGE_URL_LENGTH = 2_048;

function isTrustedDanmakuImageHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return ["hdslb.com", "bilibili.com", "biliimg.com", "jtvnw.net", "7tv.app"].some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`),
  );
}

export function normalizeDanmakuImageUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const source = value.trim();
  if (!source || source.length > MAX_DANMAKU_IMAGE_URL_LENGTH) return null;
  const normalized = source.startsWith("//") ? `https:${source}` : source;
  try {
    const url = new URL(normalized);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      !isTrustedDanmakuImageHost(url.hostname)
    ) {
      return null;
    }
    url.protocol = "https:";
    return url.href;
  } catch {
    return null;
  }
}

function isDanmakuContentSpan(value: unknown): value is DanmakuContentSpan {
  if (!value || typeof value !== "object") return false;
  const span = value as { type?: unknown; text?: unknown; image_url?: unknown; large?: unknown };
  if (span.type === "text") return typeof span.text === "string";
  if (span.large !== undefined && typeof span.large !== "boolean") return false;
  return span.type === "image" && normalizeDanmakuImageUrl(span.image_url) !== null;
}

export function hasValidDanmakuContentSpans(value: unknown): value is DanmakuContentSpan[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= MAX_DANMAKU_CONTENT_SPANS &&
    value.every(isDanmakuContentSpan)
  );
}
