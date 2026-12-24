use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::Duration;

use async_trait::async_trait;
use nsh_core::element::{open_path, reveal_path};
use nsh_core::prelude::*;
use reqwest::Url;
use rlive_danmaku::{ChatUpdate, message_id_cache::MessageIdCache};
use rlive_history::{HistoryError, Result as HistoryResult};
use rlive_live::error::{AppError, AppResult};
use rlive_live::models::live::{DanmakuEvent, PlayUrl, PlaybackProtocol, SiteId};
use rlive_recording::{
    AssExportOptions, FfmpegRecordingOptions, RecordingHost, RecordingInput, RecordingItem,
    RecordingManager, RecordingStartInput, RecordingStatus, RecordingStorageInfo,
};
use rlive_settings::{
    SETTINGS_KEY, decode_saved_settings,
    model::{AppSettings, BACKFILLED_SETTINGS_FIELDS, RecordingAssSettings},
    proxy::ProxyRoute,
};
use rlive_stream_proxy::{MediaFormat, MediaRelay};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinHandle;

use crate::account::configured_site_session;
use crate::chat::room_chat_task;
use crate::follow::{AutoRecordingTarget, poll_auto_recording};
use crate::live::{resolve_recording_source, source_headers};
use crate::network::media_client;
use crate::{native_data_directory, run_network, settings, store};

static MANAGER: OnceLock<Arc<RecordingManager>> = OnceLock::new();
static INITIALIZE: Mutex<()> = Mutex::new(());
static CLOSING: AtomicBool = AtomicBool::new(false);
static HOST: LazyLock<Arc<NativeRecordingHost>> = LazyLock::new(Arc::default);
static REPLAY: Mutex<Option<ReplayRequest>> = Mutex::new(None);

struct ReplayRequest {
    key: u64,
    cancelled: Arc<AtomicBool>,
    lease: Option<String>,
}

impl Drop for ReplayRequest {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
        if let Some(manager) = MANAGER.get()
            && let Some(lease) = self.lease.as_deref()
        {
            manager.release_native_playback(lease);
        }
    }
}

#[derive(JsObject)]
pub struct LiveRecordingRequest {
    pub site_id: String,
    pub room_id: String,
    pub quality: Option<String>,
    pub source_id: Option<String>,
    pub remembered_index: Option<u32>,
    pub include_danmaku: Option<bool>,
    pub continue_on_leave: Option<bool>,
    pub automatic: Option<bool>,
}

#[derive(JsObject)]
pub struct IptvRecordingRequest {
    pub channel_id: String,
    pub title: String,
    pub cover: Option<String>,
    pub url: String,
    pub protocol: String,
    pub user_agent: Option<String>,
    pub referer: Option<String>,
    pub continue_on_leave: Option<bool>,
}

#[derive(JsObject)]
pub struct NativeRecordingItem {
    pub id: String,
    pub source_key: String,
    pub site_id: Option<String>,
    pub room_id: Option<String>,
    pub title: String,
    pub user_name: String,
    pub cover: String,
    pub user_avatar: String,
    pub protocol: String,
    pub status: String,
    pub started_at: i64,
    pub duration_ms: u64,
    pub size_bytes: u64,
    pub include_danmaku: bool,
    pub continue_on_leave: bool,
    pub danmaku_count: u64,
    pub error: Option<String>,
}

impl From<RecordingItem> for NativeRecordingItem {
    fn from(item: RecordingItem) -> Self {
        Self {
            id: item.id,
            source_key: item.source_key,
            site_id: item.site_id,
            room_id: item.room_id,
            title: item.title,
            user_name: item.user_name,
            cover: item.cover,
            user_avatar: item.user_avatar,
            protocol: match item.protocol {
                PlaybackProtocol::Flv => "flv",
                PlaybackProtocol::Hls => "hls",
                PlaybackProtocol::MpegTs => "mpeg_ts",
                PlaybackProtocol::Native => "native",
                PlaybackProtocol::Unknown => "unknown",
            }
            .into(),
            status: match item.status {
                RecordingStatus::Recording => "recording",
                RecordingStatus::Completed => "completed",
                RecordingStatus::Interrupted => "interrupted",
                RecordingStatus::Failed => "failed",
            }
            .into(),
            started_at: item.started_at,
            duration_ms: item.duration_ms,
            size_bytes: item.size_bytes,
            include_danmaku: item.include_danmaku,
            continue_on_leave: item.continue_on_leave,
            danmaku_count: item.danmaku_count,
            error: item.error,
        }
    }
}

