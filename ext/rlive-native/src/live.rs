use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use nsh_core::prelude::*;
use reqwest::{Url, header::HeaderMap};
use rlive_live::error::AppError;
use rlive_live::http_client::build_no_redirect_client;
use rlive_live::models::live::{
    LiveCategory as SiteCategory, LivePlayQuality, LiveRoomDetail,
    LiveSubCategory as SiteSubCategory, PlayUrl, PlaybackProtocol, RoomListPage, SiteId,
};
use rlive_live::sites::{
    acfun::{AcfunFlvRecovery, AcfunSite},
    bilibili::BilibiliSite,
    douyin::DouyinSite,
    douyu::DouyuSite,
    huya::{HuyaFlvRecovery, HuyaSite},
    traits::LiveSite,
    twitch::TwitchSite,
    youtube::YoutubeSite,
};
use rlive_settings::proxy::ProxyRoute;
use rlive_stream_proxy::{FlvStartPolicy, FlvStartupEvent, MediaFormat};
use sha2::{Digest, Sha256};
use tokio::task::JoinHandle;

use crate::account::configured_site_session;
use crate::bilibili_tv;
use crate::network::{RELAY, media_client, spawn_network};
use crate::settings::normalize_saved_quality_level;
use crate::{client_for_route, close_media, configured_proxy_route, run_network};

pub(crate) mod direct;

const PREPARED_ROOM_TTL: Duration = Duration::from_secs(30);
const MAX_PREPARED_ROOMS: usize = 8;

static NEXT_PREPARED_TOKEN: AtomicU64 = AtomicU64::new(1);
static PREPARED_ROOMS: LazyLock<Mutex<PreparedRooms>> =
    LazyLock::new(|| Mutex::new(PreparedRooms::default()));

/// 列表或房间页可直接展示的直播信息。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LiveRoomItem {
    pub room_id: String,
    pub title: String,
    pub user_name: String,
    pub user_avatar: Option<String>,
    pub cover: String,
    pub online: i64,
    pub live_status: Option<bool>,
    /// 详情接口给出的公开房间地址；列表结果可能缺省。
    pub room_url: Option<String>,
}

impl From<rlive_live::models::live::LiveRoomItem> for LiveRoomItem {
    fn from(item: rlive_live::models::live::LiveRoomItem) -> Self {
        Self {
            room_id: item.room_id,
            title: item.title,
            user_name: item.user_name,
            user_avatar: None,
            cover: item.cover,
            online: item.online,
            live_status: item.live_status,
            room_url: None,
        }
    }
}

impl From<&LiveRoomDetail> for LiveRoomItem {
    fn from(room: &LiveRoomDetail) -> Self {
        Self {
            room_id: room.room_id.clone(),
            title: room.title.clone(),
            user_name: room.user_name.clone(),
            user_avatar: (!room.user_avatar.is_empty()).then(|| room.user_avatar.clone()),
            cover: room.cover.clone(),
            online: room.online,
            live_status: Some(room.status),
            room_url: public_room_url(&room.site_id, &room.url),
        }
    }
}

/// 当前结果页与上游给出的翻页状态。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LiveRoomPage {
    pub items: Vec<LiveRoomItem>,
    pub has_more: bool,
}

impl From<RoomListPage> for LiveRoomPage {
    fn from(page: RoomListPage) -> Self {
        Self {
            items: page.items.into_iter().map(LiveRoomItem::from).collect(),
            has_more: page.has_more,
        }
    }
}

/// 平台的一级分类及其下的二级分类。
#[derive(JsObject)]
pub struct LiveCategory {
    pub id: String,
    pub name: String,
    pub children: Vec<LiveSubCategory>,
}

/// 可直接传给 `category_rooms` 的二级分类。
///
/// `id == "0"` 是旧版与共享站点客户端约定的「全部X」聚合哨兵，真正聚合的父分区
/// 由 `parent_id` 指定。合成该条目由 UI 负责，桥接层只原样传递。
#[derive(JsObject)]
pub struct LiveSubCategory {
    pub id: String,
    pub name: String,
    pub parent_id: String,
    /// 平台提供的分类图地址，聚合项或无图分类为空。
    pub pic: Option<String>,
}

