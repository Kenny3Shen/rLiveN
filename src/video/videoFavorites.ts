import { cleanup, computed, context, resource, signal } from "nsh";
import { VideoLibrary, type VideoCard, type VideoFavoriteGroup, type VideoFavoriteItem } from "rlive-native";
import { useFeedback } from "../ui";
import { videoPageId, videoWorkKind } from "./routes";

type Work = Pick<VideoFavoriteItem, "kind" | "id">;

export function videoCardKey(item: Work) {
  return item.id ? item.kind + ":" + item.id : "";
}

export const defaultFavoriteGroup = { id: "", name: "默认收藏栏" };

type Library = { items: VideoFavoriteItem[]; groups: VideoFavoriteGroup[] };
export type VideoFavoriteView = {
  groupId: string | null;
  query: string;
  kind: string;
  sort: string;
  scrollTop: number;
};

function favoriteCard(item: VideoFavoriteItem): VideoCard & VideoFavoriteItem {
  return {
    ...item,
    siteId: item.kind === "acfun" ? "acfun" : "bilibili",
    publishedAt: 0, playCount: 0, orientation: "unknown",
  };
}

export function filterFavoriteCards(cards: ReturnType<typeof favoriteCard>[], view: VideoFavoriteView) {
  const terms = view.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const result = cards.filter((item) => {
    if (view.groupId !== null && (item.groupId ?? "") !== view.groupId) return false;
    if (view.kind !== "all" && item.kind !== view.kind) return false;
    if (!terms.length) return true;
    const number = videoWorkKind(item.kind) ? videoPageId(item.kind, item.id) : item.id;
    const text = [item.title, item.author, item.authorId, number].join(" ").toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  if (view.sort === "oldest") result.reverse();
  if (view.sort === "longest" || view.sort === "shortest") {
    const direction = view.sort === "longest" ? -1 : 1;
    result.sort((left, right) => {
      if (!left.duration || !right.duration) return Number(!left.duration) - Number(!right.duration);
      return direction * (left.duration - right.duration);
    });
  }
  return result;
}

let pendingWrite: Promise<Library> | undefined;

export function createVideoFavorites() {
  const notify = useFeedback("video-favorite");
  const saved = resource(async () => {
    await pendingWrite?.catch(() => {});
    const [items, groups] = await Promise.all([VideoLibrary.videoFavoriteList(), VideoLibrary.videoFavoriteGroups()]);
    return { items, groups };
  });
  const writing = signal<string | null>(null);
  const items = computed(() => saved()?.items ?? []);
  const groups = computed(() => saved()?.groups ?? []);
  const byKey = computed(() => new Map(items().map((item) => [videoCardKey(item), item])));
  const has = (work: Work) => byKey().has(videoCardKey(work));
  const groupId = (work: Work) => byKey().get(videoCardKey(work))?.groupId ?? "";
  const busy = () => writing() !== null || saved.loading();
  let disposed = false;
  cleanup(() => { disposed = true; });

  async function write(key: string, update: (current: Library) => Promise<Library>) {
    const current = saved();
    if (disposed || busy() || !current) return false;
    writing.set(key);
    try {
      pendingWrite = update(current);
      const next = await pendingWrite;
      if (disposed) return false;
      saved.mutate(next);
      return true;
    } finally {
      pendingWrite = undefined;
      if (!disposed) writing.set(null);
    }
  }

  async function setFavorite(item: VideoFavoriteItem, favorite: boolean, group?: VideoFavoriteGroup, onSuccess?: (text: string) => void) {
    if (has(item) === favorite) return;
    try {
      const updated = await write("favorite", async (current) => {
        await VideoLibrary.videoFavoriteSet(item, favorite);
        const items = favorite ? [item, ...current.items] : current.items.filter((entry) => videoCardKey(entry) !== videoCardKey(item));
        return { ...current, items };
      });
      if (updated) {
        const text = group ? "已收藏到「" + group.name + "」" : favorite ? "已收藏到本机" : "已取消收藏";
        if (onSuccess) onSuccess(text);
        else notify({ kind: "success", text });
      }
    } catch {
      notify({ kind: "error", text: favorite ? "收藏视频失败，请重试。" : "取消收藏失败，请重试。",
        retry: () => void setFavorite(item, favorite, group, onSuccess) });
    }
  }

  async function move(work: Work, group: VideoFavoriteGroup) {
    if (!has(work) || groupId(work) === group.id) return;
    try {
      const updated = await write("move", async (current) => {
        await VideoLibrary.videoFavoriteMove(work.kind, work.id, group.id);
        const items = current.items.map((item) => videoCardKey(item) === videoCardKey(work)
          ? { ...item, groupId: group.id || undefined } : item);
        return { ...current, items };
      });
      if (updated) notify({ kind: "success", text: "已移至「" + group.name + "」" });
    } catch {
      notify({ kind: "error", text: "移动视频失败，请重试。", retry: () => void move(work, group) });
    }
  }

  function toggle(work: VideoFavoriteItem, target?: VideoFavoriteGroup, onSuccess?: (text: string) => void) {
    if (busy() || !videoWorkKind(work.kind) || !work.id) return;
    if (saved.state() === "errored") {
      notify({ kind: "error", text: "无法读取视频收藏，请重试。", retry: saved.refetch });
      return;
    }
    const { kind, id, title, cover, author, authorId, duration } = work;
    if (target && has(work)) return void move(work, target);
    const item: VideoFavoriteItem = { kind, id, title, cover, author, authorId, duration };
    if (target?.id) item.groupId = target.id;
    void setFavorite(item, !has(work), target, onSuccess);
  }

  function saveGroup(name: string, id: string | null) {
    return write(id ? "group:rename:" + id : "group:create", async (current) => {
      if (id) {
        await VideoLibrary.videoFavoriteGroupRename(id, name);
        return { ...current, groups: current.groups.map((group) => group.id === id ? { id, name } : group) };
      }
      const group = await VideoLibrary.videoFavoriteGroupCreate(name);
      return { ...current, groups: [...current.groups, group] };
    });
  }

  function removeGroup(group: VideoFavoriteGroup) {
    return write("group:delete:" + group.id, async (current) => {
      await VideoLibrary.videoFavoriteGroupDelete(group.id);
      return {
        groups: current.groups.filter((entry) => entry.id !== group.id),
        items: current.items.map((item) => item.groupId === group.id ? { ...item, groupId: undefined } : item),
      };
    });
  }

  return {
    has, busy, toggle, groupId, groups, writing, saveGroup, removeGroup,
    cards: computed(() => items().map(favoriteCard)),
    ready: () => saved() !== undefined,
    loading: saved.loading,
    failed: () => saved.state() === "errored",
    retry: saved.refetch,
  };
}

export const VideoFavorites = context<ReturnType<typeof createVideoFavorites> | null>(null);

export function useVideoFavorites() {
  const favorites = VideoFavorites();
  if (!favorites) throw new Error("视频收藏需要视频页会话");
  return favorites;
}
