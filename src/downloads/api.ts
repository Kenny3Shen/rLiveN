import type {
  NativeVideoDownloadItem,
  NativeVideoDownloadPlayback,
  VideoDanmakuPage,
} from "rlive-native";
import { VideoDownloads } from "./native";
import type {
  DownloadItem,
  DownloadPlaybackInfo,
  DownloadStartInput,
  DownloadStatus,
} from "./types";

const STATUSES = new Set<DownloadStatus>([
  "queued",
  "downloading",
  "paused",
  "merging",
  "completed",
  "failed",
]);

export function downloadMessage(error: unknown): string {
  if (typeof error === "string" && error.trim()) return error.trim();
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return "操作未完成，请重试。";
}

function finite(value: number): number {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function normalizeStatus(status: string): DownloadStatus {
  return STATUSES.has(status as DownloadStatus)
    ? (status as DownloadStatus)
    : "failed";
}

function normalizeItem(item: NativeVideoDownloadItem): DownloadItem {
  return {
    ...item,
    status: normalizeStatus(item.status),
    duration: finite(item.duration),
    downloadedBytes: finite(item.downloadedBytes),
    totalBytes: finite(item.totalBytes),
    watchProgress: finite(item.watchProgress),
    watchDuration: finite(item.watchDuration),
  };
}

function normalizePlayback(
  info: NativeVideoDownloadPlayback,
): DownloadPlaybackInfo {
  return {
    ...info,
    item: normalizeItem(info.item),
    progress: finite(info.progress),
    duration: finite(info.duration),
  };
}

export const downloadsApi = {
  async list(): Promise<DownloadItem[]> {
    return (await VideoDownloads.list()).map(normalizeItem);
  },

  async start(request: DownloadStartInput): Promise<DownloadItem> {
    return normalizeItem(await VideoDownloads.start(request));
  },

  async pause(id: string): Promise<DownloadItem> {
    return normalizeItem(await VideoDownloads.pause(id));
  },

  async resume(id: string): Promise<DownloadItem> {
    return normalizeItem(await VideoDownloads.resume(id));
  },

  remove(id: string): Promise<void> {
    return VideoDownloads.remove(id);
  },

  async playbackInfo(id: string): Promise<DownloadPlaybackInfo> {
    return normalizePlayback(await VideoDownloads.playbackInfo(id));
  },

  danmaku(id: string, segment: number): Promise<VideoDanmakuPage> {
    return VideoDownloads.danmaku(id, segment);
  },

  reportWatchProgress(
    id: string,
    progress: number,
    duration: number,
  ): Promise<void> {
    if (!Number.isFinite(progress) || progress < 0) return Promise.resolve();
    return VideoDownloads.reportWatchProgress(
      id,
      progress,
      Number.isFinite(duration) && duration > 0 ? duration : 0,
    );
  },

  openExternal(id: string): Promise<void> {
    return VideoDownloads.openExternal(id);
  },

  reveal(id: string): Promise<void> {
    return VideoDownloads.reveal(id);
  },

  revealDirectory(): Promise<void> {
    return VideoDownloads.revealDirectory();
  },
};