#[derive(JsObject)]
pub struct NativeRecordingStorage {
    pub path: String,
    pub is_default: bool,
    pub available_bytes: Option<u64>,
}

#[derive(JsObject)]
pub struct NativeRecordingPreferences {
    pub include_danmaku: bool,
    pub max_concurrent: u32,
    pub split_minutes: u32,
    pub timeout_seconds: u32,
    pub reconnect_seconds: u32,
    pub hls_retries: u32,
}

impl From<AppSettings> for NativeRecordingPreferences {
    fn from(settings: AppSettings) -> Self {
        Self {
            include_danmaku: settings.recording_include_danmaku,
            max_concurrent: settings.recording_max_concurrent.clamp(1, 6),
            split_minutes: settings.recording_auto_split_minutes.min(1440),
            timeout_seconds: settings.ffmpeg_rw_timeout_seconds.clamp(3, 60),
            reconnect_seconds: settings.ffmpeg_reconnect_delay_max_seconds.clamp(1, 60),
            hls_retries: settings.ffmpeg_hls_segment_retry_count.min(20),
        }
    }
}

/// 录制弹幕导出 ASS 时使用的画布、排版与过滤样式。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct NativeAssPreferences {
    pub resolution_width: u32,
    pub resolution_height: u32,
    pub font_name: String,
    pub font_size: u32,
    pub opacity_percent: u32,
    pub outline: f32,
    pub shadow: f32,
    pub bold: bool,
    pub scroll_duration_seconds: u32,
    pub display_area_percent: u32,
    pub overflow_policy: String,
    pub max_delay_seconds: u32,
    pub merge_window_seconds: u32,
    pub filter_gifts: bool,
    pub show_super_chat: bool,
    pub shield_rules: Vec<String>,
    pub shield_regex: bool,
}

impl From<RecordingAssSettings> for NativeAssPreferences {
    fn from(settings: RecordingAssSettings) -> Self {
        Self {
            resolution_width: settings.resolution_width,
            resolution_height: settings.resolution_height,
            font_name: settings.font_name,
            font_size: settings.font_size,
            opacity_percent: settings.opacity_percent,
            outline: settings.outline,
            shadow: settings.shadow,
            bold: settings.bold,
            scroll_duration_seconds: settings.scroll_duration_seconds,
            display_area_percent: settings.display_area_percent,
            overflow_policy: settings.overflow_policy,
            max_delay_seconds: settings.max_delay_seconds,
            merge_window_seconds: settings.merge_window_seconds,
            filter_gifts: settings.filter_gifts,
            show_super_chat: settings.show_super_chat,
            shield_rules: settings.shield_rules,
            shield_regex: settings.shield_regex,
        }
    }
}

impl From<RecordingStorageInfo> for NativeRecordingStorage {
    fn from(info: RecordingStorageInfo) -> Self {
        Self {
            path: info.path,
            is_default: info.is_default,
            available_bytes: info.available_bytes,
        }
    }
}

/// 管理直播与 IPTV 录制、本地回放和弹幕导出。
#[module]
pub struct Recording;

#[module]
impl Recording {
    /// 同步返回当前进程跟踪的录制快照，按开始时间从新到旧排列。
    pub fn active() -> Vec<NativeRecordingItem> {
        MANAGER
            .get()
            .into_iter()
            .flat_map(|manager| manager.active_items())
            .map(NativeRecordingItem::from)
            .collect()
    }

    /// 列出录制库中的记录，包括正在进行的录制。
    pub async fn list() -> Result<Vec<NativeRecordingItem>, String> {
        with_library(|manager| {
            Ok(manager
                .list()
                .map_err(message)?
                .into_iter()
                .map(NativeRecordingItem::from)
                .collect())
        })
        .await
    }

