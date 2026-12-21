import type { BadgeTone } from "../ui";
import type { DownloadItem, DownloadStatus } from "./types";

export function isDownloadActive(status: DownloadStatus): boolean {
  return status === "queued" || status === "downloading" || status === "merging";
}

export function isDownloadUnfinished(status: DownloadStatus): boolean {
  return status !== "completed";
}

export function downloadStatusLabel(status: DownloadStatus): string {
  switch (status) {
    case "queued":
      return "排队中";
    case "downloading":
      return "下载中";
    case "paused":
      return "已暂停";
    case "merging":
      return "合并中";
    case "completed":
      return "已完成";
    case "failed":
      return "失败";
  }
}

export function downloadStatusTone(status: DownloadStatus): BadgeTone {
  switch (status) {
    case "completed":
      return "success";
    case "failed":
      return "danger";
    case "paused":
      return "muted";
    default:
      return "secondary";
  }
}

export function downloadPercent(item: DownloadItem): number {
  if (item.status === "completed") return 100;
  if (!Number.isFinite(item.totalBytes) || item.totalBytes <= 0) return 0;
  return Math.min(
    100,
    Math.max(0, (item.downloadedBytes / item.totalBytes) * 100),
  );
}

export function downloadQualityLabel(item: DownloadItem): string {
  if (item.qualityLabel.trim()) return item.qualityLabel.trim();
  return item.quality > 0 ? `画质 ${item.quality}` : "默认画质";
}
