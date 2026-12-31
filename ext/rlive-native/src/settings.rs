use std::collections::HashSet;

use nsh_core::prelude::JsObject;
use rlive_history::{HistoryError, Result};
use rlive_settings::{
    SETTINGS_KEY, decode_saved_settings,
    model::{
        AppSettings, BACKFILLED_SETTINGS_FIELDS, DANMAKU_FONT_STROKE_MAX, DANMAKU_FONT_STROKE_MIN,
        DANMAKU_MERGE_WINDOW_SECONDS_MAX, ProxyMode, VideoRecommendApi, normalize_asr_font_size,
        normalize_asr_recognition_preferences, normalize_danmaku_font_stroke,
        normalize_video_dubbing_preferences,
    },
    site::{SitePreferenceError, SitePreferences, update_site_preferences},
};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};

/// 原生设置桥暴露给 TSX 的代理模式与地址。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ProxySettings {
    /// `auto`、`off` 或 `custom`。
    pub mode: String,
    /// 已保存的自定义代理地址；未配置时省略。
    pub address: Option<String>,
}

impl Default for ProxySettings {
    fn default() -> Self {
        Self {
            mode: proxy_mode_name(ProxyMode::Auto).to_owned(),
            address: None,
        }
    }
}

/// 直播飘屏可调的旧版外观字段。
#[derive(Debug, Clone, Copy, PartialEq, JsObject)]
pub struct DanmakuAppearance {
    /// 不透明度，0.0 ..= 1.0。
    pub opacity: f32,
    /// 弹幕字号，CSS 像素，12 ..= 36。
    pub font_size: u32,
    /// 滚动速度，50 ..= 200。
    pub speed: u32,
    /// 显示区域，占播放器高度的比例，0.1 ..= 1.0。
    pub area: f32,
    /// 文字描边宽度，CSS 像素，0.0 ..= 1.5，步进 0.5。
    pub font_stroke: f32,
}

/// 直播侧栏和飘屏共用的本地消息过滤偏好。
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct DanmakuFilter {
    /// 重复聊天的合并窗口秒数，0 表示关闭。
    pub merge_window_seconds: u32,
    /// 是否隐藏礼物和互动提示。
    pub filter_gifts: bool,
    /// 是否显示 Super Chat；旧调用方省略时保留数据库现有值。
    pub super_chat_enabled: Option<bool>,
    /// 按内容子串匹配，不区分大小写。
    pub shield_words: Vec<String>,
    /// 按展示昵称精确匹配，区分大小写。
    pub blocked_users: Vec<String>,
}

impl From<AppSettings> for DanmakuFilter {
    fn from(settings: AppSettings) -> Self {
        Self {
            merge_window_seconds: settings
                .danmaku_merge_window_seconds
                .min(DANMAKU_MERGE_WINDOW_SECONDS_MAX),
            filter_gifts: settings.danmaku_filter_gifts,
            super_chat_enabled: Some(settings.super_chat_enabled),
            shield_words: settings.danmaku_shield_words,
            blocked_users: normalize_blocked_users(&settings.danmaku_blocked_users),
        }
    }
}

impl Default for DanmakuFilter {
    fn default() -> Self {
        AppSettings::default().into()
    }
}

/// 直播字幕的识别与展示偏好。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LiveCaptionPreferences {
    /// 是否启用字幕翻译。
    pub translation_enabled: bool,
    /// 翻译源语言，`auto` 或设置支持的语言代码。
    pub translation_from: String,
    /// 翻译目标语言，`auto` 或设置支持的语言代码。
    pub translation_to: String,
    /// `qwen3` 或 `xasr`。
    pub model: String,
    /// `auto`、`cpu` 或 `cuda`。
    pub provider: String,
    /// 是否启用 VAD 分句。
    pub vad_enabled: bool,
    /// 是否保留识别结果中的标点。
    pub punctuation_enabled: bool,
    /// 是否启用端点级说话人区分。
    pub speaker_enabled: bool,
    /// 设备本地的识别热词。
    pub hotwords: Vec<String>,
    /// 本机流式 PCM 分片间隔，单位为秒，0.2 ..= 1.0。
    pub window_seconds: f32,
    /// 播放器字幕字号，CSS 像素，12 ..= 48。
    pub font_size: u32,
}

impl From<AppSettings> for LiveCaptionPreferences {
    fn from(mut settings: AppSettings) -> Self {
        normalize_asr_recognition_preferences(&mut settings);
        if settings.asr_translation_from != "auto"
            && !crate::caption_translation::is_supported_language(&settings.asr_translation_from)
        {
            settings.asr_translation_from = "auto".into();
        }
        if settings.asr_translation_to != "auto"
            && !crate::caption_translation::is_supported_language(&settings.asr_translation_to)
        {
            settings.asr_translation_to = "zh-CN".into();
        }
        if settings.asr_translation_from != "auto"
            && settings.asr_translation_from == settings.asr_translation_to
        {
            settings.asr_translation_from = "auto".into();
        }
        Self {
            translation_enabled: settings.asr_translation_enabled,
            translation_from: settings.asr_translation_from,
            translation_to: settings.asr_translation_to,
            model: settings.asr_model,
            provider: settings.asr_provider,
            vad_enabled: settings.asr_vad_enabled,
            punctuation_enabled: settings.asr_punctuation_enabled,
            speaker_enabled: settings.asr_speaker_diarization_enabled,
            hotwords: settings.asr_hotwords,
            window_seconds: settings.asr_window_seconds,
            font_size: normalize_asr_font_size(settings.asr_font_size),
        }
    }
}

impl Default for LiveCaptionPreferences {
    fn default() -> Self {
        AppSettings::default().into()
    }
}

impl LiveCaptionPreferences {
    fn normalized(self) -> Self {
        Self::from(AppSettings {
            asr_translation_enabled: self.translation_enabled,
            asr_translation_from: self.translation_from,
            asr_translation_to: self.translation_to,
            asr_model: self.model,
            asr_provider: self.provider,
            asr_vad_enabled: self.vad_enabled,
            asr_punctuation_enabled: self.punctuation_enabled,
            asr_speaker_diarization_enabled: self.speaker_enabled,
            asr_hotwords: self.hotwords,
            asr_window_seconds: self.window_seconds,
            asr_font_size: self.font_size,
            ..AppSettings::default()
        })
    }
}

/// AI 配音的模型、推理后端、音色、音量与自动翻译偏好。
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct VideoDubbingPreferences {
    pub model: String,
    pub provider: String,
    pub voice_clone: bool,
    /// 各配音语言共用的预设音色。
    pub voice: String,
    /// 配音音量，百分比 0 ..= 100。
    pub volume: u32,
    /// 朗读时保留的原声音量，百分比 0 ..= 100。
    pub original_volume: u32,
    /// 缺少目标语言字幕时，是否自动翻译另一种语言的字幕。
    pub auto_translate: bool,
}

impl From<AppSettings> for VideoDubbingPreferences {
    fn from(mut settings: AppSettings) -> Self {
        normalize_video_dubbing_preferences(&mut settings);
        Self {
            model: settings.video_dubbing_model,
            provider: settings.video_dubbing_provider,
            voice_clone: settings.video_dubbing_voice_clone,
            voice: settings.video_dubbing_voice,
            volume: settings.video_dubbing_volume,
            original_volume: settings.video_dubbing_original_volume,
            auto_translate: settings.video_dubbing_auto_translate,
        }
    }
}

impl Default for VideoDubbingPreferences {
    fn default() -> Self {
        AppSettings::default().into()
    }
}

impl VideoDubbingPreferences {
    fn normalized(self) -> Self {
        AppSettings {
            video_dubbing_model: self.model,
            video_dubbing_provider: self.provider,
            video_dubbing_voice_clone: self.voice_clone,
            video_dubbing_voice: self.voice,
            video_dubbing_volume: self.volume,
            video_dubbing_original_volume: self.original_volume,
            video_dubbing_auto_translate: self.auto_translate,
            ..AppSettings::default()
        }
        .into()
    }
}

const DANMAKU_OPACITY_MIN: f32 = 0.0;
const DANMAKU_OPACITY_MAX: f32 = 1.0;
const DANMAKU_FONT_SIZE_MIN: u32 = 12;
const DANMAKU_FONT_SIZE_MAX: u32 = 36;
const DANMAKU_SPEED_MIN: u32 = 50;
const DANMAKU_SPEED_MAX: u32 = 200;
const DANMAKU_AREA_MIN: f32 = 0.1;
const DANMAKU_AREA_MAX: f32 = 1.0;
const DANMAKU_BLOCKED_USERS_MAX: usize = 500;
const IPTV_HOME_ENTRY_ID: &str = "iptv";
const VIDEO_HOME_ENTRY_ID: &str = "video";
const HOME_ENTRY_WRITE_ERROR: &str = "无法保存主页入口";

fn saved(connection: &Connection) -> Result<Option<String>> {
    Ok(connection
        .query_row(
            "SELECT value FROM settings_kv WHERE key = ?1",
            [SETTINGS_KEY],
            |row| row.get(0),
        )
        .optional()?)
}

fn insert_settings(connection: &Connection, settings: &AppSettings, error: &str) -> Result<()> {
    let raw = serde_json::to_string(settings)
        .map_err(|_| HistoryError::new("settings_encode_error", error))?;
    connection.execute(
        "INSERT INTO settings_kv (key,value) VALUES (?1,?2)",
        params![SETTINGS_KEY, raw],
    )?;
    Ok(())
}

fn decode(raw: &str) -> Result<AppSettings> {
    decode_saved_settings(raw).map_err(|_| unsupported_settings_error())
}

fn unsupported_settings_error() -> HistoryError {
    HistoryError::new("settings_schema_unsupported", "无法读取已有设置格式")
}

/// 校验已知设置字段，但忽略并保留额外字段。
///
/// 旧库可能来自更新版本的 rLive；局部字段写入只使用 `json_set` 改动目标
/// 字段，因此不能因为同一对象里存在未知字段而拒绝整条记录。
fn decode_for_preserved_update(raw: &str) -> Result<AppSettings> {
    let mut value: serde_json::Value =
        serde_json::from_str(raw).map_err(|_| unsupported_settings_error())?;
    let object = value
        .as_object_mut()
        .ok_or_else(unsupported_settings_error)?;
    let defaults =
        serde_json::to_value(AppSettings::default()).map_err(|_| unsupported_settings_error())?;
    let default_fields = defaults
        .as_object()
        .ok_or_else(unsupported_settings_error)?;
    object.retain(|key, _| {
        default_fields.contains_key(key) || BACKFILLED_SETTINGS_FIELDS.contains(&key.as_str())
    });
    let filtered = serde_json::to_string(&value).map_err(|_| unsupported_settings_error())?;
    decode_saved_settings(&filtered).map_err(|_| unsupported_settings_error())
}

pub(crate) fn get_custom_url(connection: &Connection) -> Result<Option<String>> {
    Ok(read_settings(connection)?.iptv_custom_m3u_url)
}

pub(crate) fn get_iptv_entry_visible(connection: &Connection) -> Result<bool> {
    get_home_entry_visible(connection, IPTV_HOME_ENTRY_ID)
}

pub(crate) fn get_video_entry_visible(connection: &Connection) -> Result<bool> {
    get_home_entry_visible(connection, VIDEO_HOME_ENTRY_ID)
}

fn get_home_entry_visible(connection: &Connection, id: &str) -> Result<bool> {
    let settings = read_preserved_settings(connection)?;
    Ok(home_entry_visible(&settings.hidden_home_entry_ids, id))
}

fn home_entry_visible(hidden: &[String], id: &str) -> bool {
    !hidden.iter().any(|entry_id| entry_id == id)
}

pub(crate) fn set_iptv_entry_visible(connection: &Connection, visible: bool) -> Result<bool> {
    set_home_entry_visible(connection, IPTV_HOME_ENTRY_ID, visible)
}

pub(crate) fn set_video_entry_visible(connection: &Connection, visible: bool) -> Result<bool> {
    set_home_entry_visible(connection, VIDEO_HOME_ENTRY_ID, visible)
}