    /// 解析直播源并开始录制，未指定是否录制弹幕时使用本机偏好。
    pub async fn start_live(request: LiveRecordingRequest) -> Result<NativeRecordingItem, String> {
        let manager = with_library(Ok).await?;
        let site_id = request.site_id.trim().to_ascii_lowercase();
        let room_id = request.room_id.trim().to_owned();
        let site = SiteId::from_str_loose(&site_id).ok_or("当前平台不支持录制")?;
        let (settings, cookie) = configured_site_session(Some(site.clone())).await?;
        run_network(async move {
            let (detail, source, chat_id) = resolve_recording_source(
                &site_id,
                &room_id,
                request.quality.as_deref(),
                request.source_id.as_deref(),
                request.remembered_index,
                &settings,
                cookie.clone(),
            )
            .await?;
            let route = settings.proxy_route();
            if request.automatic == Some(true)
                && !crate::follow::auto_record_enabled(&site_id, &room_id)?
            {
                return Err("已取消此主播的自动录制".into());
            }
            let include_danmaku = request
                .include_danmaku
                .unwrap_or(settings.recording_include_danmaku);
            let source_key = format!("live:{site_id}:{room_id}");
            let item = start(
                &manager,
                &settings,
                RecordingStartInput {
                    source,
                    source_key: source_key.clone(),
                    source_kind: "live".into(),
                    site_id: Some(site_id.clone()),
                    room_id: Some(detail.room_id),
                    title: detail.title,
                    user_name: detail.user_name,
                    cover: detail.cover,
                    user_avatar: detail.user_avatar,
                    include_danmaku: Some(include_danmaku),
                    continue_on_leave: request.continue_on_leave,
                },
            )
            .await?;
            if include_danmaku && let Some(chat_id) = chat_id {
                let chat_cookie = matches!(site, SiteId::Bilibili | SiteId::Douyin)
                    .then_some(cookie)
                    .flatten();
                let public_room_id = if site == SiteId::Douyin {
                    Url::parse(&detail.url)
                        .ok()
                        .and_then(|url| url.path_segments()?.next().map(str::to_owned))
                } else {
                    None
                };
                HOST.capture(
                    manager,
                    source_key,
                    &site_id,
                    &chat_id,
                    public_room_id,
                    route,
                    chat_cookie,
                );
            }
            Ok(item.into())
        })
        .await
    }

    /// 使用频道地址和请求头开始 IPTV 录制，不采集弹幕。
    pub async fn start_iptv(request: IptvRecordingRequest) -> Result<NativeRecordingItem, String> {
        let channel_id = request.channel_id.trim();
        if channel_id.is_empty() || channel_id.len() > 128 {
            return Err("频道标识无效".into());
        }
        let protocol = match request.protocol.as_str() {
            "hls" => PlaybackProtocol::Hls,
            "native" => PlaybackProtocol::Native,
            "mpeg_ts" => PlaybackProtocol::MpegTs,
            _ => return Err("当前频道格式不支持录制".into()),
        };
        let mut headers = HashMap::new();
        if let Some(value) = request.user_agent {
            headers.insert("user-agent".into(), value);
        }
        if let Some(value) = request.referer {
            headers.insert("referer".into(), value);
        }
        let source =
            PlayUrl::inferred(channel_id, "IPTV", 0, request.url, headers).with_protocol(protocol);
        let (settings, _) = configured_site_session(None).await?;
        let manager = with_library(Ok).await?;
        let input = RecordingStartInput {
            source,
            source_key: format!("iptv:{channel_id}"),
            source_kind: "iptv".into(),
            site_id: None,
            room_id: None,
            title: request.title,
            user_name: "IPTV".into(),
            cover: request.cover.unwrap_or_default(),
            user_avatar: String::new(),
            include_danmaku: Some(false),
            continue_on_leave: request.continue_on_leave,
        };
        run_network(async move { start(&manager, &settings, input).await.map(Into::into) }).await
    }

    /// 停止指定录制，等待收尾后返回更新的记录。
    pub async fn stop(id: String) -> Result<NativeRecordingItem, String> {
        let manager = MANAGER.get().ok_or("没有正在进行的录制")?;
        run_network(async move {
            manager
                .stop(id.trim())
                .await
                .map(Into::into)
                .map_err(message)
        })
        .await
    }

