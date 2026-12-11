//! 视频单集下载的队列、持久化、续传、重封装与离线回放。
//!
//! 本 crate 不直接访问视频站点；平台取流由 `SourceResolver` 注入。下载条目
//! 与临时文件只保存稳定标识，平台直链、备份地址和请求头仅在内存中短暂存在。

mod error;
mod manager;
mod model;
mod paths;
mod playback;
mod remux;
mod source;
mod store;
mod transfer;

pub use error::{DownloadError, DownloadResult};
pub use manager::DownloadManager;
pub use model::{DownloadItem, DownloadStart, DownloadStatus, PlaybackInfo};
pub use source::{
    DownloadRequest, HttpClientProvider, ResolvedMedia, ResolvedSource, ResolvedTrack,
    SharedHttpClientProvider, SharedResolver, SourceResolver,
};
