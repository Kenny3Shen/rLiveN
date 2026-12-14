import { VideoLibrary } from "rlive-native";
import type { VideoHistoryItem } from "rlive-native";

/** 本地保存的 B 站 UP 主视频关注。 */
export type VideoFollowItem = {
  siteId: string;
  mid: string;
  name: string;
  face?: string | null;
  groupId?: string | null;
  updatedAt: number;
};

/** 视频关注专用分组，不与直播标签或 IPTV 频道分组共用。 */
export type VideoFollowGroupItem = {
  id: string;
  name: string;
};

export type VideoFollowSnapshot = {
  follows: VideoFollowItem[];
  groups: VideoFollowGroupItem[];
};

export type VideoFollowLibraryApi = {
  load: () => Promise<VideoFollowSnapshot>;
  upsert: (input: {
    mid: string;
    name: string;
    face?: string | null;
    groupId?: string | null;
  }) => Promise<VideoFollowItem>;
  remove: (mid: string) => Promise<void>;
  setGroup: (mid: string, groupId: string | null) => Promise<void>;
  saveGroup: (name: string, id?: string | null) => Promise<VideoFollowGroupItem>;
  removeGroup: (id: string) => Promise<void>;
};

export type VideoHistoryLibraryApi = {
  get: (kind: string, oid: string) => Promise<VideoHistoryItem | null>;
  set: (item: VideoHistoryItem) => Promise<void>;
};

export type VideoLibraryApi = VideoFollowLibraryApi & VideoHistoryLibraryApi;

export const VIDEO_FOLLOW_UNGROUPED_ID = "__video_follow_ungrouped__";
export const VIDEO_FOLLOW_UNGROUPED_NAME = "未分组";

export type VideoFollowGroupOption = VideoFollowGroupItem & {
  count: number;
};

export function videoFollowIdentity(
  follow: Pick<VideoFollowItem, "siteId" | "mid">,
): string {
  return `${follow.siteId}\u0000${follow.mid}`;
}

export function sortVideoFollows(
  follows: readonly VideoFollowItem[],
): VideoFollowItem[] {
  return [...follows].sort(
    (left, right) =>
      left.name.localeCompare(right.name, "zh-CN", { numeric: true }) ||
      left.mid.localeCompare(right.mid, "en", { numeric: true }),
  );
}

export function sortVideoFollowGroups(
  groups: readonly VideoFollowGroupItem[],
): VideoFollowGroupItem[] {
  return [...groups].sort((left, right) =>
    left.name.localeCompare(right.name, "zh-CN", { numeric: true }),
  );
}

export function videoFollowGroupId(
  follow: Pick<VideoFollowItem, "groupId">,
  groups: readonly VideoFollowGroupItem[],
): string {
  const groupId = follow.groupId ?? null;
  return groupId && groups.some((group) => group.id === groupId)
    ? groupId
    : VIDEO_FOLLOW_UNGROUPED_ID;
}

export function videoFollowGroupName(
  follow: Pick<VideoFollowItem, "groupId">,
  groups: readonly VideoFollowGroupItem[],
): string {
  const groupId = videoFollowGroupId(follow, groups);
  return groupId === VIDEO_FOLLOW_UNGROUPED_ID
    ? VIDEO_FOLLOW_UNGROUPED_NAME
    : (groups.find((group) => group.id === groupId)?.name ??
      VIDEO_FOLLOW_UNGROUPED_NAME);
}

