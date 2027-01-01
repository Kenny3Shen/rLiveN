//! rLiveN 的 NSH 关注、直播、历史与设置桥。
//!
//! TSX 从 `rlive-native` 导入 `AnchorFollows`、`History` 等模块，读写
//! rLiveN 数据库中的主播关注、观看历史与设置。默认位置没有新库时，首次访问
//! 会尝试从唯一的旧版 rLive 库迁移。每次读写前校验版本与表结构。
//!
//! 默认查找 NSH 可执行文件目录、`%LOCALAPPDATA%\rLiveN`、
//! `%LOCALAPPDATA%\Programs\rLiveN`、`%ProgramFiles%\rLiveN` 和
//! `%APPDATA%\rliven`。多个候选同时存在时拒绝自动选择，避免跨库删除；
//! 开发或自定义安装可设置 `RLIVE_DB_PATH`（数据库文件）或 `RLIVE_DATA_DIR`
//! （包含 `rlive.db` 的目录）。首次成功解析后会固定该数据库，本次进程内的
//! 读取与删除不会再次扫描候选路径。

mod account;
#[cfg(target_os = "android")]
mod android_device;
mod app_storage;
mod bilibili_tv;
mod caption_translation;
mod chat;
mod chat_send;
mod danmaku_favorite;
mod danmaku_overlay;
mod device_levels;
mod diagnostics;
mod display_power;
mod douyu_checkin;
mod dub_audio;
mod follow;
mod images;
mod iptv;
mod live;
mod live_captions;
mod live_captions_audio;
#[cfg(target_os = "android")]
mod media3_video;
mod live_cast;
mod live_category_cache;
#[cfg(any(target_os = "android", windows, test))]
mod live_startup_cache;
#[cfg(windows)]
mod mpv;
mod network;
mod profile;
mod qr_package;
mod qr_scanner;
mod qr_transfer;
mod recording;
mod settings;
mod store;
mod types;
mod unicode;
#[cfg(any(windows, test))]
mod update_transport;
mod video;
mod video_download;
mod video_dubbing;
mod video_library;

use std::path::{Path, PathBuf};

use nsh_core::file_dialog::FileFilter;
use nsh_core::prelude::*;

pub use chat::{LiveChat, LiveChatBatch, LiveChatMessage, LiveChatSpan, LiveSuperChatInfo};
pub use danmaku_favorite::DanmakuFavoriteItem;
pub use device_levels::{DeviceLevels, SystemLevelsSnapshot};
pub use follow::{
    AnchorFollowItem, AnchorFollowLiveStarted, AnchorFollowRefreshStatus, AnchorFollows,
    AnchorTagItem,
};
pub use iptv::{
    Iptv, IptvChannel, IptvChannelAvailability, IptvChannelCheck, IptvFavoriteEntry,
    IptvFavoriteGroup, IptvFavoriteLibrary, PlaybackProtocol,
};
pub use live::{
    Live, LiveCategory, LiveDirectProtocol, LivePlaybackRoute, LivePreparedRoom, LiveRoomItem,
    LiveRoomPage, LiveRoomSession, LiveRoomSource, LiveSubCategory,
};
pub use live_captions::{LiveCaptionSnapshot, LiveCaptions};
pub(crate) use network::run_network;
pub use network::{close_media, open_media};
pub(crate) use rlive_live::http_client::client_for_route;
pub(crate) use settings::configured_proxy_route;
pub use settings::{
    BlockedVideoAuthor, DanmakuAppearance, DanmakuFilter, LiveCaptionPreferences,
    LiveSitePreferences, ProxySettings, StartupPreferences, VideoDubbingPreferences,
};
pub(crate) use store::{read_database, write_database};
pub use types::{
    DanmakuSendHistoryItem, HistoryItem, VideoFavoriteGroup, VideoFavoriteItem, VideoHistoryItem,
};

/// 原生窗口与现有安装共用的本机设置。
#[module]
pub struct Settings;

#[module]
impl Settings {
    #[doc = "读取首页偏好。传入 true 时不读磁盘推荐，由 getStartupRecommendations 并行加载。"]
    pub async fn get_startup_preferences(
        defer_recommendations: Option<bool>,
    ) -> Result<StartupPreferences, String> {
        run(move || {
            store::read(None, |connection| {
                settings::get_startup_preferences(
                    connection,
                    defer_recommendations.unwrap_or(false),
                )
            })
        })
        .await
    }

