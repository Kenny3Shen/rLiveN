import type { DanmakuEvent, DanmakuKind } from "./types/live";

export const DANMAKU_BLOCKED_USERS_MAX = 500;
export const DANMAKU_SHIELD_ENTRY_MAX_LENGTH = 30;

type ContentEvent = Pick<DanmakuEvent, "kind" | "content">;
type UserEvent = Pick<DanmakuEvent, "kind" | "user">;

export function normalizeDanmakuFilterEntries(entries: readonly string[], caseInsensitive = false) {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of entries) {
    if (typeof raw !== "string") continue;
    const entry = raw.trim();
    const key = caseInsensitive ? entry.toLowerCase() : entry;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
  }
  return result;
}

export function createShieldMatcher(shieldWords: readonly string[]): (event: ContentEvent) => boolean {
  const words = normalizeDanmakuFilterEntries(shieldWords, true).map((word) => word.toLowerCase());
  return (event) => {
    if (words.length === 0 || event.kind === "system") return false;
    const lower = (event.content || "").toLowerCase();
    return !lower || words.some((word) => lower.includes(word));
  };
}

export function createBlockedUserMatcher(blockedUsers: readonly string[]): (event: UserEvent) => boolean {
  const users = new Set(normalizeDanmakuFilterEntries(blockedUsers));
  return (event) => users.size > 0 && event.kind !== "system" && users.has(event.user.trim());
}

const roomEnterSuffixes = ["进入直播间", "进入了直播间", "进入直播间了"];

function isRoomEnterNotice(kind: DanmakuKind, content: string) {
  if (kind === "enter") return true;
  const finalCharacter = content.at(-1);
  if (finalCharacter !== "间" && finalCharacter !== "了") return false;
  if (roomEnterSuffixes.some((suffix) => content.endsWith(suffix))) return true;
  if (!/\s/.test(content)) return false;
  const compact = content.replaceAll(/\s+/g, "");
  return roomEnterSuffixes.some((suffix) => compact.endsWith(suffix));
}

export function shouldShowValidatedInDanmakuPanel(event: ContentEvent, filterGifts = false) {
  const content = event.content.trim();
  return Boolean(content)
    && !isRoomEnterNotice(event.kind, content)
    && event.kind !== "social"
    && !(filterGifts && event.kind === "gift");
}
