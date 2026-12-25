use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use tokio::sync::{Notify, watch};

use crate::error::sanitize_error;
use crate::model::{DownloadItem, DownloadStart, DownloadStatus, PlaybackInfo};
use crate::paths::{
    AUDIO_PART, OUTPUT_PART, VIDEO_PART, is_mp4_file, item_directory, item_id,
    remove_partial_tracks, safe_file_name, safe_video_file_name, validate_identity, validated_file,
};
use crate::playback::PlaybackServer;
use crate::remux;
use crate::source::{
    ResolvedMedia, ResolvedSource, ResolvedTrack, SharedHttpClientProvider, SharedResolver,
};
use crate::store::{
    finite_non_negative, load_items, partial_bytes, sort_items, unix_seconds, write_entry,
};
use crate::transfer::{TrackTransfer, TransferError, download_track};
use crate::{DownloadError, DownloadResult};

const PLAYBACK_FILE: &str = "video.mp4";
const DANMAKU_DIRECTORY: &str = "danmaku";
const DANMAKU_SEGMENT_SECONDS: f64 = 360.0;
const MAX_DANMAKU_SEGMENTS: i64 = 10_000;
const MAX_DANMAKU_BYTES: usize = 8 * 1024 * 1024;
const DANMAKU_CONCURRENCY: usize = 4;

pub struct DownloadManager {
    root: PathBuf,
    playback: PlaybackServer,
    resolver: SharedResolver,
    clients: SharedHttpClientProvider,
    inner: Mutex<InnerState>,
    io_lock: Mutex<()>,
}

struct InnerState {
    items: Vec<DownloadItem>,
    worker_running: bool,
    active_id: Option<String>,
    cancel: Option<watch::Sender<bool>>,
    /// 当前 worker 结束（含取消）时通知；删除活动条目要等它停止写文件。
    active_done: Option<Arc<Notify>>,
    deleting: HashSet<String>,
}

struct DownloadOutcome {
    status: DownloadStatus,
    downloaded_bytes: u64,
    total_bytes: u64,
    quality: Option<i64>,
    quality_label: Option<String>,
    duration: Option<f64>,
    error: Option<String>,
}

impl DownloadOutcome {
    fn paused(downloaded_bytes: u64, total_bytes: u64) -> Self {
        Self {
            status: DownloadStatus::Paused,
            downloaded_bytes,
            total_bytes,
            quality: None,
            quality_label: None,
            duration: None,
            error: None,
        }
    }

    fn failed(error: impl Into<String>, downloaded_bytes: u64, total_bytes: u64) -> Self {
        Self {
            status: DownloadStatus::Failed,
            downloaded_bytes,
            total_bytes,
            quality: None,
            quality_label: None,
            duration: None,
            error: Some(sanitize_error(&error.into())),
        }
    }

    fn completed(total_bytes: u64) -> Self {
        Self {
            status: DownloadStatus::Completed,
            downloaded_bytes: total_bytes,
            total_bytes,
            quality: None,
            quality_label: None,
            duration: None,
            error: None,
        }
    }
}

impl DownloadManager {
    pub fn new(
        root: impl Into<PathBuf>,
        resolver: SharedResolver,
        clients: SharedHttpClientProvider,
    ) -> DownloadResult<Self> {
        let root = root.into();
        std::fs::create_dir_all(&root)
            .map_err(|_| DownloadError::new("download_directory_error", "创建下载目录失败"))?;
        let items = load_items(&root);
        Ok(Self {
            playback: PlaybackServer::new(root.clone()),
            root,
            resolver,
            clients,
            inner: Mutex::new(InnerState {
                items,
                worker_running: false,
                active_id: None,
                cancel: None,
                active_done: None,
                deleting: HashSet::new(),
            }),
            io_lock: Mutex::new(()),
        })
    }

    pub fn root_path(&self) -> String {
        rlive_fs::path_to_string(&self.root)
    }

    pub fn list(&self) -> Vec<DownloadItem> {
        let mut items = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .items
            .clone();
        sort_items(&mut items);
        items
    }