    #[doc = "只读取与指定平台和当前授权状态匹配的公开首页推荐。"]
    pub async fn get_startup_recommendations(site_id: String) -> Option<LiveRoomPage> {
        #[cfg(any(target_os = "android", windows))]
        {
            blocking(move || {
                let directory = live_startup_cache::directory().ok()?;
                live_startup_cache::load(&directory, &site_id, || {
                    store::read(None, live_startup_cache::allows_public_bilibili).unwrap_or(false)
                })
                .map(Into::into)
            })
            .await
            .ok()
            .flatten()
        }
        #[cfg(not(any(target_os = "android", windows)))]
        {
            let _ = site_id;
            None
        }
    }

    /// 为 NSH 0.9 的主题 token 恢复完整的字体回退列表。
    pub fn apply_theme_fonts(sans: String, mono: String, _cx: &mut ModuleCx) {
        use nsh_core::element::{FONT_MONO, FONT_SANS, set_tokens, tokens};

        let mut theme = (*tokens()).clone();
        theme.set_font(FONT_SANS, sans);
        theme.set_font(FONT_MONO, mono);
        set_tokens(theme);
    }

    /// 读取已配置的自定义频道列表地址。
    pub async fn get_iptv_custom_m3u_url() -> Result<Option<String>, String> {
        run(|| store::read(None, settings::get_custom_url)).await
    }

    /// 只更新自定义频道列表地址，空值表示清除。
    pub async fn set_iptv_custom_m3u_url(url: Option<String>) -> Result<(), String> {
        run(move || store::write(None, |connection| settings::set_custom_url(connection, url)))
            .await
    }

    /// 读取 IPTV 侧栏入口是否可见；没有数据库时默认可见。
    pub async fn get_iptv_entry_visible() -> Result<bool, String> {
        run(
            || match store::read(None, settings::get_iptv_entry_visible) {
                Err(error) if error.code() == "history_database_missing" => Ok(true),
                result => result,
            },
        )
        .await
    }

    /// 只写入 IPTV 入口偏好，返回保存后的可见状态。
    pub async fn set_iptv_entry_visible(visible: bool) -> Result<bool, String> {
        run(move || {
            store::write(None, |connection| {
                settings::set_iptv_entry_visible(connection, visible)
            })
        })
        .await
    }

    /// 读取视频侧栏入口偏好；新安装默认显示。
    pub async fn get_video_entry_visible() -> Result<bool, String> {
        run(
            || match store::read(None, settings::get_video_entry_visible) {
                Err(error) if error.code() == "history_database_missing" => Ok(true),
                result => result,
            },
        )
        .await
    }

    /// 保存视频入口偏好，不影响 IPTV 和旧版的其他设置。
    pub async fn set_video_entry_visible(visible: bool) -> Result<bool, String> {
        run(move || {
            store::write(None, |connection| {
                settings::set_video_entry_visible(connection, visible)
            })
        })
        .await
    }

    /// 读取网络代理模式与已保存的自定义代理地址。
    pub async fn get_proxy_settings() -> Result<ProxySettings, String> {
        run(|| store::read(None, settings::get_proxy_settings)).await
    }

    /// 更新网络代理模式；只有 `custom` 会采用并校验传入地址。
    pub async fn set_proxy_settings(mode: String, address: Option<String>) -> Result<(), String> {
        run(move || {
            store::write(None, |connection| {
                settings::set_proxy_settings(connection, &mode, address)
            })
        })
        .await
    }

    /// 读取 GitHub 连接失败后首选的加速代理，关闭时返回 `off`。
    pub async fn get_github_proxy() -> Result<String, String> {
        run(|| {
            Ok(settings::configured_preserved_settings()?
                .github_proxy
                .name()
                .to_owned())
        })
        .await
    }

    /// 设置 GitHub 加速代理：`gh-proxy.com`、`gh-proxy.org` 或 `off`。
    pub async fn set_github_proxy(value: String) -> Result<(), String> {
        run(move || {
            store::write_or_create(|connection| settings::set_github_proxy(connection, &value))
        })
        .await
    }

    /// 读取当前主题模式：`system`、`light` 或 `dark`；无法识别时按 `system` 返回。
    pub async fn get_theme() -> Result<String, String> {
        run(|| store::read(None, settings::get_theme)).await
    }

    /// 读取首次进房使用的画质偏好：`high`、`mid` 或 `low`；无法识别时按 `high` 返回。
    pub async fn get_quality_level() -> Result<String, String> {
        run(|| store::read(None, settings::get_quality_level)).await
    }