fn set_home_entry_visible(connection: &Connection, id: &str, visible: bool) -> Result<bool> {
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    let raw = saved(&transaction)?;
    let mut settings = if let Some(raw) = raw.as_deref() {
        decode_for_preserved_update(raw)?
    } else {
        AppSettings::default()
    };
    if home_entry_visible(&settings.hidden_home_entry_ids, id) == visible {
        return Ok(visible);
    }
    if visible {
        settings
            .hidden_home_entry_ids
            .retain(|entry_id| entry_id != id);
    } else {
        settings.hidden_home_entry_ids.push(id.into());
    }

    if raw.is_some() {
        let hidden = serde_json::to_string(&settings.hidden_home_entry_ids)
            .map_err(|_| HistoryError::new("settings_encode_error", HOME_ENTRY_WRITE_ERROR))?;
        transaction.execute(
            "UPDATE settings_kv SET value = json_set(value, '$.hidden_home_entry_ids', json(?1)) WHERE key = ?2",
            params![hidden, SETTINGS_KEY],
        )?;
    } else {
        insert_settings(&transaction, &settings, HOME_ENTRY_WRITE_ERROR)?;
    }
    transaction.commit()?;
    Ok(visible)
}

pub(crate) fn get_proxy_settings(connection: &Connection) -> Result<ProxySettings> {
    let Some(raw) = saved(connection)? else {
        return Ok(ProxySettings::default());
    };
    let settings = decode(&raw)?;
    Ok(ProxySettings {
        mode: proxy_mode_name(settings.proxy_mode).to_owned(),
        address: settings.proxy,
    })
}

pub(crate) fn get_theme(connection: &Connection) -> Result<String> {
    Ok(normalize_saved_theme(&read_settings(connection)?.theme).to_owned())
}

pub(crate) fn get_quality_level(connection: &Connection) -> Result<String> {
    Ok(normalize_saved_quality_level(&read_settings(connection)?.quality_level).to_owned())
}

pub(crate) fn get_video_recommend_api(connection: &Connection) -> Result<String> {
    Ok(video_recommend_api_name(read_settings(connection)?.video_recommend_api).to_owned())
}

#[doc = "视频屏蔽名单条目，名称仅供显示。"]
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct BlockedVideoAuthor {
    pub platform: String,
    pub author_id: String,
    pub name: String,
}

fn blocked_authors(settings: &AppSettings) -> Vec<BlockedVideoAuthor> {
    settings
        .video_blocked_uploaders
        .iter()
        .map(|key| {
            let (platform, id) = match key.strip_prefix("acfun:") {
                Some(id) => ("acfun", id),
                None => ("bilibili", key.as_str()),
            };
            BlockedVideoAuthor {
                platform: platform.into(),
                author_id: id.into(),
                name: settings
                    .video_blocked_uploader_names
                    .get(key)
                    .cloned()
                    .unwrap_or_default(),
            }
        })
        .collect()
}

pub(crate) fn get_blocked_video_authors(
    connection: &Connection,
) -> Result<Vec<BlockedVideoAuthor>> {
    let mut settings = read_preserved_settings(connection)?;
    settings.normalize_video_blocked_uploaders();
    Ok(blocked_authors(&settings))
}

pub(crate) fn set_video_author_blocked(
    connection: &Connection,
    platform: &str,
    author_id: &str,
    name: &str,
    blocked: bool,
) -> Result<Vec<BlockedVideoAuthor>> {
    let id = author_id.trim();
    if id.is_empty() || id == "0" || id.chars().any(char::is_control) {
        return Err(HistoryError::new(
            "settings_invalid_video_author",
            "作者 ID 无效",
        ));
    }
    let key = match platform {
        "bilibili" if !id.starts_with("acfun:") => id.to_owned(),
        "acfun" => format!("acfun:{id}"),
        _ => {
            return Err(HistoryError::new(
                "settings_invalid_video_author",
                "作者平台无效",
            ));
        }
    };
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    let raw = saved(&transaction)?;
    let mut settings = raw
        .as_deref()
        .map(decode_for_preserved_update)
        .transpose()?
        .unwrap_or_default();
    if blocked {
        settings.video_blocked_uploaders.push(key.clone());
        if !name.trim().is_empty() {
            settings
                .video_blocked_uploader_names
                .insert(key, name.into());
        }
    } else {
        settings
            .video_blocked_uploaders
            .retain(|entry| entry.trim() != key);
    }
    settings.normalize_video_blocked_uploaders();
    if raw.is_some() {
        let encode_error = |_| HistoryError::new("settings_encode_error", "无法保存屏蔽名单");
        let ids = serde_json::to_string(&settings.video_blocked_uploaders).map_err(encode_error)?;
        let names =
            serde_json::to_string(&settings.video_blocked_uploader_names).map_err(encode_error)?;
        transaction.execute(
            "UPDATE settings_kv SET value = json_set(value,
             '$.video_blocked_uploaders', json(?1), '$.video_blocked_uploader_names', json(?2))
             WHERE key = ?3",
            params![ids, names, SETTINGS_KEY],
        )?;
    } else {
        insert_settings(&transaction, &settings, "无法保存屏蔽名单")?;
    }
    transaction.commit()?;
    Ok(blocked_authors(&settings))
}

pub(crate) fn get_danmaku_appearance(connection: &Connection) -> Result<DanmakuAppearance> {
    let settings = read_preserved_settings(connection)?;
    Ok(normalize_danmaku_appearance(&settings))
}

pub(crate) fn get_danmaku_filter(connection: &Connection) -> Result<DanmakuFilter> {
    read_preserved_settings(connection).map(Into::into)
}

pub(crate) fn get_live_caption_preferences(
    connection: &Connection,
) -> Result<LiveCaptionPreferences> {
    read_preserved_settings(connection).map(Into::into)
}

pub(crate) fn get_video_dubbing_preferences(
    connection: &Connection,
) -> Result<VideoDubbingPreferences> {
    read_preserved_settings(connection).map(Into::into)
}

pub(crate) fn set_video_dubbing_preferences(
    connection: &Connection,
    preferences: VideoDubbingPreferences,
) -> Result<VideoDubbingPreferences> {
    let preferences = preferences.normalized();
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    if let Some(raw) = saved(&transaction)? {
        decode_for_preserved_update(&raw)?;
        let patch = serde_json::json!({
            "video_dubbing_model": &preferences.model,
            "video_dubbing_provider": &preferences.provider,
            "video_dubbing_voice_clone": preferences.voice_clone,
            "video_dubbing_voice": &preferences.voice,
            "video_dubbing_volume": preferences.volume,
            "video_dubbing_original_volume": preferences.original_volume,
            "video_dubbing_auto_translate": preferences.auto_translate,
        });
        transaction.execute(
            "UPDATE settings_kv SET value = json_patch(value, ?1) WHERE key = ?2",
            params![patch.to_string(), SETTINGS_KEY],
        )?;
    } else {
        let settings = AppSettings {
            video_dubbing_model: preferences.model.clone(),
            video_dubbing_provider: preferences.provider.clone(),
            video_dubbing_voice_clone: preferences.voice_clone,
            video_dubbing_voice: preferences.voice.clone(),
            video_dubbing_volume: preferences.volume,
            video_dubbing_original_volume: preferences.original_volume,
            video_dubbing_auto_translate: preferences.auto_translate,
            ..AppSettings::default()
        };
        insert_settings(&transaction, &settings, "无法保存 AI 配音设置")?;
    }
    transaction.commit()?;
    Ok(preferences)
}

pub(crate) fn set_recording_preferences(
    connection: &Connection,
    preferences: crate::recording::NativeRecordingPreferences,
) -> Result<crate::recording::NativeRecordingPreferences> {
    let settings = AppSettings {
        recording_include_danmaku: preferences.include_danmaku,
        recording_max_concurrent: preferences.max_concurrent.clamp(1, 6),
        recording_auto_split_minutes: preferences.split_minutes.min(1440),
        ffmpeg_rw_timeout_seconds: preferences.timeout_seconds.clamp(3, 60),
        ffmpeg_reconnect_delay_max_seconds: preferences.reconnect_seconds.clamp(1, 60),
        ffmpeg_hls_segment_retry_count: preferences.hls_retries.min(20),
        ..AppSettings::default()
    };
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    if let Some(raw) = saved(&transaction)? {
        decode_for_preserved_update(&raw)?;
        let patch = serde_json::json!({
            "recording_include_danmaku": settings.recording_include_danmaku,
            "recording_max_concurrent": settings.recording_max_concurrent,
            "recording_auto_split_minutes": settings.recording_auto_split_minutes,
            "ffmpeg_rw_timeout_seconds": settings.ffmpeg_rw_timeout_seconds,
            "ffmpeg_reconnect_delay_max_seconds": settings.ffmpeg_reconnect_delay_max_seconds,
            "ffmpeg_hls_segment_retry_count": settings.ffmpeg_hls_segment_retry_count,
        });
        transaction.execute(
            "UPDATE settings_kv SET value = json_patch(value, ?1) WHERE key = ?2",
            params![patch.to_string(), SETTINGS_KEY],
        )?;
    } else {
        insert_settings(&transaction, &settings, "无法保存录制设置")?;
    }
    transaction.commit()?;
    Ok(settings.into())
}

pub(crate) fn set_live_caption_preferences(
    connection: &Connection,
    preferences: LiveCaptionPreferences,
) -> Result<LiveCaptionPreferences> {
    let preferences = preferences.normalized();
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    if let Some(raw) = saved(&transaction)? {
        decode_for_preserved_update(&raw)?;
        let hotwords = serde_json::to_string(&preferences.hotwords)
            .map_err(|_| HistoryError::new("settings_encode_error", "无法保存字幕设置"))?;
        transaction.execute(
            "UPDATE settings_kv
             SET value = json_set(
                 value,
                 '$.asr_model', ?1,
                 '$.asr_provider', ?2,
                 '$.asr_vad_enabled', json(?3),
                 '$.asr_punctuation_enabled', json(?4),
                 '$.asr_speaker_diarization_enabled', json(?5),
                 '$.asr_hotwords', json(?6),
                 '$.asr_window_seconds', ?7,
                 '$.asr_font_size', ?8,
                 '$.asr_translation_enabled', json(?9),
                 '$.asr_translation_from', ?10,
                 '$.asr_translation_to', ?11
             )
             WHERE key = ?12",
            params![
                &preferences.model,
                &preferences.provider,
                if preferences.vad_enabled {
                    "true"
                } else {
                    "false"
                },
                if preferences.punctuation_enabled {
                    "true"
                } else {
                    "false"
                },
                if preferences.speaker_enabled {
                    "true"
                } else {
                    "false"
                },
                hotwords,
                f64::from(preferences.window_seconds),
                i64::from(preferences.font_size),
                if preferences.translation_enabled {
                    "true"
                } else {
                    "false"
                },
                &preferences.translation_from,
                &preferences.translation_to,
                SETTINGS_KEY
            ],
        )?;
    } else {
        let settings = AppSettings {
            asr_translation_enabled: preferences.translation_enabled,
            asr_translation_from: preferences.translation_from.clone(),
            asr_translation_to: preferences.translation_to.clone(),
            asr_model: preferences.model.clone(),
            asr_provider: preferences.provider.clone(),
            asr_vad_enabled: preferences.vad_enabled,
            asr_punctuation_enabled: preferences.punctuation_enabled,
            asr_speaker_diarization_enabled: preferences.speaker_enabled,
            asr_hotwords: preferences.hotwords.clone(),
            asr_window_seconds: preferences.window_seconds,
            asr_font_size: preferences.font_size,
            ..AppSettings::default()
        };
        insert_settings(&transaction, &settings, "无法保存字幕设置")?;
    }
    transaction.commit()?;
    Ok(preferences)
}

pub(crate) fn get_disabled_site_ids(connection: &Connection) -> Result<Vec<String>> {
    Ok(read_settings(connection)?.disabled_site_ids)
}

pub(crate) fn get_live_start_notifications_enabled(connection: &Connection) -> Result<bool> {
    Ok(read_preserved_settings(connection)?.live_start_notifications_enabled)
}

pub(crate) fn get_room_card_preview_enabled(connection: &Connection) -> Result<bool> {
    Ok(read_preserved_settings(connection)?.room_card_preview_enabled)
}