    pub fn get(&self, id: &str) -> DownloadResult<DownloadItem> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .items
            .iter()
            .find(|item| item.id == id)
            .cloned()
            .ok_or_else(not_found)
    }

    pub async fn danmaku(&self, id: &str, segment: i64) -> DownloadResult<Vec<u8>> {
        if !(1..=MAX_DANMAKU_SEGMENTS).contains(&segment) {
            return Err(DownloadError::new(
                "download_danmaku_segment",
                "弹幕时段无效",
            ));
        }
        let item = self.get(id)?;
        if !item.cache_danmaku || item.status != DownloadStatus::Completed {
            return Ok(Vec::new());
        }
        let path = item_directory(&self.root, id)?
            .join(DANMAKU_DIRECTORY)
            .join(format!("{segment}.json"));
        let path = validated_file(&self.root, id, &path, |path| {
            path.extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("json"))
        });
        let path = match path {
            Ok(path) => path,
            Err(error) if error.code == "download_missing" => return Ok(Vec::new()),
            Err(error) => return Err(error),
        };
        let bytes = match tokio::fs::read(path).await {
            Ok(bytes) if bytes.len() <= MAX_DANMAKU_BYTES => bytes,
            Ok(_) => {
                return Err(DownloadError::new(
                    "download_danmaku_size",
                    "缓存弹幕数据过大",
                ));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(_) => {
                return Err(DownloadError::new(
                    "download_danmaku_read",
                    "读取缓存弹幕失败",
                ));
            }
        };
        Ok(bytes)
    }

    pub async fn start(self: &Arc<Self>, start: DownloadStart) -> DownloadResult<DownloadItem> {
        let kind = start.kind.trim().to_ascii_lowercase();
        let content_id = start.content_id.trim().to_owned();
        let part_id = start.part_id.trim().to_owned();
        validate_identity(&kind, &content_id, &part_id)?;
        let title = start.title.trim();
        if title.is_empty() {
            return Err(DownloadError::new(
                "download_invalid_request",
                "下载请求缺少标题",
            ));
        }
        let id = item_id(&kind, &content_id, &part_id);
        let dir = self.root.join(&id);
        let file_name = safe_video_file_name(title, &id);
        let now = unix_seconds();
        let quality = start.quality.max(0);
        let item = {
            let mut inner = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if inner.deleting.contains(&id) {
                return Err(deleting_error());
            }
            if let Some(index) = inner.items.iter().position(|item| item.id == id) {
                let active = inner.active_id.as_deref() == Some(id.as_str());
                let existing = &mut inner.items[index];
                if !matches!(
                    existing.status,
                    DownloadStatus::Failed | DownloadStatus::Paused
                ) {
                    if start.cache_danmaku && !existing.cache_danmaku {
                        existing.cache_danmaku = true;
                    }
                    let item = existing.clone();
                    self.persist_item(&item)?;
                    if item.cache_danmaku && item.status == DownloadStatus::Completed {
                        self.spawn_danmaku(&item);
                    }
                    return Ok(item);
                }
                if existing.quality != quality {
                    if active {
                        existing.discard_partials = true;
                    } else {
                        remove_partial_tracks(&dir).map_err(|_| {
                            DownloadError::new("download_directory_error", "清理旧画质分片失败")
                        })?;
                    }
                    existing.downloaded_bytes = 0;
                    existing.total_bytes = 0;
                }
                existing.request_generation = next_generation(existing.request_generation);
                existing.kind = kind;
                existing.content_id = content_id;
                existing.part_id = part_id;
                existing.quality = quality;
                existing.cache_danmaku = start.cache_danmaku;
                existing.title = title.to_string();
                existing.cover = start.cover;
                existing.author = start.author;
                existing.duration = finite_non_negative(start.duration);
                existing.status = DownloadStatus::Queued;
                existing.error = None;
                existing.completed_at = None;
                existing.file_path = rlive_fs::path_to_string(&dir.join(&file_name));
                let item = existing.clone();
                self.persist_item(&item)?;
                item
            } else {
                std::fs::create_dir_all(&dir).map_err(|_| {
                    DownloadError::new("download_directory_error", "创建下载目录失败")
                })?;
                let item = DownloadItem {
                    id: id.clone(),
                    kind,
                    content_id,
                    part_id,
                    title: title.to_string(),
                    cover: start.cover,
                    author: start.author,
                    duration: finite_non_negative(start.duration),
                    quality,
                    quality_label: String::new(),
                    cache_danmaku: start.cache_danmaku,
                    status: DownloadStatus::Queued,
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    created_at: now,
                    completed_at: None,
                    file_path: rlive_fs::path_to_string(&dir.join(&file_name)),
                    error: None,
                    request_generation: 1,
                    discard_partials: false,
                    watch_progress: 0.0,
                    watch_duration: 0.0,
                };
                self.persist_item(&item)?;
                inner.items.push(item.clone());
                item
            }
        };
        self.spawn_worker();
        Ok(item)
    }

    fn spawn_danmaku(&self, item: &DownloadItem) {
        if item.duration <= 0.0 {
            return;
        }
        let count = ((item.duration / DANMAKU_SEGMENT_SECONDS).ceil() as i64)
            .clamp(0, MAX_DANMAKU_SEGMENTS);
        tokio::spawn(fetch_danmaku(
            self.resolver.clone(),
            item.request(),
            self.root.join(&item.id),
            count,
        ));
    }

    pub fn pause(&self, id: &str) -> DownloadResult<DownloadItem> {
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if inner.deleting.contains(id) {
            return Err(deleting_error());
        }
        let Some(index) = inner.items.iter().position(|item| item.id == id) else {
            return Err(not_found());
        };
        match inner.items[index].status {
            DownloadStatus::Merging => Err(DownloadError::new(
                "download_busy",
                "正在合并音视频，请稍候",
            )),
            DownloadStatus::Downloading | DownloadStatus::Queued => {
                inner.items[index].status = DownloadStatus::Paused;
                inner.items[index].request_generation =
                    next_generation(inner.items[index].request_generation);
                if inner.active_id.as_deref() == Some(id)
                    && let Some(cancel) = &inner.cancel
                {
                    let _ = cancel.send(true);
                }
                let item = inner.items[index].clone();
                self.persist_item(&item)?;
                Ok(item)
            }
            DownloadStatus::Paused | DownloadStatus::Completed | DownloadStatus::Failed => {
                Ok(inner.items[index].clone())
            }
        }
    }

    pub fn resume(self: &Arc<Self>, id: &str) -> DownloadResult<DownloadItem> {
        let resumed = {
            let mut inner = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if inner.deleting.contains(id) {
                return Err(deleting_error());
            }
            let Some(item) = inner.items.iter_mut().find(|item| item.id == id) else {
                return Err(not_found());
            };
            match item.status {
                DownloadStatus::Failed | DownloadStatus::Paused => {
                    item.status = DownloadStatus::Queued;
                    item.error = None;
                    item.request_generation = next_generation(item.request_generation);
                    let resumed = item.clone();
                    self.persist_item(&resumed)?;
                    resumed
                }
                _ => return Ok(item.clone()),
            }
        };
        self.spawn_worker();
        Ok(resumed)
    }

    pub async fn remove(&self, id: &str) -> DownloadResult<()> {
        self.playback.revoke(id);
        let done = {
            let mut inner = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if inner.deleting.contains(id) {
                return Err(deleting_error());
            }
            let Some(index) = inner.items.iter().position(|item| item.id == id) else {
                return Err(not_found());
            };
            inner.deleting.insert(id.to_string());
            if inner.active_id.as_deref() == Some(id) {
                if let Some(cancel) = &inner.cancel {
                    let _ = cancel.send(true);
                }
                inner.active_done.clone()
            } else {
                inner.items.remove(index);
                None
            }
        };
        if let Some(done) = done {
            done.notified().await;
            let mut inner = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(index) = inner.items.iter().position(|item| item.id == id) {
                inner.items.remove(index);
            }
        }
        let dir = self.root.join(id);
        let result = match std::fs::remove_dir_all(&dir) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        };
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .deleting
            .remove(id);
        result.map_err(|_| DownloadError::new("download_delete_error", "删除下载失败"))?;
        self.playback.revoke(id);
        Ok(())
    }

    pub async fn playback_info(&self, id: &str) -> DownloadResult<PlaybackInfo> {
        let item = self.get(id)?;
        if item.status != DownloadStatus::Completed {
            return Err(DownloadError::new(
                "download_not_completed",
                "下载尚未完成，暂时无法播放",
            ));
        }
        let file_name = item_file_name(&item)?;
        let file = item_directory(&self.root, &item.id)?.join(&file_name);
        let file = validated_file(&self.root, &item.id, &file, is_mp4_file)?;
        let url = self.playback.url(&item.id, &file).await?;
        let current = {
            let inner = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if inner.deleting.contains(id) {
                Err(deleting_error())
            } else if let Some(current) = inner.items.iter().find(|item| item.id == id) {
                if current.status != DownloadStatus::Completed {
                    Err(DownloadError::new(
                        "download_not_completed",
                        "下载尚未完成，暂时无法播放",
                    ))
                } else {
                    let file =
                        item_directory(&self.root, &current.id)?.join(item_file_name(current)?);
                    validated_file(&self.root, &current.id, &file, is_mp4_file)?;
                    Ok(current.clone())
                }
            } else {
                Err(not_found())
            }
        };
        let item = match current {
            Ok(item) => item,
            Err(error) => {
                self.playback.revoke(id);
                return Err(error);
            }
        };
        Ok(PlaybackInfo {
            duration: if item.watch_duration > 0.0 {
                item.watch_duration
            } else {
                item.duration
            },
            progress: item.watch_progress,
            item,
            url,
        })
    }

    pub fn report_watch_progress(
        &self,
        id: &str,
        progress: f64,
        duration: f64,
    ) -> DownloadResult<()> {
        if !progress.is_finite() || progress < 0.0 || !duration.is_finite() || duration < 0.0 {
            return Err(DownloadError::new(
                "download_invalid_request",
                "播放进度或时长无效",
            ));
        }
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if inner.deleting.contains(id) {
            return Err(deleting_error());
        }
        let Some(index) = inner.items.iter().position(|item| item.id == id) else {
            return Err(not_found());
        };
        let item = &mut inner.items[index];
        if item.status != DownloadStatus::Completed {
            return Err(DownloadError::new(
                "download_not_completed",
                "下载尚未完成，无法保存播放进度",
            ));
        }
        let file_name = item_file_name(item)?;
        let file = item_directory(&self.root, id)?.join(file_name);
        validated_file(&self.root, id, &file, is_mp4_file)?;
        let effective_duration = if duration > 0.0 {
            duration
        } else if item.watch_duration > 0.0 {
            item.watch_duration
        } else {
            item.duration
        };
        item.watch_progress = if effective_duration > 0.0 {
            progress.min(effective_duration)
        } else {
            progress
        };
        if duration > 0.0 {
            item.watch_duration = duration;
        }
        let item = item.clone();
        self.persist_item(&item)
    }

    pub fn file_path(&self, id: &str) -> DownloadResult<PathBuf> {
        let item = self.get(id)?;
        if item.status != DownloadStatus::Completed {
            return Err(DownloadError::new(
                "download_not_completed",
                "下载尚未完成，暂时无法打开",
            ));
        }
        let file_name = item_file_name(&item)?;
        let path = validated_file(
            &self.root,
            &item.id,
            &self.root.join(&item.id).join(file_name),
            is_mp4_file,
        )?;
        Ok(PathBuf::from(rlive_fs::path_to_string(&path)))
    }

    pub(crate) fn report_progress(
        &self,
        id: &str,
        generation: u64,
        downloaded_bytes: u64,
        total_bytes: u64,
    ) {
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(item) = inner.items.iter_mut().find(|item| item.id == id) else {
            return;
        };
        if item.request_generation != generation {
            return;
        }
        item.downloaded_bytes = downloaded_bytes;
        if total_bytes > 0 {
            item.total_bytes = total_bytes;
        }
    }

    fn spawn_worker(self: &Arc<Self>) {
        let queued = {
            let mut inner = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if inner.worker_running {
                return;
            }
            let Some(index) = inner.items.iter().position(|item| {
                item.status == DownloadStatus::Queued && !inner.deleting.contains(&item.id)
            }) else {
                return;
            };
            inner.worker_running = true;
            let (cancel_tx, cancel_rx) = watch::channel(false);
            inner.cancel = Some(cancel_tx);
            let done = Arc::new(Notify::new());
            inner.active_done = Some(done.clone());
            inner.active_id = Some(inner.items[index].id.clone());
            inner.items[index].status = DownloadStatus::Downloading;
            inner.items[index].error = None;
            let item = inner.items[index].clone();
            let _ = self.persist_item(&item);
            (item, cancel_rx, done)
        };
        let manager = self.clone();
        tokio::spawn(async move {
            run_worker(manager, queued.0, queued.1, queued.2).await;
        });
    }

    fn persist_item(&self, item: &DownloadItem) -> DownloadResult<()> {
        let file_name = item_file_name(item)?;
        let _guard = self
            .io_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        write_entry(&self.root, item, &file_name)
    }

    fn update_item_if_current(
        &self,
        id: &str,
        generation: u64,
        apply: impl FnOnce(&mut DownloadItem),
    ) -> Option<DownloadItem> {
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let item = inner.items.iter_mut().find(|item| item.id == id)?;
        if item.request_generation != generation {
            return None;
        }
        apply(item);
        let updated = item.clone();
        let _ = self.persist_item(&updated);
        Some(updated)
    }
}