    /// 将当前录制切换为离页后继续。
    pub async fn continue_after_leave(id: String) -> Result<NativeRecordingItem, String> {
        let manager = MANAGER.get().ok_or("没有正在进行的录制")?;
        run_network(async move {
            manager
                .set_continue_on_leave(id.trim(), true)
                .map(Into::into)
                .map_err(message)
        })
        .await
    }

    /// 删除已结束的录制及其本地文件。
    pub async fn delete(id: String) -> Result<(), String> {
        with_library(move |manager| manager.delete(id.trim()).map_err(message)).await
    }

    /// 在资源管理器中定位录制文件。
    pub async fn reveal(id: String) -> Result<(), String> {
        let path = saved_media_path(id).await?;
        reveal_path(path)
            .await
            .map_err(|_| "无法在资源管理器中显示该文件".into())
    }

    /// 使用系统关联的播放器打开录制文件。
    pub async fn play_external(id: String) -> Result<(), String> {
        let path = saved_media_path(id).await?;
        open_path(path)
            .await
            .map_err(|_| "无法打开文件，请检查是否已安装支持该格式的播放器".into())
    }

    /// 为指定录制准备原生回放地址，使用 key 标识本次回放请求。
    pub async fn start_replay(id: String, key: u64) -> Result<String, String> {
        let cancelled = Arc::new(AtomicBool::new(false));
        *REPLAY.lock().unwrap_or_else(|error| error.into_inner()) = Some(ReplayRequest {
            key,
            cancelled: cancelled.clone(),
            lease: None,
        });
        let manager = with_library(Ok).await?;
        run_network(async move {
            let preview = manager
                .native_playback(id.trim(), cancelled.clone())
                .await
                .map_err(message)?;
            let mut replay = REPLAY.lock().unwrap_or_else(|error| error.into_inner());
            if let Some(current) = replay
                .as_mut()
                .filter(|current| Arc::ptr_eq(&current.cancelled, &cancelled))
            {
                current.lease = preview.lease;
                Ok(preview.url)
            } else {
                if let Some(lease) = preview.lease {
                    manager.release_native_playback(&lease);
                }
                Err("已取消回放".into())
            }
        })
        .await
    }

    /// 仅在 key 匹配当前请求时取消或关闭回放。
    pub fn close_replay(key: u64) {
        let mut replay = REPLAY.lock().unwrap_or_else(|error| error.into_inner());
        if replay.as_ref().is_some_and(|current| current.key == key) {
            replay.take();
        }
    }

    /// 返回回放弹幕地址，没有弹幕时返回 null。
    pub async fn replay_danmaku_url(id: String) -> Result<Option<String>, String> {
        let manager = with_library(Ok).await?;
        run_network(async move { manager.danmaku_url(id.trim()).await.map_err(message) }).await
    }

    /// 按当前样式和屏蔽规则导出 ASS 弹幕字幕，返回文件路径。
    pub async fn export_ass(id: String) -> Result<String, String> {
        let (settings, _) = configured_site_session(None).await?;
        let options = AssExportOptions::try_from_settings(&settings)
            .map_err(|_| "ASS 弹幕屏蔽正则表达式无效")?;
        let manager = with_library(Ok).await?;
        run_network(async move {
            manager
                .export_danmaku_ass(id.trim(), options)
                .await
                .map_err(message)
        })
        .await
    }

    /// 返回当前录制保存目录及可用空间。
    pub async fn storage() -> Result<NativeRecordingStorage, String> {
        with_library(|manager| Ok(manager.storage_info().into())).await
    }

    /// 设置录制保存目录，传入 null 恢复默认目录。
    pub async fn set_storage(path: Option<String>) -> Result<NativeRecordingStorage, String> {
        with_library(move |manager| {
            manager
                .set_storage_path(path)
                .map(Into::into)
                .map_err(message)
        })
        .await
    }