/// 一条可在本机播放的线路。
///
/// `id` 不含上游地址、查询串或请求头，可在重新解析后继续用来定位同一条线路。
#[derive(JsObject)]
pub struct LiveRoomSource {
    pub id: String,
    pub label: String,
    pub protocol: Option<LiveDirectProtocol>,
    pub hls_format: Option<LiveHlsFormat>,
    pub flv_direct: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum LiveHlsFormat {
    Ts,
    Fmp4,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum LiveDirectProtocol {
    Flv,
    Hls,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum LivePlaybackRoute {
    PreferDirect,
    DirectHls,
    SwitchDirect,
    RelayHls,
    Relay,
}

/// 房间详情与本机播放会话，不包含上游播放地址、请求头或站点负载。
#[derive(JsObject)]
pub struct LiveRoomSession {
    pub room: LiveRoomItem,
    /// 当前站点公开房间页；只取自房间详情，不包含播放地址或签名参数。
    pub room_url: Option<String>,
    /// 在播房间的公开弹幕标识。YouTube 使用当场直播的视频 ID，而不是频道 ID。
    pub chat_room_id: Option<String>,
    /// 当前直播场次开始的 Unix 毫秒时间戳；未开播或平台未提供时为空。
    pub live_started_at: Option<i64>,
    pub qualities: Vec<String>,
    pub selected_quality: Option<String>,
    pub sources: Vec<LiveRoomSource>,
    pub selected_source_id: Option<String>,
    pub playback_url: Option<String>,
    pub can_copy_playback_url: bool,
    pub direct_protocol: Option<LiveDirectProtocol>,
    pub direct_hls_source_pinned: Option<bool>,
    pub retry_direct_on_quality: Option<bool>,
    pub hls_source_id: Option<String>,
    pub startup_fallback: Option<bool>,
    pub prefer_fmp4: Option<bool>,
    pub hls_watchdog: Option<bool>,
}

/// 两阶段进房的第一阶段结果。
///
/// `playback_token` 只对应 Rust 进程内暂存的房间详情和播放上下文；上游地址、
/// 请求头和站点负载都不会跨越 IPC。未开播房间不返回 token。
#[derive(JsObject)]
pub struct LivePreparedRoom {
    pub room: LiveRoomItem,
    pub room_url: Option<String>,
    pub chat_room_id: Option<String>,
    /// 当前直播场次开始的 Unix 毫秒时间戳；未开播或平台未提供时为空。
    pub live_started_at: Option<i64>,
    pub playback_token: Option<String>,
}

impl From<SiteCategory> for LiveCategory {
    fn from(category: SiteCategory) -> Self {
        Self {
            id: category.id,
            name: category.name,
            children: category.children.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<SiteSubCategory> for LiveSubCategory {
    fn from(category: SiteSubCategory) -> Self {
        Self {
            id: category.id,
            name: category.name,
            parent_id: category.parent_id,
            pic: category.pic,
        }
    }
}

impl From<LiveSubCategory> for SiteSubCategory {
    fn from(category: LiveSubCategory) -> Self {
        Self {
            id: category.id,
            name: category.name,
            parent_id: category.parent_id,
            pic: category.pic,
        }
    }
}

/// 原生直播大厅和房间。
#[module]
pub struct Live;

#[module]
impl Live {
    /// 返回平台的公开直播分类树。
    ///
    /// 与旧版一致，多父分区平台的「全部X」聚合项由 UI 合成：条目使用 `id` "0"，
    /// 并把 `parentId` 设为父分区 id。桥接层不额外添加分类项。
    pub async fn categories(site_id: String) -> Result<Vec<LiveCategory>, String> {
        run_network(async move {
            let site = SiteId::from_str_loose(&site_id).ok_or("该平台尚未接入原生直播")?;
            let directory = crate::native_cache_directory("cache", "nsh-cache").ok();
            let categories = crate::live_category_cache::load_or_fetch(directory, &site, async {
                let route = current_route()?;
                let provider = resolve_site(&site_id, &route)?;
                provider
                    .site()
                    .get_categories()
                    .await
                    .map_err(|error| site_error(error, "加载直播分类"))
            })
            .await?;
            Ok(categories.into_iter().map(LiveCategory::from).collect())
        })
        .await
    }

    /// 读取某个二级分类下的公开直播；`id` 为 "0" 时按 `parentId` 聚合。
    pub async fn category_rooms(
        site_id: String,
        category: LiveSubCategory,
        page: u32,
    ) -> Result<LiveRoomPage, String> {
        run_network(async move {
            let route = current_route()?;
            let provider = resolve_site(&site_id, &route)?;
            let page = page.max(1);
            provider
                .site()
                .get_category_rooms(&category.into(), page)
                .await
                .map(LiveRoomPage::from)
                .map_err(|error| site_error(error, "加载分类直播"))
        })
        .await
    }

    /// 读取直播推荐；B 站可使用 TV 授权，搜索始终走公开接口。
    pub async fn browse(
        site_id: String,
        page: u32,
        keyword: Option<String>,
    ) -> Result<LiveRoomPage, String> {
        let page = page.max(1);
        if SiteId::from_str_loose(&site_id) == Some(SiteId::Bilibili)
            && keyword
                .as_deref()
                .is_none_or(|keyword| keyword.trim().is_empty())
            && let Some(rooms) = bilibili_tv::live_recommendations(page).await
        {
            return Ok(rooms.into());
        }
        run_network(async move {
            let route = current_route()?;
            let provider = resolve_site(&site_id, &route)?;
            let site = provider.site();
            let keyword = keyword.as_deref().map(str::trim).unwrap_or_default();
            if keyword.is_empty() {
                let result = site.get_recommend_rooms(page).await;
                #[cfg(any(target_os = "android", windows))]
                if page == 1
                    && let Ok(rooms) = &result
                    && let Some(site) = SiteId::from_str_loose(&site_id)
                    && let Ok(directory) = crate::live_startup_cache::directory()
                {
                    crate::live_startup_cache::save_background(directory, site, rooms.clone());
                }
                result
            } else {
                site.search_rooms(keyword, page).await
            }
            .map(LiveRoomPage::from)
            .map_err(|error| site_error(error, "加载直播列表"))
        })
        .await
    }

    /// 获取房间详情、可选画质、线路与播放入口；未开播时只返回详情。
    ///
    /// 指定线路时优先匹配稳定 ID。手动切线传入原菜单，允许同格式 CDN 轮换。
    pub async fn open_room(
        site_id: String,
        room_id: String,
        quality: Option<String>,
        source_id: Option<String>,
        prefer_fmp4: Option<bool>,
        route: Option<LivePlaybackRoute>,
        source_menu: Option<Vec<LiveRoomSource>>,
    ) -> Result<LiveRoomSession, String> {
        let room_id = room_id.trim().to_owned();
        if room_id.is_empty() {
            return Err("请输入直播间地址或频道标识".into());
        }
        let requested_source_id = source_id
            .map(|id| id.trim().to_owned())
            .filter(|id| !id.is_empty());
        let config = configured_room_playback(&site_id, RoomPlaybackMode::Room).await?;
        run_network(async move {
            let route = if SiteId::from_str_loose(&site_id) == Some(SiteId::Bilibili) {
                LivePlaybackRoute::for_room(
                    route,
                    direct::supports_platform(),
                    quality.as_deref(),
                    requested_source_id.as_deref(),
                )
            } else {
                route.filter(|route| {
                    direct::supports_platform()
                        && match route {
                            LivePlaybackRoute::PreferDirect | LivePlaybackRoute::Relay => true,
                            LivePlaybackRoute::SwitchDirect => {
                                quality.is_some()
                                    && requested_source_id.is_some()
                                    && source_menu.is_some()
                            }
                            LivePlaybackRoute::DirectHls => {
                                site_id == "douyin"
                                    && quality.is_some()
                                    && requested_source_id.is_some()
                            }
                            _ => false,
                        }
                })
            };
            let prepared =
                resolve_room_playback(&site_id, &room_id, config, RoomDetailMode::Playback(route))
                    .await?;
            build_room_session(
                &prepared,
                RoomPlaybackMode::Room,
                quality.as_deref(),
                requested_source_id.as_deref(),
                PreparedSourcePreference::for_quality(
                    prepared.provider.is_direct_bilibili(),
                    requested_source_id.as_deref(),
                    prefer_fmp4,
                ),
                route,
                source_menu.as_deref(),
            )
            .await
        })
        .await
    }

    /// 为浏览页卡片悬停预览打开匿名、静音的本机播放会话。
    ///
    /// 与正式进房共用详情解析与中继流程，但固定使用旧版 `low` 画质偏好，
    /// 不读取已保存的全局画质。未开播、没有可用画质或可播放线路时返回
    /// `null`；调用方仍通过 `close_room` 释放成功创建的中继。
    pub async fn open_room_preview(
        site_id: String,
        room_id: String,
    ) -> Result<Option<String>, String> {
        let room_id = room_id.trim().to_owned();
        if room_id.is_empty() {
            return Ok(None);
        }
        let config = configured_room_playback(&site_id, RoomPlaybackMode::Preview).await?;
        run_network(async move {
            let prepared =
                resolve_room_playback(&site_id, &room_id, config, RoomDetailMode::Playback(None))
                    .await?;
            let session = build_room_session(
                &prepared,
                RoomPlaybackMode::Preview,
                None,
                None,
                None,
                None,
                None,
            )
            .await?;
            Ok(session.playback_url)
        })
        .await
    }

    /// 只查询房间公开详情并返回规范化后的直播条目。
    ///
    /// 只读代理设置，不签发准备凭据、不建立中继；房号和开播状态由平台提供。
    pub async fn lookup_room(site_id: String, room_id: String) -> Result<LiveRoomItem, String> {
        let site_id = site_id.trim().to_owned();
        if site_id.is_empty() {
            return Err("请选择直播平台".into());
        }
        let room_id = room_id.trim().to_owned();
        if room_id.is_empty() {
            return Err("请输入直播间地址或频道标识".into());
        }
        run_network(async move {
            let route = current_route()?;
            let provider = resolve_site(&site_id, &route)?;
            let detail = match &provider {
                Provider::Acfun(site) => site.get_room_metadata(&room_id).await,
                _ => provider.site().get_room_detail(&room_id).await,
            }
            .map_err(|error| site_error(error, "查询直播间"))?;
            if detail.room_id.trim().is_empty()
                || (detail.title.trim().is_empty() && detail.user_name.trim().is_empty())
            {
                return Err("平台未返回有效的直播间信息".into());
            }
            Ok((&detail).into())
        })
        .await
    }

    /// 只读取房间详情并为在播房间签发短期一次性的播放凭据。
    ///
    /// 在播房间会在后台解析默认画质和候选线路，但不建立本机中继或请求媒体分片。
    /// AcFun 使用公开房间资料，避免 `startPlay` 故障阻塞房间展示。
    pub async fn prepare_room(
        site_id: String,
        room_id: String,
    ) -> Result<LivePreparedRoom, String> {
        let room_id = room_id.trim().to_owned();
        if room_id.is_empty() {
            return Err("请输入直播间地址或频道标识".into());
        }
        let config = configured_room_playback(&site_id, RoomPlaybackMode::Room).await?;
        run_network(async move {
            let prepared =
                resolve_room_playback(&site_id, &room_id, config, RoomDetailMode::AcfunMetadata)
                    .await?;
            let detail = &prepared.detail;
            let room = detail.into();
            let room_url = public_room_url(&detail.site_id, &detail.url);
            let chat_room_id = chat_room_id(detail);
            let live_started_at = live_started_at(detail);
            let playback_token = detail.status.then(|| {
                let resolution = spawn_network({
                    let prepared = prepared.clone();
                    async move {
                        tokio::time::timeout(
                            PREPARED_ROOM_TTL,
                            resolve_room_playback_sources(
                                &prepared,
                                None,
                                Some(LivePlaybackRoute::PreferDirect),
                            ),
                        )
                        .await
                        .map_err(|_| "进房准备已过期，请重新进入直播间".to_owned())?
                    }
                })
                .ok();
                prepared_rooms().store(prepared, resolution, Instant::now())
            });
            Ok(LivePreparedRoom {
                room,
                room_url,
                chat_room_id,
                live_started_at,
                playback_token,
            })
        })
        .await
    }

    /// 消费准备阶段的 token，复用同一份详情和站点客户端创建播放会话。
    ///
    /// token 取出后立即失效；即使后续取流失败也不会恢复，调用方需要重新准备。
    /// 已完成的后台解析失败会在消费时正常重解析一次；消费时仍在进行的解析失败
    /// 则直接返回错误。
    ///
    /// 偏好只用于这次首次进房：稳定线路 ID 优先，其次夹取保存的展示顺位；两者
    /// 都无法定位时沿用上游默认优先级。偏好线路中继失败时，再尝试当前候选中的
    /// 默认线路。
    pub async fn play_prepared_room(
        playback_token: String,
        preferred_source_id: Option<String>,
        preferred_source_index: Option<u32>,
        require_relay: Option<bool>,
    ) -> Result<LiveRoomSession, String> {
        let playback_token = playback_token.trim();
        if playback_token.is_empty() {
            return Err("进房凭据不能为空".into());
        }
        let preferred_source_id = preferred_source_id
            .map(|id| id.trim().to_owned())
            .filter(|id| !id.is_empty());
        let Some(stored) = prepared_rooms().take(playback_token, Instant::now()) else {
            return Err("进房凭据已失效，请重新进入直播间".into());
        };
        let StoredPreparedRoom {
            prepared,
            resolution,
            ..
        } = stored;
        run_network(async move {
            let resolve = || {
                resolve_room_playback_sources(
                    &prepared,
                    None,
                    Some(LivePlaybackRoute::PreferDirect),
                )
            };
            let mut resolved = match resolution {
                Some(resolution) => match await_prepared_resolution(resolution).await {
                    Ok(resolved) => resolved,
                    Err(PreparedResolutionFailure::Retry) => resolve().await?,
                    Err(PreparedResolutionFailure::Expose(error)) => return Err(error),
                },
                None => resolve().await?,
            };
            if require_relay == Some(true) {
                resolved.require_relay();
            }
            build_room_session_from_resolution(
                &prepared,
                RoomPlaybackMode::Room,
                resolved,
                None,
                Some(PreparedSourcePreference {
                    id: preferred_source_id.as_deref(),
                    index: preferred_source_index,
                }),
            )
            .await
        })
        .await
    }

    /// 丢弃尚未消费的准备结果；未知或已消费的 token 也会静默忽略。
    pub fn discard_prepared_room(playback_token: String) {
        let playback_token = playback_token.trim();
        if !playback_token.is_empty() {
            prepared_rooms().discard(playback_token);
        }
    }

    /// 撤销直连句柄或停止本机中继，释放此房间的网络连接。
    pub fn close_room(playback_url: String) {
        if !direct::close(&playback_url) {
            close_media(&playback_url);
        }
    }

    /// 按需读取已登记的可分享上游地址；不返回本机中继或需要认证的流。
    pub fn playback_link(playback_url: String) -> Option<String> {
        direct::shareable_source(&playback_url).or_else(|| RELAY.shareable_source(&playback_url))
    }

    /// 读取本次加载实际请求的首个直播分片的预计起始时间，单位为 Unix 毫秒。
    pub fn live_segment_start_ms(playback_url: String, since_ms: i64) -> Option<i64> {
        RELAY.live_segment_start_ms(&playback_url, since_ms)
    }

    /// 按本次加载以来的媒体进度，读取本机改封装分片对应的 Unix 毫秒。
    pub fn live_remux_time_ms(playback_url: String, since_ms: i64, elapsed_ms: i64) -> Option<i64> {
        RELAY.live_remux_time_ms(&playback_url, since_ms, elapsed_ms)
    }

    /// 读取本次加载中播放点之后已连续请求的本机改封装分片覆盖时长，单位为毫秒。
    pub fn live_remux_ahead_ms(
        playback_url: String,
        since_ms: i64,
        elapsed_ms: i64,
    ) -> Option<i64> {
        RELAY.live_remux_ahead_ms(&playback_url, since_ms, elapsed_ms)
    }

    /// 封口全部本机媒体会话，并等待监听任务、FFmpeg 和临时目录释放。
    ///
    /// 返回 `true` 表示等待预算内全部结束；`false` 表示关闭信号已发出，
    /// 但仍有任务未在预算内退出。调用方无论结果如何都应继续关闭窗口。
    pub async fn close_rooms_for_exit() -> Result<bool, String> {
        direct::close_all();
        run_network(async { Ok(RELAY.close_all_and_wait().await) }).await
    }

    /// 等待某个已登记的本机直播 HLS 会话结束。
    ///
    /// 未知地址或已被显式停止并移出的会话返回 `false`。监听任务自然结束
    /// 后仍登记时会立即返回 `true`，注册后会话被关闭也返回 `true`。该通知
    /// 只反映监听器生命周期，不轮询媒体进度、网络端口或计时器。
    pub async fn wait_for_room_end(playback_url: String) -> Result<bool, String> {
        Ok(RELAY.wait_until_closed(&playback_url).await)
    }
}

#[derive(Clone, Copy)]
enum RoomPlaybackMode {
    Room,
    Preview,
}

#[derive(Clone, Copy)]
enum RoomDetailMode {
    Playback(Option<LivePlaybackRoute>),
    AcfunMetadata,
}

impl RoomPlaybackMode {
    fn hls_format(self, windows: bool, site: &SiteId) -> MediaFormat {
        match (windows, self, site) {
            (true, _, SiteId::Bilibili) => MediaFormat::BilibiliLiveHls,
            (true, Self::Room, SiteId::Twitch) => MediaFormat::TwitchLiveHls,
            _ => MediaFormat::Hls,
        }
    }

    fn uses_hls_watchdog(self, windows: bool, site: &SiteId, protocol: PlaybackProtocol) -> bool {
        windows
            && matches!(self, Self::Room)
            && *site != SiteId::Bilibili
            && protocol == PlaybackProtocol::Hls
    }

    fn flv_start_policy(
        self,
        windows: bool,
        site: &SiteId,
        source_id: Option<&str>,
    ) -> FlvStartPolicy {
        if !windows || !matches!(self, Self::Room) || source_id.is_some() {
            return FlvStartPolicy::Conservative;
        }
        match site {
            SiteId::Huya => FlvStartPolicy::FragmentedMp4,
            SiteId::Douyu => FlvStartPolicy::LowLatency,
            _ => FlvStartPolicy::Conservative,
        }
    }

    fn account_site(self, site_id: &str) -> Option<SiteId> {
        match (self, SiteId::from_str_loose(site_id)) {
            (
                Self::Room,
                Some(site @ (SiteId::Bilibili | SiteId::Douyin | SiteId::Douyu | SiteId::Huya)),
            ) => Some(site),
            _ => None,
        }
    }
}

struct RoomPlaybackConfig {
    route: ProxyRoute,
    quality_level: String,
    cookie: Option<String>,
}

async fn configured_room_playback(
    site_id: &str,
    mode: RoomPlaybackMode,
) -> Result<RoomPlaybackConfig, String> {
    let (settings, cookie) = configured_site_session(mode.account_site(site_id)).await?;
    Ok(RoomPlaybackConfig {
        route: settings.proxy_route(),
        quality_level: match mode {
            RoomPlaybackMode::Room => settings.quality_level,
            RoomPlaybackMode::Preview => "low".into(),
        },
        cookie,
    })
}

async fn resolve_room_playback(
    site_id: &str,
    room_id: &str,
    RoomPlaybackConfig {
        route,
        quality_level,
        mut cookie,
    }: RoomPlaybackConfig,
    detail_mode: RoomDetailMode,
) -> Result<PreparedRoom, String> {
    let mut provider = resolve_site(site_id, &route)?;
    if matches!(provider, Provider::Douyin(_) | Provider::Huya(_))
        && let Some(cookie) = cookie.take()
    {
        provider = provider.with_playback_cookie(&route, cookie)?;
    }
    let detail = match (detail_mode, &provider) {
        (RoomDetailMode::AcfunMetadata, Provider::Acfun(site)) => {
            site.get_room_metadata(room_id).await
        }
        _ => provider.site().get_room_detail(room_id).await,
    }
    .map_err(|error| match detail_mode {
        RoomDetailMode::Playback(route) => playback_error(route, error, "打开直播间"),
        RoomDetailMode::AcfunMetadata => site_error(error, "打开直播间"),
    })?;
    let provider = match cookie {
        Some(cookie) if detail.status => provider.with_playback_cookie(&route, cookie)?,
        _ => provider,
    };
    Ok(PreparedRoom {
        detail,
        provider,
        route,
        quality_level,
    })
}

impl LivePlaybackRoute {
    fn for_room(
        route: Option<Self>,
        supports_direct: bool,
        quality: Option<&str>,
        source_id: Option<&str>,
    ) -> Option<Self> {
        if !supports_direct {
            return None;
        }
        match route? {
            Self::SwitchDirect if quality.is_some() && source_id.is_some() => {
                Some(Self::SwitchDirect)
            }
            Self::SwitchDirect => None,
            Self::PreferDirect if source_id.is_none() => Some(Self::PreferDirect),
            _ if quality.is_none() => None,
            Self::PreferDirect | Self::DirectHls => Some(Self::DirectHls),
            Self::RelayHls => Some(Self::RelayHls),
            Self::Relay => None,
        }
    }
}

async fn build_room_session(
    prepared: &PreparedRoom,
    mode: RoomPlaybackMode,
    quality: Option<&str>,
    requested_source_id: Option<&str>,
    preferred_source: Option<PreparedSourcePreference<'_>>,
    playback_route: Option<LivePlaybackRoute>,
    source_menu: Option<&[LiveRoomSource]>,
) -> Result<LiveRoomSession, String> {
    let session = room_session(&prepared.detail);
    if !prepared.detail.status {
        return Ok(session);
    }
    let resolved = resolve_room_playback_sources(prepared, quality, playback_route).await?;
    let replacement = match (requested_source_id, source_menu, resolved.selected.as_ref()) {
        (Some(id), Some(menu), Some(stream))
            if direct::supports_platform()
                && matches!(mode, RoomPlaybackMode::Room)
                && quality == Some(stream.quality.quality.as_str()) =>
        {
            if prepared.provider.is_direct_bilibili()
                && menu
                    .iter()
                    .any(|item| item.id == id && item.flv_direct == Some(true))
            {
                let candidate = available_direct_flv(&stream.direct, prepared, Some(id))
                    .ok_or("当前画质没有可用的 FLV 直连线路。")?;
                Some(candidate.0)
            } else {
                rotated_source_id(id, menu, &stream.sources)?
            }
        }
        _ => None,
    };
    build_room_session_from_resolution(
        prepared,
        mode,
        resolved,
        replacement.as_deref().or(requested_source_id),
        preferred_source,
    )
    .await
}

fn room_session(detail: &LiveRoomDetail) -> LiveRoomSession {
    LiveRoomSession {
        room: detail.into(),
        room_url: public_room_url(&detail.site_id, &detail.url),
        chat_room_id: chat_room_id(detail),
        live_started_at: live_started_at(detail),
        qualities: Vec::new(),
        selected_quality: None,
        sources: Vec::new(),
        selected_source_id: None,
        playback_url: None,
        can_copy_playback_url: false,
        direct_protocol: None,
        direct_hls_source_pinned: None,
        retry_direct_on_quality: None,
        hls_source_id: None,
        startup_fallback: None,
        prefer_fmp4: None,
        hls_watchdog: None,
    }
}

async fn resolve_room_playback_sources(
    prepared: &PreparedRoom,
    quality: Option<&str>,
    playback_route: Option<LivePlaybackRoute>,
) -> Result<ResolvedRoomPlayback, String> {
    let PreparedRoom {
        detail,
        provider,
        quality_level,
        ..
    } = prepared;
    if !detail.status {
        return Ok(ResolvedRoomPlayback {
            qualities: Vec::new(),
            selected: None,
        });
    }
    let try_direct = direct::supports_platform()
        && matches!(
            playback_route,
            Some(
                LivePlaybackRoute::PreferDirect
                    | LivePlaybackRoute::DirectHls
                    | LivePlaybackRoute::SwitchDirect
            )
        );
    let direct_site = prepared.direct_bilibili().filter(|_| try_direct);
    let preferred_site = direct_site.filter(|_| {
        matches!(
            playback_route,
            Some(LivePlaybackRoute::PreferDirect | LivePlaybackRoute::SwitchDirect)
        )
    });
    let original_play_info = match provider {
        Provider::Bilibili(site)
            if quality.is_none() && normalize_saved_quality_level(quality_level) == "high" =>
        {
            let info = if preferred_site.is_some() {
                site.get_live_play_info(detail, None).await
            } else {
                site.get_original_play_info(detail).await
            };
            Some(info.map_err(|error| playback_error(playback_route, error, "读取可用画质"))?)
        }
        _ => None,
    };
    let queried_qualities;
    let available_qualities = if let Some(info) = &original_play_info {
        &info.qualities
    } else {
        queried_qualities = provider
            .site()
            .get_play_qualities(detail)
            .await
            .map_err(|error| playback_error(playback_route, error, "读取可用画质"))?;
        &queried_qualities
    };
    let mut seen = HashSet::new();
    let qualities = available_qualities
        .iter()
        .filter(|item| seen.insert(item.quality.as_str()))
        .map(|item| item.quality.clone())
        .collect();
    let selected = select_quality(available_qualities, quality, quality_level)?;
    let Some(selected) = selected else {
        return Ok(ResolvedRoomPlayback {
            qualities,
            selected: None,
        });
    };
    let selected_info;
    let play_info = if let Some(site) = preferred_site
        && original_play_info
            .as_ref()
            .is_none_or(|info| !info.requested(selected))
    {
        selected_info = site
            .get_live_play_info(detail, Some(selected))
            .await
            .map_err(|error| site_error(error, "获取直播流"))?;
        Some(&selected_info)
    } else {
        original_play_info.as_ref()
    };
    let mut sources = play_info
        .map(|info| {
            playable_sources(
                info.sources_for(selected),
                provider.flv_kind(),
                provider.source_identity(),
            )
        })
        .unwrap_or_default();
    let mut direct = DirectPlayback::Disabled;
    if let Provider::Bilibili(site) = provider
        && (matches!(
            playback_route,
            Some(LivePlaybackRoute::DirectHls | LivePlaybackRoute::RelayHls)
        ) || playback_route == Some(LivePlaybackRoute::SwitchDirect)
            && !play_info.is_some_and(|info| info.allows_direct_hls(selected)))
    {
        let hls = site
            .get_same_quality_hls(detail, selected)
            .await
            .map_err(|error| playback_error(playback_route, error, "获取同画质 HLS 线路"))?;
        sources = playable_sources(hls, None, provider.source_identity());
        if sources.is_empty() {
            return Err("无法取得当前画质的 HLS 线路。".into());
        }
        if direct_site.is_some() {
            direct = DirectPlayback::Eligible { flv: Vec::new() };
        }
    } else if sources.is_empty() {
        if preferred_site.is_some() {
            return Err("B 站未返回可用的 HLS 线路。".into());
        }
        sources = load_playable_sources(provider, detail, selected, playback_route).await?;
        if !matches!(provider, Provider::Bilibili(_)) {
            if matches!(
                playback_route,
                Some(LivePlaybackRoute::Relay | LivePlaybackRoute::SwitchDirect)
            ) && matches!(provider, Provider::Douyu(_))
            {
                sources.retain(|line| {
                    line.source
                        .douyu_flv_recovery
                        .as_ref()
                        .is_some_and(|recovery| recovery.matches_quality(selected))
                });
            }
            if try_direct {
                direct = DirectPlayback::SelectedLine;
                if let Provider::Douyin(site) = provider
                    && !sources.is_empty()
                {
                    let mut seen = HashSet::new();
                    for source in site.direct_flv_urls(detail, selected) {
                        if let Some(id) = native_source_id(SourceIdentity::DouyinEndpoint, &source)
                            && seen.insert(id.clone())
                            && direct::live_eligible(&source, prepared, selected)
                        {
                            sources.push(PlayableSource {
                                id,
                                label: "FLV 直连".into(),
                                source,
                            });
                        }
                    }
                }
            }
        }
    } else if let Some(info) = play_info.filter(|_| preferred_site.is_some()) {
        direct = if info.allows_direct_hls(selected) {
            DirectPlayback::Eligible {
                flv: info.direct_flv_for(selected),
            }
        } else {
            DirectPlayback::QualityMismatch
        };
    }
    Ok(ResolvedRoomPlayback {
        qualities,
        selected: Some(ResolvedRoomStream {
            quality: selected.clone(),
            sources,
            direct,
        }),
    })
}

async fn build_room_session_from_resolution(
    prepared: &PreparedRoom,
    mode: RoomPlaybackMode,
    resolved: ResolvedRoomPlayback,
    requested_source_id: Option<&str>,
    preferred_source: Option<PreparedSourcePreference<'_>>,
) -> Result<LiveRoomSession, String> {
    let PreparedRoom {
        detail,
        provider,
        route,
        ..
    } = prepared;
    let mut session = room_session(detail);
    session.qualities = resolved.qualities;
    let Some(ResolvedRoomStream {
        quality,
        sources,
        direct,
    }) = resolved.selected
    else {
        return Ok(session);
    };
    session.sources = sources.iter().map(PlayableSource::menu_item).collect();
    let direct = match mode {
        RoomPlaybackMode::Room if matches!(direct, DirectPlayback::SelectedLine) => direct,
        RoomPlaybackMode::Room if prepared.direct_bilibili().is_some() => direct,
        _ => DirectPlayback::Disabled,
    };
    let preferred_id = requested_source_id.or(preferred_source.and_then(|source| source.id));
    let flv = available_direct_flv(&direct, prepared, preferred_id);
    let explicit_flv = flv
        .as_ref()
        .is_some_and(|(id, _)| Some(id.as_str()) == preferred_id);
    let automatic = Some(PreparedSourcePreference {
        id: None,
        index: None,
    });
    let selection = if explicit_flv {
        bilibili_room_selection(&sources, automatic)
    } else if requested_source_id.is_some() {
        SourceSelection {
            selected: select_source(&sources, requested_source_id)?,
            pinned: true,
            ..Default::default()
        }
    } else if matches!(mode, RoomPlaybackMode::Room) && provider.is_direct_bilibili() {
        bilibili_room_selection(&sources, preferred_source)
    } else {
        prepared_source_selection(&sources, preferred_source)
    };
    let prefer_flv = cfg!(target_os = "android") && matches!(direct, DirectPlayback::SelectedLine);
    let Some(mut source) = selection.for_playback(&sources, prefer_flv) else {
        return Ok(session);
    };
    if matches!(direct, DirectPlayback::SelectedLine)
        && let Some(token) = direct::register_live(&source.source, prepared, &quality)
    {
        if source.is_extra_flv() {
            session.hls_source_id = default_source(&sources).map(|line| line.id.clone());
        }
        session.direct_protocol = Some(if source.source.protocol == PlaybackProtocol::Flv {
            LiveDirectProtocol::Flv
        } else {
            LiveDirectProtocol::Hls
        });
        session.selected_source_id = Some(source.id.clone());
        session.playback_url = Some(token);
    } else if source.is_extra_flv() {
        if requested_source_id.is_some() {
            return Err("FLV 直连暂不可用。".into());
        }
        source = default_source(&sources).ok_or("没有可用的同画质 HLS 线路。")?;
    } else if let DirectPlayback::Eligible { .. } = direct {
        if let Some((id, candidate)) = flv.as_ref()
            && (explicit_flv
                || !selection.pinned
                    && preferred_source.is_some_and(PreparedSourcePreference::automatic))
            && let Some(playback_url) = direct::register(candidate, prepared)
        {
            session.sources.push(direct_flv_menu_item(id));
            session.selected_source_id = Some(id.clone());
            session.hls_source_id = Some(source.id.clone());
            session.direct_protocol = Some(LiveDirectProtocol::Flv);
            session.playback_url = Some(playback_url);
        } else if explicit_flv && requested_source_id.is_some() {
            return Err("FLV 直连暂不可用。".into());
        } else if source.source.protocol == PlaybackProtocol::Hls
            && let Some(playback_url) = direct::register(&source.source, prepared)
        {
            if let Some((id, _)) = flv {
                session.sources.push(direct_flv_menu_item(&id));
            }
            session.selected_source_id = Some(source.id.clone());
            session.direct_protocol = Some(LiveDirectProtocol::Hls);
            session.direct_hls_source_pinned = selection.pinned.then_some(true);
            session.prefer_fmp4 = source.is_bilibili_fmp4().then_some(true);
            session.playback_url = Some(playback_url);
        }
    } else if matches!(direct, DirectPlayback::QualityMismatch) {
        session.retry_direct_on_quality = Some(true);
        session.direct_hls_source_pinned = selection.pinned.then_some(true);
    }
    if let Some(token) = &session.playback_url {
        session.selected_quality = Some(quality.quality);
        session.can_copy_playback_url = direct::shareable_source(token).is_some();
        return Ok(session);
    }
    session.sources.retain(|line| line.flv_direct != Some(true));
    let policy = mode.flv_start_policy(cfg!(windows), &detail.site_id, requested_source_id);
    let playback_url = match provider
        .open_media(route, detail, &quality, source.source.clone(), policy, mode)
        .await
    {
        Ok(playback_url) => {
            let short_window = policy != FlvStartPolicy::Conservative
                && source.source.protocol == PlaybackProtocol::Flv;
            session.startup_fallback = (selection.startup_fallback || short_window).then_some(true);
            playback_url
        }
        Err(preferred_error) => {
            let fallback = if policy == FlvStartPolicy::FragmentedMp4 {
                Some(source)
            } else {
                selection.fallback
            };
            let Some(fallback) = fallback else {
                return Err(preferred_error);
            };
            match provider
                .open_media(
                    route,
                    detail,
                    &quality,
                    fallback.source.clone(),
                    FlvStartPolicy::Conservative,
                    mode,
                )
                .await
            {
                Ok(playback_url) => {
                    source = fallback;
                    session.direct_hls_source_pinned = None;
                    playback_url
                }
                Err(default_error) => return Err(default_error),
            }
        }
    };
    session.can_copy_playback_url = RELAY.shareable_source(&playback_url).is_some();
    session.playback_url = Some(playback_url);
    session.selected_quality = Some(quality.quality);
    session.selected_source_id = Some(source.id.clone());
    session.prefer_fmp4 =
        (provider.is_direct_bilibili() && source.is_bilibili_fmp4()).then_some(true);
    session.hls_watchdog = mode
        .uses_hls_watchdog(cfg!(windows), &detail.site_id, source.source.protocol)
        .then_some(true);
    Ok(session)
}

async fn load_playable_sources(
    provider: &Provider,
    detail: &LiveRoomDetail,
    quality: &LivePlayQuality,
    route: Option<LivePlaybackRoute>,
) -> Result<Vec<PlayableSource>, String> {
    let sources = provider
        .site()
        .get_play_urls(detail, quality)
        .await
        .map_err(|error| playback_error(route, error, "获取直播流"))?;
    Ok(playable_sources(
        sources,
        provider.flv_kind(),
        provider.source_identity(),
    ))
}

pub(crate) async fn resolve_cast_source(
    route: &ProxyRoute,
    site_id: &str,
    room_id: &str,
    quality: &str,
    source_id: &str,
) -> Result<(PlayUrl, String), String> {
    let provider = resolve_site(site_id, route)?;
    let site = provider.site();
    let detail = site
        .get_room_detail(room_id)
        .await
        .map_err(|error| site_error(error, "读取投屏直播间"))?;
    if !detail.status {
        return Err("该直播间已下播，无法投屏".into());
    }
    let qualities = site
        .get_play_qualities(&detail)
        .await
        .map_err(|error| site_error(error, "读取可用画质"))?;
    let selected =
        select_quality(&qualities, Some(quality), "high")?.ok_or("当前没有可用的直播画质")?;
    let sources = load_playable_sources(&provider, &detail, selected, None).await?;
    let source = select_source(&sources, Some(source_id))?.ok_or("当前没有可用的直播线路")?;
    if !public_source_headers(&source_headers(&source.source)?) {
        return Err("当前线路需要专用授权，不能投屏".into());
    }
    Ok((source.source.clone(), detail.title))
}

pub(crate) async fn resolve_recording_source(
    site_id: &str,
    room_id: &str,
    quality: Option<&str>,
    source_id: Option<&str>,
    remembered_index: Option<u32>,
    settings: &rlive_settings::model::AppSettings,
    cookie: Option<String>,
) -> Result<(LiveRoomDetail, PlayUrl, Option<String>), String> {
    let PreparedRoom {
        detail,
        provider,
        quality_level,
        ..
    } = resolve_room_playback(
        site_id,
        room_id,
        RoomPlaybackConfig {
            route: settings.proxy_route(),
            quality_level: settings.quality_level.clone(),
            cookie,
        },
        RoomDetailMode::Playback(None),
    )
    .await?;
    if !detail.status {
        return Err("该直播间已下播，无法录制".into());
    }
    let qualities = provider
        .site()
        .get_play_qualities(&detail)
        .await
        .map_err(|error| site_error(error, "读取录制画质"))?;
    let selected =
        select_quality(&qualities, quality, &quality_level)?.ok_or("当前没有可用的直播画质")?;
    let sources = load_playable_sources(&provider, &detail, selected, None).await?;
    let source = if quality.is_some() {
        select_source(&sources, source_id)?
    } else {
        prepared_source_selection(
            &sources,
            Some(PreparedSourcePreference {
                id: source_id,
                index: remembered_index,
            }),
        )
        .selected
    }
    .ok_or("当前没有可用的直播线路")?;
    let chat_id = chat_room_id(&detail);
    Ok((detail, source.source.clone(), chat_id))
}

fn current_route() -> Result<ProxyRoute, String> {
    configured_proxy_route().map_err(|error| error.message().to_owned())
}

/// 用当前站点 provider 轻量查询一个房间的开播状态。
///
/// 该入口只调用 `get_room_live_status`，不解析播放地址、不读取 Cookie，
/// 也不建立弹幕连接，供关注列表的手动检查复用。
pub(crate) async fn room_live_status(
    site_id: &str,
    room_id: &str,
    route: &ProxyRoute,
) -> Result<rlive_live::models::live::LiveRoomStatus, String> {
    let provider = resolve_site(site_id, route)?;
    provider
        .site()
        .get_room_live_status(room_id)
        .await
        .map_err(|error| site_error(error, "检查开播状态"))
}

fn playback_error(route: Option<LivePlaybackRoute>, error: AppError, action: &str) -> String {
    if matches!(
        route,
        Some(LivePlaybackRoute::Relay | LivePlaybackRoute::DirectHls)
    ) && error.retryable
        && matches!(
            error.code.as_str(),
            "douyu_network_error"
                | "huya_network_error"
                | "acfun_network_error"
                | "douyin_http_error"
                | "twitch_http_error"
                | "youtube_http_error"
        )
    {
        return format!("RLIVE_LIVE_NETWORK: {}", site_error(error, action));
    }
    if matches!(
        route,
        Some(LivePlaybackRoute::DirectHls | LivePlaybackRoute::RelayHls)
    ) && error.retryable
        && error.code == "bilibili_http_error"
    {
        return format!("RLIVE_BILIBILI_NETWORK: {}", site_error(error, action));
    }
    site_error(error, action)
}

fn site_error(error: AppError, action: &str) -> String {
    match error.code.as_str() {
        "twitch_invalid_room_id"
        | "youtube_invalid_room_id"
        | "twitch_room_not_found"
        | "twitch_room_data_incomplete"
        | "twitch_not_live"
        | "youtube_bot_check"
        | "youtube_login_required"
        | "youtube_not_live"
        | "douyin_invalid_id"
        | "douyin_unsupported"
        | "douyin_browser_verification"
        | "douyin_login_required"
        | "douyin_not_live" => error.message,
        "youtube_live_status_unknown" => {
            "暂时无法确认该 YouTube 视频的直播状态，请稍后重试。".into()
        }
        "twitch_playback_forbidden" => "该 Twitch 直播间不允许公开播放".into(),
        "bilibili_play_login_required" => {
            "B 站要求有效的 Web 登录。请在账号设置中登录或更新 Cookie。".into()
        }
        "bilibili_play_forbidden" => "B 站拒绝了本次播放请求。".into(),
        "bilibili_restricted" => "B 站暂时限制了此请求，请稍后重试。".into(),
        "bilibili_rate_limit" | "bilibili_play_busy" => "B 站请求过于频繁，请稍后重试。".into(),
        "bilibili_same_quality_hls_unavailable" => error.message,
        "douyu_sign_rejected" => "斗鱼拒绝了本次播放签名，请稍后重试。".into(),
        "acfun_risk_control" => "AcFun 拒绝了此次请求，请稍后重试。".into(),
        "acfun_rate_limited" => "AcFun 请求过于频繁，请稍后重试。".into(),
        "acfun_stream_unavailable" if error.message == "AcFun 付费直播需要门票" => {
            error.message
        }
        "acfun_live_changed" => error.message,
        "acfun_room_not_found" => "未找到该 AcFun 主播。".into(),
        _ if error.retryable => format!("{action}失败。请检查网络或代理后重试。"),
        _ => format!("{action}失败。请刷新后重试。"),
    }
}

#[derive(Clone)]
enum Provider {
    Acfun(Arc<AcfunSite>),
    Bilibili(Arc<BilibiliSite>),
    Douyin(Arc<DouyinSite>),
    Douyu(Arc<DouyuSite>),
    Huya(Arc<HuyaSite>),
    Twitch(Arc<TwitchSite>),
    Youtube(Arc<YoutubeSite>),
}

impl Provider {
    fn is_direct_bilibili(&self) -> bool {
        direct::supports_platform() && matches!(self, Self::Bilibili(_))
    }

    fn with_playback_cookie(self, route: &ProxyRoute, cookie: String) -> Result<Self, String> {
        match self {
            Self::Bilibili(_) => BilibiliSite::new_with_play_cookie(route, &cookie)
                .map(|site| Self::Bilibili(Arc::new(site)))
                .map_err(|error| error.message),
            Self::Douyin(_) => DouyinSite::new_with_play_cookie(route, &cookie)
                .map(|site| Self::Douyin(Arc::new(site)))
                .map_err(|error| error.message),
            Self::Douyu(_) => {
                let client = build_no_redirect_client(route).map_err(|error| error.message)?;
                Ok(Self::Douyu(Arc::new(DouyuSite::new_with_cookie(
                    client, cookie,
                ))))
            }
            Self::Huya(_) => {
                let client = build_no_redirect_client(route).map_err(|error| error.message)?;
                Ok(Self::Huya(Arc::new(HuyaSite::new(client, cookie))))
            }
            _ => Ok(self),
        }
    }

    fn can_share_source(&self, headers: &HeaderMap) -> bool {
        let uses_account = match self {
            Self::Bilibili(site) => site.has_play_cookie(),
            Self::Douyin(site) => site.has_play_cookie(),
            Self::Douyu(site) => site.has_account_cookie(),
            Self::Huya(site) => site.has_room_cookie(),
            _ => false,
        };
        !uses_account && public_source_headers(headers)
    }

    fn site(&self) -> &dyn LiveSite {
        match self {
            Self::Acfun(site) => site.as_ref(),
            Self::Bilibili(site) => site.as_ref(),
            Self::Douyin(site) => site.as_ref(),
            Self::Douyu(site) => site.as_ref(),
            Self::Huya(site) => site.as_ref(),
            Self::Twitch(site) => site.as_ref(),
            Self::Youtube(site) => site.as_ref(),
        }
    }

    fn flv_kind(&self) -> Option<FlvKind> {
        match self {
            Self::Acfun(_) => Some(FlvKind::Acfun),
            Self::Douyu(_) => Some(FlvKind::Douyu),
            Self::Huya(_) => Some(FlvKind::Huya),
            Self::Bilibili(_) | Self::Douyin(_) | Self::Twitch(_) | Self::Youtube(_) => None,
        }
    }

    fn source_identity(&self) -> SourceIdentity {
        match self {
            Self::Acfun(_) => SourceIdentity::AcfunEndpoint,
            Self::Bilibili(_) => SourceIdentity::BilibiliEndpoint,
            Self::Huya(_) => SourceIdentity::HuyaEndpoint,
            Self::Douyin(_) => SourceIdentity::DouyinEndpoint,
            Self::Douyu(_) | Self::Twitch(_) | Self::Youtube(_) => SourceIdentity::Actual,
        }
    }

    async fn open_media(
        &self,
        route: &ProxyRoute,
        detail: &LiveRoomDetail,
        quality: &LivePlayQuality,
        source: PlayUrl,
        policy: FlvStartPolicy,
        mode: RoomPlaybackMode,
    ) -> Result<String, String> {
        let upstream = Url::parse(&source.url).map_err(|_| "直播流地址无效")?;
        let headers = source_headers(&source)?;
        let share_source = self.can_share_source(&headers);
        let client = media_client(route, headers)?;
        if source.protocol == PlaybackProtocol::Hls {
            let format = mode.hls_format(cfg!(windows), &detail.site_id);
            return RELAY
                .open_playback(client, upstream, format, share_source)
                .await;
        }
        let refresh = match self {
            Self::Acfun(site) => Some(FlvRefresh::Acfun(
                Arc::clone(site),
                AcfunFlvRecovery::new(detail, quality, &source)
                    .map_err(|error| site_error(error, "获取直播流"))?,
            )),
            Self::Douyu(site) => source
                .douyu_flv_recovery
                .map(|recovery| FlvRefresh::Douyu(Arc::clone(site), recovery)),
            Self::Huya(site) => Some(FlvRefresh::Huya(
                Arc::clone(site),
                HuyaFlvRecovery::new(detail, quality, &source)
                    .map_err(|error| site_error(error, "获取直播流"))?,
            )),
            Self::Bilibili(_) | Self::Douyin(_) | Self::Twitch(_) | Self::Youtube(_) => None,
        };
        let Some(refresh) = refresh else {
            return Err("该直播流不支持原生播放".into());
        };
        let startup_started = Instant::now();
        RELAY
            .open_flv_with_observer(
                client,
                upstream,
                share_source,
                policy,
                Some(Arc::new(move |event| {
                    let elapsed_ms = startup_started
                        .elapsed()
                        .as_millis()
                        .min(u128::from(u64::MAX)) as u64;
                    let (phase, elapsed_ms) = match event {
                        FlvStartupEvent::Headers { .. } => ("flv-headers", elapsed_ms),
                        FlvStartupEvent::FirstInputWrite => ("flv-first-input", elapsed_ms),
                        FlvStartupEvent::FirstVideoWrite => ("flv-first-video-input", elapsed_ms),
                        FlvStartupEvent::StartWindow { ready: true, .. } => {
                            ("flv-window-ready", elapsed_ms)
                        }
                        FlvStartupEvent::StartWindow { ready: false, .. } => return,
                    };
                    crate::diagnostics::enqueue_live_start_stage(phase, elapsed_ms);
                })),
                move || {
                    let refresh = refresh.clone();
                    async move { refresh.refresh().await }
                },
            )
            .await
    }
}

#[derive(Clone)]
struct PreparedRoom {
    detail: LiveRoomDetail,
    provider: Provider,
    route: ProxyRoute,
    quality_level: String,
}

impl PreparedRoom {
    fn direct_bilibili(&self) -> Option<&BilibiliSite> {
        match &self.provider {
            Provider::Bilibili(site)
                if self.detail.site_id == SiteId::Bilibili
                    && direct::supports_route(&self.route) =>
            {
                Some(site)
            }
            _ => None,
        }
    }
}

fn available_direct_flv<'a>(
    direct: &'a DirectPlayback,
    prepared: &PreparedRoom,
    preferred: Option<&str>,
) -> Option<(String, &'a PlayUrl)> {
    let DirectPlayback::Eligible { flv } = direct else {
        return None;
    };
    let mut usable = flv
        .iter()
        .filter(|source| {
            source.protocol == PlaybackProtocol::Flv && direct::is_eligible(source, prepared)
        })
        .filter_map(|source| {
            let id = native_source_id(SourceIdentity::BilibiliEndpoint, source)?;
            Some((id, source))
        });
    let first = usable.next()?;
    if let Some(preferred) = preferred
        && preferred != first.0
    {
        return usable.find(|(id, _)| id == preferred).or(Some(first));
    }
    Some(first)
}

fn direct_flv_menu_item(id: &str) -> LiveRoomSource {
    LiveRoomSource {
        id: id.to_owned(),
        protocol: None,
        label: "FLV 直连".into(),
        hls_format: None,
        flv_direct: Some(true),
    }
}

enum DirectPlayback {
    Disabled,
    SelectedLine,
    QualityMismatch,
    Eligible { flv: Vec<PlayUrl> },
}

struct ResolvedRoomStream {
    quality: LivePlayQuality,
    sources: Vec<PlayableSource>,
    direct: DirectPlayback,
}

struct ResolvedRoomPlayback {
    qualities: Vec<String>,
    selected: Option<ResolvedRoomStream>,
}

impl ResolvedRoomPlayback {
    fn require_relay(&mut self) {
        if let Some(stream) = &mut self.selected {
            stream.direct = DirectPlayback::Disabled;
            stream.sources.retain(|line| !line.is_extra_flv());
        }
    }
}

struct StoredPreparedRoom {
    prepared: PreparedRoom,
    resolution: Option<JoinHandle<Result<ResolvedRoomPlayback, String>>>,
    created_at: Instant,
}

impl StoredPreparedRoom {
    fn abort_resolution(&self) {
        if let Some(resolution) = &self.resolution {
            resolution.abort();
        }
    }
}

#[derive(Default)]
struct PreparedRooms {
    entries: HashMap<String, StoredPreparedRoom>,
}

impl PreparedRooms {
    fn store(
        &mut self,
        prepared: PreparedRoom,
        resolution: Option<JoinHandle<Result<ResolvedRoomPlayback, String>>>,
        now: Instant,
    ) -> String {
        self.prune_expired(now);
        while self.entries.len() >= MAX_PREPARED_ROOMS {
            let Some(oldest) = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.created_at)
                .map(|(token, _)| token.clone())
            else {
                break;
            };
            if let Some(entry) = self.entries.remove(&oldest) {
                entry.abort_resolution();
            }
        }
        let token = loop {
            let token = next_prepared_token();
            if !self.entries.contains_key(&token) {
                break token;
            }
        };
        self.entries.insert(
            token.clone(),
            StoredPreparedRoom {
                prepared,
                resolution,
                created_at: now,
            },
        );
        token
    }

    fn take(&mut self, token: &str, now: Instant) -> Option<StoredPreparedRoom> {
        let entry = self.entries.remove(token)?;
        if now.saturating_duration_since(entry.created_at) < PREPARED_ROOM_TTL {
            Some(entry)
        } else {
            entry.abort_resolution();
            None
        }
    }

    fn discard(&mut self, token: &str) {
        if let Some(entry) = self.entries.remove(token) {
            entry.abort_resolution();
        }
    }

    fn prune_expired(&mut self, now: Instant) {
        self.entries.retain(|_, entry| {
            let keep = now.saturating_duration_since(entry.created_at) < PREPARED_ROOM_TTL;
            if !keep {
                entry.abort_resolution();
            }
            keep
        });
    }
}

enum PreparedResolutionFailure {
    Retry,
    Expose(String),
}

async fn await_prepared_resolution(
    resolution: JoinHandle<Result<ResolvedRoomPlayback, String>>,
) -> Result<ResolvedRoomPlayback, PreparedResolutionFailure> {
    let completed = resolution.is_finished();
    match resolution.await {
        Ok(Ok(resolved)) => Ok(resolved),
        Ok(Err(error)) if !completed => Err(PreparedResolutionFailure::Expose(error)),
        Ok(Err(_)) | Err(_) => Err(PreparedResolutionFailure::Retry),
    }
}

fn prepared_rooms() -> MutexGuard<'static, PreparedRooms> {
    PREPARED_ROOMS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn next_prepared_token() -> String {
    let sequence = NEXT_PREPARED_TOKEN.fetch_add(1, Ordering::Relaxed);
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    let digest =
        Sha256::digest(format!("{}:{timestamp}:{sequence}", std::process::id()).as_bytes());
    format!("prepared_{}", hex_lower(&digest[..16]))
}

fn resolve_site(site_id: &str, route: &ProxyRoute) -> Result<Provider, String> {
    let client = || client_for_route(route).map_err(|error| error.message);
    match SiteId::from_str_loose(site_id) {
        Some(SiteId::Acfun) => Ok(Provider::Acfun(Arc::new(AcfunSite::new(client()?)))),
        Some(SiteId::Bilibili) => Ok(Provider::Bilibili(Arc::new(BilibiliSite::new(client()?)))),
        Some(SiteId::Douyin) => Ok(Provider::Douyin(Arc::new(DouyinSite::new(client()?)))),
        Some(SiteId::Douyu) => Ok(Provider::Douyu(Arc::new(DouyuSite::new_with_cookie(
            client()?,
            String::new(),
        )))),
        Some(SiteId::Huya) => Ok(Provider::Huya(Arc::new(HuyaSite::new(
            client()?,
            String::new(),
        )))),
        Some(SiteId::Twitch) => TwitchSite::for_route(route)
            .map(|site| Provider::Twitch(Arc::new(site)))
            .map_err(|error| error.message),
        Some(SiteId::Youtube) => Ok(Provider::Youtube(Arc::new(YoutubeSite::new(
            client()?,
            route.clone(),
        )))),
        _ => Err("该平台尚未接入原生直播".into()),
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FlvKind {
    Acfun,
    Douyu,
    Huya,
}

/// 线路标识的来源。虎牙的 CDN 标识与下标都可能重复或重排，
/// 因此用脱敏的稳定地址摘要补充身份。
#[derive(Clone, Copy, PartialEq, Eq)]
enum SourceIdentity {
    Actual,
    DouyinEndpoint,
    AcfunEndpoint,
    BilibiliEndpoint,
    HuyaEndpoint,
}

struct PlayableSource {
    id: String,
    label: String,
    source: PlayUrl,
}

impl PlayableSource {
    fn is_extra_flv(&self) -> bool {
        self.id.starts_with("douyin-flv#")
    }

    fn protocol(&self) -> Option<LiveDirectProtocol> {
        match self.source.protocol {
            PlaybackProtocol::Flv => Some(LiveDirectProtocol::Flv),
            PlaybackProtocol::Hls if self.hls_format().is_none() => Some(LiveDirectProtocol::Hls),
            _ => None,
        }
    }

    fn hls_format(&self) -> Option<LiveHlsFormat> {
        if self.source.protocol != PlaybackProtocol::Hls {
            return None;
        }
        match self
            .source
            .source_id
            .strip_prefix("bilibili:")?
            .split_once(':')?
            .0
        {
            "ts" => Some(LiveHlsFormat::Ts),
            "fmp4" => Some(LiveHlsFormat::Fmp4),
            _ => None,
        }
    }

    fn menu_item(&self) -> LiveRoomSource {
        LiveRoomSource {
            id: self.id.clone(),
            label: self.label.clone(),
            hls_format: self.hls_format(),
            protocol: self.protocol(),
            flv_direct: self.is_extra_flv().then_some(true),
        }
    }

    fn is_bilibili_fmp4(&self) -> bool {
        self.hls_format() == Some(LiveHlsFormat::Fmp4)
    }
}

#[derive(Clone, Copy)]
struct PreparedSourcePreference<'a> {
    id: Option<&'a str>,
    index: Option<u32>,
}

impl PreparedSourcePreference<'_> {
    fn automatic(self) -> bool {
        self.id.is_none() && self.index.is_none()
    }

    fn for_quality(
        direct_bilibili: bool,
        source_id: Option<&str>,
        prefer_fmp4: Option<bool>,
    ) -> Option<Self> {
        (direct_bilibili && source_id.is_none() && prefer_fmp4 == Some(true)).then_some(Self {
            id: None,
            index: None,
        })
    }
}

#[derive(Clone, Copy, Default)]
struct SourceSelection<'a> {
    selected: Option<&'a PlayableSource>,
    fallback: Option<&'a PlayableSource>,
    startup_fallback: bool,
    pinned: bool,
}

impl<'a> SourceSelection<'a> {
    fn for_playback(
        self,
        sources: &'a [PlayableSource],
        prefer_flv: bool,
    ) -> Option<&'a PlayableSource> {
        let selected = self.selected?;
        if prefer_flv && !self.pinned && selected.source.protocol == PlaybackProtocol::Hls {
            return sources
                .iter()
                .find(|line| line.is_extra_flv())
                .or(Some(selected));
        }
        Some(selected)
    }
}

#[derive(Clone)]
enum FlvRefresh {
    Acfun(Arc<AcfunSite>, AcfunFlvRecovery),
    Douyu(Arc<DouyuSite>, rlive_live::models::live::DouyuFlvRecovery),
    Huya(Arc<HuyaSite>, HuyaFlvRecovery),
}

impl FlvRefresh {
    async fn refresh(self) -> Result<Url, String> {
        let url = match self {
            Self::Acfun(site, recovery) => site.refresh_play_url(&recovery).await,
            Self::Douyu(site, recovery) => site.refresh_play_url(&recovery).await,
            Self::Huya(site, recovery) => site.refresh_play_url(&recovery).await,
        }
        .map_err(|error| site_error(error, "刷新直播流"))?;
        Url::parse(&url).map_err(|_| "直播流地址无效".into())
    }
}

fn playable_sources(
    sources: Vec<PlayUrl>,
    flv_kind: Option<FlvKind>,
    identity: SourceIdentity,
) -> Vec<PlayableSource> {
    let mut seen = HashSet::new();
    sources
        .into_iter()
        .filter(|source| is_native_playable(source, flv_kind))
        .filter_map(|source| {
            let id = native_source_id(identity, &source)?;
            if !seen.insert(id.clone()) {
                return None;
            }
            let label = source.label.clone();
            Some(PlayableSource { id, label, source })
        })
        .collect()
}

fn is_native_playable(source: &PlayUrl, flv_kind: Option<FlvKind>) -> bool {
    match source.protocol {
        PlaybackProtocol::Hls => true,
        PlaybackProtocol::Flv => match flv_kind {
            Some(FlvKind::Douyu) => source.douyu_flv_recovery.is_some(),
            Some(FlvKind::Acfun | FlvKind::Huya) => stable_endpoint(&source.url).is_some(),
            None => false,
        },
        PlaybackProtocol::MpegTs | PlaybackProtocol::Native | PlaybackProtocol::Unknown => false,
    }
}

fn native_source_id(identity: SourceIdentity, source: &PlayUrl) -> Option<String> {
    match identity {
        SourceIdentity::Actual => Some(source.source_id.clone()),
        SourceIdentity::BilibiliEndpoint => {
            // 站点解析已把身份收敛到 CDN origin 与上游格式；这里只做不可读化，
            // 不再根据会轮换的 base_url 路径重新计算，但仍过滤无法解析的地址。
            Url::parse(&source.url).ok()?;
            let digest = Sha256::digest(source.source_id.as_bytes());
            Some(format!("bilibili#{}", hex_lower(&digest)))
        }
        SourceIdentity::AcfunEndpoint
        | SourceIdentity::HuyaEndpoint
        | SourceIdentity::DouyinEndpoint => {
            let endpoint = stable_endpoint(&source.url)?;
            let digest = Sha256::digest(endpoint.as_bytes());
            let digest = hex_lower(&digest);
            let site_prefix = match identity {
                SourceIdentity::AcfunEndpoint => "acfun",
                SourceIdentity::DouyinEndpoint if source.protocol == PlaybackProtocol::Flv => {
                    "douyin-flv"
                }
                SourceIdentity::DouyinEndpoint => "douyin",
                SourceIdentity::HuyaEndpoint => "",
                SourceIdentity::Actual | SourceIdentity::BilibiliEndpoint => unreachable!(),
            };
            if !site_prefix.is_empty() {
                return Some(format!("{site_prefix}#{digest}"));
            }
            let suffix = source.source_id.rsplit(':').next().unwrap_or_default();
            let source_id =
                if !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_digit()) {
                    // 空 CDN 时上游把线路位置直接编码进 source_id，
                    // 重排后会换号；这种纯数字后缀不能参与稳定身份。
                    format!("huya#{digest}")
                } else {
                    format!("{}#{digest}", source.source_id)
                };
            Some(source_id)
        }
    }
}

pub(crate) fn source_headers(source: &PlayUrl) -> Result<HeaderMap, String> {
    let mut headers = HeaderMap::new();
    for (name, value) in &source.headers {
        headers.insert(
            reqwest::header::HeaderName::try_from(name.as_str()).map_err(|_| "直播请求头无效")?,
            value.parse().map_err(|_| "直播请求头无效")?,
        );
    }
    Ok(headers)
}

fn public_source_headers(headers: &HeaderMap) -> bool {
    headers
        .keys()
        .all(|name| matches!(name.as_str(), "user-agent" | "referer" | "origin"))
}

/// 去掉查询串与 fragment，只保留 origin 与 path。
fn stable_endpoint(raw: &str) -> Option<String> {
    let url = Url::parse(raw).ok()?;
    Some(format!(
        "{}{}",
        url.origin().ascii_serialization(),
        url.path()
    ))
}

fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push(HEX[(byte >> 4) as usize] as char);
        output.push(HEX[(byte & 0x0f) as usize] as char);
    }
    output
}