async fn run_worker(
    manager: Arc<DownloadManager>,
    item: DownloadItem,
    cancel: watch::Receiver<bool>,
    done: Arc<Notify>,
) {
    let outcome = download_item(&manager, &item, cancel).await;
    {
        let mut inner = manager
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let updated = finish_worker_state(&mut inner, &item, outcome);
        if let Some(current) = updated {
            let _ = manager.persist_item(&current);
        }
    }
    done.notify_one();
    manager.spawn_worker();
}

fn finish_worker_state(
    inner: &mut InnerState,
    item: &DownloadItem,
    outcome: DownloadOutcome,
) -> Option<DownloadItem> {
    inner.worker_running = false;
    inner.active_id = None;
    inner.cancel = None;
    inner.active_done = None;
    let deleting = inner.deleting.contains(&item.id);
    let stored = inner.items.iter_mut().find(|entry| entry.id == item.id)?;
    if stored.request_generation == item.request_generation && !deleting {
        apply_download_outcome(stored, outcome);
    } else if stored.status == DownloadStatus::Paused {
        stored.downloaded_bytes = outcome.downloaded_bytes;
        stored.total_bytes = outcome.total_bytes;
    }
    Some(stored.clone())
}

fn apply_download_outcome(stored: &mut DownloadItem, outcome: DownloadOutcome) {
    stored.status = outcome.status;
    stored.downloaded_bytes = outcome.downloaded_bytes;
    stored.total_bytes = outcome.total_bytes;
    if let Some(quality) = outcome.quality {
        stored.quality = quality;
    }
    if let Some(label) = outcome.quality_label.filter(|label| !label.is_empty()) {
        stored.quality_label = label;
    }
    if let Some(duration) = outcome.duration.filter(|duration| *duration > 0.0) {
        stored.duration = duration;
    }
    stored.error = outcome.error;
    if outcome.status == DownloadStatus::Completed {
        stored.completed_at = Some(unix_seconds());
    }
}