    /// 读取视频推荐使用的平台接口：`app` 或 `web`，未保存时默认 `app`。
    pub async fn get_video_recommend_api() -> Result<String, String> {
        run(|| match store::read(None, settings::get_video_recommend_api) {
            Err(error) if error.code() == "history_database_missing" => Ok("app".to_owned()),
            result => result,
        })
        .await
    }

    #[doc = "读取本机已屏蔽的 UP 主，未建库时返回空名单。"]
    pub async fn get_blocked_video_authors() -> Result<Vec<BlockedVideoAuthor>, String> {
        run(
            || match store::read(None, settings::get_blocked_video_authors) {
                Err(error) if error.code() == "history_database_missing" => Ok(Vec::new()),
                result => result,
            },
        )
        .await
    }

    #[doc = "按平台和作者 ID 屏蔽或解除屏蔽，返回保存后的名单。"]
    pub async fn set_video_author_blocked(
        platform: String,
        author_id: String,
        name: String,
        blocked: bool,
    ) -> Result<Vec<BlockedVideoAuthor>, String> {
        run(move || {
            store::write_or_create(|connection| {
                settings::set_video_author_blocked(
                    connection, &platform, &author_id, &name, blocked,
                )
            })
        })
        .await
    }

    /// 读取浏览页直播卡片悬停预览开关；旧库缺少字段或数据库时默认开启。
    pub async fn get_room_card_preview_enabled() -> Result<bool, String> {
        run(
            || match store::read(None, settings::get_room_card_preview_enabled) {
                Err(error) if error.code() == "history_database_missing" => Ok(true),
                result => result,
            },
        )
        .await
    }

    /// 只更新旧库的卡片预览开关，保留其他字段并返回保存后的状态。
    pub async fn set_room_card_preview_enabled(enabled: bool) -> Result<bool, String> {
        run(move || {
            store::write(None, |connection| {
                settings::set_room_card_preview_enabled(connection, enabled)
            })
        })
        .await
    }

    /// 读取直播间预取开关；旧库缺少字段或数据库时默认开启。
    pub async fn get_live_room_prefetch_enabled() -> Result<bool, String> {
        run(
            || match store::read(None, settings::get_live_room_prefetch_enabled) {
                Err(error) if error.code() == "history_database_missing" => Ok(true),
                result => result,
            },
        )
        .await
    }

    /// 只更新直播间预取开关，保留其他字段并返回保存后的状态。
    pub async fn set_live_room_prefetch_enabled(enabled: bool) -> Result<bool, String> {
        run(move || {
            store::write(None, |connection| {
                settings::set_live_room_prefetch_enabled(connection, enabled)
            })
        })
        .await
    }

    /// 读取飘屏外观；没有数据库时返回默认值。
    pub async fn get_danmaku_appearance() -> Result<DanmakuAppearance, String> {
        run(|| match store::read(None, settings::get_danmaku_appearance) {
            Err(error) if error.code() == "history_database_missing" => {
                Ok(settings::default_danmaku_appearance())
            }
            result => result,
        })
        .await
    }

    /// 更新直播飘屏外观；五项都在旧版支持范围内时才写入。
    pub async fn set_danmaku_appearance(
        opacity: f32,
        font_size: u32,
        speed: u32,
        area: f32,
        font_stroke: f32,
    ) -> Result<DanmakuAppearance, String> {
        run(move || {
            store::write(None, |connection| {
                settings::set_danmaku_appearance(
                    connection,
                    DanmakuAppearance {
                        opacity,
                        font_size,
                        speed,
                        area,
                        font_stroke,
                    },
                )
            })
        })
        .await
    }

    /// 读取本地消息过滤；没有数据库时返回默认值，不创建数据库。
    pub async fn get_danmaku_filter() -> Result<DanmakuFilter, String> {
        run(|| match store::read(None, settings::get_danmaku_filter) {
            Err(error) if error.code() == "history_database_missing" => {
                Ok(DanmakuFilter::default())
            }
            result => result,
        })
        .await
    }

    /// 更新旧版共用的消息过滤和重复合并窗口，不修改其他设置。
    pub async fn set_danmaku_filter(filter: DanmakuFilter) -> Result<DanmakuFilter, String> {
        run(move || {
            store::write(None, |connection| {
                settings::set_danmaku_filter(connection, filter)
            })
        })
        .await
    }

