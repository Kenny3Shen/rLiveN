import { cleanup, computed, context, resource, signal } from "nsh";
import { VideoLibrary, type VideoCard, type VideoFavoriteItem } from "rlive-native";
import { useFeedback } from "../ui";
import { videoWorkKind } from "./routes";

type Work = Pick<VideoFavoriteItem, "kind" | "id">;

export function videoCardKey(item: Work) {
  return item.id ? item.kind + ":" + item.id : "";
}

function favoriteCard(item: VideoFavoriteItem): VideoCard {
  return {
    ...item,
    siteId: item.kind === "acfun" ? "acfun" : "bilibili",
    publishedAt: 0, playCount: 0, orientation: "unknown",
  };
}

let pendingWrite: Promise<void> | undefined;

export function createVideoFavorites() {
  const notify = useFeedback("video-favorite");
  const saved = resource(async () => {
    await pendingWrite?.catch(() => {});
    return VideoLibrary.videoFavoriteList();
  });
  const writing = signal(false);
  const keys = computed(() => new Set(saved()?.map(videoCardKey)));
  const has = (work: Work) => keys().has(videoCardKey(work));
  const busy = () => writing() || saved.loading();
  let disposed = false;
  cleanup(() => { disposed = true; });

  async function setFavorite(item: VideoFavoriteItem, favorite: boolean) {
    if (disposed || busy() || has(item) === favorite) return;
    writing.set(true);
    try {
      pendingWrite = VideoLibrary.videoFavoriteSet(item, favorite);
      await pendingWrite;
      if (disposed) return;
      const previous = saved() ?? [];
      saved.mutate(favorite ? [item, ...previous] : previous.filter((entry) => videoCardKey(entry) !== videoCardKey(item)));
      notify({ kind: "success", text: favorite ? "已收藏到本机" : "已取消收藏" });
    } catch {
      notify({ kind: "error", text: favorite ? "收藏视频失败，请重试。" : "取消收藏失败，请重试。",
        retry: () => void setFavorite(item, favorite) });
    } finally {
      pendingWrite = undefined;
      if (!disposed) writing.set(false);
    }
  }

  function toggle(work: VideoFavoriteItem) {
    if (busy() || !videoWorkKind(work.kind) || !work.id) return;
    if (saved.state() === "errored") {
      notify({ kind: "error", text: "无法读取视频收藏，请重试。", retry: saved.refetch });
      return;
    }
    const { kind, id, title, cover, author, authorId, duration } = work;
    void setFavorite({ kind, id, title, cover, author, authorId, duration }, !has(work));
  }

  return {
    has, busy, toggle,
    cards: computed(() => (saved() ?? []).map(favoriteCard)),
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