async fn download_item(
    manager: &Arc<DownloadManager>,
    item: &DownloadItem,
    cancel: watch::Receiver<bool>,
) -> DownloadOutcome {
    let dir = manager.root.join(&item.id);
    if item.discard_partials {
        if remove_partial_tracks(&dir).is_err() {
            return DownloadOutcome::failed("清理旧画质分片失败", 0, item.total_bytes);
        }
        if manager
            .update_item_if_current(&item.id, item.request_generation, |stored| {
                stored.discard_partials = false;
                stored.downloaded_bytes = 0;
                stored.total_bytes = 0;
            })
            .is_none()
        {
            return DownloadOutcome::paused(0, item.total_bytes);
        }
    }
    let downloaded = partial_bytes(&dir);
    let mut total = item.total_bytes;
    if *cancel.borrow() {
        return DownloadOutcome::paused(downloaded, total);
    }

    let request = item.request();
    let resolver = manager.resolver.clone();
    let source = tokio::select! {
        biased;
        _ = wait_cancelled(&cancel) => return DownloadOutcome::paused(downloaded, total),
        result = resolver.resolve(&request) => result,
    };
    let source = match source {
        Ok(source) => source,
        Err(error) => {
            return DownloadOutcome::failed(error.message, downloaded, total);
        }
    };
    if *cancel.borrow() {
        return DownloadOutcome::paused(downloaded, total);
    }
    if let Err(error) = validate_source(&source) {
        return DownloadOutcome::failed(error.message, downloaded, total);
    }
    let headers = header_map(&source.headers);
    let duration = source.duration;
    let quality = source.quality;
    let quality_label = source.quality_label.clone();
    total = source_total(&source).unwrap_or(total);
    let client = match manager.clients.client() {
        Ok(client) => client,
        Err(error) => return DownloadOutcome::failed(error.message, downloaded, total),
    };
    let mut updated =
        match manager.update_item_if_current(&item.id, item.request_generation, |stored| {
            stored.quality = quality;
            if !quality_label.is_empty() {
                stored.quality_label = quality_label.clone();
            }
            if duration > 0.0 {
                stored.duration = duration;
            }
            if total > 0 {
                stored.total_bytes = total;
            }
            stored.downloaded_bytes = downloaded;
        }) {
            Some(updated) => updated,
            None => return DownloadOutcome::paused(downloaded, total),
        };
    let outcome = match source.media {
        ResolvedMedia::Progressive { urls, size } => {
            let track = ResolvedTrack {
                urls,
                init: Vec::new(),
                total_bytes: size,
            };
            let transfer = TrackTransfer {
                manager,
                item_id: &item.id,
                generation: item.request_generation,
                client: &client,
                headers: &headers,
                urls: &track.urls,
                init: &track.init,
                total: track.total_bytes,
                part: &dir.join(VIDEO_PART),
                progress_base: 0,
                progress_total: track.total_bytes,
                cancel: &cancel,
            };
            match download_track(&transfer).await {
                Ok(bytes) => {
                    if let Err(error) = finish_progressive(manager, &updated, &dir, bytes) {
                        DownloadOutcome::failed(error.message, bytes, bytes)
                    } else {
                        let mut completed = DownloadOutcome::completed(bytes);
                        completed.quality = Some(quality);
                        completed.quality_label = Some(quality_label);
                        completed.duration = Some(duration);
                        completed
                    }
                }
                Err(TransferError::Paused) => {
                    let downloaded = partial_bytes(&dir);
                    DownloadOutcome::paused(downloaded, track.total_bytes.unwrap_or(total))
                }
                Err(TransferError::Failed(error)) => {
                    let downloaded = partial_bytes(&dir);
                    DownloadOutcome::failed(
                        error.message,
                        downloaded,
                        track.total_bytes.unwrap_or(total),
                    )
                }
            }
        }
        ResolvedMedia::Dash { video, audio } => {
            let video_total = video.total_bytes.unwrap_or(0);
            let audio_total = audio
                .as_ref()
                .and_then(|track| track.total_bytes)
                .unwrap_or(0);
            let overall = video_total.saturating_add(audio_total);
            let transfer = TrackTransfer {
                manager,
                item_id: &item.id,
                generation: item.request_generation,
                client: &client,
                headers: &headers,
                urls: &video.urls,
                init: &video.init,
                total: video.total_bytes,
                part: &dir.join(VIDEO_PART),
                progress_base: 0,
                progress_total: (overall > 0).then_some(overall),
                cancel: &cancel,
            };
            match download_track(&transfer).await {
                Ok(video_bytes) => {
                    if let Some(audio) = audio.as_ref() {
                        let transfer = TrackTransfer {
                            manager,
                            item_id: &item.id,
                            generation: item.request_generation,
                            client: &client,
                            headers: &headers,
                            urls: &audio.urls,
                            init: &audio.init,
                            total: audio.total_bytes,
                            part: &dir.join(AUDIO_PART),
                            progress_base: video_bytes,
                            progress_total: (overall > 0).then_some(overall),
                            cancel: &cancel,
                        };
                        match download_track(&transfer).await {
                            Ok(_) => finish_dash(manager, &updated, &dir, true, overall),
                            Err(TransferError::Paused) => {
                                let downloaded = partial_bytes(&dir);
                                DownloadOutcome::paused(downloaded, overall.max(downloaded))
                            }
                            Err(TransferError::Failed(error)) => {
                                let downloaded = partial_bytes(&dir);
                                DownloadOutcome::failed(error.message, downloaded, overall)
                            }
                        }
                    } else {
                        finish_dash(manager, &updated, &dir, false, video_bytes)
                    }
                }
                Err(TransferError::Paused) => {
                    let downloaded = partial_bytes(&dir);
                    DownloadOutcome::paused(downloaded, overall.max(downloaded))
                }
                Err(TransferError::Failed(error)) => {
                    let downloaded = partial_bytes(&dir);
                    DownloadOutcome::failed(error.message, downloaded, overall)
                }
            }
        }
    };
    if item.cache_danmaku && duration > 0.0 && outcome.status == DownloadStatus::Completed {
        let count =
            ((duration / DANMAKU_SEGMENT_SECONDS).ceil() as i64).clamp(0, MAX_DANMAKU_SEGMENTS);
        tokio::spawn(fetch_danmaku(
            manager.resolver.clone(),
            request.clone(),
            dir.clone(),
            count,
        ));
    }
    if outcome.status == DownloadStatus::Completed {
        updated.status = DownloadStatus::Completed;
    }
    outcome
}

