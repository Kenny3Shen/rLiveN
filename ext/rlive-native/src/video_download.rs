//! B 站单集/分 P 下载的 NSH 桥。
//!
//! 队列、续传、FFmpeg 重封装与离线回放都在 `rlive-download`。本模块只负责
//! 从现有账号/代理设置取流、把平台结果适配成内存轨道，并把稳定的下载条目
//! 暴露给 TSX。平台直链与请求头不会进入返回值、JSON 或日志。

use std::sync::{Arc, Mutex, OnceLock};

use async_trait::async_trait;
use nsh_core::element::{open_path, reveal_path};
use nsh_core::prelude::*;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, RANGE};
use rlive_download::{
    DownloadError, DownloadItem, DownloadManager, DownloadRequest, DownloadResult, DownloadStart,
    HttpClientProvider, ResolvedMedia, ResolvedSource, ResolvedTrack, SharedHttpClientProvider,
    SharedResolver, SourceResolver,
};
use rlive_live::models::live::SiteId;
use rlive_settings::proxy::ProxyRoute;
use rlive_video::{
    DownloadRequest as VideoDownloadRequest, DownloadSource, MediaProtocol, MediaTrack,
};
use url::Url;

use crate::native_data_directory;
use crate::video::{VideoDanmakuPage, danmaku_page};

const MAX_INIT_BYTES: u64 = 16 * 1024 * 1024;
const MAX_TITLE_BYTES: usize = 512;
const MAX_AUTHOR_BYTES: usize = 256;
const MAX_COVER_BYTES: usize = 2048;

static MANAGER: OnceLock<Arc<DownloadManager>> = OnceLock::new();
static INITIALIZE: Mutex<()> = Mutex::new(());

#[derive(JsObject)]
pub struct NativeVideoDownloadStart {
    pub kind: String,
    pub content_id: String,
    pub part_id: String,
    pub quality: i64,
    pub cache_danmaku: Option<bool>,
    pub title: String,
    pub cover: String,
    pub author: String,
    pub duration: f64,
}

/// 可展示、可持久化的下载条目；不包含本地路径、平台地址或请求头。
#[derive(JsObject)]
pub struct NativeVideoDownloadItem {
    pub id: String,
    pub kind: String,
    pub content_id: String,
    pub part_id: String,
    pub title: String,
    pub cover: String,
    pub author: String,
    pub duration: f64,
    pub quality: i64,
    pub quality_label: String,
    pub cache_danmaku: bool,
    pub status: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub created_at: i64,
    pub completed_at: Option<i64>,
    pub error: Option<String>,
    pub watch_progress: f64,
    pub watch_duration: f64,
}

impl From<DownloadItem> for NativeVideoDownloadItem {
    fn from(item: DownloadItem) -> Self {
        Self {
            id: item.id,
            kind: item.kind,
            content_id: item.content_id,
            part_id: item.part_id,
            title: item.title,
            cover: item.cover,
            author: item.author,
            duration: item.duration,
            quality: item.quality,
            quality_label: item.quality_label,
            cache_danmaku: item.cache_danmaku,
            status: status_name(item.status),
            downloaded_bytes: item.downloaded_bytes,
            total_bytes: item.total_bytes,
            created_at: item.created_at,
            completed_at: item.completed_at,
            error: item.error,
            watch_progress: item.watch_progress,
            watch_duration: item.watch_duration,
        }
    }
}

#[derive(JsObject)]
pub struct NativeVideoDownloadPlayback {
    pub item: NativeVideoDownloadItem,
    /// 仅在本机回环有效、只含随机令牌的回放地址。
    pub url: String,
    pub progress: f64,
    pub duration: f64,
}

/// B 站单集/分 P 下载队列。
#[module]
pub struct VideoDownloads;

#[module]
impl VideoDownloads {
    /// 返回全部下载任务；平台直链与请求头不在返回值中。
    pub async fn list() -> Result<Vec<NativeVideoDownloadItem>, String> {
        Ok(manager()?.list().into_iter().map(Into::into).collect())
    }

    /// 只给当前稳定标识加入下载；不接受任意路径或平台 URL。
    pub async fn start(
        request: NativeVideoDownloadStart,
    ) -> Result<NativeVideoDownloadItem, String> {
        let start = DownloadStart {
            kind: request.kind,
            content_id: request.content_id,
            part_id: request.part_id,
            quality: request.quality,
            cache_danmaku: request.cache_danmaku.unwrap_or(true),
            title: limited_text(&request.title, MAX_TITLE_BYTES),
            cover: public_cover(&request.cover),
            author: limited_text(&request.author, MAX_AUTHOR_BYTES),
            duration: request.duration,
        };
        manager()?
            .start(start)
            .await
            .map(Into::into)
            .map_err(message)
    }