fn public_room_url(site_id: &SiteId, raw: &str) -> Option<String> {
    let url = Url::parse(raw.trim()).ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    let segments = url
        .path_segments()?
        .filter(|segment| !segment.is_empty())
        .collect::<Vec<_>>();
    let plain = url.query().is_none() && url.fragment().is_none();
    match site_id {
        SiteId::Bilibili => {
            if !plain
                || host != "live.bilibili.com"
                || segments.len() != 1
                || !is_numeric_room_id(segments[0])
            {
                return None;
            }
            Some(format!("https://live.bilibili.com/{}", segments[0]))
        }
        SiteId::Acfun => {
            if !plain
                || host != "live.acfun.cn"
                || segments.len() != 2
                || segments[0] != "live"
                || !is_numeric_room_id(segments[1])
            {
                return None;
            }
            Some(format!("https://live.acfun.cn/live/{}", segments[1]))
        }
        SiteId::Douyu => {
            if !plain
                || !matches!(host.as_str(), "douyu.com" | "www.douyu.com")
                || segments.len() != 1
                || !is_numeric_room_id(segments[0])
            {
                return None;
            }
            Some(format!("https://www.douyu.com/{}", segments[0]))
        }
        SiteId::Huya => {
            if !plain
                || !matches!(host.as_str(), "huya.com" | "www.huya.com")
                || segments.len() != 1
                || !is_numeric_room_id(segments[0])
            {
                return None;
            }
            Some(format!("https://www.huya.com/{}", segments[0]))
        }
        SiteId::Twitch => {
            if !plain
                || !matches!(host.as_str(), "twitch.tv" | "www.twitch.tv")
                || segments.len() != 1
                || !is_twitch_login(segments[0])
            {
                return None;
            }
            Some(format!("https://www.twitch.tv/{}", segments[0]))
        }
        SiteId::Youtube => youtube_room_url(&host, &url, &segments),
        SiteId::Douyin => {
            if !plain
                || host != "live.douyin.com"
                || segments.len() != 1
                || !is_numeric_room_id(segments[0])
            {
                return None;
            }
            Some(format!("https://live.douyin.com/{}", segments[0]))
        }
    }
}