pub(crate) fn get_live_room_prefetch_enabled(connection: &Connection) -> Result<bool> {
    Ok(read_preserved_settings(connection)?.live_room_prefetch_enabled)
}

pub(crate) fn set_room_card_preview_enabled(
    connection: &Connection,
    enabled: bool,
) -> Result<bool> {
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    if let Some(raw) = saved(&transaction)? {
        decode_for_preserved_update(&raw)?;
        transaction.execute(
            "UPDATE settings_kv
             SET value = json_set(
                 value,
                 '$.room_card_preview_enabled', json(?1)
             )
             WHERE key = ?2",
            params![if enabled { "true" } else { "false" }, SETTINGS_KEY],
        )?;
    } else {
        let settings = AppSettings {
            room_card_preview_enabled: enabled,
            ..AppSettings::default()
        };
        insert_settings(&transaction, &settings, "无法保存卡片预览设置")?;
    }
    transaction.commit()?;
    Ok(enabled)
}

pub(crate) fn set_live_room_prefetch_enabled(
    connection: &Connection,
    enabled: bool,
) -> Result<bool> {
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    if let Some(raw) = saved(&transaction)? {
        decode_for_preserved_update(&raw)?;
        transaction.execute(
            "UPDATE settings_kv
             SET value = json_set(
                 value,
                 '$.live_room_prefetch_enabled', json(?1)
             )
             WHERE key = ?2",
            params![if enabled { "true" } else { "false" }, SETTINGS_KEY],
        )?;
    } else {
        let settings = AppSettings {
            live_room_prefetch_enabled: enabled,
            ..AppSettings::default()
        };
        insert_settings(&transaction, &settings, "无法保存直播间预取设置")?;
    }
    transaction.commit()?;
    Ok(enabled)
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LiveSitePreferences {
    pub default_site: String,
    pub disabled_site_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct StartupPreferences {
    pub theme: String,
    pub live_sites: LiveSitePreferences,
    pub recommendations: Option<crate::LiveRoomPage>,
    pub live_room_prefetch_enabled: bool,
    pub live_start_notifications_enabled: bool,
    pub iptv_entry_visible: bool,
    pub video_entry_visible: bool,
}

#[derive(serde::Deserialize)]
struct StartupFields {
    theme: String,
    default_site: String,
    disabled_site_ids: Vec<String>,
    #[serde(default)]
    hidden_home_entry_ids: Vec<String>,
    #[serde(default = "default_startup_prefetch")]
    live_room_prefetch_enabled: bool,
    #[serde(default)]
    live_start_notifications_enabled: bool,
}

fn default_startup_prefetch() -> bool {
    AppSettings::default().live_room_prefetch_enabled
}

impl From<AppSettings> for StartupFields {
    fn from(settings: AppSettings) -> Self {
        Self {
            theme: settings.theme,
            default_site: settings.default_site,
            disabled_site_ids: settings.disabled_site_ids,
            hidden_home_entry_ids: settings.hidden_home_entry_ids,
            live_room_prefetch_enabled: settings.live_room_prefetch_enabled,
            live_start_notifications_enabled: settings.live_start_notifications_enabled,
        }
    }
}

pub(crate) fn get_startup_preferences(
    connection: &Connection,
    defer_recommendations: bool,
) -> Result<StartupPreferences> {
    let settings: StartupFields = match saved(connection)? {
        Some(raw) if defer_recommendations => {
            serde_json::from_str(&raw).map_err(|_| unsupported_settings_error())?
        }
        Some(raw) => decode(&raw)?.into(),
        None => AppSettings::default().into(),
    };
    #[cfg(any(target_os = "android", windows))]
    let recommendations = (!defer_recommendations)
        .then(|| {
            use crate::live_startup_cache::{allows_public_bilibili, directory, load};
            load(&directory().ok()?, &settings.default_site, || {
                allows_public_bilibili(connection).unwrap_or(false)
            })
            .map(Into::into)
        })
        .flatten();
    #[cfg(not(any(target_os = "android", windows)))]
    let recommendations = None;
    Ok(StartupPreferences {
        recommendations,
        theme: normalize_saved_theme(&settings.theme).to_owned(),
        live_room_prefetch_enabled: settings.live_room_prefetch_enabled,
        live_start_notifications_enabled: settings.live_start_notifications_enabled,
        iptv_entry_visible: home_entry_visible(&settings.hidden_home_entry_ids, IPTV_HOME_ENTRY_ID),
        video_entry_visible: home_entry_visible(
            &settings.hidden_home_entry_ids,
            VIDEO_HOME_ENTRY_ID,
        ),
        live_sites: LiveSitePreferences {
            default_site: settings.default_site,
            disabled_site_ids: settings.disabled_site_ids,
        },
    })
}

pub(crate) fn get_live_site_preferences(connection: &Connection) -> Result<LiveSitePreferences> {
    let settings = read_settings(connection)?;
    Ok(LiveSitePreferences {
        default_site: settings.default_site,
        disabled_site_ids: settings.disabled_site_ids,
    })
}

/// 切换单个平台的启用状态，并返回规范化后的停用平台列表。
///
/// 与共享前端一致：只保留已知平台并按稳定顺序排列；所有平台都被停用时
/// 保留默认平台。最后一个启用平台不能被停用。
pub(crate) fn set_site_enabled(
    connection: &Connection,
    site_id: &str,
    enabled: bool,
) -> Result<Vec<String>> {
    if !rlive_settings::site::is_known_site_id(site_id) {
        return Err(unknown_site_error());
    }

    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    match saved(&transaction)? {
        Some(raw) => {
            let settings = decode(&raw)?;
            let mut preferences = SitePreferences {
                default_site: settings.default_site,
                disabled_site_ids: settings.disabled_site_ids,
            };
            update_site_preferences(&mut preferences, site_id, enabled)
                .map_err(site_preference_error)?;

            // 只替换平台字段，保留同一 JSON 中定向字段之外的内容。
            let disabled_site_ids = serde_json::to_string(&preferences.disabled_site_ids)
                .map_err(|_| HistoryError::new("settings_encode_error", "无法保存平台设置"))?;
            transaction.execute(
                "UPDATE settings_kv
                 SET value = json_set(
                     value,
                     '$.disabled_site_ids', json(?1),
                     '$.default_site', ?2
                 )
                 WHERE key = ?3",
                params![disabled_site_ids, preferences.default_site, SETTINGS_KEY],
            )?;
            transaction.commit()?;
            Ok(preferences.disabled_site_ids)
        }
        None => {
            let settings = AppSettings::default();
            let mut preferences = SitePreferences {
                default_site: settings.default_site,
                disabled_site_ids: settings.disabled_site_ids,
            };
            update_site_preferences(&mut preferences, site_id, enabled)
                .map_err(site_preference_error)?;
            let settings = AppSettings {
                default_site: preferences.default_site,
                disabled_site_ids: preferences.disabled_site_ids,
                ..settings
            };
            insert_settings(&transaction, &settings, "无法保存平台设置")?;
            transaction.commit()?;
            Ok(settings.disabled_site_ids)
        }
    }
}

fn unknown_site_error() -> HistoryError {
    HistoryError::new("settings_unknown_site_id", "不支持的直播平台")
}

pub(crate) fn set_default_live_site(connection: &Connection, site_id: &str) -> Result<()> {
    if !rlive_settings::site::is_known_site_id(site_id) {
        return Err(unknown_site_error());
    }
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    if let Some(raw) = saved(&transaction)? {
        let settings = decode(&raw)?;
        if !rlive_settings::site::enabled_site_ids(&settings.disabled_site_ids).contains(&site_id) {
            return Err(HistoryError::new("settings_site_disabled", "该平台已停用"));
        }
        transaction.execute(
            "UPDATE settings_kv SET value=json_set(value,'$.default_site',?1) WHERE key=?2",
            params![site_id, SETTINGS_KEY],
        )?;
    } else {
        let settings = AppSettings {
            default_site: site_id.to_owned(),
            ..AppSettings::default()
        };
        insert_settings(&transaction, &settings, "无法保存默认平台")?;
    }
    Ok(transaction.commit()?)
}

fn site_preference_error(error: SitePreferenceError) -> HistoryError {
    match error {
        SitePreferenceError::UnknownSite(_) => unknown_site_error(),
        SitePreferenceError::LastEnabledSite(_) => {
            HistoryError::new("settings_last_site_enabled", "需至少保留一个直播平台")
        }
    }
}

pub(crate) fn read_settings(connection: &Connection) -> Result<AppSettings> {
    Ok(saved(connection)?
        .as_deref()
        .map(decode)
        .transpose()?
        .unwrap_or_default())
}

pub(crate) fn read_proxy_route(
    connection: &Connection,
) -> Result<rlive_settings::proxy::ProxyRoute> {
    Ok(read_preserved_settings(connection)?.proxy_route())
}

fn read_preserved_settings(connection: &Connection) -> Result<AppSettings> {
    Ok(saved(connection)?
        .as_deref()
        .map(decode_for_preserved_update)
        .transpose()?
        .unwrap_or_default())
}

pub(crate) fn configured_app_settings() -> Result<AppSettings> {
    read_configured_settings(|connection| match connection {
        Some(connection) => read_settings(connection),
        None => Ok(AppSettings::default()),
    })
}

fn read_configured_settings<T>(read: impl FnOnce(Option<&Connection>) -> Result<T>) -> Result<T> {
    let path = match super::store::database_path(None) {
        Ok(path) => path,
        Err(error) if error.code() == "history_database_missing" => return read(None),
        Err(error) => return Err(error),
    };
    let connection = rlive_history::open_existing_read_only(&path)?;
    read(Some(&connection))
}

pub fn configured_proxy_route() -> Result<rlive_settings::proxy::ProxyRoute> {
    Ok(configured_app_settings()?.proxy_route())
}

pub(crate) fn configured_preserved_settings() -> Result<AppSettings> {
    read_configured_settings(|connection| match connection {
        Some(connection) => read_preserved_settings(connection),
        None => Ok(AppSettings::default()),
    })
}

pub(crate) fn set_github_proxy(connection: &Connection, value: &str) -> Result<()> {
    let github_proxy = serde_json::from_value(serde_json::Value::String(value.to_owned()))
        .map_err(|_| HistoryError::new("settings_invalid_github_proxy", "不支持的加速代理"))?;
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    if let Some(raw) = saved(&transaction)? {
        decode_for_preserved_update(&raw)?;
        transaction.execute(
            "UPDATE settings_kv SET value = json_set(value, '$.github_proxy', ?1) WHERE key = ?2",
            params![value, SETTINGS_KEY],
        )?;
    } else {
        let settings = AppSettings {
            github_proxy,
            ..AppSettings::default()
        };
        insert_settings(&transaction, &settings, "无法保存加速代理设置")?;
    }
    Ok(transaction.commit()?)
}

pub(crate) fn set_custom_url(connection: &Connection, url: Option<String>) -> Result<()> {
    let url = url
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if let Some(value) = url
        && !url::Url::parse(value).is_ok_and(|url| matches!(url.scheme(), "http" | "https"))
    {
        return Err(HistoryError::new(
            "settings_invalid_url",
            "请输入 HTTP 或 HTTPS 地址",
        ));
    }
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    if let Some(raw) = saved(&transaction)? {
        decode(&raw)?;
        transaction.execute("UPDATE settings_kv SET value = json_set(value, '$.iptv_custom_m3u_url', ?1) WHERE key = ?2", params![url, SETTINGS_KEY])?;
    } else if let Some(url) = url {
        let settings = AppSettings {
            iptv_custom_m3u_url: Some(url.to_owned()),
            ..AppSettings::default()
        };
        insert_settings(&transaction, &settings, "无法保存频道源")?;
    }
    Ok(transaction.commit()?)
}

pub(crate) fn set_proxy_settings(
    connection: &Connection,
    mode: &str,
    caller_address: Option<String>,
) -> Result<()> {
    let mode = parse_proxy_mode(mode)?;
    let address = match mode {
        ProxyMode::Custom => Some(normalize_custom_proxy(caller_address.as_deref())?),
        ProxyMode::Auto | ProxyMode::Off => None,
    };
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    if let Some(raw) = saved(&transaction)? {
        // 与 configured_proxy_route 使用同一解码语义；不受支持的记录保持原样。
        decode(&raw)?;
        let mode = proxy_mode_name(mode);
        match address {
            Some(address) => {
                transaction.execute(
                    "UPDATE settings_kv SET value = json_set(value, '$.proxy_mode', ?1, '$.proxy', ?2) WHERE key = ?3",
                    params![mode, address, SETTINGS_KEY],
                )?;
            }
            None => {
                transaction.execute(
                    "UPDATE settings_kv SET value = json_set(value, '$.proxy_mode', ?1) WHERE key = ?2",
                    params![mode, SETTINGS_KEY],
                )?;
            }
        }
    } else {
        let settings = AppSettings {
            proxy_mode: mode,
            proxy: address,
            ..AppSettings::default()
        };
        insert_settings(&transaction, &settings, "无法保存代理设置")?;
    }
    Ok(transaction.commit()?)
}

pub(crate) fn set_theme(connection: &Connection, theme: &str) -> Result<()> {
    let theme = parse_theme(theme)?;
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    if let Some(raw) = saved(&transaction)? {
        // 与读取共用同一解码语义；不支持或损坏的记录保持原样。
        decode(&raw)?;
        transaction.execute(
            "UPDATE settings_kv SET value = json_set(value, '$.theme', ?1) WHERE key = ?2",
            params![theme, SETTINGS_KEY],
        )?;
    } else {
        let settings = AppSettings {
            theme: theme.to_owned(),
            ..AppSettings::default()
        };
        insert_settings(&transaction, &settings, "无法保存主题设置")?;
    }
    Ok(transaction.commit()?)
}

pub(crate) fn set_live_start_notifications_enabled(
    connection: &Connection,
    enabled: bool,
) -> Result<bool> {
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    let previous = if let Some(raw) = saved(&transaction)? {
        let previous = decode_for_preserved_update(&raw)?.live_start_notifications_enabled;
        transaction.execute(
            "UPDATE settings_kv
             SET value = json_set(
                 value,
                 '$.live_start_notifications_enabled', json(?1)
             )
             WHERE key = ?2",
            params![if enabled { "true" } else { "false" }, SETTINGS_KEY],
        )?;
        previous
    } else {
        let settings = AppSettings {
            live_start_notifications_enabled: enabled,
            ..AppSettings::default()
        };
        insert_settings(&transaction, &settings, "无法保存开播通知设置")?;
        false
    };
    transaction.commit()?;
    Ok(previous != enabled)
}

pub(crate) fn set_quality_level(connection: &Connection, quality_level: &str) -> Result<String> {
    let quality_level = parse_quality_level(quality_level)?;
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    if let Some(raw) = saved(&transaction)? {
        decode(&raw)?;
        transaction.execute(
            "UPDATE settings_kv SET value = json_set(value, '$.quality_level', ?1) WHERE key = ?2",
            params![quality_level, SETTINGS_KEY],
        )?;
    } else {
        let settings = AppSettings {
            quality_level: quality_level.to_owned(),
            ..AppSettings::default()
        };
        insert_settings(&transaction, &settings, "无法保存画质偏好")?;
    }
    transaction.commit()?;
    Ok(quality_level.to_owned())
}

pub(crate) fn set_video_recommend_api(
    connection: &Connection,
    api: &str,
) -> Result<String> {
    let api = parse_video_recommend_api(api)?;
    let name = video_recommend_api_name(api);
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    if let Some(raw) = saved(&transaction)? {
        decode(&raw)?;
        transaction.execute(
            "UPDATE settings_kv SET value = json_set(value, '$.video_recommend_api', ?1) WHERE key = ?2",
            params![name, SETTINGS_KEY],
        )?;
    } else {
        let settings = AppSettings {
            video_recommend_api: api,
            ..AppSettings::default()
        };
        insert_settings(&transaction, &settings, "无法保存视频推荐接口")?;
    }
    transaction.commit()?;
    Ok(name.to_owned())
}

pub(crate) fn set_danmaku_appearance(
    connection: &Connection,
    appearance: DanmakuAppearance,
) -> Result<DanmakuAppearance> {
    let appearance = validate_danmaku_appearance(appearance)?;
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    if let Some(raw) = saved(&transaction)? {
        decode_for_preserved_update(&raw)?;
        transaction.execute(
            "UPDATE settings_kv
             SET value = json_set(
                 value,
                 '$.danmaku_opacity', ?1,
                 '$.danmaku_font_size', ?2,
                 '$.danmaku_speed', ?3,
                 '$.danmaku_area', ?4,
                 '$.danmaku_font_stroke', ?5
             )
             WHERE key = ?6",
            params![
                f64::from(appearance.opacity),
                i64::from(appearance.font_size),
                i64::from(appearance.speed),
                f64::from(appearance.area),
                f64::from(appearance.font_stroke),
                SETTINGS_KEY
            ],
        )?;
    } else {
        let settings = AppSettings {
            danmaku_opacity: appearance.opacity,
            danmaku_font_size: appearance.font_size,
            danmaku_speed: appearance.speed,
            danmaku_area: appearance.area,
            danmaku_font_stroke: appearance.font_stroke,
            ..AppSettings::default()
        };
        insert_settings(&transaction, &settings, "无法保存飘屏外观")?;
    }
    transaction.commit()?;
    Ok(appearance)
}

pub(crate) fn set_danmaku_filter(
    connection: &Connection,
    filter: DanmakuFilter,
) -> Result<DanmakuFilter> {
    let super_chat_enabled = filter.super_chat_enabled;
    edit_danmaku_filter(connection, move |settings| {
        settings.danmaku_merge_window_seconds = filter
            .merge_window_seconds
            .min(DANMAKU_MERGE_WINDOW_SECONDS_MAX);
        settings.danmaku_filter_gifts = filter.filter_gifts;
        settings.danmaku_shield_words = filter.shield_words;
        settings.danmaku_blocked_users = normalize_blocked_users(&filter.blocked_users);
        let mut patch = serde_json::json!({
            "danmaku_merge_window_seconds": settings.danmaku_merge_window_seconds,
            "danmaku_filter_gifts": settings.danmaku_filter_gifts,
            "danmaku_shield_words": &settings.danmaku_shield_words,
            "danmaku_blocked_users": &settings.danmaku_blocked_users,
        });
        if let Some(enabled) = super_chat_enabled {
            settings.super_chat_enabled = enabled;
            patch["super_chat_enabled"] = enabled.into();
        }
        Some(patch)
    })
}

pub(crate) fn block_danmaku_user(
    connection: &Connection,
    user_name: &str,
) -> Result<DanmakuFilter> {
    let user_name = user_name.trim();
    if user_name.is_empty() {
        return Err(HistoryError::new(
            "settings_empty_danmaku_user",
            "无法屏蔽匿名弹幕",
        ));
    }
    edit_danmaku_filter(connection, |settings| {
        let mut blocked = normalize_blocked_users(&settings.danmaku_blocked_users);
        if !blocked.iter().any(|entry| entry == user_name) {
            if blocked.len() == DANMAKU_BLOCKED_USERS_MAX {
                blocked.remove(0);
            }
            blocked.push(user_name.to_owned());
        }
        if blocked == settings.danmaku_blocked_users {
            return None;
        }
        settings.danmaku_blocked_users = blocked;
        Some(serde_json::json!({"danmaku_blocked_users": &settings.danmaku_blocked_users}))
    })
}

fn normalize_blocked_users(entries: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let unique: Vec<_> = entries
        .iter()
        .map(|name| name.trim())
        .filter(|name| !name.is_empty() && seen.insert(*name))
        .collect();
    unique[unique.len().saturating_sub(DANMAKU_BLOCKED_USERS_MAX)..]
        .iter()
        .map(|name| (*name).to_owned())
        .collect()
}

fn edit_danmaku_filter(
    connection: &Connection,
    edit: impl FnOnce(&mut AppSettings) -> Option<serde_json::Value>,
) -> Result<DanmakuFilter> {
    let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    let raw = saved(&transaction)?;
    let mut settings = raw
        .as_deref()
        .map(decode_for_preserved_update)
        .transpose()?
        .unwrap_or_default();
    let Some(patch) = edit(&mut settings) else {
        return Ok(settings.into());
    };
    if raw.is_some() {
        transaction.execute(
            "UPDATE settings_kv SET value = json_patch(value, ?1) WHERE key = ?2",
            params![patch.to_string(), SETTINGS_KEY],
        )?;
    } else {
        insert_settings(&transaction, &settings, "无法保存消息过滤")?;
    }
    transaction.commit()?;
    Ok(settings.into())
}

fn validate_danmaku_appearance(appearance: DanmakuAppearance) -> Result<DanmakuAppearance> {
    let invalid = || {
        HistoryError::new(
            "settings_invalid_danmaku_appearance",
            "飘屏外观超出支持范围",
        )
    };
    if !appearance.opacity.is_finite()
        || !(DANMAKU_OPACITY_MIN..=DANMAKU_OPACITY_MAX).contains(&appearance.opacity)
    {
        return Err(invalid());
    }
    if !(DANMAKU_FONT_SIZE_MIN..=DANMAKU_FONT_SIZE_MAX).contains(&appearance.font_size) {
        return Err(invalid());
    }
    if !(DANMAKU_SPEED_MIN..=DANMAKU_SPEED_MAX).contains(&appearance.speed) {
        return Err(invalid());
    }
    if !appearance.area.is_finite()
        || !(DANMAKU_AREA_MIN..=DANMAKU_AREA_MAX).contains(&appearance.area)
    {
        return Err(invalid());
    }
    if !appearance.font_stroke.is_finite()
        || !(DANMAKU_FONT_STROKE_MIN..=DANMAKU_FONT_STROKE_MAX).contains(&appearance.font_stroke)
    {
        return Err(invalid());
    }
    Ok(DanmakuAppearance {
        font_stroke: normalize_danmaku_font_stroke(appearance.font_stroke),
        ..appearance
    })
}

pub(crate) fn default_danmaku_appearance() -> DanmakuAppearance {
    normalize_danmaku_appearance(&AppSettings::default())
}

fn normalize_danmaku_appearance(settings: &AppSettings) -> DanmakuAppearance {
    let defaults = AppSettings::default();
    DanmakuAppearance {
        opacity: if settings.danmaku_opacity.is_finite() {
            settings
                .danmaku_opacity
                .clamp(DANMAKU_OPACITY_MIN, DANMAKU_OPACITY_MAX)
        } else {
            defaults.danmaku_opacity
        },
        font_size: settings
            .danmaku_font_size
            .clamp(DANMAKU_FONT_SIZE_MIN, DANMAKU_FONT_SIZE_MAX),
        speed: settings
            .danmaku_speed
            .clamp(DANMAKU_SPEED_MIN, DANMAKU_SPEED_MAX),
        area: if settings.danmaku_area.is_finite() {
            settings
                .danmaku_area
                .clamp(DANMAKU_AREA_MIN, DANMAKU_AREA_MAX)
        } else {
            defaults.danmaku_area
        },
        font_stroke: normalize_danmaku_font_stroke(settings.danmaku_font_stroke),
    }
}

fn parse_proxy_mode(mode: &str) -> Result<ProxyMode> {
    match mode.trim() {
        "auto" => Ok(ProxyMode::Auto),
        "off" => Ok(ProxyMode::Off),
        "custom" => Ok(ProxyMode::Custom),
        _ => Err(HistoryError::new(
            "settings_invalid_proxy_mode",
            "不支持的代理模式",
        )),
    }
}

fn parse_theme(theme: &str) -> Result<&'static str> {
    match theme {
        "system" => Ok("system"),
        "light" => Ok("light"),
        "dark" => Ok("dark"),
        _ => Err(HistoryError::new(
            "settings_invalid_theme",
            "不支持的主题模式",
        )),
    }
}

fn parse_quality_level(level: &str) -> Result<&'static str> {
    match level {
        "high" => Ok("high"),
        "mid" => Ok("mid"),
        "low" => Ok("low"),
        _ => Err(HistoryError::new(
            "settings_invalid_quality_level",
            "不支持的画质偏好",
        )),
    }
}