    /// 暂停排队中或下载中的任务；已暂停、失败和完成的任务保持原状。
    pub async fn pause(id: String) -> Result<NativeVideoDownloadItem, String> {
        manager()?.pause(id.trim()).map(Into::into).map_err(message)
    }

    /// 继续已暂停或失败的任务，按临时文件已有字节续传。
    pub async fn resume(id: String) -> Result<NativeVideoDownloadItem, String> {
        manager()?
            .resume(id.trim())
            .map(Into::into)
            .map_err(message)
    }

    /// 删除任务目录、成片和未完成分片。
    pub async fn remove(id: String) -> Result<(), String> {
        manager()?.remove(id.trim()).await.map_err(message)
    }

    /// 为已完成的成片签发只在本机回环有效的播放地址，并返回续播进度。
    pub async fn playback_info(id: String) -> Result<NativeVideoDownloadPlayback, String> {
        let info = manager()?.playback_info(id.trim()).await.map_err(message)?;
        Ok(NativeVideoDownloadPlayback {
            item: info.item.into(),
            url: info.url,
            progress: info.progress,
            duration: info.duration,
        })
    }

    /// 仅从已完成的任务目录读取指定弹幕分段，不请求平台。
    pub async fn danmaku(id: String, segment: i64) -> Result<VideoDanmakuPage, String> {
        let bytes = manager()?
            .danmaku(id.trim(), segment)
            .await
            .map_err(message)?;
        if bytes.is_empty() {
            return Ok(danmaku_page(Default::default()));
        }
        serde_json::from_slice(&bytes).map_err(|_| "缓存的弹幕数据已损坏".to_owned())
    }

    /// 保存离线播放进度；只接受已完成且文件仍在原目录的任务。
    pub async fn report_watch_progress(
        id: String,
        progress: f64,
        duration: f64,
    ) -> Result<(), String> {
        manager()?
            .report_watch_progress(id.trim(), progress, duration)
            .map_err(message)
    }

    /// 用系统默认播放器打开已完成的成片。
    pub async fn open_external(id: String) -> Result<(), String> {
        let path = manager()?.file_path(id.trim()).map_err(message)?;
        open_path(path)
            .await
            .map_err(|_| "无法打开文件，请检查系统默认播放器".to_owned())
    }

    /// 在资源管理器中定位已完成的成片。
    pub async fn reveal(id: String) -> Result<(), String> {
        let path = manager()?.file_path(id.trim()).map_err(message)?;
        reveal_path(path)
            .await
            .map_err(|_| "无法在资源管理器中显示该文件".to_owned())
    }

    /// 打开应用数据目录下的下载根目录。
    pub async fn reveal_directory() -> Result<(), String> {
        let root = manager()?.root_path();
        open_path(root)
            .await
            .map_err(|_| "无法打开下载文件夹。".to_owned())
    }
}

fn manager() -> Result<Arc<DownloadManager>, String> {
    let _guard = INITIALIZE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(manager) = MANAGER.get() {
        return Ok(manager.clone());
    }
    let root = native_data_directory("downloads", "nsh-downloads")?;
    let resolver: SharedResolver = Arc::new(VideoSourceResolver);
    let clients: SharedHttpClientProvider = Arc::new(ProxyHttpClients);
    let manager = Arc::new(DownloadManager::new(root, resolver, clients).map_err(message)?);
    let _ = MANAGER.set(manager.clone());
    Ok(manager)
}

struct VideoSourceResolver;

#[async_trait]
impl SourceResolver for VideoSourceResolver {
    async fn resolve(&self, request: &DownloadRequest) -> DownloadResult<ResolvedSource> {
        let (settings, cookie) = crate::account::configured_site_session(Some(SiteId::Bilibili))
            .await
            .map_err(|message| DownloadError::new("video_download_session_error", message))?;
        let route = settings.proxy_route();
        let source = rlive_video::resolve_download_source(
            VideoDownloadRequest {
                kind: request.kind.clone(),
                id: request.content_id.clone(),
                part_id: (!request.part_id.is_empty()).then(|| request.part_id.clone()),
                quality: (request.quality > 0).then(|| request.quality.to_string()),
            },
            &route,
            cookie.as_deref(),
        )
        .await
        .map_err(video_error)?;
        adapt_source(source, request.quality, &route).await
    }