    /// 读取直播字幕的识别与展示偏好；没有数据库时返回默认值，不创建数据库。
    pub async fn get_live_caption_preferences() -> Result<LiveCaptionPreferences, String> {
        run(
            || match store::read(None, settings::get_live_caption_preferences) {
                Err(error) if error.code() == "history_database_missing" => {
                    Ok(LiveCaptionPreferences::default())
                }
                result => result,
            },
        )
        .await
    }

    /// 规范化并保存直播字幕偏好；不准备模型，下次开始字幕时生效。
    pub async fn set_live_caption_preferences(
        preferences: LiveCaptionPreferences,
    ) -> Result<LiveCaptionPreferences, String> {
        run(move || {
            store::write(None, |connection| {
                settings::set_live_caption_preferences(connection, preferences)
            })
        })
        .await
    }

    /// 读取 AI 配音音色、音量与自动翻译偏好；没有数据库时返回默认值，不创建数据库。
    pub async fn get_video_dubbing_preferences() -> Result<VideoDubbingPreferences, String> {
        run(
            || match store::read(None, settings::get_video_dubbing_preferences) {
                Err(error) if error.code() == "history_database_missing" => {
                    Ok(VideoDubbingPreferences::default())
                }
                result => result,
            },
        )
        .await
    }

    /// 规范化并保存 AI 配音偏好，不覆盖数据库中的其他设置。
    pub async fn set_video_dubbing_preferences(
        preferences: VideoDubbingPreferences,
    ) -> Result<VideoDubbingPreferences, String> {
        run(move || {
            store::write_or_create(|connection| {
                settings::set_video_dubbing_preferences(connection, preferences)
            })
        })
        .await
    }

    /// 从消息行屏蔽一个昵称，保留数据库中的其他设置。
    pub async fn block_danmaku_user(user_name: String) -> Result<DanmakuFilter, String> {
        run(move || {
            store::write(None, |connection| {
                settings::block_danmaku_user(connection, &user_name)
            })
        })
        .await
    }

    /// 读取从发现页与房间导航中隐藏的平台 id。
    pub async fn get_disabled_site_ids() -> Result<Vec<String>, String> {
        run(|| store::read(None, settings::get_disabled_site_ids)).await
    }

    /// 读取是否发送所有直播关注的开播通知；旧设置缺少该字段时按关闭处理。
    pub async fn get_live_start_notifications_enabled() -> Result<bool, String> {
        run(|| store::read(None, settings::get_live_start_notifications_enabled)).await
    }

    /// 只更新开播通知开关，保留同一设置记录中的其它字段和未知字段。
    pub async fn set_live_start_notifications_enabled(enabled: bool) -> Result<(), String> {
        run(move || {
            store::write(None, |connection| {
                // 与关注刷新收尾使用同一短临界区，避免设置已落库但 tracker
                // 仍按旧开关推进；这里不涉及网络等待。
                let _tracker = follow::lock_tracker_sync();
                let changed = settings::set_live_start_notifications_enabled(connection, enabled)?;
                if changed {
                    follow::follow_notifications()
                        .reset_notifications_setting(enabled)
                        .map_err(|error| {
                            rlive_history::HistoryError::new(error.code(), error.message())
                        })?;
                }
                Ok(())
            })
        })
        .await
    }

    /// 读取直播大厅的默认平台与停用列表。
    pub async fn get_live_site_preferences() -> Result<LiveSitePreferences, String> {
        run(|| store::read(None, settings::get_live_site_preferences)).await
    }

    /// 保存用户在大厅选择的已启用平台。
    pub async fn set_default_live_site(site_id: String) -> Result<(), String> {
        run(move || {
            store::write(None, |connection| {
                settings::set_default_live_site(connection, &site_id)
            })
        })
        .await
    }

    /// 启用或停用直播平台，并返回规范化后的停用平台 id 列表。
    pub async fn set_site_enabled(site_id: String, enabled: bool) -> Result<Vec<String>, String> {
        run(move || {
            store::write(None, |connection| {
                settings::set_site_enabled(connection, &site_id, enabled)
            })
        })
        .await
    }

    /// 更新主题模式；只接受 `system`、`light` 或 `dark`。
    pub async fn set_theme(theme: String) -> Result<(), String> {
        run(move || store::write(None, |connection| settings::set_theme(connection, &theme))).await
    }