fn parse_video_recommend_api(api: &str) -> Result<VideoRecommendApi> {
    match api {
        "app" => Ok(VideoRecommendApi::App),
        "web" => Ok(VideoRecommendApi::Web),
        _ => Err(HistoryError::new(
            "settings_invalid_video_recommend_api",
            "不支持的视频推荐接口",
        )),
    }
}

fn video_recommend_api_name(api: VideoRecommendApi) -> &'static str {
    match api {
        VideoRecommendApi::App => "app",
        VideoRecommendApi::Web => "web",
    }
}

/// 与旧前端读取一致：已保存但无法识别的主题按 `system` 处理。
fn normalize_saved_theme(theme: &str) -> &'static str {
    match theme {
        "light" => "light",
        "dark" => "dark",
        _ => "system",
    }
}

/// 与旧前端读取一致：已保存但无法识别的画质偏好按 `high` 处理。
pub(crate) fn normalize_saved_quality_level(level: &str) -> &'static str {
    match level {
        "mid" => "mid",
        "low" => "low",
        _ => "high",
    }
}

fn proxy_mode_name(mode: ProxyMode) -> &'static str {
    match mode {
        ProxyMode::Auto => "auto",
        ProxyMode::Off => "off",
        ProxyMode::Custom => "custom",
    }
}