fn finish_progressive(
    manager: &DownloadManager,
    item: &DownloadItem,
    dir: &Path,
    bytes: u64,
) -> DownloadResult<()> {
    let file_name = item_file_name(item)?;
    let final_path = dir.join(file_name);
    replace_output(&dir.join(VIDEO_PART), &final_path)?;
    let _ = std::fs::remove_file(dir.join(AUDIO_PART));
    let _ = std::fs::remove_file(dir.join(OUTPUT_PART));
    manager.playback.revoke(&item.id);
    if bytes == 0 {
        return Err(DownloadError::new("download_empty", "下载文件为空"));
    }
    Ok(())
}

fn finish_dash(
    manager: &DownloadManager,
    item: &DownloadItem,
    dir: &Path,
    has_audio: bool,
    total_bytes: u64,
) -> DownloadOutcome {
    let file_name = match item_file_name(item) {
        Ok(file_name) => file_name,
        Err(error) => return DownloadOutcome::failed(error.message, 0, total_bytes),
    };
    let final_path = dir.join(file_name);
    if has_audio {
        if manager
            .update_item_if_current(&item.id, item.request_generation, |stored| {
                stored.status = DownloadStatus::Merging;
            })
            .is_none()
        {
            return DownloadOutcome::paused(partial_bytes(dir), total_bytes);
        }
        if let Err(error) = remux::merge_tracks(
            &dir.join(VIDEO_PART),
            &dir.join(AUDIO_PART),
            &dir.join(OUTPUT_PART),
        ) {
            return DownloadOutcome::failed(error.message, partial_bytes(dir), total_bytes);
        }
        if let Err(error) = replace_output(&dir.join(OUTPUT_PART), &final_path) {
            return DownloadOutcome::failed(
                sanitize_error(&error.to_string()),
                partial_bytes(dir),
                total_bytes,
            );
        }
    } else if let Err(error) = replace_output(&dir.join(VIDEO_PART), &final_path) {
        return DownloadOutcome::failed(
            sanitize_error(&error.to_string()),
            total_bytes,
            total_bytes,
        );
    }
    let _ = std::fs::remove_file(dir.join(VIDEO_PART));
    let _ = std::fs::remove_file(dir.join(AUDIO_PART));
    let _ = std::fs::remove_file(dir.join(OUTPUT_PART));
    manager.playback.revoke(&item.id);
    let completed_bytes = std::fs::metadata(&final_path)
        .map(|metadata| metadata.len())
        .unwrap_or(total_bytes);
    DownloadOutcome::completed(completed_bytes)
}