    /// 打开系统文件夹选择对话框，供桌面端选择录制保存目录；取消返回 null。
    pub async fn pick_storage(directory: Option<String>) -> Result<Option<String>, String> {
        let mut dialog = file_dialog().title("选择录制保存目录");
        if let Some(dir) = directory
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
        {
            let candidate = PathBuf::from(dir);
            if candidate.is_dir() {
                dialog = dialog.directory(candidate);
            }
        }
        let Some(path) = dialog
            .open_folder()
            .await
            .map_err(|_| "无法打开系统文件夹选择对话框。".to_owned())?
        else {
            return Ok(None);
        };
        path.into_os_string()
            .into_string()
            .map(Some)
            .map_err(|_| "所选目录路径不是有效的 UTF-8 文本。".to_owned())
    }

    /// 在资源管理器中打开当前录制保存目录。
    pub async fn reveal_storage() -> Result<(), String> {
        let path = with_library(|manager| {
            let path = PathBuf::from(manager.storage_info().path);
            if !path.is_dir() {
                return Err("录制文件夹不存在，请检查录制设置中的保存位置。".into());
            }
            Ok(path)
        })
        .await?;
        open_path(path)
            .await
            .map_err(|_| "无法打开录制文件夹。".into())
    }

    /// 返回新建直播录制时是否默认采集弹幕。
    pub async fn default_include_danmaku() -> Result<bool, String> {
        let (settings, _) = configured_site_session(None).await?;
        Ok(settings.recording_include_danmaku)
    }

    /// 读取本机录制偏好。
    pub async fn preferences() -> Result<NativeRecordingPreferences, String> {
        let (settings, _) = configured_site_session(None).await?;
        Ok(settings.into())
    }

    /// 保存录制偏好并返回实际写入的配置。
    pub async fn save_preferences(
        preferences: NativeRecordingPreferences,
    ) -> Result<NativeRecordingPreferences, String> {
        crate::run(move || {
            crate::store::write(None, |connection| {
                settings::set_recording_preferences(connection, preferences)
            })
        })
        .await
    }

    /// 返回当前平台的 ASS 导出默认样式。
    pub fn default_ass_preferences() -> NativeAssPreferences {
        RecordingAssSettings::default().into()
    }

    /// 读取已保存的 ASS 导出样式；没有数据库时返回默认值。
    pub async fn ass_preferences() -> Result<NativeAssPreferences, String> {
        crate::run(|| match store::read(None, read_ass_preferences) {
            Err(error) if error.code() == "history_database_missing" => {
                Ok(RecordingAssSettings::default())
            }
            result => result,
        })
        .await
        .map(Into::into)
    }

    /// 规范化并保存 ASS 导出样式，只改动 `recording_ass` 字段。
    pub async fn save_ass_preferences(
        preferences: NativeAssPreferences,
    ) -> Result<NativeAssPreferences, String> {
        let preferences = normalize_ass_preferences(preferences);
        crate::run(move || {
            crate::store::write(None, |connection| {
                write_ass_preferences(connection, preferences)
            })
        })
        .await
        .map(Into::into)
    }

    /// 查询已开启自动录制的关注主播及其开播状态。
    pub async fn poll_auto_targets() -> Result<Vec<AutoRecordingTarget>, String> {
        poll_auto_recording().await
    }

    /// 应用退出时关闭当前回放，等待所有录制停止并完成收尾。
    pub async fn shutdown() -> Result<(), String> {
        CLOSING.store(true, Ordering::Release);
        REPLAY
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take();
        let manager = blocking(|| {
            let _guard = INITIALIZE.lock().unwrap_or_else(|error| error.into_inner());
            MANAGER.get().cloned()
        })
        .await
        .map_err(|_| "等待录制收尾失败")?;
        if let Some(manager) = manager {
            run_network(async move {
                manager.stop_all_graceful().await;
                Ok(())
            })
            .await?;
        }
        Ok(())
    }
}