fn normalize_custom_proxy(address: Option<&str>) -> Result<String> {
    let invalid = || {
        HistoryError::new(
            "settings_invalid_proxy",
            "请输入有效的 HTTP 或 HTTPS 代理地址",
        )
    };
    address
        .and_then(rlive_settings::proxy::normalize_proxy_url)
        .ok_or_else(invalid)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch("CREATE TABLE settings_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .unwrap();
        connection
    }

    #[test]
    fn startup_preferences_match_individual_reads_without_writing() {
        let connection = database();
        let check = || {
            let before = saved(&connection).unwrap();
            let expected = StartupPreferences {
                recommendations: None,
                theme: get_theme(&connection).unwrap(),
                live_sites: get_live_site_preferences(&connection).unwrap(),
                live_room_prefetch_enabled: get_live_room_prefetch_enabled(&connection).unwrap(),
                live_start_notifications_enabled: get_live_start_notifications_enabled(&connection)
                    .unwrap(),
                iptv_entry_visible: get_iptv_entry_visible(&connection).unwrap(),
                video_entry_visible: get_video_entry_visible(&connection).unwrap(),
            };
            assert_eq!(
                get_startup_preferences(&connection, true).unwrap(),
                expected
            );
            assert_eq!(saved(&connection).unwrap(), before);
        };
        check();
        let settings = AppSettings {
            theme: "dark".into(),
            default_site: "huya".into(),
            disabled_site_ids: vec!["douyu".into()],
            live_room_prefetch_enabled: false,
            live_start_notifications_enabled: true,
            hidden_home_entry_ids: vec![IPTV_HOME_ENTRY_ID.into()],
            ..Default::default()
        };
        connection
            .execute(
                "INSERT INTO settings_kv (key, value) VALUES (?1, ?2)",
                params![SETTINGS_KEY, serde_json::to_string(&settings).unwrap()],
            )
            .unwrap();
        check();
        connection
            .execute_batch(
                "UPDATE settings_kv SET value = json_remove(value, '$.hidden_home_entry_ids',
                '$.live_room_prefetch_enabled', '$.live_start_notifications_enabled')",
            )
            .unwrap();
        check();
        connection
            .execute_batch(
                "UPDATE settings_kv SET value = json_remove(value, '$.disabled_site_ids')",
            )
            .unwrap();
        assert!(get_startup_preferences(&connection, true).is_err());
    }

    #[test]
    fn caption_translation_preferences_round_trip_and_preserve_other_settings() {
        let connection = database();
        let defaults = get_live_caption_preferences(&connection).unwrap();
        assert!(!defaults.translation_enabled);
        assert_eq!(defaults.translation_from, "auto");
        assert_eq!(defaults.translation_to, "zh-CN");
        let preferences = LiveCaptionPreferences {
            translation_enabled: true,
            translation_from: "ja".into(),
            translation_to: "zh-TW".into(),
            window_seconds: 0.5,
            ..defaults
        };
        let first = set_live_caption_preferences(&connection, preferences).unwrap();
        assert_eq!(get_live_caption_preferences(&connection).unwrap(), first);
        let mut original: serde_json::Value =
            serde_json::from_str(&saved(&connection).unwrap().unwrap()).unwrap();
        assert_eq!(original["asr_translation_enabled"], true);
        assert_eq!(original["asr_translation_from"], "ja");
        assert_eq!(original["asr_translation_to"], "zh-TW");
        original["theme"] = "dark".into();
        original["future_setting"] = serde_json::json!({"keep": true});
        connection
            .execute(
                "UPDATE settings_kv SET value = ?1 WHERE key = ?2",
                params![original.to_string(), SETTINGS_KEY],
            )
            .unwrap();
        let second = set_live_caption_preferences(
            &connection,
            LiveCaptionPreferences {
                translation_enabled: false,
                translation_from: "en".into(),
                translation_to: "auto".into(),
                ..first
            },
        )
        .unwrap();
        assert_eq!(get_live_caption_preferences(&connection).unwrap(), second);
        let updated: serde_json::Value =
            serde_json::from_str(&saved(&connection).unwrap().unwrap()).unwrap();
        original["asr_translation_enabled"] = false.into();
        original["asr_translation_from"] = "en".into();
        original["asr_translation_to"] = "auto".into();
        assert_eq!(updated, original);
    }

    #[test]
    fn video_dubbing_defaults_missing_fields_and_preserves_other_settings() {
        let connection = database();
        assert_eq!(
            get_video_dubbing_preferences(&connection).unwrap(),
            VideoDubbingPreferences {
                model: "qwen3-tts-0.6b".into(),
                provider: "auto".into(),
                voice: "serena".into(),
                voice_clone: false,
                volume: 100,
                original_volume: 20,
                auto_translate: true,
            }
        );
        assert!(saved(&connection).unwrap().is_none());

        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original["theme"] = "dark".into();
        original["future_setting"] = serde_json::json!({"keep": true});
        original["asr_provider"] = "cpu".into();
        for field in [
            "video_dubbing_model",
            "video_dubbing_provider",
            "video_dubbing_voice_clone",
            "video_dubbing_voice",
            "video_dubbing_volume",
            "video_dubbing_original_volume",
            "video_dubbing_auto_translate",
        ] {
            original.as_object_mut().unwrap().remove(field);
        }
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1, ?2)",
                params![SETTINGS_KEY, original.to_string()],
            )
            .unwrap();
        assert_eq!(
            get_video_dubbing_preferences(&connection).unwrap(),
            VideoDubbingPreferences::default()
        );

        let saved_preferences = set_video_dubbing_preferences(
            &connection,
            VideoDubbingPreferences {
                model: "qwen3-tts-1.7b".into(),
                provider: "cuda".into(),
                voice: "uncle_fu".into(),
                voice_clone: true,
                volume: 70,
                original_volume: 10,
                auto_translate: false,
            },
        )
        .unwrap();
        assert_eq!(
            get_video_dubbing_preferences(&connection).unwrap(),
            saved_preferences
        );
        let updated: serde_json::Value =
            serde_json::from_str(&saved(&connection).unwrap().unwrap()).unwrap();
        assert_eq!(updated["theme"], "dark");
        assert_eq!(updated["future_setting"], original["future_setting"]);
        assert_eq!(updated["asr_provider"], "cpu");
        assert_eq!(updated["video_dubbing_model"], "qwen3-tts-1.7b");
        assert_eq!(updated["video_dubbing_provider"], "cuda");
        assert_eq!(updated["video_dubbing_voice_clone"], true);
        assert_eq!(updated["video_dubbing_voice"], "uncle_fu");
        assert_eq!(updated["video_dubbing_volume"], 70);
        assert_eq!(updated["video_dubbing_original_volume"], 10);
        assert_eq!(updated["video_dubbing_auto_translate"], false);
    }

    #[test]
    fn video_dubbing_preferences_normalize_invalid_values() {
        let connection = database();
        let normalized = set_video_dubbing_preferences(
            &connection,
            VideoDubbingPreferences {
                model: "unknown".into(),
                provider: "unknown".into(),
                voice: "unknown".into(),
                voice_clone: false,
                volume: 101,
                original_volume: 900,
                auto_translate: false,
            },
        )
        .unwrap();
        assert_eq!(normalized.model, "qwen3-tts-0.6b");
        assert_eq!(normalized.provider, "auto");
        assert_eq!(normalized.voice, "serena");
        assert_eq!(normalized.volume, 100);
        assert_eq!(normalized.original_volume, 100);
        assert!(!normalized.auto_translate);
        assert_eq!(
            get_video_dubbing_preferences(&connection).unwrap(),
            normalized
        );
    }

    #[test]
    fn video_dubbing_types_match_the_ts_contract() {
        let typescript = nsh_core::element::declarations(&crate::registry(), &[]);
        for signature in [
            "getVideoDubbingPreferences(): Promise<VideoDubbingPreferences>;",
            "setVideoDubbingPreferences(preferences: VideoDubbingPreferences): Promise<VideoDubbingPreferences>;",
            "create(target: string, source: string, cues: (DubCue)[], voice: string, model: string, provider: string, playbackSession: string, position: number): string;",
            "voiceClone: boolean;",
            "volume: number;",
            "originalVolume: number;",
            "autoTranslate: boolean;",
        ] {
            assert!(typescript.contains(signature), "缺少 {signature}");
        }
        let preferences = typescript
            .split_once("export interface VideoDubbingPreferences {")
            .unwrap()
            .1
            .split_once('}')
            .unwrap()
            .0;
        assert!(preferences.contains("voice: string;"));
        assert!(preferences.contains("model: string;"));
        assert!(preferences.contains("provider: string;"));
    }

    #[test]
    fn caption_translation_languages_follow_store_normalization_on_read_and_write() {
        for (from, to, expected_from, expected_to) in [
            ("unknown", "unknown", "auto", "zh-CN"),
            ("en", "en", "auto", "en"),
            ("auto", "auto", "auto", "auto"),
            ("zh-CN", "zh-TW", "zh-CN", "zh-TW"),
        ] {
            let connection = database();
            let settings = AppSettings {
                asr_translation_enabled: true,
                asr_translation_from: from.into(),
                asr_translation_to: to.into(),
                ..AppSettings::default()
            };
            insert_settings(&connection, &settings, "测试设置写入失败").unwrap();
            let read = get_live_caption_preferences(&connection).unwrap();
            assert!(read.translation_enabled);
            assert_eq!(read.translation_from, expected_from);
            assert_eq!(read.translation_to, expected_to);
            let written = set_live_caption_preferences(
                &connection,
                LiveCaptionPreferences {
                    translation_from: from.into(),
                    translation_to: to.into(),
                    ..read.clone()
                },
            )
            .unwrap();
            assert_eq!(written, read);
            assert_eq!(get_live_caption_preferences(&connection).unwrap(), read);
        }
        for language in [
            "ar", "de", "en", "es", "fr", "hi", "id", "it", "ja", "ko", "ms", "nl", "pl", "pt",
            "ru", "th", "tr", "uk", "vi", "zh-CN", "zh-TW",
        ] {
            let normalized = LiveCaptionPreferences {
                translation_from: language.into(),
                translation_to: "auto".into(),
                ..LiveCaptionPreferences::default()
            }
            .normalized();
            assert_eq!(normalized.translation_from, language);
            assert_eq!(normalized.translation_to, "auto");
        }
    }

    #[test]
    fn caption_translation_types_match_the_ts_contract() {
        let typescript = nsh_core::element::declarations(&crate::registry(), &[]);
        for signature in [
            "translate(text: string, from: string, to: string): Promise<string>;",
            "translationEnabled: boolean;",
            "translationFrom: string;",
            "translationTo: string;",
        ] {
            assert!(typescript.contains(signature), "缺少 {signature}");
        }
    }

    #[test]
    fn first_save_creates_a_complete_legacy_settings_record() {
        let connection = database();
        set_custom_url(&connection, None).unwrap();
        assert!(saved(&connection).unwrap().is_none());
        set_custom_url(
            &connection,
            Some("  https://example.test/list.m3u  ".into()),
        )
        .unwrap();
        let settings = decode_saved_settings(&saved(&connection).unwrap().unwrap()).unwrap();
        assert_eq!(
            settings.iptv_custom_m3u_url.as_deref(),
            Some("https://example.test/list.m3u")
        );
        assert_eq!(settings.theme, AppSettings::default().theme);
    }

    #[test]
    fn danmaku_filter_preserves_other_legacy_fields_and_rejects_damaged_settings() {
        let connection = database();
        assert_eq!(
            get_danmaku_filter(&connection).unwrap(),
            DanmakuFilter::default()
        );
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original["theme"] = "dark".into();
        original["super_chat_enabled"] = false.into();
        original["future_field"] = serde_json::json!({"value": 5});
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, original.to_string()],
            )
            .unwrap();
        let filter = DanmakuFilter {
            merge_window_seconds: 0,
            filter_gifts: false,
            super_chat_enabled: None,
            shield_words: vec!["关键词".into()],
            blocked_users: vec!["超长昵称".repeat(10)],
        };
        set_danmaku_filter(&connection, filter.clone()).unwrap();
        let mut expected = filter.clone();
        expected.super_chat_enabled = Some(false);
        assert_eq!(get_danmaku_filter(&connection).unwrap(), expected);
        let raw = saved(&connection).unwrap().unwrap();
        let mut updated: serde_json::Value = serde_json::from_str(&raw).unwrap();
        for key in [
            "danmaku_merge_window_seconds",
            "danmaku_filter_gifts",
            "danmaku_shield_words",
            "danmaku_blocked_users",
        ] {
            updated[key] = original[key].clone();
        }
        assert_eq!(updated, original);

        let mut enable = filter.clone();
        enable.super_chat_enabled = Some(true);
        assert_eq!(
            set_danmaku_filter(&connection, enable)
                .unwrap()
                .super_chat_enabled,
            Some(true)
        );
        assert_eq!(
            get_danmaku_filter(&connection).unwrap().super_chat_enabled,
            Some(true)
        );

        let damaged = "{\"theme\":false}";
        connection
            .execute("UPDATE settings_kv SET value = ?1", [damaged])
            .unwrap();
        assert!(set_danmaku_filter(&connection, filter).is_err());
        assert!(block_danmaku_user(&connection, "昵称").is_err());
        assert_eq!(saved(&connection).unwrap().as_deref(), Some(damaged));
    }

    #[test]
    fn blocking_a_danmaku_user_is_exact_and_replaces_only_the_oldest_entry() {
        let connection = database();
        let filter = DanmakuFilter {
            merge_window_seconds: 17,
            filter_gifts: false,
            super_chat_enabled: Some(false),
            shield_words: vec!["关键词".into()],
            blocked_users: (0..DANMAKU_BLOCKED_USERS_MAX)
                .map(|index| format!("Actor{index}"))
                .collect(),
        };
        set_danmaku_filter(&connection, filter.clone()).unwrap();
        assert!(block_danmaku_user(&connection, "  ").is_err());
        assert_eq!(block_danmaku_user(&connection, " Actor1 ").unwrap(), filter);
        let name = "actor1";
        let updated = block_danmaku_user(&connection, name).unwrap();
        let mut expected = filter;
        expected.blocked_users.remove(0);
        expected.blocked_users.push(name.into());
        assert_eq!(updated, expected);
        assert_eq!(get_danmaku_filter(&connection).unwrap(), expected);
    }

    #[test]
    fn changing_and_clearing_preserves_other_preferences_and_legacy_fields() {
        let connection = database();
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original["player_skin"] = "minimal".into();
        original["theme"] = "dark".into();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, original.to_string()],
            )
            .unwrap();
        set_custom_url(&connection, Some("http://localhost/list".into())).unwrap();
        assert_eq!(
            get_custom_url(&connection).unwrap().as_deref(),
            Some("http://localhost/list")
        );
        set_custom_url(&connection, None).unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&saved(&connection).unwrap().unwrap())
                .unwrap(),
            original
        );
    }

    #[test]
    fn invalid_url_or_damaged_settings_never_changes_the_record() {
        let connection = database();
        assert!(set_custom_url(&connection, Some("file:///tmp/list".into())).is_err());
        assert!(saved(&connection).unwrap().is_none());
        for raw in ["{}", "{broken"] {
            connection
                .execute(
                    "INSERT OR REPLACE INTO settings_kv VALUES (?1,?2)",
                    params![SETTINGS_KEY, raw],
                )
                .unwrap();
            assert!(set_custom_url(&connection, None).is_err());
            assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw));
        }
    }

    #[test]
    fn github_proxy_backfills_legacy_records_and_preserves_network_proxy() {
        let connection = database();
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original.as_object_mut().unwrap().remove("github_proxy");
        original["proxy_mode"] = "custom".into();
        original["proxy"] = "http://127.0.0.1:7890".into();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, original.to_string()],
            )
            .unwrap();
        assert_eq!(
            read_preserved_settings(&connection)
                .unwrap()
                .github_proxy
                .name(),
            "gh-proxy.com"
        );
        for value in ["gh-proxy.org", "off", "gh-proxy.com"] {
            set_github_proxy(&connection, value).unwrap();
            original["github_proxy"] = value.into();
            let saved: serde_json::Value =
                serde_json::from_str(&saved(&connection).unwrap().unwrap()).unwrap();
            assert_eq!(saved, original);
            assert_eq!(
                read_preserved_settings(&connection)
                    .unwrap()
                    .github_proxy
                    .name(),
                value
            );
        }
        let before = saved(&connection).unwrap();
        assert!(set_github_proxy(&connection, "other.example").is_err());
        assert_eq!(saved(&connection).unwrap(), before);
    }

    #[test]
    fn proxy_defaults_to_auto_without_a_saved_record() {
        let connection = database();
        assert_eq!(
            get_proxy_settings(&connection).unwrap(),
            ProxySettings::default()
        );
        assert!(saved(&connection).unwrap().is_none());
    }

    #[test]
    fn first_proxy_save_creates_a_complete_settings_record_and_ignores_non_custom_addresses() {
        let connection = database();
        set_proxy_settings(
            &connection,
            "off",
            Some("https://user:password@proxy.invalid:8443".into()),
        )
        .unwrap();
        let settings = decode_saved_settings(&saved(&connection).unwrap().unwrap()).unwrap();
        assert_eq!(settings.proxy_mode, ProxyMode::Off);
        assert_eq!(settings.proxy, None);
        assert_eq!(settings.theme, AppSettings::default().theme);
    }

    #[test]
    fn legacy_address_migrates_to_custom_and_non_custom_modes_keep_it() {
        let connection = database();
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original.as_object_mut().unwrap().remove("proxy_mode");
        original["proxy"] = " http://127.0.0.1:7890 ".into();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, original.to_string()],
            )
            .unwrap();

        assert_eq!(
            get_proxy_settings(&connection).unwrap(),
            ProxySettings {
                mode: "custom".into(),
                address: Some(" http://127.0.0.1:7890 ".into()),
            }
        );

        set_proxy_settings(
            &connection,
            "auto",
            Some("https://ignored:secret@new.invalid".into()),
        )
        .unwrap();
        let automatic =
            serde_json::from_str::<serde_json::Value>(&saved(&connection).unwrap().unwrap())
                .unwrap();
        assert_eq!(automatic["proxy_mode"], "auto");
        assert_eq!(automatic["proxy"], " http://127.0.0.1:7890 ");

        set_proxy_settings(&connection, "off", None).unwrap();
        let direct =
            serde_json::from_str::<serde_json::Value>(&saved(&connection).unwrap().unwrap())
                .unwrap();
        assert_eq!(direct["proxy_mode"], "off");
        assert_eq!(direct["proxy"], " http://127.0.0.1:7890 ");
    }

    #[test]
    fn custom_proxy_normalizes_http_and_preserves_unrelated_settings() {
        let connection = database();
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original["theme"] = "dark".into();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, original.to_string()],
            )
            .unwrap();

        set_proxy_settings(&connection, "custom", Some(" 127.0.0.1:7890 ".into())).unwrap();
        let updated =
            serde_json::from_str::<serde_json::Value>(&saved(&connection).unwrap().unwrap())
                .unwrap();
        assert_eq!(updated["proxy_mode"], "custom");
        assert_eq!(updated["proxy"], "http://127.0.0.1:7890/");
        assert_eq!(updated["theme"], "dark");
    }

    #[test]
    fn custom_proxy_accepts_credentials_without_exposing_them_in_errors() {
        let connection = database();
        set_proxy_settings(
            &connection,
            "custom",
            Some("https://user:password@[::1]:7890".into()),
        )
        .unwrap();
        assert_eq!(
            get_proxy_settings(&connection).unwrap().address.as_deref(),
            Some("https://user:password@[::1]:7890/")
        );

        let error = set_proxy_settings(
            &connection,
            "custom",
            Some("socks5://alice:super-secret@proxy.invalid:1080".into()),
        )
        .unwrap_err();
        assert_eq!(error.code(), "settings_invalid_proxy");
        assert!(!error.message().contains("alice"));
        assert!(!error.message().contains("super-secret"));
    }

    #[test]
    fn invalid_modes_and_addresses_never_write_a_record() {
        for mode in ["invalid", ""] {
            let connection = database();
            assert!(set_proxy_settings(&connection, mode, None).is_err());
            assert!(saved(&connection).unwrap().is_none());
        }
        for address in [
            None,
            Some(""),
            Some("file:///tmp/proxy"),
            Some("socks5://127.0.0.1:1080"),
            Some("http://"),
            Some("http:///only-a-path"),
            Some("https://user:password@"),
        ] {
            let connection = database();
            assert!(
                set_proxy_settings(&connection, "custom", address.map(str::to_owned)).is_err(),
                "{address:?}"
            );
            assert!(saved(&connection).unwrap().is_none());
        }
    }

    #[test]
    fn corrupt_or_unsupported_proxy_records_are_not_overwritten() {
        let assert_unchanged = |raw: &str| {
            let connection = database();
            connection
                .execute(
                    "INSERT INTO settings_kv VALUES (?1,?2)",
                    params![SETTINGS_KEY, raw],
                )
                .unwrap();
            assert!(get_proxy_settings(&connection).is_err());
            assert!(
                set_proxy_settings(&connection, "custom", Some("127.0.0.1:7890".into())).is_err()
            );
            assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw));
        };
        for raw in [
            "{broken",
            "[]",
            "{}",
            r#"{"proxy_mode":"sideways","proxy":null}"#,
            r#"{"proxy_mode":"auto","proxy":42}"#,
        ] {
            assert_unchanged(raw);
        }
        let mut unknown = serde_json::to_value(AppSettings::default()).unwrap();
        unknown["future_setting"] = serde_json::json!({ "keep": true });
        assert_unchanged(&unknown.to_string());
    }

    #[test]
    fn theme_defaults_to_system_without_a_saved_record() {
        let connection = database();
        assert_eq!(get_theme(&connection).unwrap(), "system");
        assert!(saved(&connection).unwrap().is_none());
    }

    #[test]
    fn iptv_entry_defaults_to_visible_and_can_be_hidden_on_first_write() {
        let connection = database();
        assert!(get_iptv_entry_visible(&connection).unwrap());
        assert!(set_iptv_entry_visible(&connection, true).unwrap());
        assert!(saved(&connection).unwrap().is_none());
        assert!(!set_iptv_entry_visible(&connection, false).unwrap());
        assert!(!get_iptv_entry_visible(&connection).unwrap());
        let settings = decode_saved_settings(&saved(&connection).unwrap().unwrap()).unwrap();
        assert_eq!(settings.hidden_home_entry_ids, ["iptv"]);
    }

    #[test]
    fn iptv_entry_changes_only_its_legacy_visibility_flag() {
        let connection = database();
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original["hidden_home_entry_ids"] = serde_json::json!(["video", "shorts", "future"]);
        original["future_setting"] = serde_json::json!({ "keep": true });
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, original.to_string()],
            )
            .unwrap();

        assert!(get_iptv_entry_visible(&connection).unwrap());
        assert!(!set_iptv_entry_visible(&connection, false).unwrap());
        assert!(!get_iptv_entry_visible(&connection).unwrap());
        let hidden: serde_json::Value =
            serde_json::from_str(&saved(&connection).unwrap().unwrap()).unwrap();
        let mut expected = original.clone();
        expected["hidden_home_entry_ids"] =
            serde_json::json!(["video", "shorts", "future", "iptv"]);
        assert_eq!(hidden, expected);

        assert!(set_iptv_entry_visible(&connection, true).unwrap());
        let visible: serde_json::Value =
            serde_json::from_str(&saved(&connection).unwrap().unwrap()).unwrap();
        assert_eq!(visible, original);
    }

    #[test]
    fn disabled_site_ids_read_legacy_settings_without_writing() {
        let connection = database();
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original["disabled_site_ids"] = serde_json::json!(["douyu", "youtube"]);
        original.as_object_mut().unwrap().remove("proxy_mode");
        original
            .as_object_mut()
            .unwrap()
            .remove("hidden_home_entry_ids");
        let raw = original.to_string();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, raw],
            )
            .unwrap();

        assert_eq!(
            get_disabled_site_ids(&connection).unwrap(),
            vec!["douyu".to_owned(), "youtube".to_owned()]
        );
        assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw.as_str()));
    }

    #[test]
    fn disabled_site_ids_default_to_empty_without_a_saved_record() {
        let connection = database();
        assert!(get_disabled_site_ids(&connection).unwrap().is_empty());
        assert!(saved(&connection).unwrap().is_none());
    }

    #[test]
    fn live_start_notifications_default_off_and_first_save_creates_a_complete_record() {
        let connection = database();
        assert!(!get_live_start_notifications_enabled(&connection).unwrap());
        assert!(saved(&connection).unwrap().is_none());

        assert!(set_live_start_notifications_enabled(&connection, true).unwrap());
        assert!(get_live_start_notifications_enabled(&connection).unwrap());
        let settings = decode_saved_settings(&saved(&connection).unwrap().unwrap()).unwrap();
        assert!(settings.live_start_notifications_enabled);
        assert_eq!(settings.theme, AppSettings::default().theme);
        assert!(!set_live_start_notifications_enabled(&connection, true).unwrap());
    }

    #[test]
    fn live_start_notifications_read_legacy_missing_field_and_preserve_unknown_fields() {
        let connection = database();
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original
            .as_object_mut()
            .unwrap()
            .remove("live_start_notifications_enabled");
        original["theme"] = "dark".into();
        original["future_setting"] = serde_json::json!({ "keep": true });
        let raw = original.to_string();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, raw],
            )
            .unwrap();

        assert!(!get_live_start_notifications_enabled(&connection).unwrap());
        assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw.as_str()));

        assert!(set_live_start_notifications_enabled(&connection, true).unwrap());
        let updated =
            serde_json::from_str::<serde_json::Value>(&saved(&connection).unwrap().unwrap())
                .unwrap();
        assert_eq!(
            updated["live_start_notifications_enabled"],
            serde_json::json!(true)
        );
        assert_eq!(updated["theme"], "dark");
        assert_eq!(
            updated["future_setting"],
            serde_json::json!({ "keep": true })
        );
    }

    #[test]
    fn room_card_preview_defaults_on_and_patches_legacy_fields_only() {
        let connection = database();
        assert!(get_room_card_preview_enabled(&connection).unwrap());
        assert!(saved(&connection).unwrap().is_none());

        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original
            .as_object_mut()
            .unwrap()
            .remove("room_card_preview_enabled");
        original["theme"] = "dark".into();
        original["future_setting"] = serde_json::json!({ "keep": true });
        let raw = original.to_string();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, raw],
            )
            .unwrap();

        assert!(get_room_card_preview_enabled(&connection).unwrap());
        assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw.as_str()));

        assert!(!set_room_card_preview_enabled(&connection, false).unwrap());
        let updated =
            serde_json::from_str::<serde_json::Value>(&saved(&connection).unwrap().unwrap())
                .unwrap();
        assert_eq!(updated["room_card_preview_enabled"], false);
        assert_eq!(updated["theme"], "dark");
        assert_eq!(
            updated["future_setting"],
            serde_json::json!({ "keep": true })
        );
        assert!(!get_room_card_preview_enabled(&connection).unwrap());
    }

    #[test]
    fn live_room_prefetch_defaults_on_and_patches_legacy_fields_only() {
        let connection = database();
        assert!(get_live_room_prefetch_enabled(&connection).unwrap());
        assert!(saved(&connection).unwrap().is_none());

        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original
            .as_object_mut()
            .unwrap()
            .remove("live_room_prefetch_enabled");
        original["theme"] = "dark".into();
        original["future_setting"] = serde_json::json!({ "keep": true });
        let raw = original.to_string();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, raw],
            )
            .unwrap();

        assert!(get_live_room_prefetch_enabled(&connection).unwrap());
        assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw.as_str()));

        assert!(!set_live_room_prefetch_enabled(&connection, false).unwrap());
        let updated =
            serde_json::from_str::<serde_json::Value>(&saved(&connection).unwrap().unwrap())
                .unwrap();
        assert_eq!(updated["live_room_prefetch_enabled"], false);
        assert_eq!(updated["theme"], "dark");
        assert_eq!(
            updated["future_setting"],
            serde_json::json!({ "keep": true })
        );
        assert!(!get_live_room_prefetch_enabled(&connection).unwrap());
    }

    #[test]
    fn damaged_live_start_notification_records_are_not_overwritten() {
        for raw in ["{broken", "[]", "{}"] {
            let connection = database();
            connection
                .execute(
                    "INSERT INTO settings_kv VALUES (?1,?2)",
                    params![SETTINGS_KEY, raw],
                )
                .unwrap();
            assert!(get_live_start_notifications_enabled(&connection).is_err());
            assert!(set_live_start_notifications_enabled(&connection, true).is_err());
            assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw));
        }

        let connection = database();
        let mut invalid = serde_json::to_value(AppSettings::default()).unwrap();
        invalid["live_start_notifications_enabled"] = 42.into();
        let raw = invalid.to_string();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, raw],
            )
            .unwrap();
        assert!(get_live_start_notifications_enabled(&connection).is_err());
        assert!(set_live_start_notifications_enabled(&connection, false).is_err());
        assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw.as_str()));
    }

    #[test]
    fn default_live_site_updates_only_enabled_sites() {
        let connection = database();
        set_default_live_site(&connection, "douyu").unwrap();
        let settings = read_settings(&connection).unwrap();
        assert_eq!(settings.default_site, "douyu");
        assert!(settings.disabled_site_ids.is_empty());
        set_site_enabled(&connection, "huya", false).unwrap();
        let original = saved(&connection).unwrap();
        for invalid in ["huya", "other"] {
            assert!(set_default_live_site(&connection, invalid).is_err());
            assert_eq!(saved(&connection).unwrap(), original);
        }
    }

    #[test]
    fn disabled_site_ids_reuse_the_existing_decode_errors() {
        for raw in ["{broken", "[]", "{}"] {
            let connection = database();
            connection
                .execute(
                    "INSERT INTO settings_kv VALUES (?1,?2)",
                    params![SETTINGS_KEY, raw],
                )
                .unwrap();
            let error = get_disabled_site_ids(&connection).unwrap_err();
            assert_eq!(error.code(), "settings_schema_unsupported");
            assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw));
        }
    }

    #[test]
    fn site_enablement_normalizes_the_list_and_preserves_other_preferences() {
        let connection = database();
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original["theme"] = "dark".into();
        original["proxy_mode"] = "off".into();
        original["proxy"] = "http://127.0.0.1:7890/".into();
        original["default_site"] = "huya".into();
        original["disabled_site_ids"] = serde_json::json!(["huya", "unknown"]);
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, original.to_string()],
            )
            .unwrap();

        let disabled = set_site_enabled(&connection, "douyu", false).unwrap();
        assert_eq!(disabled, vec!["douyu".to_owned(), "huya".to_owned()]);

        let updated =
            serde_json::from_str::<serde_json::Value>(&saved(&connection).unwrap().unwrap())
                .unwrap();
        assert_eq!(
            updated["disabled_site_ids"],
            serde_json::json!(["douyu", "huya"])
        );
        assert_eq!(updated["default_site"], "bilibili");
        assert_eq!(updated["theme"], "dark");
        assert_eq!(updated["proxy_mode"], "off");
        assert_eq!(updated["proxy"], "http://127.0.0.1:7890/");

        let disabled = set_site_enabled(&connection, "huya", true).unwrap();
        assert_eq!(disabled, vec!["douyu".to_owned()]);
        let updated =
            serde_json::from_str::<serde_json::Value>(&saved(&connection).unwrap().unwrap())
                .unwrap();
        assert_eq!(updated["disabled_site_ids"], serde_json::json!(["douyu"]));
        assert_eq!(updated["default_site"], "bilibili");
    }

    #[test]
    fn first_site_enablement_save_creates_a_complete_settings_record() {
        let connection = database();
        assert_eq!(
            set_site_enabled(&connection, "bilibili", false).unwrap(),
            vec!["bilibili".to_owned()]
        );
        let settings = decode_saved_settings(&saved(&connection).unwrap().unwrap()).unwrap();
        assert_eq!(settings.disabled_site_ids, vec!["bilibili".to_owned()]);
        assert_eq!(settings.default_site, "douyu");
        assert_eq!(settings.theme, AppSettings::default().theme);
    }

    #[test]
    fn the_last_enabled_site_cannot_be_disabled() {
        let connection = database();
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original["disabled_site_ids"] =
            serde_json::json!(["douyu", "huya", "douyin", "twitch", "youtube", "acfun"]);
        let raw = original.to_string();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, raw],
            )
            .unwrap();

        let error = set_site_enabled(&connection, "bilibili", false).unwrap_err();
        assert_eq!(error.code(), "settings_last_site_enabled");
        assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw.as_str()));
    }

    #[test]
    fn unknown_sites_and_damaged_settings_never_change_the_record() {
        let connection = database();
        let error = set_site_enabled(&connection, "unknown", false).unwrap_err();
        assert_eq!(error.code(), "settings_unknown_site_id");
        assert!(saved(&connection).unwrap().is_none());

        for raw in ["{broken", "[]", "{}"] {
            let connection = database();
            connection
                .execute(
                    "INSERT INTO settings_kv VALUES (?1,?2)",
                    params![SETTINGS_KEY, raw],
                )
                .unwrap();
            assert!(set_site_enabled(&connection, "huya", false).is_err());
            assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw));
        }
    }

    #[test]
    fn site_only_records_missing_required_fields_are_not_overwritten() {
        let connection = database();
        let raw = serde_json::json!({
            "default_site": "huya",
            "disabled_site_ids": ["douyu"]
        })
        .to_string();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, raw],
            )
            .unwrap();

        let error = set_site_enabled(&connection, "douyu", false).unwrap_err();
        assert_eq!(error.code(), "settings_schema_unsupported");
        assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw.as_str()));
    }

    #[test]
    fn first_theme_save_creates_a_complete_legacy_settings_record() {
        let connection = database();
        set_theme(&connection, "dark").unwrap();
        assert_eq!(get_theme(&connection).unwrap(), "dark");
        let settings = decode_saved_settings(&saved(&connection).unwrap().unwrap()).unwrap();
        assert_eq!(settings.theme, "dark");
        assert_eq!(settings.default_site, AppSettings::default().default_site);
        assert_eq!(settings.proxy_mode, AppSettings::default().proxy_mode);
    }

    #[test]
    fn theme_change_only_updates_theme_and_preserves_other_preferences_and_legacy_fields() {
        let connection = database();
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original["player_skin"] = "minimal".into();
        original["theme"] = "system".into();
        original["danmaku_opacity"] = 0.42.into();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, original.to_string()],
            )
            .unwrap();

        set_theme(&connection, "light").unwrap();

        let mut expected = original;
        expected["theme"] = "light".into();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&saved(&connection).unwrap().unwrap())
                .unwrap(),
            expected
        );
    }

    #[test]
    fn unrecognized_saved_theme_reads_as_system_without_changing_the_record() {
        let connection = database();
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original["theme"] = "sepia".into();
        let raw = original.to_string();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, raw],
            )
            .unwrap();

        assert_eq!(get_theme(&connection).unwrap(), "system");
        assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw.as_str()));
    }

    #[test]
    fn invalid_theme_never_changes_the_record() {
        for theme in ["", "sepia", "Dark", " dark ", "system-light"] {
            let connection = database();
            assert!(set_theme(&connection, theme).is_err(), "{theme:?}");
            assert!(saved(&connection).unwrap().is_none());
        }

        let connection = database();
        let raw = serde_json::to_value(AppSettings::default())
            .unwrap()
            .to_string();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, raw],
            )
            .unwrap();
        assert!(set_theme(&connection, "sepia").is_err());
        assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw.as_str()));
    }

    #[test]
    fn corrupt_or_unsupported_theme_records_are_not_overwritten() {
        let assert_unchanged = |raw: &str| {
            let connection = database();
            connection
                .execute(
                    "INSERT INTO settings_kv VALUES (?1,?2)",
                    params![SETTINGS_KEY, raw],
                )
                .unwrap();
            assert!(get_theme(&connection).is_err());
            assert!(set_theme(&connection, "dark").is_err());
            assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw));
        };
        for raw in ["{broken", "[]", "{}"] {
            assert_unchanged(raw);
        }
        let mut invalid_type = serde_json::to_value(AppSettings::default()).unwrap();
        invalid_type["theme"] = 42.into();
        assert_unchanged(&invalid_type.to_string());
        let mut unknown = serde_json::to_value(AppSettings::default()).unwrap();
        unknown["future_setting"] = serde_json::json!({ "keep": true });
        assert_unchanged(&unknown.to_string());
    }

    #[test]
    fn quality_level_defaults_to_high_without_a_saved_record() {
        let connection = database();
        assert_eq!(get_quality_level(&connection).unwrap(), "high");
        assert!(saved(&connection).unwrap().is_none());
    }

    #[test]
    fn first_quality_level_save_creates_a_complete_settings_record() {
        let connection = database();
        assert_eq!(set_quality_level(&connection, "mid").unwrap(), "mid");
        assert_eq!(get_quality_level(&connection).unwrap(), "mid");
        let settings = decode_saved_settings(&saved(&connection).unwrap().unwrap()).unwrap();
        assert_eq!(settings.quality_level, "mid");
        assert_eq!(settings.theme, AppSettings::default().theme);
        assert_eq!(settings.proxy_mode, AppSettings::default().proxy_mode);
    }

    #[test]
    fn quality_level_change_only_updates_quality_level_and_preserves_other_fields() {
        let connection = database();
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original["player_skin"] = "minimal".into();
        original["theme"] = "dark".into();
        original["quality_level"] = "high".into();
        original["danmaku_opacity"] = 0.42.into();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, original.to_string()],
            )
            .unwrap();

        assert_eq!(set_quality_level(&connection, "low").unwrap(), "low");

        let mut expected = original;
        expected["quality_level"] = "low".into();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&saved(&connection).unwrap().unwrap())
                .unwrap(),
            expected
        );
    }

    #[test]
    fn unrecognized_saved_quality_level_reads_as_high_without_changing_the_record() {
        let connection = database();
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original["quality_level"] = "ultra".into();
        let raw = original.to_string();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, raw],
            )
            .unwrap();

        assert_eq!(get_quality_level(&connection).unwrap(), "high");
        assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw.as_str()));
    }

    #[test]
    fn invalid_quality_level_never_changes_the_record() {
        for quality_level in ["", "HIGH", " high ", "ultra"] {
            let connection = database();
            let error = set_quality_level(&connection, quality_level).unwrap_err();
            assert_eq!(error.code(), "settings_invalid_quality_level");
            assert!(saved(&connection).unwrap().is_none());
        }

        let connection = database();
        let raw = serde_json::to_value(AppSettings::default())
            .unwrap()
            .to_string();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, raw],
            )
            .unwrap();
        assert!(set_quality_level(&connection, "ultra").is_err());
        assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw.as_str()));
    }

    #[test]
    fn video_author_blocks_preserve_legacy_ids_and_unrelated_settings() {
        let connection = database();
        assert!(get_blocked_video_authors(&connection).unwrap().is_empty());
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original["video_blocked_uploaders"] = serde_json::json!(["42"]);
        original["future_field"] = true.into();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1, ?2)",
                params![SETTINGS_KEY, original.to_string()],
            )
            .unwrap();
        let block = |site, id, name, blocked| {
            set_video_author_blocked(&connection, site, id, name, blocked)
        };
        assert_eq!(block("bilibili", " 42 ", "改名", true).unwrap().len(), 1);
        let both = block("acfun", "42", "同号作者", true).unwrap();
        assert_eq!(both.len(), 2);
        assert_eq!(both[0].name, "改名");
        assert_eq!(get_blocked_video_authors(&connection).unwrap(), both);
        assert_eq!(block("bilibili", "42", "", false).unwrap(), both[1..]);
        assert!(block("acfun", "42", "", false).unwrap().is_empty());
        let raw = saved(&connection).unwrap().unwrap();
        let value: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["future_field"], true);
        assert_eq!(value["video_blocked_uploader_names"], serde_json::json!({}));
        assert!(block("bilibili", "0", "", true).is_err());
        assert!(block("other", "42", "", true).is_err());
        assert_eq!(saved(&connection).unwrap().unwrap(), raw);
    }

    #[test]
    fn video_recommend_api_defaults_to_app_without_a_saved_record() {
        let connection = database();
        assert_eq!(get_video_recommend_api(&connection).unwrap(), "app");
        assert!(saved(&connection).unwrap().is_none());
    }

    #[test]
    fn first_video_recommend_api_save_creates_a_complete_settings_record() {
        let connection = database();
        assert_eq!(set_video_recommend_api(&connection, "web").unwrap(), "web");
        assert_eq!(get_video_recommend_api(&connection).unwrap(), "web");
        let settings = decode_saved_settings(&saved(&connection).unwrap().unwrap()).unwrap();
        assert_eq!(settings.video_recommend_api, VideoRecommendApi::Web);
        assert_eq!(settings.quality_level, AppSettings::default().quality_level);
        assert_eq!(settings.theme, AppSettings::default().theme);
    }

    #[test]
    fn video_recommend_api_change_only_updates_its_own_field() {
        let connection = database();
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original["video_recommend_api"] = "app".into();
        original["quality_level"] = "low".into();
        original["theme"] = "dark".into();
        original["danmaku_opacity"] = 0.42.into();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, original.to_string()],
            )
            .unwrap();

        assert_eq!(set_video_recommend_api(&connection, "web").unwrap(), "web");

        let mut expected = original;
        expected["video_recommend_api"] = "web".into();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&saved(&connection).unwrap().unwrap())
                .unwrap(),
            expected
        );
    }

    #[test]
    fn invalid_video_recommend_api_never_changes_the_record() {
        for api in ["", "App", " web ", "app_api", "web_api"] {
            let connection = database();
            let error = set_video_recommend_api(&connection, api).unwrap_err();
            assert_eq!(error.code(), "settings_invalid_video_recommend_api");
            assert!(saved(&connection).unwrap().is_none());
        }

        let connection = database();
        let raw = serde_json::to_value(AppSettings::default())
            .unwrap()
            .to_string();
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, raw],
            )
            .unwrap();
        assert!(set_video_recommend_api(&connection, "unknown").is_err());
        assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw.as_str()));
    }

    #[test]
    fn danmaku_appearance_defaults_and_first_save_creates_a_complete_record() {
        let connection = database();
        let defaults = AppSettings::default();
        assert_eq!(
            get_danmaku_appearance(&connection).unwrap(),
            DanmakuAppearance {
                opacity: defaults.danmaku_opacity,
                font_size: defaults.danmaku_font_size,
                speed: defaults.danmaku_speed,
                area: defaults.danmaku_area,
                font_stroke: defaults.danmaku_font_stroke,
            }
        );
        assert!(saved(&connection).unwrap().is_none());

        let appearance = DanmakuAppearance {
            opacity: 0.45,
            font_size: 26,
            speed: 140,
            area: 0.6,
            font_stroke: 0.5,
        };
        assert_eq!(
            set_danmaku_appearance(&connection, appearance).unwrap(),
            appearance
        );
        let settings = decode_saved_settings(&saved(&connection).unwrap().unwrap()).unwrap();
        assert_eq!(settings.danmaku_opacity, 0.45);
        assert_eq!(settings.danmaku_font_size, 26);
        assert_eq!(settings.danmaku_speed, 140);
        assert_eq!(settings.danmaku_area, 0.6);
        assert_eq!(settings.danmaku_font_stroke, 0.5);
        assert_eq!(settings.theme, defaults.theme);
    }

    #[test]
    fn danmaku_appearance_reads_legacy_values_and_preserves_other_and_unknown_fields() {
        let connection = database();
        let mut original = serde_json::to_value(AppSettings::default()).unwrap();
        original["theme"] = "dark".into();
        original["danmaku_opacity"] = 0.42.into();
        original["danmaku_font_size"] = 24.into();
        original["danmaku_speed"] = 120.into();
        original["danmaku_area"] = 0.35.into();
        original["danmaku_font_stroke"] = 0.26.into();
        original["future_setting"] = serde_json::json!({ "keep": true });
        connection
            .execute(
                "INSERT INTO settings_kv VALUES (?1,?2)",
                params![SETTINGS_KEY, original.to_string()],
            )
            .unwrap();

        assert_eq!(
            get_danmaku_appearance(&connection).unwrap(),
            DanmakuAppearance {
                opacity: 0.42,
                font_size: 24,
                speed: 120,
                area: 0.35,
                font_stroke: 0.5,
            }
        );

        set_danmaku_appearance(
            &connection,
            DanmakuAppearance {
                opacity: 0.5,
                font_size: 30,
                speed: 150,
                area: 0.5,
                font_stroke: 1.0,
            },
        )
        .unwrap();
        let updated =
            serde_json::from_str::<serde_json::Value>(&saved(&connection).unwrap().unwrap())
                .unwrap();
        assert_eq!(updated["danmaku_opacity"], 0.5);
        assert_eq!(updated["danmaku_font_size"], 30);
        assert_eq!(updated["danmaku_speed"], 150);
        assert_eq!(updated["danmaku_area"], 0.5);
        assert_eq!(updated["danmaku_font_stroke"], 1.0);
        assert_eq!(updated["theme"], "dark");
        assert_eq!(
            updated["future_setting"],
            serde_json::json!({ "keep": true })
        );
    }

    #[test]
    fn invalid_or_damaged_danmaku_appearance_never_changes_the_record() {
        let valid = DanmakuAppearance {
            opacity: 0.8,
            font_size: 20,
            speed: 100,
            area: 0.25,
            font_stroke: 0.5,
        };
        for appearance in [
            DanmakuAppearance {
                opacity: -0.1,
                ..valid
            },
            DanmakuAppearance {
                opacity: 1.1,
                ..valid
            },
            DanmakuAppearance {
                font_size: 11,
                ..valid
            },
            DanmakuAppearance {
                font_size: 37,
                ..valid
            },
            DanmakuAppearance { speed: 49, ..valid },
            DanmakuAppearance {
                speed: 201,
                ..valid
            },
            DanmakuAppearance {
                area: 0.09,
                ..valid
            },
            DanmakuAppearance {
                area: 1.01,
                ..valid
            },
            DanmakuAppearance {
                font_stroke: -0.1,
                ..valid
            },
            DanmakuAppearance {
                font_stroke: 1.6,
                ..valid
            },
            DanmakuAppearance {
                font_stroke: f32::NAN,
                ..valid
            },
            DanmakuAppearance {
                font_stroke: f32::INFINITY,
                ..valid
            },
        ] {
            let connection = database();
            let error = set_danmaku_appearance(&connection, appearance).unwrap_err();
            assert_eq!(error.code(), "settings_invalid_danmaku_appearance");
            assert!(saved(&connection).unwrap().is_none());
        }

        for raw in ["{broken", "[]", "{}"] {
            let connection = database();
            connection
                .execute(
                    "INSERT INTO settings_kv VALUES (?1,?2)",
                    params![SETTINGS_KEY, raw],
                )
                .unwrap();
            assert!(get_danmaku_appearance(&connection).is_err());
            assert!(set_danmaku_appearance(&connection, valid,).is_err());
            assert_eq!(saved(&connection).unwrap().as_deref(), Some(raw));
        }
    }
}