fn replace_output(source: &Path, destination: &Path) -> DownloadResult<()> {
    if let Err(_) = std::fs::rename(source, destination) {
        if destination.exists() {
            std::fs::remove_file(destination)
                .map_err(|_| DownloadError::new("download_save_error", "保存成片失败"))?;
            std::fs::rename(source, destination)
                .map_err(|_| DownloadError::new("download_save_error", "保存成片失败"))?;
            return Ok(());
        }
        return Err(DownloadError::new("download_save_error", "保存成片失败"));
    }
    Ok(())
}

fn source_total(source: &ResolvedSource) -> Option<u64> {
    match &source.media {
        ResolvedMedia::Progressive { size, .. } => *size,
        ResolvedMedia::Dash { video, audio } => {
            let video = video.total_bytes.unwrap_or(0);
            let audio = audio
                .as_ref()
                .and_then(|track| track.total_bytes)
                .unwrap_or(0);
            let total = video.saturating_add(audio);
            (total > 0).then_some(total)
        }
    }
}

async fn fetch_danmaku(
    resolver: SharedResolver,
    request: crate::source::DownloadRequest,
    directory: PathBuf,
    count: i64,
) {
    let directory = directory.join(DANMAKU_DIRECTORY);
    if tokio::fs::create_dir_all(&directory).await.is_err() {
        return;
    }
    let permits = Arc::new(tokio::sync::Semaphore::new(DANMAKU_CONCURRENCY));
    let mut tasks = tokio::task::JoinSet::new();
    for segment in 1..=count {
        let destination = directory.join(format!("{segment}.json"));
        if tokio::fs::try_exists(&destination).await.unwrap_or(false) {
            continue;
        }
        let resolver = resolver.clone();
        let request = request.clone();
        let permits = permits.clone();
        tasks.spawn(async move {
            let Ok(_permit) = permits.acquire_owned().await else {
                return;
            };
            let Ok(bytes) = resolver.danmaku(&request, segment).await else {
                return;
            };
            if bytes.is_empty() || bytes.len() > MAX_DANMAKU_BYTES {
                return;
            }
            let temporary = destination.with_extension("json.tmp");
            if tokio::fs::write(&temporary, bytes).await.is_ok() {
                if tokio::fs::rename(&temporary, &destination).await.is_err() {
                    let _ = tokio::fs::remove_file(temporary).await;
                }
            }
        });
    }
    while tasks.join_next().await.is_some() {}
}