const ASS_RESOLUTION_WIDTH_MIN: u32 = 320;
const ASS_RESOLUTION_WIDTH_MAX: u32 = 7_680;
const ASS_RESOLUTION_HEIGHT_MIN: u32 = 240;
const ASS_RESOLUTION_HEIGHT_MAX: u32 = 4_320;
const ASS_FONT_SIZE_MIN: u32 = 8;
const ASS_FONT_SIZE_MAX: u32 = 160;
const ASS_STYLE_WIDTH_MAX: f32 = 4.0;
const ASS_SCROLL_DURATION_MIN: u32 = 1;
const ASS_SCROLL_DURATION_MAX: u32 = 60;
const ASS_DISPLAY_AREA_MIN: u32 = 10;
const ASS_DISPLAY_AREA_MAX: u32 = 100;
const ASS_MAX_DELAY_MAX: u32 = 30;
const ASS_MERGE_WINDOW_MAX: u32 = 30;
const ASS_FONT_NAME_MAX_CHARS: usize = 80;
const ASS_SHIELD_RULE_MAX_CHARS: usize = 200;
const ASS_SHIELD_RULE_MAX_COUNT: usize = 100;

fn read_ass_preferences(connection: &Connection) -> HistoryResult<RecordingAssSettings> {
    let Some(raw) = saved_settings(connection)? else {
        return Ok(RecordingAssSettings::default());
    };
    Ok(decode_preserved_settings(&raw)?.recording_ass)
}

fn write_ass_preferences(
    connection: &Connection,
    preferences: RecordingAssSettings,
) -> HistoryResult<RecordingAssSettings> {
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    if let Some(raw) = saved_settings(&transaction)? {
        decode_preserved_settings(&raw)?;
        let encoded = serde_json::to_string(&preferences)
            .map_err(|_| HistoryError::new("settings_encode_error", "无法保存 ASS 导出样式"))?;
        transaction.execute(
            "UPDATE settings_kv
             SET value = json_set(value, '$.recording_ass', json(?1))
             WHERE key = ?2",
            params![encoded, SETTINGS_KEY],
        )?;
    } else {
        let settings = AppSettings {
            recording_ass: preferences.clone(),
            ..AppSettings::default()
        };
        insert_settings(&transaction, &settings)?;
    }
    transaction.commit()?;
    Ok(preferences)
}

fn saved_settings(connection: &Connection) -> HistoryResult<Option<String>> {
    Ok(connection
        .query_row(
            "SELECT value FROM settings_kv WHERE key = ?1",
            [SETTINGS_KEY],
            |row| row.get(0),
        )
        .optional()?)
}

fn insert_settings(connection: &Connection, settings: &AppSettings) -> HistoryResult<()> {
    let raw = serde_json::to_string(settings)
        .map_err(|_| HistoryError::new("settings_encode_error", "无法保存 ASS 导出样式"))?;
    connection.execute(
        "INSERT INTO settings_kv (key,value) VALUES (?1,?2)",
        params![SETTINGS_KEY, raw],
    )?;
    Ok(())
}

/// 与设置存储一致：只校验已知字段，保留更新版本写入的额外字段。
fn decode_preserved_settings(raw: &str) -> HistoryResult<AppSettings> {
    let unsupported = || HistoryError::new("settings_schema_unsupported", "无法读取已有设置格式");
    let mut value: serde_json::Value = serde_json::from_str(raw).map_err(|_| unsupported())?;
    let object = value.as_object_mut().ok_or_else(unsupported)?;
    let defaults = serde_json::to_value(AppSettings::default()).map_err(|_| unsupported())?;
    let default_fields = defaults.as_object().ok_or_else(unsupported)?;
    object.retain(|key, _| {
        default_fields.contains_key(key) || BACKFILLED_SETTINGS_FIELDS.contains(&key.as_str())
    });
    let filtered = serde_json::to_string(&value).map_err(|_| unsupported())?;
    decode_saved_settings(&filtered)
        .map_err(|_| HistoryError::new("settings_schema_unsupported", "无法读取已有设置格式"))
}

