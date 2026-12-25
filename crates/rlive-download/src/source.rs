//! 取流结果只在内存中交给下载任务。
//!
//! 平台授权地址、备份地址和请求头都可能带令牌，不序列化、不写日志、不进入
//! `entry.json`。恢复下载时按稳定标识重新取流，而不是复用旧 URL。

use std::sync::Arc;

use async_trait::async_trait;

use crate::DownloadResult;

/// 取流只需要的稳定字段；标题、封面等展示信息由下载条目自己保存。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadRequest {
    pub kind: String,
    pub content_id: String,
    pub part_id: String,
    pub quality: i64,
}

/// 一条可顺序下载的媒体轨。
///
/// `urls` 的第一项是主地址，其余是同一内容的上游备份；只在本次任务内使用。
#[derive(Debug, Clone)]
pub struct ResolvedTrack {
    pub urls: Vec<String>,
    /// fMP4 的初始化段。渐进式 MP4 为空。
    pub init: Vec<u8>,
    /// 轨的完整字节数；渐进式源未知时为 `None`。
    pub total_bytes: Option<u64>,
}

impl ResolvedTrack {
    pub fn new(urls: Vec<String>, init: Vec<u8>, total_bytes: u64) -> Self {
        Self {
            urls,
            init,
            total_bytes: (total_bytes > 0).then_some(total_bytes),
        }
    }
}

/// 平台返回的媒体形态。
pub enum ResolvedMedia {
    /// 单个渐进式 MP4，可直接按字节下载；无需重封装。
    Progressive {
        urls: Vec<String>,
        size: Option<u64>,
    },
    /// DASH 音视频双轨，两条轨分别下载后流复制为 MP4。
    Dash {
        video: ResolvedTrack,
        audio: Option<ResolvedTrack>,
    },
}

/// 一次成功取流的完整结果。字段刻意不实现 `Serialize`。
pub struct ResolvedSource {
    pub quality: i64,
    pub quality_label: String,
    /// 秒；未知时为 0。
    pub duration: f64,
    /// 请求媒体时附加的头，例如 `Referer`、`User-Agent`。
    pub headers: Vec<(String, String)>,
    pub media: ResolvedMedia,
}

impl ResolvedSource {
    pub fn progressive(
        quality: i64,
        quality_label: impl Into<String>,
        duration: f64,
        headers: Vec<(String, String)>,
        urls: Vec<String>,
        size: Option<u64>,
    ) -> Self {
        Self {
            quality,
            quality_label: quality_label.into(),
            duration,
            headers,
            media: ResolvedMedia::Progressive { urls, size },
        }
    }

    pub fn dash(
        quality: i64,
        quality_label: impl Into<String>,
        duration: f64,
        headers: Vec<(String, String)>,
        video: ResolvedTrack,
        audio: Option<ResolvedTrack>,
    ) -> Self {
        Self {
            quality,
            quality_label: quality_label.into(),
            duration,
            headers,
            media: ResolvedMedia::Dash { video, audio },
        }
    }
}

/// 由原生桥接实现的取流器。`video.rs` 的契约未定时，桥接可以返回明确的未接入错误。
#[async_trait]
pub trait SourceResolver: Send + Sync {
    async fn resolve(&self, request: &DownloadRequest) -> DownloadResult<ResolvedSource>;

    async fn danmaku(&self, _request: &DownloadRequest, _segment: i64) -> DownloadResult<Vec<u8>> {
        Ok(Vec::new())
    }
}

/// 由原生桥接提供与当前代理设置一致的 HTTP 客户端。
pub trait HttpClientProvider: Send + Sync {
    fn client(&self) -> DownloadResult<reqwest::Client>;
}

pub type SharedResolver = Arc<dyn SourceResolver>;
pub type SharedHttpClientProvider = Arc<dyn HttpClientProvider>;