export function videoFollowGroups(
  follows: readonly VideoFollowItem[],
  groups: readonly VideoFollowGroupItem[],
): VideoFollowGroupOption[] {
  const counts = new Map<string, number>();
  for (const follow of follows) {
    const id = videoFollowGroupId(follow, groups);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [
    ...groups.map((group) => ({ ...group, count: counts.get(group.id) ?? 0 })),
    {
      id: VIDEO_FOLLOW_UNGROUPED_ID,
      name: VIDEO_FOLLOW_UNGROUPED_NAME,
      count: counts.get(VIDEO_FOLLOW_UNGROUPED_ID) ?? 0,
    },
  ];
}

export function videoFollowBelongsToGroup(
  follow: Pick<VideoFollowItem, "groupId">,
  selectedGroup: string | null,
  groups: readonly VideoFollowGroupItem[],
): boolean {
  return (
    selectedGroup === null ||
    videoFollowGroupId(follow, groups) === selectedGroup
  );
}

/** 视频历史按作品去重，缓存键与数据库主键一致。 */
export function videoHistoryIdentity(
  item: Pick<VideoHistoryItem, "kind" | "oid">,
): string {
  return `${item.kind}\u0000${item.oid}`;
}

/** 低于此秒数不记进度：点开就退、误触与拖动预览不该污染历史。 */
export const VIDEO_PROGRESS_MIN_SECONDS = 3;

let queuedProgress = Promise.resolve();

export function savePlaybackProgress(item: VideoHistoryItem) {
  queuedProgress = queuedProgress.then(() => videoLibrary.set(item)).catch(() => {});
}

/** 两次写盘之间的最小间隔，媒体时钟约每 250ms 回调一次。 */
export const VIDEO_PROGRESS_REPORT_INTERVAL_MS = 5_000;

/** 距结尾这个秒数以内视为看完，续播从头开始。 */
export const VIDEO_PROGRESS_FINISHED_TAIL_SECONDS = 5;

export function isVideoProgressWorthKeeping(position: number): boolean {
  return Number.isFinite(position) && position >= VIDEO_PROGRESS_MIN_SECONDS;
}

export function shouldReportVideoProgress(
  position: number,
  lastReportedAt: number | null,
  now = Date.now(),
): boolean {
  if (!isVideoProgressWorthKeeping(position)) return false;
  if (lastReportedAt === null) return true;
  return now - lastReportedAt >= VIDEO_PROGRESS_REPORT_INTERVAL_MS;
}

export function isVideoFinished(progress: number, duration: number): boolean {
  return (
    duration > 0 && progress >= duration - VIDEO_PROGRESS_FINISHED_TAIL_SECONDS
  );
}

export function videoResumePosition(
  record: VideoHistoryItem | null | undefined,
  current: { cid: number; epId: string | null },
): number {
  if (!record) return 0;
  const samePart =
    current.cid > 0 && record.cid > 0
      ? record.cid === current.cid
      : record.epId === (current.epId ?? "");
  if (!samePart || !isVideoProgressWorthKeeping(record.progress)) return 0;
  return isVideoFinished(record.progress, record.duration)
    ? 0
    : record.progress;
}

/**
 * URL 未指定分 P 时优先回到历史那一 P。
 *
 * 只有历史 cid 确实属于当前稿件，且位置值得续播时才采用；否则回到详情给出的
 * 首集或默认 cid。用户明确点选某一集时不要调用此函数。
 */
export function videoResumeCid(
  record: VideoHistoryItem | null | undefined,
  archive:
    | { cid: number; pages: readonly { cid: number }[] }
    | null
    | undefined,
): number {
  if (!archive) return 0;
  if (!record || record.cid <= 0 || record.cid === archive.cid) {
    return archive.cid;
  }
  if (!archive.pages.some((page) => page.cid === record.cid)) {
    return archive.cid;
  }
  return videoResumePosition(record, { cid: record.cid, epId: null }) > 0
    ? record.cid
    : archive.cid;
}

/** 在保留作品身份和续播键的前提下更新一次观看进度。 */
export function videoProgressItem(
  item: VideoHistoryItem,
  position: number,
  duration: number,
  watchedAt = Date.now(),
): VideoHistoryItem {
  return {
    ...item,
    progress: Number.isFinite(position)
      ? Math.max(0, position)
      : item.progress,
    duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
    watchedAt,
  };
}

/** 原生桥的默认实现；页面与 VOD 播放页共用同一份命令名与排序。 */
export const videoLibrary: VideoLibraryApi = {
  async load() {
    const [follows, groups] = await Promise.all([
      VideoLibrary.videoFollowList(),
      VideoLibrary.videoFollowGroupList(),
    ]);
    return {
      follows: sortVideoFollows(follows),
      groups: sortVideoFollowGroups(groups),
    };
  },

  upsert(input) {
    return VideoLibrary.videoFollowUpsert(
      input.mid,
      input.name,
      input.face ?? null,
      input.groupId ?? null,
    );
  },

  remove(mid) {
    return VideoLibrary.videoFollowRemove(mid);
  },

  setGroup(mid, groupId) {
    return VideoLibrary.videoFollowSetGroup(mid, groupId);
  },

  saveGroup(name, id) {
    return VideoLibrary.videoFollowGroupUpsert(name, id ?? null);
  },

  removeGroup(id) {
    return VideoLibrary.videoFollowGroupRemove(id);
  },

  get(kind, oid) {
    return VideoLibrary.videoHistoryGet(kind, oid);
  },

  set(item) {
    return VideoLibrary.videoHistorySet(item);
  },
};