    async fn danmaku(&self, request: &DownloadRequest, segment: i64) -> DownloadResult<Vec<u8>> {
        let (settings, cookie) = crate::account::configured_site_session(Some(SiteId::Bilibili))
            .await
            .map_err(|message| DownloadError::new("video_download_session_error", message))?;
        let page = rlive_video::danmaku(
            &request.kind,
            &request.content_id,
            (!request.part_id.is_empty()).then_some(request.part_id.as_str()),
            Some(segment),
            &settings.proxy_route(),
            cookie.as_deref(),
        )
        .await
        .map_err(video_error)?;
        serde_json::to_vec(&danmaku_page(page))
            .map_err(|_| DownloadError::new("video_download_danmaku_error", "弹幕编码失败"))
    }
}

struct ProxyHttpClients;

impl HttpClientProvider for ProxyHttpClients {
    fn client(&self) -> DownloadResult<reqwest::Client> {
        let route = crate::settings::configured_proxy_route()
            .map_err(|error| DownloadError::new("video_download_proxy_error", error.to_string()))?;
        crate::network::media_client(&route, HeaderMap::new())
            .map_err(|message| DownloadError::new("video_download_client_error", message))
    }
}

async fn adapt_source(
    source: DownloadSource,
    fallback_quality: i64,
    route: &ProxyRoute,
) -> DownloadResult<ResolvedSource> {
    let DownloadSource {
        protocol,
        url,
        backup_urls,
        headers,
        duration,
        quality,
        quality_label,
        tracks,
        audio_only,
    } = source;
    let quality = quality.trim().parse::<i64>().unwrap_or(fallback_quality);
    let duration = if duration.is_finite() && duration > 0.0 {
        duration
    } else {
        0.0
    };
    let header_list: Vec<(String, String)> = headers.into_iter().collect();
    if audio_only {
        return Err(DownloadError::new(
            "video_download_audio_only",
            "该稿件只有音频，暂不支持下载",
        ));
    }
    let media = match protocol {
        MediaProtocol::Mp4 => {
            let urls = media_urls(&url, &backup_urls);
            if urls.is_empty() {
                return Err(DownloadError::new(
                    "video_download_source_error",
                    "取流结果没有可下载的 MP4 地址",
                ));
            }
            ResolvedMedia::Progressive { urls, size: None }
        }
        MediaProtocol::Dash => {
            let (video, audio) = select_tracks(&tracks)?;
            let client = crate::network::media_client(route, header_pairs(&header_list))
                .map_err(|message| DownloadError::new("video_download_client_error", message))?;
            let video = resolve_track(&client, &video, &header_list).await?;
            let audio = match audio {
                Some(audio) => Some(resolve_track(&client, &audio, &header_list).await?),
                None => None,
            };
            ResolvedMedia::Dash { video, audio }
        }
        MediaProtocol::Hls => {
            return Err(DownloadError::new(
                "video_download_unsupported",
                "该视频当前只提供 HLS，暂不支持下载",
            ));
        }
    };
    Ok(ResolvedSource {
        quality,
        quality_label,
        duration,
        headers: header_list,
        media,
    })
}

fn select_tracks(tracks: &[MediaTrack]) -> DownloadResult<(MediaTrack, Option<MediaTrack>)> {
    let is_audio = |track: &MediaTrack| track.role.to_ascii_lowercase().contains("audio");
    let audio = tracks.iter().find(|track| is_audio(track)).cloned();
    let video = tracks
        .iter()
        .find(|track| !is_audio(track) && !track.url.trim().is_empty())
        .or_else(|| tracks.iter().find(|track| !is_audio(track)))
        .cloned()
        .ok_or_else(|| DownloadError::new("video_download_source_error", "取流结果没有视频轨"))?;
    Ok((video, audio))
}

async fn resolve_track(
    client: &reqwest::Client,
    track: &MediaTrack,
    headers: &[(String, String)],
) -> DownloadResult<ResolvedTrack> {
    let urls = media_urls(&track.url, &track.backup_urls);
    if urls.is_empty() {
        return Err(DownloadError::new(
            "video_download_source_error",
            "媒体轨没有可下载地址",
        ));
    }
    let init = fetch_init(client, &urls, &track.initialization, headers).await?;
    Ok(ResolvedTrack {
        urls,
        init,
        total_bytes: None,
    })
}

