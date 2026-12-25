import { batch, signal } from "nsh";
import { Settings, type BlockedVideoAuthor, type VideoCard } from "rlive-native";

const saved = signal<{ authors: readonly BlockedVideoAuthor[]; keys: Set<string> } | null>(null);
const pending = signal(false);
const failed = signal(false);
let loading: Promise<void> | undefined;

export const blockedVideoAuthors = () => saved()?.authors ?? null;
export const videoAuthorBlockPending = () => pending();
export const videoAuthorBlockLoadFailed = () => failed();
export const videoAuthorBlocksLoading = () => saved() === null && !failed();

function authorKey(author: BlockedVideoAuthor) {
  return author.platform + ":" + author.authorId;
}

function publish(authors: BlockedVideoAuthor[]) {
  const keys = new Set(authors.map(authorKey));
  batch(() => { saved.set({ authors, keys }); failed.set(false); });
}

export async function loadBlockedVideoAuthors(): Promise<void> {
  if (saved() && !failed()) return;
  if (!loading) {
    failed.set(false);
    loading = Settings.getBlockedVideoAuthors()
      .then(publish)
      .catch(() => { failed.set(true); })
      .finally(() => { loading = undefined; });
  }
  return loading;
}

export async function reloadBlockedVideoAuthors() {
  if (!saved() && !loading) return;
  await loading;
  saved.set(null);
  await loadBlockedVideoAuthors();
}

export async function setVideoAuthorBlocked(author: BlockedVideoAuthor, blocked: boolean): Promise<void> {
  if (pending()) throw new Error("正在保存屏蔽名单");
  pending.set(true);
  try {
    await loading;
    const authors = await Settings.setVideoAuthorBlocked(author.platform, author.authorId, author.name, blocked);
    publish(authors);
  } finally {
    pending.set(false);
  }
}

export function videoCardAuthor(card: VideoCard): BlockedVideoAuthor | undefined {
  const bilibili = card.siteId === "bilibili" && card.kind === "ugc";
  const acfun = card.siteId === "acfun" && (card.kind === "acfun" || card.kind === "acfun-article");
  const authorId = card.authorId?.trim();
  if ((!bilibili && !acfun) || !authorId || authorId === "0") return;
  return { platform: card.siteId, authorId, name: card.author?.trim() ?? "" };
}

export function visibleVideoCards(cards: readonly VideoCard[], current?: VideoCard) {
  const blocked = saved()?.keys;
  if (!blocked) return failed() ? cards : [];
  if (!blocked.size) return cards;
  return cards.filter((card) => {
    if (card === current) return true;
    const author = videoCardAuthor(card);
    return !author || !blocked.has(authorKey(author));
  });
}