fn youtube_room_url(host: &str, url: &Url, segments: &[&str]) -> Option<String> {
    if !matches!(host, "youtube.com" | "www.youtube.com" | "m.youtube.com") {
        return None;
    }
    if segments.len() == 1 && segments[0] == "watch" {
        let mut video_ids = url
            .query_pairs()
            .filter(|(key, _)| key == "v")
            .map(|(_, value)| value);
        let video_id = video_ids.next()?;
        if video_ids.next().is_some() || !is_youtube_video_id(&video_id) {
            return None;
        }
        return Some(format!("https://www.youtube.com/watch?v={video_id}"));
    }
    if segments.len() == 2 && segments[1] == "live" && is_youtube_handle(segments[0]) {
        return Some(format!("https://www.youtube.com/{}/live", segments[0]));
    }
    if segments.len() == 3
        && segments[2] == "live"
        && is_youtube_channel_path(segments[0], segments[1])
    {
        return Some(format!(
            "https://www.youtube.com/{}/{}/live",
            segments[0], segments[1]
        ));
    }
    None
}

fn is_numeric_room_id(segment: &str) -> bool {
    !segment.is_empty() && segment.bytes().all(|byte| byte.is_ascii_digit())
}

fn chat_room_id(room: &LiveRoomDetail) -> Option<String> {
    if !room.status {
        return None;
    }
    match room.site_id {
        SiteId::Acfun
            if is_numeric_room_id(&room.room_id)
                && room.raw.get("restricted") == Some(&serde_json::Value::Bool(false)) =>
        {
            Some(room.room_id.clone())
        }
        SiteId::Bilibili => {
            crate::chat::parse_bilibili_room_id(&room.room_id).map(|id| id.to_string())
        }
        SiteId::Douyin => rlive_live::sites::douyin::parse::reflow_room_id(room).ok(),
        SiteId::Douyu if is_numeric_room_id(&room.room_id) => Some(room.room_id.clone()),
        SiteId::Huya
            if crate::chat::is_huya_room_id(&room.room_id)
                && rlive_danmaku::huya::args_from_raw(&room.raw).is_ok() =>
        {
            Some(room.room_id.clone())
        }
        SiteId::Twitch if is_twitch_login(&room.room_id) => Some(room.room_id.clone()),
        SiteId::Youtube => room
            .raw
            .get("video_id")
            .and_then(serde_json::Value::as_str)
            .filter(|value| is_youtube_video_id(value))
            .map(str::to_owned),
        _ => None,
    }
}