    /// 更新首次进房使用的画质偏好；只接受 `high`、`mid` 或 `low`，返回持久化的规范值。
    pub async fn set_quality_level(quality_level: String) -> Result<String, String> {
        run(move || {
            store::write(None, |connection| {
                settings::set_quality_level(connection, &quality_level)
            })
        })
        .await
    }

    /// 更新视频推荐接口；只接受 `app` 或 `web`，返回持久化的规范值。
    pub async fn set_video_recommend_api(api: String) -> Result<String, String> {
        run(move || store::write_or_create(|connection| settings::set_video_recommend_api(connection, &api)))
        .await
    }
}

/// rLive 本机历史的读取与删除。
#[module]
pub struct History;

#[module]
impl History {
    /// 返回直播观看历史；`siteId` 为空时返回全部平台。
    pub async fn history_list(site_id: Option<String>) -> Result<Vec<HistoryItem>, String> {
        run(move || store::history_list(None, site_id.as_deref())).await
    }

    /// 记录一次已打开的直播间，与旧版按平台和房间号共用同一条历史。
    pub async fn history_add(item: HistoryItem) -> Result<(), String> {
        run(move || {
            store::write(None, |connection| {
                rlive_history::live::upsert(connection, item.into())
            })
        })
        .await
    }

    /// 删除一条直播观看历史。
    pub async fn history_remove(site_id: String, room_id: String) -> Result<(), String> {
        run(move || store::history_remove(None, &site_id, &room_id)).await
    }

    /// 清空全部直播观看历史，保留视频和弹幕发送历史。
    pub async fn history_clear() -> Result<(), String> {
        run(move || store::history_clear(None)).await
    }

    /// 返回视频观看历史，按最近观看时间倒序。
    pub async fn video_history_list() -> Result<Vec<VideoHistoryItem>, String> {
        run(move || store::video_history_list(None)).await
    }

    /// 删除一条视频观看历史。
    pub async fn video_history_remove(kind: String, oid: String) -> Result<(), String> {
        run(move || store::video_history_remove(None, &kind, &oid)).await
    }

    /// 清空全部视频观看历史，保留直播和弹幕发送历史。
    pub async fn video_history_clear() -> Result<(), String> {
        run(move || store::video_history_clear(None)).await
    }

    /// 返回所有平台已确认发送的弹幕，最新的在前。
    pub async fn danmaku_send_history_list_all() -> Result<Vec<DanmakuSendHistoryItem>, String> {
        run(move || store::danmaku_send_history_list_all(None)).await
    }

    /// 返回某平台已确认发送的弹幕，最新的在前。
    pub async fn danmaku_send_history_list(
        site_id: String,
    ) -> Result<Vec<DanmakuSendHistoryItem>, String> {
        run(move || store::danmaku_send_history_list(None, &site_id)).await
    }

    /// 清空某平台的已发送弹幕历史，保留其他平台。
    pub async fn danmaku_send_history_clear(site_id: String) -> Result<(), String> {
        run(move || store::danmaku_send_history_clear(None, &site_id)).await
    }

    /// 清空所有平台的已发送弹幕历史。
    pub async fn danmaku_send_history_clear_all() -> Result<(), String> {
        run(move || store::danmaku_send_history_clear_all(None)).await
    }
}

/// rLive 本机数据库的安全创建与导入入口。
#[module]
pub struct Database;

#[module]
impl Database {
    /// 返回可以安全创建新数据库的绝对路径；已有数据库或路径不安全时返回 `null`。
    pub async fn creation_target() -> Result<Option<String>, String> {
        run(|| Ok(store::creation_target().and_then(|path| path.to_str().map(str::to_owned)))).await
    }

    /// 在重新计算且与 `expectedPath` 一致的位置创建完整数据库；已存在时拒绝。
    pub async fn create(expected_path: String) -> Result<(), String> {
        run(move || store::create_database(Path::new(&expected_path))).await
    }

    /// 选择旧版 rLive 数据库。已有本机库时先确认覆盖，取消返回 `null`，成功返回记录数。
    pub async fn import_rlive_database() -> Result<Option<u64>, String> {
        let Some(path) = file_dialog()
            .title("导入 rLive 数据库")
            .filter(FileFilter::new("rLive 数据库", ["db"]))
            .open_file()
            .await
            .map_err(|_| "无法打开系统文件对话框。".to_owned())?
        else {
            return Ok(None);
        };
        let import = blocking(move || store::import_rlive_database(path))
            .await
            .map_err(|_| "数据库导入任务未完成，请重试。".to_owned())?
            .map_err(|error| error.message().to_owned())?;
        let replacement = match import {
            store::DatabaseImport::Created(rows) => return Ok(Some(rows)),
            store::DatabaseImport::Confirm(replacement) => replacement,
        };
        let answer = nsh_core::element::dialog(database_overwrite_dialog()).await;
        if answer.index != 1 {
            return Ok(None);
        }
        blocking(move || replacement.confirm())
            .await
            .map_err(|_| "数据库覆盖任务未完成，请重试。".to_owned())?
            .map(Some)
            .map_err(|error| error.message().to_owned())
    }
}

