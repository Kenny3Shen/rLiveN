use serde::{Deserialize, Serialize};

use crate::source::DownloadRequest;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DownloadStatus {
    Queued,
    Downloading,
    Paused,
    Merging,
    Completed,
    Failed,
}

impl DownloadStatus {
    pub fn is_active(self) -> bool {
        !matches!(self, Self::Completed)
    }

    pub fn is_in_progress(self) -> bool {
        matches!(self, Self::Queued | Self::Downloading | Self::Merging)
    }
}

/// 跨桥接与 `entry.json` 的下载条目。字段中没有平台地址或请求头。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadItem {
    pub id: String,
    pub kind: String,
    pub content_id: String,
    pub part_id: String,
    pub title: String,
    pub cover: String,
    pub author: String,
    /// 秒；取流前可能为 0。
    pub duration: f64,
    pub quality: i64,
    pub quality_label: String,
    #[serde(default)]
    pub cache_danmaku: bool,
    pub status: DownloadStatus,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub created_at: i64,
    pub completed_at: Option<i64>,
    /// 已完成成片的绝对路径；未完成时也给出预期路径。
    pub file_path: String,
    pub error: Option<String>,
    #[serde(skip)]
    pub request_generation: u64,
    #[serde(default)]
    pub discard_partials: bool,
    #[serde(default)]
    pub watch_progress: f64,
    #[serde(default)]
    pub watch_duration: f64,
}

impl DownloadItem {
    pub fn request(&self) -> DownloadRequest {
        DownloadRequest {
            kind: self.kind.clone(),
            content_id: self.content_id.clone(),
            part_id: self.part_id.clone(),
            quality: self.quality,
        }
    }
}

/// TSX 提交的下载请求；只接受稳定标识和展示信息。
#[derive(Debug, Clone)]
pub struct DownloadStart {
    pub kind: String,
    pub content_id: String,
    pub part_id: String,
    pub quality: i64,
    pub cache_danmaku: bool,
    pub title: String,
    pub cover: String,
    pub author: String,
    pub duration: f64,
}

impl DownloadStart {
    pub fn request(&self) -> DownloadRequest {
        DownloadRequest {
            kind: self.kind.clone(),
            content_id: self.content_id.clone(),
            part_id: self.part_id.clone(),
            quality: self.quality,
        }
    }
}

#[derive(Debug, Clone)]
pub struct PlaybackInfo {
    pub item: DownloadItem,
    /// 本机回放服务签发的地址，只在当前进程内有效。
    pub url: String,
    pub progress: f64,
    pub duration: f64,
}
