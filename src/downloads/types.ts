export type DownloadStatus =
  | "queued"
  | "downloading"
  | "paused"
  | "merging"
  | "completed"
  | "failed";

/** 原生桥返回的下载条目；不包含本地路径、平台地址或请求头。 */
export type DownloadItem = {
  id: string;
  kind: string;
  contentId: string;
  partId: string;
  title: string;
  cover: string;
  author: string;
  duration: number;
  quality: number;
  qualityLabel: string;
  cacheDanmaku: boolean;
  status: DownloadStatus;
  downloadedBytes: number;
  totalBytes: number;
  createdAt: number;
  completedAt?: number | null;
  error?: string | null;
  watchProgress: number;
  watchDuration: number;
};

export type DownloadStartInput = {
  kind: string;
  contentId: string;
  partId: string;
  quality: number;
  cacheDanmaku: boolean;
  title: string;
  cover: string;
  author: string;
  duration: number;
};

export type DownloadPlaybackInfo = {
  item: DownloadItem;
  /** 仅本机回环有效、只含随机令牌的回放地址。 */
  url: string;
  progress: number;
  duration: number;
};

export type DownloadQuality = {
  quality: number;
  label: string;
  available?: boolean;
};

/**
 * 下载对话框只接受当前集/分 P 的稳定标识。
 *
 * `quality` 使用 B 站 qn 数值；接入方从视频详情或播放页画质列表映射，
 * 不要在这里重新解析作品，也不要传入带令牌的播放地址。
 */
export type DownloadTarget = {
  kind: string;
  contentId: string;
  partId: string;
  title: string;
  cover?: string | null;
  author?: string | null;
  duration?: number | null;
  partTitle?: string | null;
  qualities: readonly DownloadQuality[];
  defaultQuality?: number | null;
};