fn database_overwrite_dialog() -> AlertDialogRequest {
    use nsh_core::element::{DialogButton, DialogButtonStyle};
    AlertDialogRequest {
        id: 0,
        title: Some("覆盖现有 rLiveN 数据库？".into()),
        message: Some(
            "导入会用所选文件中的数据替换当前的关注、历史、设置和账号授权等记录。此操作无法撤销。"
                .into(),
        ),
        buttons: vec![
            DialogButton {
                text: "取消".into(),
                style: DialogButtonStyle::Cancel,
            },
            DialogButton {
                text: "覆盖".into(),
                style: DialogButtonStyle::Destructive,
            },
        ],
        cancelable: true,
        sheet: false,
        input: None,
    }
}

async fn run<T, F>(task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> rlive_history::Result<T> + Send + 'static,
{
    blocking(task)
        .await
        .map_err(|error| format!("history_runtime_error: {error}"))?
        .map_err(|error| error.to_string())
}

fn native_data_directory(default: &str, isolated: &str) -> Result<PathBuf, String> {
    #[cfg(target_os = "android")]
    {
        let _ = default;
        return Ok(app_storage::data_directory()?.join(isolated));
    }
    #[cfg(not(target_os = "android"))]
    {
        let path = match std::env::var_os(rlive_history::DATA_DIR_ENV) {
            Some(directory) => PathBuf::from(directory).join(isolated),
            None => PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default())
                .join("com.shenss.rliven")
                .join(default),
        };
        if path.is_absolute() {
            Ok(path)
        } else {
            Err("应用数据目录必须是绝对路径。".into())
        }
    }
}

fn native_cache_directory(default: &str, isolated: &str) -> Result<PathBuf, String> {
    #[cfg(target_os = "android")]
    {
        let _ = default;
        Ok(app_storage::cache_directory()?.join(isolated))
    }
    #[cfg(not(target_os = "android"))]
    {
        native_data_directory(default, isolated)
    }
}

/// 本 crate 导出给 TSX 的 UI 集。
#[native_module("rlive-native")]
fn native(registry: &mut Registry) {
    #[cfg(any(windows, test))]
    nsh_core::runtime::set_updater_transport(update_transport::get);
    registry.module::<account::Accounts>();
    registry.module::<app_storage::AppStorage>();
    registry.module::<bilibili_tv::BilibiliTv>();
    registry.module::<douyu_checkin::DouyuCheckin>();
    registry.module::<danmaku_favorite::DanmakuFavorites>();
    registry.module::<danmaku_overlay::DanmakuDisplay>();
    registry.module::<diagnostics::AppDiagnostics>();
    registry.module::<device_levels::DeviceLevels>();
    registry.module::<display_power::DisplayPower>();
    registry.module::<AnchorFollows>();
    registry.module::<Database>();
    registry.module::<History>();
    registry.module::<video_library::VideoLibrary>();
    registry.module::<video_download::VideoDownloads>();
    registry.module::<images::ImageCache>();
    registry.module::<Iptv>();
    registry.module::<profile::Profile>();
    registry.module::<qr_transfer::ProfileQr>();
    registry.module::<recording::Recording>();
    registry.module::<Settings>();
    registry.module::<Live>();
    registry.module::<LiveCaptions>();
    registry.module::<live_cast::LiveCast>();
    registry.module::<LiveChat>();
    registry.module::<chat_send::LiveDanmakuSend>();
    registry.module::<unicode::Unicode>();
    registry.module::<video::Video>();
    registry.module::<video_dubbing::VideoDubbing>();
}

#[cfg(target_os = "android")]
#[native_components(android)]
fn native_components(components: &nsh::Components) {
    media3_video::register(components);
    danmaku_overlay::android::register(components);
}

#[cfg(windows)]
#[native_components(windows)]
fn windows_components(components: &nsh_platform_windows::Components) {
    mpv::register(components);
    danmaku_overlay::windows::register(components);
}