fn normalize_ass_preferences(preferences: NativeAssPreferences) -> RecordingAssSettings {
    let defaults = RecordingAssSettings::default();
    let font_name = preferences
        .font_name
        .chars()
        .filter(|character| !character.is_control() && *character != ',')
        .take(ASS_FONT_NAME_MAX_CHARS)
        .collect::<String>()
        .trim()
        .to_owned();
    let mut seen = HashSet::new();
    let mut shield_rules = preferences
        .shield_rules
        .into_iter()
        .map(|rule| {
            rule.chars()
                .filter(|character| !character.is_control() || *character == '\t')
                .take(ASS_SHIELD_RULE_MAX_CHARS)
                .collect::<String>()
                .trim()
                .to_owned()
        })
        .filter(|rule| !rule.is_empty() && seen.insert(rule.clone()))
        .collect::<Vec<_>>();
    shield_rules.truncate(ASS_SHIELD_RULE_MAX_COUNT);

    RecordingAssSettings {
        resolution_width: preferences
            .resolution_width
            .clamp(ASS_RESOLUTION_WIDTH_MIN, ASS_RESOLUTION_WIDTH_MAX),
        resolution_height: preferences
            .resolution_height
            .clamp(ASS_RESOLUTION_HEIGHT_MIN, ASS_RESOLUTION_HEIGHT_MAX),
        font_name: if font_name.is_empty() {
            defaults.font_name
        } else {
            font_name
        },
        font_size: preferences
            .font_size
            .clamp(ASS_FONT_SIZE_MIN, ASS_FONT_SIZE_MAX),
        opacity_percent: preferences.opacity_percent.min(100),
        outline: normalize_ass_style_width(preferences.outline),
        shadow: normalize_ass_style_width(preferences.shadow),
        bold: preferences.bold,
        scroll_duration_seconds: preferences
            .scroll_duration_seconds
            .clamp(ASS_SCROLL_DURATION_MIN, ASS_SCROLL_DURATION_MAX),
        display_area_percent: preferences
            .display_area_percent
            .clamp(ASS_DISPLAY_AREA_MIN, ASS_DISPLAY_AREA_MAX),
        overflow_policy: if matches!(
            preferences.overflow_policy.as_str(),
            "overlap" | "drop" | "delay"
        ) {
            preferences.overflow_policy
        } else {
            defaults.overflow_policy
        },
        max_delay_seconds: preferences.max_delay_seconds.min(ASS_MAX_DELAY_MAX),
        merge_window_seconds: preferences.merge_window_seconds.min(ASS_MERGE_WINDOW_MAX),
        filter_gifts: preferences.filter_gifts,
        show_super_chat: preferences.show_super_chat,
        shield_rules,
        shield_regex: preferences.shield_regex,
    }
}

fn normalize_ass_style_width(value: f32) -> f32 {
    if !value.is_finite() {
        return 0.0;
    }
    (value.clamp(0.0, ASS_STYLE_WIDTH_MAX) * 2.0).round() / 2.0
}

async fn saved_media_path(id: String) -> Result<PathBuf, String> {
    with_library(move |manager| {
        let item = manager
            .list()
            .map_err(message)?
            .into_iter()
            .find(|item| item.id == id.trim() && item.status != RecordingStatus::Recording)
            .ok_or("录制尚未保存或已不存在")?;
        let path = PathBuf::from(item.file_path);
        if !path.is_file() {
            return Err("录制文件不存在".into());
        }
        Ok(path)
    })
    .await
}

fn manager() -> Result<Arc<RecordingManager>, String> {
    let _guard = INITIALIZE.lock().unwrap_or_else(|error| error.into_inner());
    if CLOSING.load(Ordering::Acquire) {
        return Err("应用正在退出".into());
    }
    if let Some(manager) = MANAGER.get() {
        return Ok(manager.clone());
    }
    let directory = native_data_directory("recording", "nsh-recording")?;
    let manager = Arc::new(RecordingManager::new(&directory).map_err(message)?);
    manager.attach_host(HOST.clone());
    let _ = MANAGER.set(manager.clone());
    Ok(manager)
}

async fn with_library<T: Send + 'static>(
    operation: impl FnOnce(Arc<RecordingManager>) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    blocking(move || operation(manager()?))
        .await
        .map_err(|_| "无法访问录制库")?
}

async fn start(
    manager: &RecordingManager,
    settings: &AppSettings,
    input: RecordingStartInput,
) -> Result<RecordingItem, String> {
    if CLOSING.load(Ordering::Acquire) {
        return Err("应用正在退出".into());
    }
    manager
        .start_with_ffmpeg_options(
            input,
            &settings.proxy_route(),
            FfmpegRecordingOptions::from_settings(settings),
            settings.recording_max_concurrent as usize,
        )
        .await
        .map_err(message)
}