fn live_started_at(room: &LiveRoomDetail) -> Option<i64> {
    if room.status {
        room.live_started_at
    } else {
        None
    }
}

fn is_twitch_login(segment: &str) -> bool {
    (1..=25).contains(&segment.len())
        && segment
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

fn is_youtube_video_id(value: &str) -> bool {
    value.len() == 11
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn is_youtube_handle(segment: &str) -> bool {
    segment
        .strip_prefix('@')
        .is_some_and(is_youtube_channel_name)
}

fn is_youtube_channel_path(kind: &str, name: &str) -> bool {
    match kind {
        "channel" => {
            name.len() == 24
                && name.starts_with("UC")
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        }
        "c" | "user" => is_youtube_channel_name(name),
        _ => false,
    }
}

fn is_youtube_channel_name(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn default_quality_index(length: usize, level: &str) -> Option<usize> {
    if length == 0 {
        return None;
    }
    Some(match normalize_saved_quality_level(level) {
        "mid" => length / 2,
        "low" => length - 1,
        _ => 0,
    })
}

fn select_quality<'a>(
    qualities: &'a [LivePlayQuality],
    explicit: Option<&str>,
    level: &str,
) -> Result<Option<&'a LivePlayQuality>, String> {
    if let Some(quality) = explicit {
        return qualities
            .iter()
            .find(|item| item.quality == quality)
            .map(Some)
            .ok_or_else(|| "该画质已不可用，请重新打开直播间".to_owned());
    }
    Ok(default_quality_index(qualities.len(), level).map(|index| &qualities[index]))
}

fn rotated_source_id(
    requested: &str,
    menu: &[LiveRoomSource],
    sources: &[PlayableSource],
) -> Result<Option<String>, String> {
    if sources.iter().any(|source| source.id == requested) {
        return Ok(None);
    }
    let Some(original) = menu.iter().find(|item| item.id == requested) else {
        return Ok(None);
    };
    if original.hls_format.is_none() && original.protocol.is_none() {
        return Ok(None);
    }
    let format = (original.hls_format, original.protocol);
    let remaining: HashSet<_> = sources.iter().map(|source| source.id.as_str()).collect();
    let previous: HashSet<_> = menu.iter().map(|item| item.id.as_str()).collect();
    let index = menu
        .iter()
        .take_while(|item| item.id != requested)
        .filter(|item| {
            (item.hls_format, item.protocol) == format && !remaining.contains(item.id.as_str())
        })
        .count();
    sources
        .iter()
        .filter(|source| {
            (source.hls_format(), source.protocol()) == format
                && !previous.contains(source.id.as_str())
        })
        .nth(index)
        .map(|source| Some(source.id.clone()))
        .ok_or_else(|| "所选线路已下线，请选择其他线路。".to_owned())
}

fn select_source<'a>(
    sources: &'a [PlayableSource],
    requested_source_id: Option<&str>,
) -> Result<Option<&'a PlayableSource>, String> {
    match requested_source_id {
        Some(requested) => sources
            .iter()
            .find(|source| source.id == requested)
            .map(Some)
            .ok_or_else(|| "该线路已不可用，请重新打开直播间".into()),
        None => Ok(default_source(sources)),
    }
}

fn default_source<'a>(sources: &'a [PlayableSource]) -> Option<&'a PlayableSource> {
    sources
        .iter()
        .filter(|source| !source.is_extra_flv())
        .min_by_key(|source| source.source.priority)
}

fn bilibili_fmp4_cdn_rank(source: &PlayableSource) -> u8 {
    if !source.is_bilibili_fmp4() {
        return 0;
    }
    let Some(host) = Url::parse(&source.source.url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_ascii_lowercase))
    else {
        return 0;
    };
    if host.contains("mcdn") {
        2
    } else if host.starts_with("d1--") && host.contains("gotcha") {
        1
    } else {
        0
    }
}

fn bilibili_room_selection<'a>(
    sources: &'a [PlayableSource],
    preference: Option<PreparedSourcePreference<'_>>,
) -> SourceSelection<'a> {
    if preference.is_some_and(PreparedSourcePreference::automatic)
        && let Some(fmp4) = sources
            .iter()
            .filter(|item| item.is_bilibili_fmp4())
            .min_by_key(|item| (bilibili_fmp4_cdn_rank(item), item.source.priority))
    {
        let fallback = sources
            .iter()
            .find(|item| item.source.source_id.starts_with("bilibili:ts:"));
        return SourceSelection {
            selected: Some(fmp4),
            fallback,
            startup_fallback: fallback.is_some(),
            pinned: false,
        };
    }
    let default = sources
        .iter()
        .min_by_key(|source| (bilibili_fmp4_cdn_rank(source), source.source.priority));
    select_with_default(sources, preference, default)
}

fn prepared_source_selection<'a>(
    sources: &'a [PlayableSource],
    preference: Option<PreparedSourcePreference<'_>>,
) -> SourceSelection<'a> {
    select_with_default(sources, preference, default_source(sources))
}