fn validate_source(source: &ResolvedSource) -> DownloadResult<()> {
    match &source.media {
        ResolvedMedia::Progressive { urls, .. } => validate_urls(urls),
        ResolvedMedia::Dash { video, audio } => {
            validate_urls(&video.urls)?;
            if let Some(audio) = audio {
                validate_urls(&audio.urls)?;
            }
            Ok(())
        }
    }
}

fn validate_urls(urls: &[String]) -> DownloadResult<()> {
    if urls.is_empty() {
        return Err(DownloadError::new(
            "download_source_error",
            "取流结果没有媒体地址",
        ));
    }
    for value in urls {
        let url = url::Url::parse(value)
            .map_err(|_| DownloadError::new("download_source_error", "取流结果包含无效媒体地址"))?;
        if !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(DownloadError::new(
                "download_source_error",
                "取流结果包含不支持的媒体地址",
            ));
        }
    }
    Ok(())
}

fn header_map(headers: &[(String, String)]) -> HeaderMap {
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

async fn wait_cancelled(cancel: &watch::Receiver<bool>) {
    if *cancel.borrow() {
        return;
    }
    let mut cancellation = cancel.clone();
    let _ = cancellation.changed().await;
}

fn item_file_name(item: &DownloadItem) -> DownloadResult<String> {
    let name = Path::new(&item.file_path)
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| safe_file_name(name) && is_mp4_file(Path::new(name)))
        .ok_or_else(|| DownloadError::new("download_metadata_error", "下载文件名无效"))?;
    Ok(name.to_string())
}

fn next_generation(current: u64) -> u64 {
    current.wrapping_add(1).max(1)
}

fn not_found() -> DownloadError {
    DownloadError::new("download_not_found", "下载任务不存在")
}

fn deleting_error() -> DownloadError {
    DownloadError::new("download_busy", "正在删除下载任务，请稍候")
}

/// 回放服务只允许 MP4 成片；保留一个显式常量，避免以后误把临时轨加入白名单。
#[allow(dead_code)]
const _SERVED_EXTENSION: &str = PLAYBACK_FILE;