fn message(error: AppError) -> String {
    error.message
}

#[derive(Default)]
struct NativeRecordingHost {
    relay: Arc<MediaRelay>,
    chat: Mutex<HashMap<String, ChatCapture>>,
}

struct ChatCapture {
    cancel: oneshot::Sender<()>,
    task: JoinHandle<()>,
}

impl NativeRecordingHost {
    fn take_capture(&self, source: &str) -> Option<ChatCapture> {
        self.chat
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(source)
    }

    fn capture(
        &self,
        manager: Arc<RecordingManager>,
        source: String,
        site_id: &str,
        room_id: &str,
        public_room_id: Option<String>,
        route: ProxyRoute,
        cookie: Option<String>,
    ) {
        let mut captures = self.chat.lock().unwrap_or_else(|error| error.into_inner());
        if !manager.active_items().iter().any(|item| {
            item.source_key == source
                && item.include_danmaku
                && item.status == RecordingStatus::Recording
        }) {
            return;
        }
        let (messages, mut inbox) = mpsc::channel(512);
        let seen = Mutex::new(MessageIdCache::default());
        let chat = room_chat_task(
            site_id,
            room_id,
            public_room_id,
            route,
            cookie,
            move |update| {
                let event = match update {
                    ChatUpdate::Event(event) => event,
                    ChatUpdate::EventWithId { message_id, event } => {
                        if let Some(id) = message_id {
                            let mut seen = seen.lock().unwrap_or_else(|error| error.into_inner());
                            if seen.contains(&id) {
                                return;
                            }
                            seen.remember(&id);
                        }
                        event
                    }
                    _ => return,
                };
                let _ = messages.try_send(event);
            },
        );
        let Ok(mut chat) = chat else {
            return;
        };
        let (cancel, mut cancelled) = oneshot::channel();
        let task_source = source.clone();
        let task = tokio::spawn(async move {
            let mut timer = tokio::time::interval(Duration::from_millis(200));
            timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let mut batch = Vec::<DanmakuEvent>::with_capacity(512);
            loop {
                let done = tokio::select! {
                    _ = &mut cancelled => true,
                    _ = &mut chat => true,
                    _ = timer.tick() => false,
                };
                for _ in 0..512 {
                    let Ok(event) = inbox.try_recv() else {
                        break;
                    };
                    batch.push(event);
                }
                manager.capture_danmaku(&task_source, &batch);
                batch.clear();
                if done {
                    break;
                }
            }
        });
        captures.insert(source, ChatCapture { cancel, task });
    }
}

#[async_trait]
impl RecordingHost for NativeRecordingHost {
    fn release_background_danmaku(&self, source_key: &str) {
        if MANAGER
            .get()
            .is_some_and(|manager| !manager.has_background_danmaku_recording(source_key))
            && let Some(capture) = self.take_capture(source_key)
        {
            let _ = capture.cancel.send(());
        }
    }

    async fn prepare_danmaku_finish(&self, source_key: &str) {
        if let Some(capture) = self.take_capture(source_key) {
            let _ = capture.cancel.send(());
            let _ = capture.task.await;
        }
    }

    async fn prepare_ffmpeg_input(
        &self,
        source: PlayUrl,
        route: ProxyRoute,
        _id: &str,
        _cancel: watch::Receiver<bool>,
    ) -> AppResult<RecordingInput> {
        let fail = |error| AppError::new("recording_proxy_start", error);
        let upstream = Url::parse(&source.url).map_err(|_| fail("录制地址无效".to_owned()))?;
        let client = media_client(&route, source_headers(&source).map_err(fail)?).map_err(fail)?;
        let format = if source.protocol == PlaybackProtocol::Hls {
            MediaFormat::Hls
        } else {
            MediaFormat::Raw
        };
        let url = self
            .relay
            .open(client, upstream, format)
            .await
            .map_err(fail)?;
        let relay = self.relay.clone();
        let local = url.clone();
        Ok(RecordingInput::relayed(source, url, move || {
            relay.close(&local)
        }))
    }
}