async fn fetch_init(
    client: &reqwest::Client,
    urls: &[String],
    range: &str,
    headers: &[(String, String)],
) -> DownloadResult<Vec<u8>> {
    let Some((start, end)) = parse_byte_range(range) else {
        return Ok(Vec::new());
    };
    // 初始化段必须从文件头开始，否则不能作为本地轨的前缀。
    if start != 0 || end.saturating_sub(start) >= MAX_INIT_BYTES {
        return Ok(Vec::new());
    }
    let mut last_error =
        DownloadError::new("video_download_init_error", "读取媒体初始化段失败").retryable();
    for url in urls {
        let mut request = client
            .get(url)
            .header(RANGE, format!("bytes={start}-{end}"));
        for (name, value) in headers {
            request = request.header(name.as_str(), value.as_str());
        }
        let mut response = match request.send().await {
            Ok(response) => response,
            Err(_) => continue,
        };
        match response.status().as_u16() {
            206 => {
                let mut bytes = Vec::new();
                loop {
                    match response.chunk().await {
                        Ok(Some(chunk)) => {
                            if bytes.len() as u64 + chunk.len() as u64 > MAX_INIT_BYTES {
                                bytes.clear();
                                last_error = DownloadError::new(
                                    "video_download_init_error",
                                    "媒体初始化段过大",
                                );
                                break;
                            }
                            bytes.extend_from_slice(&chunk);
                        }
                        Ok(None) => return Ok(bytes),
                        Err(_) => {
                            bytes.clear();
                            last_error = DownloadError::new(
                                "video_download_init_error",
                                "读取媒体初始化段失败",
                            )
                            .retryable();
                            break;
                        }
                    }
                }
            }
            // 服务端忽略 Range 时直接从 0 下载完整文件，而不是把整个响应当 init。
            200 => return Ok(Vec::new()),
            _ => {
                last_error =
                    DownloadError::new("video_download_init_error", "读取媒体初始化段失败")
                        .retryable();
            }
        }
    }
    Err(last_error)
}

fn parse_byte_range(value: &str) -> Option<(u64, u64)> {
    let value = value.trim().strip_prefix("bytes=").unwrap_or(value.trim());
    let (start, end) = value.split_once('-')?;
    let start = start.trim().parse::<u64>().ok()?;
    let end = if end.trim().is_empty() {
        start
    } else {
        end.trim().parse::<u64>().ok()?
    };
    (end >= start).then_some((start, end))
}

fn media_urls(url: &str, backups: &[String]) -> Vec<String> {
    let mut urls = Vec::new();
    for value in std::iter::once(url).chain(backups.iter().map(String::as_str)) {
        let value = value.trim();
        if !value.is_empty()
            && !urls
                .iter()
                .any(|current: &String| current.as_str() == value)
        {
            urls.push(value.to_string());
        }
    }
    urls
}

fn header_pairs(headers: &[(String, String)]) -> HeaderMap {
    let mut map = HeaderMap::new();
    for (name, value) in headers {
        let Ok(name) = HeaderName::from_bytes(name.as_bytes()) else {
            continue;
        };
        let Ok(value) = HeaderValue::from_str(value) else {
            continue;
        };
        map.insert(name, value);
    }
    map
}

fn public_cover(value: &str) -> String {
    let value = value.trim();
    let normalized = if value.starts_with("//") {
        format!("https:{value}")
    } else {
        value.to_string()
    };
    if normalized.len() > MAX_COVER_BYTES {
        return String::new();
    }
    let Ok(mut url) = Url::parse(&normalized) else {
        return String::new();
    };
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return String::new();
    }
    url.set_query(None);
    url.set_fragment(None);
    url.to_string()
}

fn limited_text(value: &str, max_bytes: usize) -> String {
    let value = value.trim();
    if value.len() <= max_bytes {
        return value.to_string();
    }
    let mut end = max_bytes;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    value[..end].trim_end().to_string()
}

fn status_name(status: rlive_download::DownloadStatus) -> String {
    match status {
        rlive_download::DownloadStatus::Queued => "queued",
        rlive_download::DownloadStatus::Downloading => "downloading",
        rlive_download::DownloadStatus::Paused => "paused",
        rlive_download::DownloadStatus::Merging => "merging",
        rlive_download::DownloadStatus::Completed => "completed",
        rlive_download::DownloadStatus::Failed => "failed",
    }
    .into()
}

fn video_error(error: rlive_video::VideoError) -> DownloadError {
    let retryable = error.retryable;
    let mapped = DownloadError::new(error.code, error.message);
    if retryable {
        mapped.retryable()
    } else {
        mapped
    }
}

fn message(error: DownloadError) -> String {
    error.message
}

#[cfg(test)]
mod tests {
    use super::{parse_byte_range, public_cover};

    #[test]
    fn parses_segment_base_initialization_ranges() {
        assert_eq!(parse_byte_range("0-999"), Some((0, 999)));
        assert_eq!(parse_byte_range("bytes=0-999"), Some((0, 999)));
        assert_eq!(parse_byte_range(" 12-12 "), Some((12, 12)));
        assert_eq!(parse_byte_range("9-1"), None);
    }

    #[test]
    fn covers_drop_private_query_parameters() {
        assert_eq!(
            public_cover("//i0.hdslb.com/a.jpg?token=secret#x"),
            "https://i0.hdslb.com/a.jpg"
        );
        assert_eq!(public_cover("C:\\private\\cover.jpg"), "");
    }
}