fn select_with_default<'a>(
    sources: &'a [PlayableSource],
    preference: Option<PreparedSourcePreference<'_>>,
    default: Option<&'a PlayableSource>,
) -> SourceSelection<'a> {
    let preferred = preference.and_then(|preference| {
        preference
            .id
            .and_then(|id| sources.iter().find(|source| source.id == id))
            .or_else(|| {
                let index = usize::try_from(preference.index?).ok()?;
                let last = sources.len().checked_sub(1)?;
                sources.get(index.min(last))
            })
    });
    let Some(selected) = preferred.or(default) else {
        return SourceSelection::default();
    };
    SourceSelection {
        selected: Some(selected),
        fallback: default.filter(|default| default.id != selected.id),
        startup_fallback: false,
        pinned: preferred.is_some(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn twitch_start_only_applies_to_windows_live_rooms() {
        let room = RoomPlaybackMode::Room;
        let preview = RoomPlaybackMode::Preview;
        assert_eq!(
            room.hls_format(true, &SiteId::Twitch),
            MediaFormat::TwitchLiveHls
        );
        assert_eq!(room.hls_format(false, &SiteId::Twitch), MediaFormat::Hls);
        assert_eq!(preview.hls_format(true, &SiteId::Twitch), MediaFormat::Hls);
        assert_eq!(room.hls_format(true, &SiteId::Douyin), MediaFormat::Hls);
        assert_eq!(
            preview.hls_format(true, &SiteId::Bilibili),
            MediaFormat::BilibiliLiveHls
        );
    }

    #[test]
    fn hls_watchdog_only_applies_to_regular_windows_live_rooms() {
        let room = RoomPlaybackMode::Room;
        for site in [SiteId::Twitch, SiteId::Douyin, SiteId::Youtube] {
            assert!(room.uses_hls_watchdog(true, &site, PlaybackProtocol::Hls));
            assert!(!room.uses_hls_watchdog(false, &site, PlaybackProtocol::Hls));
            assert!(!room.uses_hls_watchdog(true, &site, PlaybackProtocol::Flv));
            assert!(!RoomPlaybackMode::Preview.uses_hls_watchdog(
                true,
                &site,
                PlaybackProtocol::Hls
            ));
        }
        assert!(!room.uses_hls_watchdog(true, &SiteId::Bilibili, PlaybackProtocol::Hls));
    }

    #[test]
    fn only_automatic_windows_douyu_and_huya_use_short_flv_windows() {
        let room = RoomPlaybackMode::Room;
        for (site, expected) in [
            (SiteId::Douyu, FlvStartPolicy::LowLatency),
            (SiteId::Huya, FlvStartPolicy::FragmentedMp4),
        ] {
            assert_eq!(room.flv_start_policy(true, &site, None), expected);
            for policy in [
                room.flv_start_policy(true, &site, Some("line")),
                room.flv_start_policy(false, &site, None),
                RoomPlaybackMode::Preview.flv_start_policy(true, &site, None),
            ] {
                assert_eq!(policy, FlvStartPolicy::Conservative);
            }
        }
        assert_eq!(
            room.flv_start_policy(true, &SiteId::Acfun, None),
            FlvStartPolicy::Conservative
        );
    }

    fn candidate(id: &str, priority: u32, url: &str) -> PlayUrl {
        PlayUrl::inferred(id, id, priority, url.to_owned(), Default::default())
    }

    fn source_ids(sources: &[PlayableSource]) -> Vec<&str> {
        sources.iter().map(|source| source.id.as_str()).collect()
    }

    fn quality(name: &str) -> LivePlayQuality {
        LivePlayQuality {
            quality: name.to_owned(),
            data: serde_json::Value::Null,
        }
    }

    fn public_headers() -> std::collections::HashMap<String, String> {
        [
            (
                "referer".to_owned(),
                "https://live.bilibili.com/".to_owned(),
            ),
            ("user-agent".to_owned(), "Bilibili browser UA".to_owned()),
        ]
        .into_iter()
        .collect()
    }

    #[test]
    fn lists_only_protocols_the_native_bridge_can_play() {
        let flv = candidate("flv", 0, "https://example.test/source.flv");
        assert!(
            playable_sources(
                vec![flv.clone()],
                Some(FlvKind::Douyu),
                SourceIdentity::Actual
            )
            .is_empty()
        );
        assert_eq!(
            source_ids(&playable_sources(
                vec![flv.clone()],
                Some(FlvKind::Huya),
                SourceIdentity::Actual
            )),
            vec!["flv"]
        );
        let recovered = flv.clone().with_douyu_flv_recovery("42", 0, "hw-h5");
        let backup = candidate("backup", 3, "https://example.test/backup.m3u8");
        let primary = candidate("primary", 1, "https://example.test/primary.m3u8");
        let mpeg_ts = candidate("mpeg-ts", 0, "https://example.test/source.ts")
            .with_protocol(PlaybackProtocol::MpegTs);
        let native = candidate("native", 0, "https://example.test/source.mp4")
            .with_protocol(PlaybackProtocol::Native);
        assert_eq!(
            source_ids(&playable_sources(
                vec![mpeg_ts, recovered.clone(), native, backup, primary.clone()],
                Some(FlvKind::Douyu),
                SourceIdentity::Actual
            )),
            vec!["flv", "backup", "primary"]
        );
        assert!(playable_sources(vec![flv], None, SourceIdentity::Actual).is_empty());
        assert_eq!(
            source_ids(&playable_sources(
                vec![candidate("fallback", 0, "https://example.test/source.flv")],
                None,
                SourceIdentity::Actual
            )),
            Vec::<&str>::new()
        );
        assert_eq!(
            source_ids(&playable_sources(
                vec![primary],
                Some(FlvKind::Douyu),
                SourceIdentity::Actual
            )),
            vec!["primary"]
        );
    }

    #[test]
    fn bilibili_default_source_list_only_exposes_hls() {
        let provider = resolve_site("bilibili", &ProxyRoute::Direct).unwrap();
        assert!(matches!(provider, Provider::Bilibili(_)));
        assert!(matches!(
            provider.source_identity(),
            SourceIdentity::BilibiliEndpoint
        ));
        assert!(provider.flv_kind().is_none());

        let hls = PlayUrl::inferred(
            "bilibili:1",
            "线路1",
            0,
            "https://cdn.example.test/live/room.m3u8?expires=1&token=secret".into(),
            public_headers(),
        );
        let flv = PlayUrl::inferred(
            "bilibili:2",
            "线路2",
            1,
            "https://cdn.example.test/live/room.flv?expires=1&token=secret".into(),
            public_headers(),
        );
        let sources = playable_sources(
            vec![flv, hls],
            provider.flv_kind(),
            provider.source_identity(),
        );
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0].source.protocol, PlaybackProtocol::Hls);

        let headers = source_headers(&sources[0].source).unwrap();
        assert_eq!(
            headers.get("referer").unwrap().to_str().unwrap(),
            "https://live.bilibili.com/"
        );
        assert_eq!(
            headers.get("user-agent").unwrap().to_str().unwrap(),
            "Bilibili browser UA"
        );
        assert!(headers.get("cookie").is_none());
        assert!(headers.get("authorization").is_none());
    }

    fn bilibili_room() -> PreparedRoom {
        let mut room = prepared_room("123");
        room.detail.site_id = SiteId::Bilibili;
        room.detail.url = "https://live.bilibili.com/123".into();
        room.provider = resolve_site("bilibili", &room.route).unwrap();
        room
    }

    fn bilibili_resolution() -> ResolvedRoomPlayback {
        let direct = PlayUrl::inferred(
            "bilibili:flv:https://cdn.example.test",
            "线路1",
            0,
            "https://cdn.example.test/room.flv?sig=test-only".to_owned(),
            public_headers(),
        );
        let hls = candidate(
            "bilibili:fmp4:http://127.0.0.1:0",
            0,
            "http://127.0.0.1:0/room.m3u8",
        );
        ResolvedRoomPlayback {
            qualities: vec!["高清".into()],
            selected: Some(ResolvedRoomStream {
                quality: quality("高清"),
                sources: playable_sources(vec![hls], None, SourceIdentity::BilibiliEndpoint),
                direct: DirectPlayback::Eligible { flv: vec![direct] },
            }),
        }
    }

    #[tokio::test]
    async fn bilibili_direct_room_keeps_the_hls_line_but_opens_no_relay() {
        let room = bilibili_room();
        let session = build_room_session_from_resolution(
            &room,
            RoomPlaybackMode::Room,
            bilibili_resolution(),
            None,
            Some(PreparedSourcePreference {
                id: None,
                index: None,
            }),
        )
        .await
        .unwrap();
        let token = session.playback_url.unwrap();
        assert_eq!(session.direct_protocol, Some(LiveDirectProtocol::Flv));
        assert_eq!(session.direct_hls_source_pinned, None);
        assert_eq!(session.retry_direct_on_quality, None);
        assert_eq!(session.selected_quality.as_deref(), Some("高清"));
        assert_eq!(session.sources.len(), 2);
        assert_eq!(session.hls_source_id.as_ref(), Some(&session.sources[0].id));
        assert_eq!(
            session.selected_source_id.as_ref(),
            Some(&session.sources[1].id)
        );
        assert!(token.starts_with("rlive-flv:"));
        assert!(session.can_copy_playback_url);
        assert!(!RELAY.is_active_live_hls(&token));
        assert!(!Live::wait_for_room_end(token.clone()).await.unwrap());
        for id in session
            .sources
            .iter()
            .map(|source| &source.id)
            .chain([&token])
        {
            assert!(!id.contains("cdn.example.test"));
            assert!(!id.contains("sig="));
        }
        assert_eq!(
            Live::playback_link(token.clone()).as_deref(),
            Some("https://cdn.example.test/room.flv?sig=test-only")
        );
        Live::close_room(token.clone());
        assert!(Live::playback_link(token.clone()).is_none());
        Live::close_room(token);
    }

    #[tokio::test]
    async fn bilibili_direct_menu_can_switch_back_from_hls_to_flv() {
        let room = bilibili_room();
        let mut resolution = bilibili_resolution();
        let stream = resolution.selected.as_mut().unwrap();
        let origin = "https://cdn.example.test";
        let hls = PlayUrl::inferred(
            format!("bilibili:fmp4:{origin}"),
            "线路1",
            0,
            format!("{origin}/room.m3u8"),
            public_headers(),
        );
        stream.sources = playable_sources(vec![hls], None, SourceIdentity::BilibiliEndpoint);
        let hls_id = stream.sources[0].id.clone();
        let hls = build_room_session_from_resolution(
            &room,
            RoomPlaybackMode::Room,
            resolution,
            Some(&hls_id),
            None,
        )
        .await
        .unwrap();
        let flv = hls
            .sources
            .iter()
            .find(|item| item.flv_direct == Some(true))
            .unwrap();
        assert_eq!(hls.direct_protocol, Some(LiveDirectProtocol::Hls));
        assert_eq!(hls.selected_source_id.as_ref(), Some(&hls_id));
        assert_eq!(flv.label, "FLV 直连");
        let switched = build_room_session_from_resolution(
            &room,
            RoomPlaybackMode::Room,
            bilibili_resolution(),
            Some(&flv.id),
            None,
        )
        .await
        .unwrap();
        assert_eq!(switched.direct_protocol, Some(LiveDirectProtocol::Flv));
        assert_eq!(switched.selected_source_id.as_ref(), Some(&flv.id));
        assert!(switched.hls_source_id.is_some());
        Live::close_room(hls.playback_url.unwrap());
        Live::close_room(switched.playback_url.unwrap());
    }

    #[tokio::test]
    async fn bilibili_preview_and_ineligible_hls_sources_use_the_relay() {
        let room = bilibili_room();
        let resolution = bilibili_resolution();
        let id = &resolution.selected.as_ref().unwrap().sources[0].id;
        let automatic = Some(PreparedSourcePreference {
            id: None,
            index: None,
        });
        let remembered = Some(PreparedSourcePreference {
            id: Some(id),
            index: None,
        });
        let indexed = Some(PreparedSourcePreference {
            id: None,
            index: Some(0),
        });
        for (mode, requested, preference) in [
            (RoomPlaybackMode::Preview, None, automatic),
            (RoomPlaybackMode::Room, Some(id.as_str()), None),
            (RoomPlaybackMode::Room, None, remembered),
            (RoomPlaybackMode::Room, None, indexed),
            (RoomPlaybackMode::Room, None, None),
        ] {
            let session = build_room_session_from_resolution(
                &room,
                mode,
                bilibili_resolution(),
                requested,
                preference,
            )
            .await
            .unwrap();
            assert_eq!(session.direct_protocol, None);
            assert_eq!(session.hls_source_id, None);
            assert_eq!(session.sources.len(), 1);
            assert_eq!(session.selected_source_id.as_ref(), Some(id));
            let url = session.playback_url.unwrap();
            assert!(RELAY.is_active_live_hls(&url));
            Live::close_room(url);
        }
    }

    #[test]
    fn only_opted_in_bilibili_rooms_can_select_a_direct_route() {
        use LivePlaybackRoute::{DirectHls, PreferDirect, RelayHls};

        let route = LivePlaybackRoute::for_room;
        let quality = Some("高清");
        assert_eq!(route(None, true, quality, None), None);
        assert_eq!(
            route(Some(PreferDirect), true, None, None),
            Some(PreferDirect)
        );
        for request in [PreferDirect, DirectHls, RelayHls] {
            assert_eq!(route(Some(request), false, quality, None), None);
            assert_eq!(route(Some(request), true, quality, None), Some(request));
            assert_eq!(route(Some(request), true, None, Some("line")), None);
            let expected = if request == RelayHls {
                RelayHls
            } else {
                DirectHls
            };
            assert_eq!(
                route(Some(request), true, quality, Some("line")),
                Some(expected)
            );
        }
    }

    #[tokio::test]
    async fn direct_hls_keeps_the_selected_line_and_never_exposes_a_signed_url() {
        let room = bilibili_room();
        for format in ["fmp4", "ts"] {
            let upstream = format!("https://cdn.example.test/{format}.m3u8?sig=test-only");
            let hls = PlayUrl::inferred(
                format!("bilibili:{format}:https://cdn.example.test"),
                "线路1",
                0,
                upstream.clone(),
                public_headers(),
            );
            let id = native_source_id(SourceIdentity::BilibiliEndpoint, &hls).unwrap();
            for (explicit, remembered, index) in [
                (None, None, None),
                (Some(id.as_str()), None, None),
                (None, Some(id.as_str()), None),
                (None, Some("removed"), Some(0)),
            ] {
                let mut resolved = bilibili_resolution();
                let stream = resolved.selected.as_mut().unwrap();
                stream.sources =
                    playable_sources(vec![hls.clone()], None, SourceIdentity::BilibiliEndpoint);
                let pinned = explicit.is_some() || remembered.is_some();
                if !pinned {
                    stream.direct = DirectPlayback::Eligible { flv: Vec::new() };
                }
                let session = build_room_session_from_resolution(
                    &room,
                    RoomPlaybackMode::Room,
                    resolved,
                    explicit,
                    Some(PreparedSourcePreference {
                        id: remembered,
                        index,
                    }),
                )
                .await
                .unwrap();
                let token = session.playback_url.unwrap();
                assert!(token.starts_with("rlive-hls:"));
                assert_eq!(session.direct_protocol, Some(LiveDirectProtocol::Hls));
                assert_eq!(session.direct_hls_source_pinned, pinned.then_some(true));
                assert_eq!(session.retry_direct_on_quality, None);
                assert_eq!(session.prefer_fmp4, (format == "fmp4").then_some(true));
                assert_eq!(session.hls_source_id, None);
                assert_eq!(session.selected_source_id.as_ref(), Some(&id));
                assert_eq!(session.sources.len(), 1 + usize::from(pinned));
                assert_eq!(
                    session
                        .sources
                        .iter()
                        .any(|item| item.flv_direct == Some(true)),
                    pinned
                );
                assert_eq!(session.selected_quality.as_deref(), Some("高清"));
                assert!(session.can_copy_playback_url);
                assert!(!RELAY.is_active_live_hls(&token));
                assert!(!Live::wait_for_room_end(token.clone()).await.unwrap());
                for value in [&id, &token, &session.sources[0].label] {
                    assert!(!value.contains("cdn.example.test") && !value.contains("sig="));
                }
                assert_eq!(Live::playback_link(token.clone()).as_ref(), Some(&upstream));
                Live::close_room(token.clone());
                assert!(Live::playback_link(token).is_none());
            }
        }
    }

    #[tokio::test]
    async fn captions_disable_both_direct_protocols_after_prefetch() {
        let room = bilibili_room();
        let mut resolved = bilibili_resolution();
        resolved.require_relay();
        let stream = resolved.selected.as_ref().unwrap();
        assert!(matches!(stream.direct, DirectPlayback::Disabled));
        let session = build_room_session_from_resolution(
            &room,
            RoomPlaybackMode::Room,
            resolved,
            None,
            Some(PreparedSourcePreference {
                id: None,
                index: None,
            }),
        )
        .await
        .unwrap();
        let url = session.playback_url.unwrap();
        assert_eq!(session.direct_protocol, None);
        assert!(RELAY.is_active_live_hls(&url));
        Live::close_room(url);
    }

    #[tokio::test]
    async fn only_mismatched_eligible_rooms_can_retry_direct_on_quality_change() {
        let room = bilibili_room();
        for (pinned, require_relay, preview) in [
            (false, false, false),
            (true, false, false),
            (true, true, false),
            (false, false, true),
        ] {
            let mut resolved = bilibili_resolution();
            resolved.selected.as_mut().unwrap().direct = DirectPlayback::QualityMismatch;
            if require_relay {
                resolved.require_relay();
            }
            let session = build_room_session_from_resolution(
                &room,
                if preview {
                    RoomPlaybackMode::Preview
                } else {
                    RoomPlaybackMode::Room
                },
                resolved,
                None,
                Some(PreparedSourcePreference {
                    id: None,
                    index: pinned.then_some(0),
                }),
            )
            .await
            .unwrap();
            let retry = !preview && !require_relay;
            assert_eq!(session.retry_direct_on_quality, retry.then_some(true));
            assert_eq!(
                session.direct_hls_source_pinned,
                (retry && pinned).then_some(true)
            );
            assert_eq!(session.direct_protocol, None);
            let url = session.playback_url.unwrap();
            assert!(RELAY.is_active_live_hls(&url));
            Live::close_room(url);
        }
    }

    #[test]
    fn direct_bilibili_excludes_custom_proxy_and_other_sites() {
        let mut room = bilibili_room();
        assert!(room.direct_bilibili().is_some());
        assert!(prepared_room("other").direct_bilibili().is_none());
        room.route = ProxyRoute::Custom("http://proxy.example.test".into());
        assert!(room.direct_bilibili().is_none());
    }

    #[tokio::test]
    async fn account_bilibili_uses_hls_without_exporting_the_upstream_url() {
        let mut room = bilibili_room();
        room.provider = room
            .provider
            .with_playback_cookie(&room.route, "test=1".into())
            .unwrap();
        for (preview, require_relay) in [(false, false), (true, false), (false, true)] {
            let mut resolved = bilibili_resolution();
            let is_direct = !preview && !require_relay;
            if is_direct {
                let hls = PlayUrl::inferred(
                    "bilibili:fmp4:https://cdn.example.test",
                    "线路1",
                    0,
                    "https://cdn.example.test/live.m3u8?sig=test-only".to_owned(),
                    public_headers(),
                );
                resolved.selected.as_mut().unwrap().sources =
                    playable_sources(vec![hls], None, SourceIdentity::BilibiliEndpoint);
            }
            if require_relay {
                resolved.require_relay();
            }
            let session = build_room_session_from_resolution(
                &room,
                if preview {
                    RoomPlaybackMode::Preview
                } else {
                    RoomPlaybackMode::Room
                },
                resolved,
                None,
                Some(PreparedSourcePreference {
                    id: None,
                    index: None,
                }),
            )
            .await
            .unwrap();
            let token = session.playback_url.unwrap();
            assert_eq!(
                session.direct_protocol,
                is_direct.then_some(LiveDirectProtocol::Hls)
            );
            assert_eq!(token.starts_with("rlive-hls:"), is_direct);
            assert_eq!(session.selected_quality.as_deref(), Some("高清"));
            assert_eq!(session.sources.len(), 1);
            let selected = &session.sources[0];
            assert_eq!(session.selected_source_id.as_ref(), Some(&selected.id));
            assert!(!session.can_copy_playback_url);
            assert!(Live::playback_link(token.clone()).is_none());
            for value in [&selected.id, &selected.label, &token] {
                assert!(!value.contains("cdn.example.test") && !value.contains("sig="));
            }
            Live::close_room(token);
        }
    }

    #[test]
    fn formal_playback_uses_site_cookie_from_read_only_settings_snapshot() {
        use crate::account::read_site_session;

        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("rlive.db");
        rlive_db_schema::create_new_database(&path).unwrap();
        let writer = rlive_history::open_existing_read_write(&path).unwrap();
        crate::settings::set_proxy_settings(&writer, "off", None).unwrap();
        for (site, cookie) in [
            (SiteId::Bilibili, "SESSDATA=test-only"),
            (SiteId::Douyin, "sessionid=test-only"),
            (SiteId::Huya, "yyuid=12345"),
        ] {
            rlive_account::set_cookie(&writer, &site, &format!("Cookie: {cookie}")).unwrap();
        }
        rlive_account::set_cookie(&writer, &SiteId::Douyu, "bad\nheader=test-only").unwrap();

        let reader = rlive_history::open_existing_read_only(&path).unwrap();
        let site = RoomPlaybackMode::Room.account_site("bilibili");
        for (site_id, expected) in [
            ("bilibili", "SESSDATA=test-only"),
            ("douyin", "sessionid=test-only"),
            ("huya", "yyuid=12345"),
        ] {
            let account_site = RoomPlaybackMode::Room.account_site(site_id);
            let (settings, cookie) = read_site_session(&reader, account_site.as_ref()).unwrap();
            assert_eq!(settings.proxy_route(), ProxyRoute::Direct);
            assert_eq!(cookie.as_deref(), Some(expected));
            let preview = RoomPlaybackMode::Preview.account_site(site_id);
            let (_, preview_cookie) = read_site_session(&reader, preview.as_ref()).unwrap();
            assert!(preview_cookie.is_none());
        }
        let douyu = RoomPlaybackMode::Room.account_site("douyu");
        let (_, douyu_cookie) = read_site_session(&reader, douyu.as_ref()).unwrap();
        assert!(douyu_cookie.is_none());
        assert!(RoomPlaybackMode::Room.account_site("twitch").is_none());

        writer.execute("DROP TABLE cookies", []).unwrap();
        let (_, fallback_cookie) = read_site_session(&reader, site.as_ref()).unwrap();
        assert!(fallback_cookie.is_none());
        assert!(!reader.table_exists(Some("main"), "cookies").unwrap());
    }

    #[test]
    fn web_account_playback_cannot_share_a_source_with_public_headers() {
        let route = ProxyRoute::Direct;
        let source = candidate("line", 0, "https://example.test/stream.m3u8");
        let headers = source_headers(&source).unwrap();
        for site in ["bilibili", "douyin", "douyu", "huya"] {
            let provider = resolve_site(site, &route).unwrap();
            assert!(provider.can_share_source(&headers));
            let provider = provider
                .with_playback_cookie(&route, "session=test-only".into())
                .unwrap();
            assert!(!provider.can_share_source(&headers));
        }
    }

    #[test]
    fn douyin_chat_uses_the_verified_internal_room_id() {
        let detail = LiveRoomDetail {
            site_id: SiteId::Douyin,
            room_id: "646454278948".into(),
            title: "测试直播间".into(),
            cover: String::new(),
            user_name: "主播".into(),
            user_avatar: String::new(),
            online: 1,
            status: true,
            live_started_at: None,
            notice: String::new(),
            url: "https://live.douyin.com/646454278948".into(),
            raw: serde_json::json!({
                "room_id": "7717426699633199898",
                "web_rid": "646454278948",
            }),
        };
        assert_eq!(
            chat_room_id(&detail).as_deref(),
            Some("7717426699633199898")
        );

        let mut offline = detail;
        offline.status = false;
        assert_eq!(chat_room_id(&offline), None);
    }

    #[test]
    fn douyin_resolves_to_the_anonymous_provider_and_plays_hls_only() {
        let provider = resolve_site("douyin", &ProxyRoute::Direct).unwrap();
        assert!(matches!(provider, Provider::Douyin(_)));
        assert!(matches!(
            provider.source_identity(),
            SourceIdentity::DouyinEndpoint
        ));
        assert!(provider.flv_kind().is_none());

        let hls = PlayUrl::inferred(
            "douyin:hls",
            "线路1",
            0,
            "https://cdn.example.test/live/room.m3u8?expires=1&token=secret".into(),
            public_headers(),
        );
        let flv = PlayUrl::inferred(
            "douyin:flv",
            "线路2",
            1,
            "https://cdn.example.test/live/room.flv?expires=1&token=secret".into(),
            public_headers(),
        );
        let sources = playable_sources(
            vec![flv, hls],
            provider.flv_kind(),
            provider.source_identity(),
        );
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0].source.protocol, PlaybackProtocol::Hls);
        assert!(sources[0].id.starts_with("douyin#"));
        let mut renewed = sources[0].source.clone();
        renewed.url = "https://cdn.example.test/live/room.m3u8?expires=2".into();
        renewed.source_id = "douyin:2".into();
        assert_eq!(
            native_source_id(provider.source_identity(), &renewed).unwrap(),
            sources[0].id
        );
    }

    #[test]
    fn bilibili_line_reuses_the_anonymous_origin_and_format_identity() {
        let line = |id, url| {
            native_source_id(SourceIdentity::BilibiliEndpoint, &candidate(id, 0, url)).unwrap()
        };
        let ts_cdn = line(
            "bilibili:ts:https://cdn.example.test",
            "https://cdn.example.test/live/first.m3u8?sig=old",
        );
        assert_eq!(
            ts_cdn,
            line(
                "bilibili:ts:https://cdn.example.test",
                "https://cdn.example.test/rotated/second.m3u8?sig=new",
            )
        );
        assert_ne!(
            ts_cdn,
            line(
                "bilibili:fmp4:https://cdn.example.test",
                "https://cdn.example.test/live/first.m3u8?sig=old",
            )
        );
        assert_ne!(
            ts_cdn,
            line(
                "bilibili:ts:https://backup.example.test",
                "https://backup.example.test/live/first.m3u8?sig=old",
            )
        );
        assert!(ts_cdn.starts_with("bilibili#"));
        assert!(!ts_cdn.contains("cdn.example.test"));
        assert!(!ts_cdn.contains("sig=old"));
    }

    #[test]
    fn bilibili_missing_origin_does_not_fall_back_to_another_line() {
        let selected = playable_sources(
            vec![candidate(
                "bilibili:ts:https://cdn-a.example.test",
                0,
                "https://cdn-a.example.test/live/first.m3u8?sig=old",
            )],
            None,
            SourceIdentity::BilibiliEndpoint,
        );
        let selected_id = selected[0].id.clone();

        // 同一格式的另一个 origin 不能顶替原线路，即使上游把它排在第一位。
        let reparsed = playable_sources(
            vec![candidate(
                "bilibili:ts:https://cdn-b.example.test",
                0,
                "https://cdn-b.example.test/rotated/second.m3u8?sig=new",
            )],
            None,
            SourceIdentity::BilibiliEndpoint,
        );
        assert_eq!(
            select_source(&reparsed, Some(&selected_id)).err().unwrap(),
            "该线路已不可用，请重新打开直播间"
        );
    }

    #[test]
    fn bilibili_manual_switch_pairs_rotated_lines_without_reusing_other_menu_entries() {
        let sources = |lines: &[(&str, &str)]| {
            playable_sources(
                lines
                    .iter()
                    .enumerate()
                    .map(|(index, (format, host))| {
                        let origin = format!("https://{host}.example.test");
                        PlayUrl::inferred(
                            format!("bilibili:{format}:{origin}"),
                            format!("线路{}", index + 1),
                            index as u32,
                            format!("{origin}/live.m3u8"),
                            public_headers(),
                        )
                    })
                    .collect(),
                None,
                SourceIdentity::BilibiliEndpoint,
            )
        };
        let original = sources(&[
            ("ts", "ts"),
            ("fmp4", "old1"),
            ("fmp4", "kept"),
            ("fmp4", "old2"),
        ]);
        let menu: Vec<_> = original.iter().map(PlayableSource::menu_item).collect();
        assert_eq!(menu[0].label, "线路1");
        assert_eq!(menu[0].hls_format, Some(LiveHlsFormat::Ts));
        assert_eq!(menu[1].label, "线路2");
        assert_eq!(menu[1].hls_format, Some(LiveHlsFormat::Fmp4));
        let updated = sources(&[
            ("fmp4", "kept"),
            ("fmp4", "new1"),
            ("ts", "new-ts"),
            ("fmp4", "new2"),
        ]);
        assert_eq!(
            rotated_source_id(&menu[2].id, &menu, &updated).unwrap(),
            None
        );
        for (before, after) in [(0, 2), (1, 1), (3, 3)] {
            assert_eq!(
                rotated_source_id(&menu[before].id, &menu, &updated).unwrap(),
                Some(updated[after].id.clone())
            );
        }
        let absent = sources(&[("fmp4", "kept"), ("ts", "new-ts")]);
        assert!(rotated_source_id(&menu[1].id, &menu, &absent).is_err());
    }

    #[test]
    fn live_manual_switch_only_pairs_new_endpoints_of_the_requested_protocol() {
        let line = |id: &str, ext: &str| PlayableSource {
            id: id.into(),
            label: "线路".into(),
            source: candidate(id, 0, &format!("https://cdn.example.test/stream.{ext}")),
        };
        let old = [
            line("old1", "flv"),
            line("kept", "flv"),
            line("hls", "m3u8"),
            line("old2", "flv"),
        ];
        let menu: Vec<_> = old.iter().map(PlayableSource::menu_item).collect();
        let fresh = [
            line("new-hls", "m3u8"),
            line("new1", "flv"),
            line("new2", "flv"),
            line("kept", "flv"),
        ];
        for (id, expected) in [
            ("old1", Some("new1")),
            ("kept", None),
            ("old2", Some("new2")),
            ("hls", Some("new-hls")),
        ] {
            assert_eq!(
                rotated_source_id(id, &menu, &fresh).unwrap().as_deref(),
                expected
            );
        }
        assert!(rotated_source_id("old1", &menu, &fresh[..1]).is_err());
        assert!(rotated_source_id("old2", &menu, &fresh[..2]).is_err());
        assert!(select_source(&fresh, Some("old1")).is_err());
    }

    #[test]
    fn public_room_urls_accept_real_site_pages() {
        for (site, raw, expected) in [
            (
                SiteId::Bilibili,
                "https://live.bilibili.com/14709735",
                "https://live.bilibili.com/14709735",
            ),
            (
                SiteId::Acfun,
                "https://live.acfun.cn/live/23682490",
                "https://live.acfun.cn/live/23682490",
            ),
            (
                SiteId::Douyu,
                "https://www.douyu.com/5526219",
                "https://www.douyu.com/5526219",
            ),
            (
                SiteId::Huya,
                "https://www.huya.com/417221",
                "https://www.huya.com/417221",
            ),
            (
                SiteId::Douyin,
                "https://live.douyin.com/123456",
                "https://live.douyin.com/123456",
            ),
            (
                SiteId::Twitch,
                "https://www.twitch.tv/caedrel",
                "https://www.twitch.tv/caedrel",
            ),
        ] {
            assert_eq!(public_room_url(&site, raw).as_deref(), Some(expected));
        }
    }

    #[test]
    fn youtube_room_url_keeps_only_public_video_or_channel_identity() {
        assert_eq!(
            public_room_url(
                &SiteId::Youtube,
                "https://www.youtube.com/watch?v=gP-y56XDRIA&si=secret&feature=share"
            )
            .as_deref(),
            Some("https://www.youtube.com/watch?v=gP-y56XDRIA")
        );
        assert_eq!(
            public_room_url(
                &SiteId::Youtube,
                "https://www.youtube.com/@Example/live?si=secret"
            )
            .as_deref(),
            Some("https://www.youtube.com/@Example/live")
        );
        assert_eq!(
            public_room_url(
                &SiteId::Youtube,
                "https://www.youtube.com/channel/UC1234567890123456789012/live"
            )
            .as_deref(),
            Some("https://www.youtube.com/channel/UC1234567890123456789012/live")
        );
        assert_eq!(
            public_room_url(
                &SiteId::Youtube,
                "https://www.youtube.com/watch?v=gP-y56XDRIA&v=abcdefghijk"
            ),
            None
        );
    }

    #[test]
    fn room_urls_reject_loopback_signed_and_cross_site_addresses() {
        for raw in [
            "http://live.bilibili.com/14709735",
            "https://127.0.0.1/14709735",
            "https://live.bilibili.com:8443/14709735",
            "https://user:password@live.bilibili.com/14709735",
            "https://live.bilibili.com/14709735?token=secret",
            "https://live.bilibili.com/14709735#chat",
            "https://cdn.example.test/live/14709735.m3u8?token=secret",
        ] {
            assert_eq!(public_room_url(&SiteId::Bilibili, raw), None, "{raw}");
        }

        assert_eq!(
            public_room_url(&SiteId::Bilibili, "https://www.twitch.tv/caedrel"),
            None
        );
        assert_eq!(
            public_room_url(&SiteId::Twitch, "https://live.bilibili.com/14709735"),
            None
        );
        assert_eq!(
            public_room_url(
                &SiteId::Youtube,
                "https://www.youtube.com.evil.test/watch?v=gP-y56XDRIA"
            ),
            None
        );

        for raw in [
            "http://live.douyin.com/123456",
            "https://www.douyin.com/123456",
            "https://live.douyin.com.evil.test/123456",
            "https://live.douyin.com:8443/123456",
            "https://user:password@live.douyin.com/123456",
            "https://live.douyin.com/not-a-room",
            "https://live.douyin.com/123456/extra",
            "https://live.douyin.com/123456?token=secret",
            "https://live.douyin.com/123456#chat",
        ] {
            assert_eq!(public_room_url(&SiteId::Douyin, raw), None, "{raw}");
        }
    }

    #[test]
    fn default_quality_index_maps_saved_levels_and_handles_empty_lists() {
        assert_eq!(default_quality_index(0, "high"), None);
        assert_eq!(default_quality_index(0, "mid"), None);
        assert_eq!(default_quality_index(0, "low"), None);
        assert_eq!(default_quality_index(1, "low"), Some(0));
        assert_eq!(default_quality_index(3, "high"), Some(0));
        assert_eq!(default_quality_index(3, "mid"), Some(1));
        assert_eq!(default_quality_index(3, "low"), Some(2));
        assert_eq!(default_quality_index(4, "mid"), Some(2));
        assert_eq!(default_quality_index(4, "unknown"), Some(0));
    }

    #[test]
    fn explicit_quality_takes_precedence_and_invalid_reselection_fails() {
        let qualities = vec![quality("原画"), quality("高清"), quality("流畅")];

        let explicit = select_quality(&qualities, Some("流畅"), "high")
            .unwrap()
            .unwrap();
        assert_eq!(explicit.quality, "流畅");

        let configured = select_quality(&qualities, None, "mid").unwrap().unwrap();
        assert_eq!(configured.quality, "高清");

        assert_eq!(
            select_quality(&qualities, Some("已下线"), "high")
                .err()
                .unwrap(),
            "该画质已不可用，请重新打开直播间"
        );
        assert!(select_quality(&[], None, "low").unwrap().is_none());
    }

    #[test]
    fn default_selection_uses_upstream_priority() {
        let sources = playable_sources(
            vec![
                candidate("backup", 3, "https://example.test/backup.m3u8"),
                candidate("primary", 1, "https://example.test/primary.m3u8"),
            ],
            None,
            SourceIdentity::Actual,
        );
        assert_eq!(
            select_source(&sources, None)
                .unwrap()
                .unwrap()
                .source
                .source_id,
            "primary"
        );
    }

    #[test]
    fn bilibili_only_offers_ts_startup_fallback_for_automatic_fmp4_entry() {
        let sources = playable_sources(
            vec![
                candidate(
                    "bilibili:ts:https://cdn.test",
                    0,
                    "https://cdn.test/ts.m3u8",
                ),
                candidate(
                    "bilibili:fmp4:https://cdn.test",
                    1,
                    "https://cdn.test/mp4.m3u8",
                ),
            ],
            None,
            SourceIdentity::BilibiliEndpoint,
        );
        let automatic = Some(PreparedSourcePreference {
            id: None,
            index: None,
        });
        let entry = bilibili_room_selection(&sources, automatic);
        assert_eq!(entry.selected.unwrap().id, sources[1].id);
        assert_eq!(entry.fallback.unwrap().id, sources[0].id);
        assert!(entry.startup_fallback);

        let switch = PreparedSourcePreference::for_quality(true, None, Some(true));
        let changed = bilibili_room_selection(&sources, switch);
        assert!(changed.selected.unwrap().is_bilibili_fmp4());
        assert!(!changed.fallback.unwrap().is_bilibili_fmp4());
        assert!(changed.startup_fallback);

        let retry = bilibili_room_selection(&sources, None);
        assert_eq!(retry.selected.unwrap().id, sources[0].id);
        assert!(retry.fallback.is_none());
        assert!(!retry.startup_fallback);

        for single in sources.chunks(1) {
            let only = bilibili_room_selection(single, automatic);
            assert_eq!(only.selected.unwrap().id, single[0].id);
            assert!(only.fallback.is_none());
            assert!(!only.startup_fallback);
        }

        for (id, index, expected) in [
            (Some(sources[0].id.as_str()), Some(1), 0),
            (Some(sources[1].id.as_str()), None, 1),
            (None, Some(0), 0),
            (Some("removed"), Some(1), 1),
        ] {
            let saved =
                bilibili_room_selection(&sources, Some(PreparedSourcePreference { id, index }));
            assert_eq!(saved.selected.unwrap().id, sources[expected].id);
            assert_eq!(saved.selected.unwrap().is_bilibili_fmp4(), expected == 1);
            assert!(!saved.startup_fallback);
        }
    }

    #[test]
    fn bilibili_automatic_fmp4_prefers_direct_edge_and_keeps_saved_lines() {
        let sources = playable_sources(
            vec![
                candidate(
                    "bilibili:ts:https://ts.example.test",
                    0,
                    "https://ts.example.test/ts.m3u8",
                ),
                candidate(
                    "bilibili:fmp4:https://d1--cn-gotcha204.bilivideo.com",
                    1,
                    "https://d1--cn-gotcha204.bilivideo.com/a.m3u8",
                ),
                candidate(
                    "bilibili:fmp4:https://cn-jssz-cm-02-09.bilivideo.com",
                    2,
                    "https://cn-jssz-cm-02-09.bilivideo.com/a.m3u8",
                ),
            ],
            None,
            SourceIdentity::BilibiliEndpoint,
        );
        let automatic = Some(PreparedSourcePreference {
            id: None,
            index: None,
        });
        let selected = bilibili_room_selection(&sources, automatic)
            .selected
            .unwrap();
        assert_eq!(
            selected.source.source_id,
            "bilibili:fmp4:https://cn-jssz-cm-02-09.bilivideo.com"
        );
        assert_eq!(
            sources
                .iter()
                .map(|source| source.source.source_id.as_str())
                .collect::<Vec<_>>(),
            [
                "bilibili:ts:https://ts.example.test",
                "bilibili:fmp4:https://d1--cn-gotcha204.bilivideo.com",
                "bilibili:fmp4:https://cn-jssz-cm-02-09.bilivideo.com",
            ]
        );

        let saved = bilibili_room_selection(
            &sources,
            Some(PreparedSourcePreference {
                id: None,
                index: Some(1),
            }),
        );
        assert_eq!(
            saved.selected.unwrap().source.source_id,
            "bilibili:fmp4:https://d1--cn-gotcha204.bilivideo.com"
        );
        assert!(saved.pinned);

        let dispatch_only = playable_sources(
            vec![candidate(
                "bilibili:fmp4:https://d1--cn-gotcha204.bilivideo.com",
                0,
                "https://d1--cn-gotcha204.bilivideo.com/a.m3u8",
            )],
            None,
            SourceIdentity::BilibiliEndpoint,
        );
        assert_eq!(
            bilibili_room_selection(&dispatch_only, automatic)
                .selected
                .unwrap()
                .source
                .source_id,
            "bilibili:fmp4:https://d1--cn-gotcha204.bilivideo.com"
        );

        let direct_and_mcdn = playable_sources(
            vec![
                candidate(
                    "bilibili:fmp4:https://mcdn.example.test",
                    0,
                    "https://mcdn.example.test/a.m3u8",
                ),
                candidate(
                    "bilibili:fmp4:https://edge.example.test",
                    1,
                    "https://edge.example.test/a.m3u8",
                ),
            ],
            None,
            SourceIdentity::BilibiliEndpoint,
        );
        assert_eq!(
            bilibili_room_selection(&direct_and_mcdn, automatic)
                .selected
                .unwrap()
                .source
                .source_id,
            "bilibili:fmp4:https://edge.example.test"
        );
    }

    #[test]
    fn bilibili_fmp4_only_ranks_cdn_for_room_selection() {
        let sources = playable_sources(
            vec![
                candidate(
                    "bilibili:fmp4:https://d1--cn-gotcha204.example.test",
                    0,
                    "https://d1--cn-gotcha204.example.test/a.m3u8",
                ),
                candidate(
                    "bilibili:fmp4:https://edge.example.test",
                    1,
                    "https://edge.example.test/a.m3u8",
                ),
            ],
            None,
            SourceIdentity::BilibiliEndpoint,
        );
        let automatic = Some(PreparedSourcePreference {
            id: None,
            index: None,
        });
        for preference in [None, automatic] {
            let room = bilibili_room_selection(&sources, preference);
            assert_eq!(room.selected.unwrap().id, sources[1].id);
            assert!(room.fallback.is_none());
            let shared = prepared_source_selection(&sources, preference);
            assert_eq!(shared.selected.unwrap().id, sources[0].id);
        }
        let recording = select_source(&sources, None).unwrap().unwrap();
        assert_eq!(recording.id, sources[0].id);
    }

    #[test]
    fn quality_switch_only_keeps_fmp4_on_opted_in_bilibili_without_a_line() {
        for (direct_bilibili, source_id, prefer_fmp4) in [
            (false, None, Some(true)),
            (true, Some("chosen"), Some(true)),
            (true, None, Some(false)),
            (true, None, None),
        ] {
            let preference =
                PreparedSourcePreference::for_quality(direct_bilibili, source_id, prefer_fmp4);
            assert!(preference.is_none());
        }
    }

    #[test]
    fn android_prefers_matching_douyin_flv_but_keeps_hls_for_pinned_and_relay_sessions() {
        let mut sources = playable_sources(
            vec![candidate("hls", 0, "https://cdn.example/live.m3u8")],
            None,
            SourceIdentity::DouyinEndpoint,
        );
        let flv = candidate("flv", 1, "https://cdn.example/live.flv");
        sources.push(PlayableSource {
            id: native_source_id(SourceIdentity::DouyinEndpoint, &flv).unwrap(),
            label: "FLV 直连".into(),
            source: flv,
        });
        let automatic = prepared_source_selection(&sources, None);
        assert_eq!(
            automatic.for_playback(&sources, true).unwrap().id,
            sources[1].id
        );
        assert_eq!(
            automatic.for_playback(&sources, false).unwrap().id,
            sources[0].id
        );
        let pinned = prepared_source_selection(
            &sources,
            Some(PreparedSourcePreference {
                id: Some(&sources[0].id),
                index: None,
            }),
        );
        assert_eq!(
            pinned.for_playback(&sources, true).unwrap().id,
            sources[0].id
        );
        let mut resolved = ResolvedRoomPlayback {
            qualities: vec!["高清".into()],
            selected: Some(ResolvedRoomStream {
                quality: quality("高清"),
                sources,
                direct: DirectPlayback::SelectedLine,
            }),
        };
        resolved.require_relay();
        let stream = resolved.selected.unwrap();
        assert!(matches!(stream.direct, DirectPlayback::Disabled));
        assert_eq!(stream.sources.len(), 1);
        assert_eq!(stream.sources[0].source.protocol, PlaybackProtocol::Hls);
    }

    #[test]
    fn prepared_selection_prefers_stable_id_then_clamps_display_index() {
        let sources = playable_sources(
            vec![
                candidate("backup", 3, "https://example.test/backup.m3u8"),
                candidate("primary", 1, "https://example.test/primary.m3u8"),
                candidate("overflow", 2, "https://example.test/overflow.m3u8"),
            ],
            None,
            SourceIdentity::Actual,
        );

        let by_id = prepared_source_selection(
            &sources,
            Some(PreparedSourcePreference {
                id: Some("overflow"),
                index: Some(0),
            }),
        );
        assert_eq!(by_id.selected.unwrap().id, "overflow");
        assert_eq!(by_id.fallback.unwrap().id, "primary");

        let clamped = prepared_source_selection(
            &sources,
            Some(PreparedSourcePreference {
                id: Some("removed"),
                index: Some(u32::MAX),
            }),
        );
        assert_eq!(clamped.selected.unwrap().id, "overflow");
        assert_eq!(clamped.fallback.unwrap().id, "primary");

        let no_position = prepared_source_selection(
            &sources,
            Some(PreparedSourcePreference {
                id: Some("removed"),
                index: None,
            }),
        );
        assert_eq!(no_position.selected.unwrap().id, "primary");
        assert!(no_position.fallback.is_none());

        let no_preference = prepared_source_selection(&sources, None);
        assert_eq!(no_preference.selected.unwrap().id, "primary");
        assert!(no_preference.fallback.is_none());
    }

    #[test]
    fn requested_source_must_still_exist() {
        let sources = playable_sources(
            vec![candidate("backup", 3, "https://example.test/backup.m3u8")],
            None,
            SourceIdentity::Actual,
        );
        assert_eq!(
            select_source(&sources, Some("primary")).err().unwrap(),
            "该线路已不可用，请重新打开直播间"
        );
    }

    #[test]
    fn twitch_sources_keep_the_actual_source_id() {
        let sources = playable_sources(
            vec![candidate(
                "twitch:chunked",
                0,
                "https://example.test/live.m3u8?sig=secret",
            )],
            None,
            SourceIdentity::Actual,
        );
        assert_eq!(source_ids(&sources), vec!["twitch:chunked"]);
    }

    #[test]
    fn acfun_line_follows_the_endpoint_not_the_hosts_position() {
        let line = |id, url| {
            native_source_id(SourceIdentity::AcfunEndpoint, &candidate(id, 0, url)).unwrap()
        };
        let previous = line("cdn.example", "https://cdn.example/a.flv?sig=old");
        assert_eq!(
            previous,
            line("cdn.example#2", "https://cdn.example/a.flv?sig=new")
        );
        assert_ne!(
            previous,
            line("cdn.example", "https://cdn.example/b.flv?sig=old")
        );
        assert!(!previous.contains("cdn.example"));
    }

    #[test]
    fn huya_identity_survives_signature_updates_and_reordering() {
        let first = candidate(
            "huya:AL",
            0,
            "http://al.flv.huya.com/src/stream-a.flv?wsSecret=old#frag",
        );
        let first_resigned = candidate(
            "huya:AL",
            0,
            "http://al.flv.huya.com/src/stream-a.flv?wsSecret=new",
        );
        let second = candidate(
            "huya:AL",
            1,
            "http://tx.flv.huya.com/src/stream-b.flv?wsSecret=old",
        );
        let before = playable_sources(
            vec![first, second.clone()],
            Some(FlvKind::Huya),
            SourceIdentity::HuyaEndpoint,
        );
        let first_id = before[0].id.clone();

        assert_eq!(before.len(), 2);
        assert_ne!(before[0].id, before[1].id);
        assert!(!before[0].id.contains("http"));
        assert!(!before[0].id.contains("wsSecret"));
        assert!(!before[0].id.contains("stream-a"));
        assert!(!before[0].id.contains("user-agent"));

        let after = playable_sources(
            vec![second, first_resigned],
            Some(FlvKind::Huya),
            SourceIdentity::HuyaEndpoint,
        );
        assert_eq!(after[1].id, first_id);
        let selected = select_source(&after, Some(&first_id)).unwrap().unwrap();
        assert_eq!(selected.source.source_id, "huya:AL");
        assert_eq!(
            stable_endpoint(&selected.source.url).as_deref(),
            Some("http://al.flv.huya.com/src/stream-a.flv")
        );
    }

    #[test]
    fn huya_numeric_source_ids_follow_the_endpoint() {
        let first = candidate(
            "huya:1",
            0,
            "http://al.flv.huya.com/src/stream-a.flv?wsSecret=old",
        );
        let second = candidate(
            "huya:2",
            1,
            "http://tx.flv.huya.com/src/stream-b.flv?wsSecret=old",
        );
        let before = playable_sources(
            vec![first, second],
            Some(FlvKind::Huya),
            SourceIdentity::HuyaEndpoint,
        );
        let first_id = before[0].id.clone();
        assert!(first_id.starts_with("huya#"));
        assert!(!first_id.starts_with("huya:1"));

        // 重排后上游把原来的第二路编号为 1、第一路编号为 2，
        // 身份必须继续跟随实际流，而不是跟随数字下标。
        let after = playable_sources(
            vec![
                candidate(
                    "huya:2",
                    0,
                    "http://al.flv.huya.com/src/stream-a.flv?wsSecret=new",
                ),
                candidate(
                    "huya:1",
                    1,
                    "http://tx.flv.huya.com/src/stream-b.flv?wsSecret=new",
                ),
            ],
            Some(FlvKind::Huya),
            SourceIdentity::HuyaEndpoint,
        );
        assert_eq!(after[0].id, first_id);
        let selected = select_source(&after, Some(&first_id)).unwrap().unwrap();
        assert_eq!(
            stable_endpoint(&selected.source.url).as_deref(),
            Some("http://al.flv.huya.com/src/stream-a.flv")
        );
    }

    #[test]
    fn duplicate_final_source_ids_are_removed() {
        let sources = playable_sources(
            vec![
                candidate(
                    "huya:AL",
                    0,
                    "http://al.flv.huya.com/src/stream-a.flv?wsSecret=first",
                ),
                candidate(
                    "huya:AL",
                    1,
                    "http://al.flv.huya.com/src/stream-a.flv?wsSecret=second",
                ),
                candidate(
                    "huya:AL",
                    2,
                    "http://tx.flv.huya.com/src/stream-b.flv?wsSecret=first",
                ),
            ],
            Some(FlvKind::Huya),
            SourceIdentity::HuyaEndpoint,
        );
        assert_eq!(sources.len(), 2);
        let unique = sources
            .iter()
            .map(|source| source.id.as_str())
            .collect::<HashSet<_>>();
        assert_eq!(unique.len(), sources.len());
        assert_eq!(
            stable_endpoint(&sources[0].source.url).as_deref(),
            Some("http://al.flv.huya.com/src/stream-a.flv")
        );
    }

    #[test]
    fn huya_source_disappears_instead_of_falling_back() {
        let first = candidate(
            "huya:AL",
            0,
            "http://al.flv.huya.com/src/stream-a.flv?wsSecret=old",
        );
        let first_id = playable_sources(
            vec![first],
            Some(FlvKind::Huya),
            SourceIdentity::HuyaEndpoint,
        )[0]
        .id
        .clone();
        let remaining = playable_sources(
            vec![candidate(
                "huya:AL",
                0,
                "http://tx.flv.huya.com/src/stream-b.flv?wsSecret=new",
            )],
            Some(FlvKind::Huya),
            SourceIdentity::HuyaEndpoint,
        );
        assert_eq!(
            select_source(&remaining, Some(&first_id)).err().unwrap(),
            "该线路已不可用，请重新打开直播间"
        );
    }

    #[test]
    fn only_bilibili_hls_transport_failures_are_marked_for_recovery() {
        let failure = AppError::new("bilibili_http_error", "https://example.test/?sig=private");
        for route in [LivePlaybackRoute::DirectHls, LivePlaybackRoute::RelayHls] {
            let route = Some(route);
            assert_eq!(
                playback_error(route, failure.clone().retryable(), "打开直播间"),
                "RLIVE_BILIBILI_NETWORK: 打开直播间失败。请检查网络或代理后重试。"
            );
            for error in [
                failure.clone(),
                AppError::new("bilibili_play_login_required", "").retryable(),
                AppError::new("bilibili_rate_limit", "").retryable(),
            ] {
                assert_eq!(
                    playback_error(route, error.clone(), "获取直播流"),
                    site_error(error, "获取直播流")
                );
            }
        }
        for route in [None, Some(LivePlaybackRoute::PreferDirect)] {
            assert_eq!(
                playback_error(route, failure.clone().retryable(), "打开直播间"),
                "打开直播间失败。请检查网络或代理后重试。"
            );
        }
    }

    #[test]
    fn playback_errors_do_not_expose_signed_urls() {
        let error =
            AppError::new("twitch_api_error", "https://example.test/?sig=secret").retryable();
        assert_eq!(
            site_error(error, "获取直播流"),
            "获取直播流失败。请检查网络或代理后重试。"
        );
        let unavailable = AppError::new(
            "bilibili_same_quality_hls_unavailable",
            "B 站暂未提供当前画质的 HLS 线路，请切换画质或刷新后重试。",
        );
        assert_eq!(
            site_error(unavailable, "获取同画质 HLS 线路"),
            "B 站暂未提供当前画质的 HLS 线路，请切换画质或刷新后重试。"
        );
    }

    #[test]
    fn unknown_youtube_status_is_not_an_offline_or_network_message() {
        let error =
            AppError::new("youtube_live_status_unknown", "private upstream details").retryable();
        assert_eq!(
            site_error(error, "打开直播间"),
            "暂时无法确认该 YouTube 视频的直播状态，请稍后重试。"
        );
    }

    #[test]
    fn acfun_lazy_stream_network_failure_stays_a_retryable_stream_error() {
        let error = AppError::new("acfun_network_error", "startPlay timed out").retryable();
        assert_eq!(
            site_error(error, "读取可用画质"),
            "读取可用画质失败。请检查网络或代理后重试。"
        );

        let changed = AppError::new(
            "acfun_live_changed",
            "AcFun 直播场次已变化，请重新进入直播间",
        );
        assert_eq!(
            site_error(changed, "读取可用画质"),
            "AcFun 直播场次已变化，请重新进入直播间"
        );
    }

    #[tokio::test]
    async fn live_direct_keeps_selected_protocol_identity_and_account_boundary() {
        for (site, referer, origin) in [
            (SiteId::Douyu, "https://www.douyu.com/42", None),
            (
                SiteId::Huya,
                "https://www.huya.com/42",
                Some("https://www.huya.com"),
            ),
            (
                SiteId::Acfun,
                "https://live.acfun.cn/",
                Some("https://live.acfun.cn"),
            ),
            (SiteId::Douyin, "https://live.douyin.com/42", None),
            (SiteId::Twitch, "https://www.twitch.tv/demo", None),
            (
                SiteId::Youtube,
                "https://www.youtube.com/watch?v=abcdefghijk",
                None,
            ),
        ] {
            let mut room = prepared_room("42");
            room.detail.site_id = site.clone();
            room.detail.raw = serde_json::json!({"liveId": "live"});
            room.provider = resolve_site(site.as_str(), &room.route).unwrap();
            let mut quality = quality("高清");
            quality.data = serde_json::json!({"id":"HIGH", "rate":4, "selector":"720p", "video_id":"abcdefghijk"});
            let flv = room.provider.flv_kind().is_some();
            let url = if flv {
                "https://cdn.example/live.flv?token=test"
            } else {
                "https://manifest.googlevideo.com/live.m3u8?token=test"
            };
            let mut headers = public_headers();
            headers.insert("referer".into(), referer.into());
            if let Some(origin) = origin {
                headers.insert("origin".into(), origin.into());
            }
            let mut source = PlayUrl::inferred("line", "线路1", 0, url.to_owned(), headers);
            if site == SiteId::Douyu {
                source = source.with_douyu_flv_recovery("42", 4, "cdn");
                quality.data["rate"] = 0.into();
                assert!(direct::register_live(&source, &room, &quality).is_none());
                quality.data["rate"] = 4.into();
            } else if site == SiteId::Twitch {
                source =
                    source.with_twitch_ad_recovery("demo".into(), "720p".into(), 1280, 720, 30_000);
            }
            let mut invalid = source.clone();
            invalid.headers.insert("Cookie".into(), "private".into());
            assert!(direct::register_live(&invalid, &room, &quality).is_none());
            invalid.headers.remove("Cookie");
            invalid
                .headers
                .insert("referer".into(), "https://example.test/".into());
            assert!(direct::register_live(&invalid, &room, &quality).is_none());
            let account = matches!(site, SiteId::Douyu | SiteId::Huya | SiteId::Douyin);
            if account {
                room.provider = room
                    .provider
                    .with_playback_cookie(&room.route, "sessionid=test".into())
                    .unwrap();
            }
            let sources = playable_sources(
                vec![source],
                room.provider.flv_kind(),
                room.provider.source_identity(),
            );
            let id = sources[0].id.clone();
            let resolved = ResolvedRoomPlayback {
                qualities: vec![quality.quality.clone()],
                selected: Some(ResolvedRoomStream {
                    quality,
                    sources,
                    direct: DirectPlayback::SelectedLine,
                }),
            };
            let session = build_room_session_from_resolution(
                &room,
                RoomPlaybackMode::Room,
                resolved,
                Some(&id),
                None,
            )
            .await
            .unwrap();
            assert_eq!(session.selected_source_id, Some(id));
            assert_eq!(
                session.direct_protocol,
                Some(if flv {
                    LiveDirectProtocol::Flv
                } else {
                    LiveDirectProtocol::Hls
                })
            );
            assert_eq!(session.can_copy_playback_url, !account);
            let token = session.playback_url.unwrap();
            assert!(token.starts_with(if flv { "rlive-flv:" } else { "rlive-hls:" }));
            assert!(!token.contains("test"));
            assert_eq!(Live::playback_link(token.clone()).is_some(), !account);
            Live::close_room(token.clone());
            assert!(Live::playback_link(token).is_none());
        }
    }

    fn prepared_room(room_id: &str) -> PreparedRoom {
        PreparedRoom {
            detail: LiveRoomDetail {
                site_id: SiteId::Twitch,
                room_id: room_id.into(),
                title: "测试房间".into(),
                cover: String::new(),
                user_name: "测试主播".into(),
                user_avatar: String::new(),
                online: 0,
                status: true,
                live_started_at: None,
                notice: String::new(),
                url: format!("https://www.twitch.tv/{room_id}"),
                raw: serde_json::Value::Null,
            },
            provider: Provider::Twitch(Arc::new(TwitchSite::new(reqwest::Client::new()))),
            route: ProxyRoute::Direct,
            quality_level: "high".into(),
        }
    }

    #[test]
    fn prepared_tokens_are_single_use_and_expire() {
        let mut rooms = PreparedRooms::default();
        let start = Instant::now();
        let token = rooms.store(prepared_room("first"), None, start);
        assert!(token.starts_with("prepared_"));
        assert_eq!(
            rooms.take(&token, start).unwrap().prepared.detail.room_id,
            "first"
        );
        assert!(rooms.take(&token, start).is_none());

        let expiring = rooms.store(prepared_room("expiring"), None, start);
        assert!(rooms.take(&expiring, start + PREPARED_ROOM_TTL).is_none());
    }

    #[test]
    fn prepared_tokens_are_bounded_and_old_expiry_keeps_new_rooms() {
        let mut rooms = PreparedRooms::default();
        let start = Instant::now();
        let mut tokens = Vec::new();
        for index in 0..=MAX_PREPARED_ROOMS {
            tokens.push(rooms.store(
                prepared_room(&index.to_string()),
                None,
                start + Duration::from_secs(index as u64),
            ));
        }
        assert!(
            rooms
                .take(&tokens[0], start + Duration::from_secs(20))
                .is_none()
        );
        assert!(
            rooms
                .take(
                    tokens.last().unwrap(),
                    start + Duration::from_secs(MAX_PREPARED_ROOMS as u64),
                )
                .is_some()
        );

        let mut rooms = PreparedRooms::default();
        let old = rooms.store(prepared_room("old"), None, start);
        let new = rooms.store(prepared_room("new"), None, start + Duration::from_secs(1));
        rooms.prune_expired(start + PREPARED_ROOM_TTL);
        assert!(rooms.take(&old, start + PREPARED_ROOM_TTL).is_none());
        assert!(rooms.take(&new, start + PREPARED_ROOM_TTL).is_some());

        let discarded = rooms.store(prepared_room("discarded"), None, start);
        rooms.discard(&discarded);
        rooms.discard(&discarded);
        assert!(rooms.take(&discarded, start).is_none());
    }

    struct DropProbe(Arc<std::sync::atomic::AtomicBool>);

    impl Drop for DropProbe {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    fn pending_resolution() -> (
        JoinHandle<Result<ResolvedRoomPlayback, String>>,
        Arc<std::sync::atomic::AtomicBool>,
    ) {
        let dropped = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let probe = DropProbe(Arc::clone(&dropped));
        let resolution = tokio::spawn(async move {
            let _probe = probe;
            std::future::pending::<Result<ResolvedRoomPlayback, String>>().await
        });
        (resolution, dropped)
    }

    async fn wait_until_dropped(dropped: &std::sync::atomic::AtomicBool) {
        tokio::time::timeout(Duration::from_secs(1), async {
            while !dropped.load(Ordering::SeqCst) {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn unconsumed_preparations_are_aborted_on_discard_expiry_and_eviction() {
        let start = Instant::now();
        let mut rooms = PreparedRooms::default();

        let (resolution, dropped) = pending_resolution();
        let discarded = rooms.store(prepared_room("discard"), Some(resolution), start);
        rooms.discard(&discarded);
        wait_until_dropped(&dropped).await;

        let (resolution, dropped) = pending_resolution();
        let expiring = rooms.store(prepared_room("expire"), Some(resolution), start);
        assert!(rooms.take(&expiring, start + PREPARED_ROOM_TTL).is_none());
        wait_until_dropped(&dropped).await;

        let (resolution, dropped) = pending_resolution();
        let evicted = rooms.store(prepared_room("evicted"), Some(resolution), start);
        for index in 1..MAX_PREPARED_ROOMS {
            rooms.store(
                prepared_room(&index.to_string()),
                None,
                start + Duration::from_secs(index as u64),
            );
        }
        rooms.store(
            prepared_room("new"),
            None,
            start + Duration::from_secs(MAX_PREPARED_ROOMS as u64),
        );
        wait_until_dropped(&dropped).await;
        assert!(rooms.take(&evicted, start).is_none());
    }

    #[tokio::test]
    async fn completed_preparation_failure_retries_but_pending_failure_is_exposed() {
        let completed =
            tokio::spawn(async { Err::<ResolvedRoomPlayback, String>("completed".into()) });
        while !completed.is_finished() {
            tokio::task::yield_now().await;
        }
        assert!(matches!(
            await_prepared_resolution(completed).await,
            Err(PreparedResolutionFailure::Retry)
        ));

        let (release, released) = tokio::sync::oneshot::channel();
        let pending = tokio::spawn(async move {
            let _ = released.await;
            Err::<ResolvedRoomPlayback, String>("pending".into())
        });
        let (result, _) = tokio::join!(await_prepared_resolution(pending), async {
            let _ = release.send(());
        });
        assert!(matches!(
            result,
            Err(PreparedResolutionFailure::Expose(error)) if error == "pending"
        ));
    }

    #[test]
    fn category_bridge_preserves_the_all_sentinel_and_site_pictures() {
        let category = SiteSubCategory::from(LiveSubCategory {
            id: "0".into(),
            name: "全部网游".into(),
            parent_id: "100023".into(),
            pic: None,
        });
        assert_eq!(category.id, "0");
        assert_eq!(category.parent_id, "100023");
        assert_eq!(category.pic, None);

        let bridged = LiveSubCategory::from(SiteSubCategory {
            id: "3203".into(),
            name: "英雄联盟".into(),
            parent_id: "100023".into(),
            pic: Some("https://example.test/icon.png".into()),
        });
        assert_eq!(bridged.id, "3203");
        assert_eq!(bridged.parent_id, "100023");
        assert_eq!(
            bridged.pic.as_deref(),
            Some("https://example.test/icon.png")
        );
    }
}
