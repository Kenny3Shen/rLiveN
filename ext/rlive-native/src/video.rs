use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use nsh_core::prelude::*;
use reqwest::Url;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use rlive_danmaku::bilibili_send;
use rlive_live::http_client::build_no_redirect_client;
use rlive_live::models::live::SiteId;
use rlive_settings::proxy::ProxyRoute;
use rlive_stream_proxy::{DashTrack, MediaFormat};
use rlive_video as source;
use tokio::sync::oneshot;

use crate::account::configured_site_session;
use crate::network::{RELAY, media_client, open_media};
use crate::{close_media, run_network};

pub(crate) mod direct;

type PlayerStop = Box<dyn FnOnce() + Send>;
static PLAYERS: LazyLock<Mutex<HashMap<u32, Option<PlayerStop>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[cfg(any(windows, target_os = "android", test))]
pub(crate) fn bind_player(id: u32, stop: impl FnOnce() + Send + 'static) {
    let previous = {
        let mut players = PLAYERS.lock().unwrap_or_else(|error| error.into_inner());
        let stop: PlayerStop = Box::new(stop);
        match players.get_mut(&id) {
            Some(slot) => slot.replace(stop),
            None => Some(stop),
        }
    };
    if let Some(stop) = previous {
        stop();
    }
}

static OPEN_REQUESTS: LazyLock<Mutex<HashMap<u32, Option<oneshot::Sender<()>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

async fn open_request<T>(
    request_id: Option<u32>,
    task: impl Future<Output = Result<T, String>>,
) -> Result<T, String> {
    let Some(id) = request_id else {
        return task.await;
    };
    let cancelled = {
        let mut requests = OPEN_REQUESTS
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let slot = requests
            .get_mut(&id)
            .filter(|slot| slot.is_none())
            .ok_or("视频取流已取消")?;
        let (cancel, cancelled) = oneshot::channel();
        *slot = Some(cancel);
        cancelled
    };
    let result = tokio::select! {
        biased;
        _ = cancelled => Err("视频取流已取消".into()),
        result = task => result,
    };
    Video::cancel_open(id);
    result
}

static SESSIONS: LazyLock<Mutex<HashMap<String, Arc<PlaybackSession>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

struct PlaybackSession {
    direct: Option<Arc<direct::Source>>,
    play: source::VideoPlayback,
    route: ProxyRoute,
    relay: tokio::sync::OnceCell<Relay>,
}

struct Relay {
    local_url: String,
    audio_url: Option<String>,
}

impl Drop for Relay {
    fn drop(&mut self) {
        close_media(&self.local_url);
    }
}

impl PlaybackSession {
    async fn relay(&self) -> Result<&Relay, String> {
        self.relay
            .get_or_try_init(|| async {
                if self.play.mode == "dash" {
                    open_dash(&self.play, &self.route).await
                } else {
                    open_native(&self.play, &self.route).await
                }
            })
            .await
    }
}

fn playback(session_id: &str) -> Result<Arc<PlaybackSession>, String> {
    SESSIONS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .get(session_id)
        .cloned()
        .ok_or_else(|| "视频播放会话已结束".into())
}

pub(crate) async fn playback_audio_url(session_id: &str) -> Result<String, String> {
    let session = playback(session_id)?;
    let relay = session.relay().await?;
    Ok(relay.audio_url.as_ref().unwrap_or(&relay.local_url).clone())
}

#[derive(JsObject)]
pub struct VideoSite {
    pub id: String,
    pub label: String,
    pub sections: Vec<VideoSection>,
}

#[derive(JsObject)]
pub struct VideoSection {
    pub id: String,
    pub label: String,
}

#[derive(JsObject)]
pub struct VideoSearchFilters {
    /// `search/type` 的排序键；空串为综合排序。
    pub order: String,
    /// 时长档 0-4；0 为全部时长。
    pub duration: u32,
    /// 搜索分区 tid；0 为全部分区。
    pub zone: u32,
    /// 发布时间预设：`day`、`week`、`halfYear`；空串为全部时间。
    pub pub_time: String,
}

#[derive(JsObject)]
pub struct VideoPage {
    pub items: Vec<VideoCard>,
    pub has_more: bool,
    pub next_cursor: Option<String>,
}

#[derive(JsObject)]
pub struct VideoCard {
    pub kind: String,
    pub site_id: String,
    pub id: String,
    pub title: String,
    pub cover: String,
    pub author: String,
    pub author_id: Option<String>,
    pub author_avatar: Option<String>,
    pub duration: i64,
    pub published_at: i64,
    pub play_count: i64,
    pub danmaku_count: Option<i64>,
    pub comment_count: Option<i64>,
    pub badge: Option<String>,
    pub reason: Option<String>,
    pub orientation: String,
    pub dimension: Option<VideoDimension>,
    pub channel_id: Option<String>,
    pub channel_name: Option<String>,
    /// 短视频卡携带的首个分 P，用于跳过详情查询直接取流。
    pub cid: Option<i64>,
    pub aid: Option<String>,
}

#[derive(JsObject)]
pub struct VideoDimension {
    pub width: i64,
    pub height: i64,
    pub rotate: i64,
}

#[derive(JsObject)]
pub struct VideoPart {
    pub id: String,
    pub part_id: String,
    pub index: i64,
    pub title: String,
    pub duration: i64,
    pub cover: Option<String>,
    pub bvid: Option<String>,
    pub aid: Option<String>,
    pub cid: Option<i64>,
    pub ep_id: Option<String>,
    pub season_id: Option<String>,
}

#[derive(JsObject)]
pub struct VideoCollection {
    pub title: String,
    pub parts: Vec<VideoPart>,
}

#[derive(JsObject)]
pub struct VideoSidebarStats {
    pub follower_count: Option<i64>,
    pub archive_count: Option<i64>,
    pub online_total: Option<String>,
}

#[derive(JsObject)]
pub struct VideoDetail {
    pub kind: String,
    pub site_id: String,
    pub id: String,
    pub title: String,
    pub cover: String,
    pub description: String,
    pub description_spans: Vec<VideoDescriptionSpan>,
    pub author: String,
    pub author_id: Option<String>,
    pub author_avatar: Option<String>,
    pub published_at: i64,
    pub play_count: i64,
    pub danmaku_count: i64,
    pub comment_count: i64,
    pub tags: Vec<String>,
    pub dimension: Option<VideoDimension>,
    pub parts: Vec<VideoPart>,
    pub collection: Option<VideoCollection>,
    pub related: Vec<VideoCard>,
    pub article_blocks: Vec<VideoArticleBlock>,
}

#[derive(JsObject)]
pub struct VideoDescriptionSpan {
    pub kind: String,
    pub text: String,
    pub url: String,
}

/// 视频时间轴上的一个章节。
#[derive(JsObject)]
pub struct VideoChapter {
    pub start_time: f64,
    pub end_time: f64,
    pub title: String,
}

#[derive(JsObject)]
pub struct VideoPlayerMeta {
    pub subtitles: Vec<VideoSubtitle>,
    pub chapters: Vec<VideoChapter>,
}

#[derive(JsObject)]
pub struct VideoQuality {
    pub id: String,
    pub label: String,
    pub available: bool,
}

#[derive(JsObject)]
pub struct VideoPlaybackTrack {
    pub role: String,
    pub url: String,
    pub backup_urls: Vec<String>,
    pub codecs: String,
    pub bandwidth: i64,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub initialization: String,
    pub index_range: String,
}

#[derive(JsObject)]
pub struct VideoPlayback {
    pub session_id: String,
    pub mode: String,
    pub protocol: String,
    pub url: String,
    pub mpd_url: String,
    pub video_url: String,
    pub audio_url: String,
    pub duration: f64,
    pub quality: String,
    pub quality_label: String,
    pub qualities: Vec<VideoQuality>,
    pub dimension: Option<VideoDimension>,
    pub audio_only: bool,
    pub headers: BTreeMap<String, String>,
    pub tracks: Vec<VideoPlaybackTrack>,
}

#[derive(JsObject)]
pub struct VideoCommentEmote {
    pub text: String,
    pub url: String,
}

#[derive(JsObject)]
pub struct VideoComment {
    pub id: String,
    pub parent_id: Option<String>,
    pub author: String,
    pub author_id: Option<String>,
    pub avatar: Option<String>,
    pub content: String,
    pub emotes: Vec<VideoCommentEmote>,
    pub created_at: i64,
    pub like_count: i64,
    pub is_uploader: bool,
    pub liked_by_up: bool,
    pub pictures: Vec<String>,
    pub replies: Vec<VideoComment>,
    pub reply_count: i64,
}

#[derive(JsObject)]
pub struct VideoCommentPage {
    pub items: Vec<VideoComment>,
    pub has_more: bool,
    pub total: i64,
    pub next_page: Option<i64>,
}

#[derive(JsObject, serde::Serialize, serde::Deserialize)]
pub struct VideoDanmakuItem {
    pub id: String,
    pub progress_ms: i64,
    pub mode: i32,
    pub font_size: i32,
    pub color: u32,
    pub content: String,
    pub weight: i32,
    pub pool: i32,
}

#[derive(JsObject, serde::Serialize, serde::Deserialize)]
pub struct VideoDanmakuPage {
    pub items: Vec<VideoDanmakuItem>,
    pub has_more: bool,
    pub next_segment: Option<i64>,
}

#[derive(JsObject)]
pub struct VideoSubtitle {
    pub lan: String,
    pub label: String,
    pub url: String,
}

#[derive(JsObject)]
pub struct VideoTimelinePreview {
    pub images: Vec<String>,
    pub times: Vec<i64>,
    pub columns: i64,
    pub rows: i64,
    pub width: i64,
    pub height: i64,
}

#[derive(JsObject)]
pub struct VideoArticleInline {
    pub kind: String,
    pub text: String,
    pub url: Option<String>,
    pub bold: bool,
    pub italic: bool,
}

#[derive(JsObject)]
pub struct VideoArticleBlock {
    pub kind: String,
    pub text: String,
    pub level: i32,
    pub url: String,
    pub alt: Option<String>,
    pub ordered: bool,
    pub items: Vec<String>,
    pub language: Option<String>,
    pub inlines: Vec<VideoArticleInline>,
}

/// 视频浏览、播放与配套元数据。
#[module]
pub struct Video;

#[module]
impl Video {
    #[doc = "为一次原生播放器挂载分配独立编号，换源或重挂载不复用。"]
    pub fn create_player() -> u32 {
        static NEXT: AtomicU32 = AtomicU32::new(1);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        PLAYERS
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .insert(id, None);
        id
    }

    #[doc = "撤销播放器挂载，停止已绑定或迟到的原生实例，不影响其他播放器。"]
    pub fn stop_player(id: u32) {
        let stop = PLAYERS
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(&id);
        if let Some(Some(stop)) = stop {
            stop();
        }
    }

    /// 返回内置视频站点及其栏目。
    pub async fn sites() -> Result<Vec<VideoSite>, String> {
        Ok(source::sites().into_iter().map(site).collect())
    }

    /// 返回指定站点的栏目。
    pub async fn sections(site_id: String) -> Result<Vec<VideoSection>, String> {
        source::sections(&site_id)
            .map(|sections| sections.into_iter().map(section).collect())
            .map_err(error)
    }

    /// 返回 Bilibili 视频搜索可筛选的分区，不含默认的「全部分区」。
    pub async fn search_zones() -> Vec<VideoSection> {
        source::search_zones().into_iter().map(section).collect()
    }

    /// 获取站内视频搜索关键词联想；请求失败时由调用方保留普通关键词搜索。
    pub async fn search_suggestions(
        site_id: String,
        keyword: String,
    ) -> Result<Vec<String>, String> {
        run_network(async move {
            let (settings, _) = configured_site_session(None).await?;
            source::search_suggestions(&site_id, &keyword, &settings.proxy_route())
                .await
                .map_err(error)
        })
        .await
    }

    /// 浏览推荐、热门、分区、搜索、作者投稿、PGC 或竖屏流。AcFun 文章发现使用上一批返回的游标。
    pub async fn browse(
        site_id: String,
        section: String,
        query: Option<String>,
        page: u32,
        cursor: Option<String>,
        filters: Option<VideoSearchFilters>,
    ) -> Result<VideoPage, String> {
        run_network(async move {
            let account_site = match site_id.as_str() {
                "bilibili" => Some(SiteId::Bilibili),
                "acfun" => Some(SiteId::Acfun),
                _ => None,
            };
            let (settings, cookie) = configured_site_session(account_site).await?;
            let route = settings.proxy_route();
            let app_auth = if site_id == source::SITE_BILIBILI
                && section == "recommend"
                && matches!(
                    settings.video_recommend_api,
                    rlive_settings::model::VideoRecommendApi::App
                ) {
                crate::bilibili_tv::video_authorization().await?
            } else {
                None
            };
            let filters = filters.map(|filters| source::VideoSearchFilters {
                order: filters.order,
                duration: filters.duration,
                zone: filters.zone,
                pub_time: filters.pub_time,
            });
            source::browse_with_recommend_api(
                &site_id,
                &section,
                query.as_deref(),
                page,
                cursor.as_deref(),
                filters.as_ref(),
                settings.video_recommend_api,
                &route,
                cookie.as_deref(),
                app_auth.as_ref(),
            )
            .await
            .map(page_view)
            .map_err(error)
        })
        .await
    }

    /// 拉取一页竖屏短视频。
    pub async fn shorts(
        site_id: String,
        seed: Option<String>,
        more: bool,
        portrait_only: Option<bool>,
    ) -> Result<VideoPage, String> {
        run_network(async move {
            let (route, cookie) = session(&site_id).await?;
            let app_auth = if site_id == source::SITE_BILIBILI {
                crate::bilibili_tv::video_authorization().await?
            } else {
                None
            };
            source::shorts_filtered(
                &site_id,
                seed.as_deref(),
                more,
                portrait_only.unwrap_or(false),
                &route,
                cookie.as_deref(),
                app_auth.as_ref(),
            )
            .await
            .map(page_view)
            .map_err(error)
        })
        .await
    }

    /// 读取视频、剧集或文章详情。
    pub async fn detail(kind: String, id: String) -> Result<VideoDetail, String> {
        run_network(async move {
            let (route, cookie) = session(&kind).await?;
            source::detail(&kind, &id, &route, cookie.as_deref())
                .await
                .map(detail)
                .map_err(error)
        })
        .await
    }

    /// 优先展示可用的公开粉丝、投稿及分 P 在线人数，不参与起播。
    pub async fn sidebar_stats(
        bvid: String,
        cid: i64,
        author_id: Option<String>,
    ) -> Result<VideoSidebarStats, String> {
        run_network(async move {
            let route = crate::settings::configured_proxy_route()
                .map_err(|error| error.message().to_owned())?;
            let stats = source::sidebar_stats(&bvid, cid, author_id.as_deref(), &route)
                .await
                .map_err(error)?;
            Ok(VideoSidebarStats {
                follower_count: stats.follower_count,
                archive_count: stats.archive_count,
                online_total: stats.online_total,
            })
        })
        .await
    }

    /// 读取 Bilibili 视频进度缩略图图集索引；无缩略图时返回空数组。
    pub async fn timeline_preview(
        bvid: String,
        aid: String,
        cid: i64,
    ) -> Result<VideoTimelinePreview, String> {
        run_network(async move {
            let (route, cookie) = session("bilibili").await?;
            source::timeline_preview(&bvid, &aid, cid, &route, cookie.as_deref())
                .await
                .map(timeline_preview_view)
                .map_err(error)
        })
        .await
    }

    /// 读取只读评论；`page` 对接接口游标或页码。
    pub async fn comments(
        kind: String,
        id: String,
        page: u32,
        sort: Option<String>,
    ) -> Result<VideoCommentPage, String> {
        run_network(async move {
            let (route, cookie) = session(&kind).await?;
            source::comments(&kind, &id, page, sort.as_deref(), &route, cookie.as_deref())
                .await
                .map(comment_page)
                .map_err(error)
        })
        .await
    }

    /// 读取一级评论的回复。
    pub async fn comment_replies(
        kind: String,
        id: String,
        root_id: String,
        page: u32,
    ) -> Result<VideoCommentPage, String> {
        run_network(async move {
            let (route, cookie) = session(&kind).await?;
            source::comment_replies(&kind, &id, &root_id, page, &route, cookie.as_deref())
                .await
                .map(comment_page)
                .map_err(error)
        })
        .await
    }

    /// 读取一段弹幕；Bilibili 以 6 分钟为一段。
    pub async fn danmaku(
        kind: String,
        id: String,
        part_id: Option<String>,
        segment: Option<i64>,
    ) -> Result<VideoDanmakuPage, String> {
        run_network(async move {
            let (route, cookie) = session(&kind).await?;
            source::danmaku(
                &kind,
                &id,
                part_id.as_deref(),
                segment,
                &route,
                cookie.as_deref(),
            )
            .await
            .map(danmaku_page)
            .map_err(error)
        })
        .await
    }

    /// 将用户手动提交的普通弹幕发送到 Bilibili 视频的当前媒体时间。
    pub async fn send_danmaku(
        aid: String,
        cid: i64,
        progress_ms: u32,
        message: String,
    ) -> Result<(), String> {
        let (route, cookie) = session("bilibili").await?;
        run_network(async move {
            let client = build_no_redirect_client(&route).map_err(|error| error.to_string())?;
            bilibili_send::send_video(
                &client,
                cookie.as_deref().unwrap_or_default(),
                &aid,
                cid,
                progress_ms,
                &message,
            )
            .await
            .map_err(|error| error.to_string())
        })
        .await
    }

    /// 读取当前分集的播放器辅助元数据：字幕轨道与章节。
    pub async fn player_meta(
        kind: String,
        id: String,
        part_id: Option<String>,
    ) -> Result<VideoPlayerMeta, String> {
        run_network(async move {
            let (route, cookie) = session(&kind).await?;
            source::player_meta(&kind, &id, part_id.as_deref(), &route, cookie.as_deref())
                .await
                .map(player_meta_view)
                .map_err(error)
        })
        .await
    }

    /// 读取字幕轨道列表。
    pub async fn subtitles(
        kind: String,
        id: String,
        part_id: Option<String>,
    ) -> Result<Vec<VideoSubtitle>, String> {
        run_network(async move {
            let (route, cookie) = session(&kind).await?;
            source::subtitles(&kind, &id, part_id.as_deref(), &route, cookie.as_deref())
                .await
                .map(|items| items.into_iter().map(subtitle).collect())
                .map_err(error)
        })
        .await
    }

    /// 代拉字幕原文；返回原始 JSON 或 WebVTT body。
    pub async fn subtitle(url: String) -> Result<String, String> {
        run_network(async move {
            let (route, cookie) = session("ugc").await?;
            source::subtitle(&url, &route, cookie.as_deref())
                .await
                .map_err(error)
        })
        .await
    }

    #[doc = "分配一次性取流编号，供可取消的打开请求使用。"]
    pub fn create_open_request() -> u32 {
        static NEXT: AtomicU32 = AtomicU32::new(1);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        OPEN_REQUESTS
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .insert(id, None);
        id
    }

    #[doc = "撤销尚未开始或正在进行的取流，不关闭已返回的会话。"]
    pub fn cancel_open(id: u32) {
        OPEN_REQUESTS
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(&id);
    }

    #[doc = "打开播放会话，只返回直连句柄或本机地址。可传入一次性取流编号支持取消。"]
    pub async fn open(
        kind: String,
        id: String,
        part_id: Option<String>,
        quality: Option<String>,
        request_id: Option<u32>,
    ) -> Result<VideoPlayback, String> {
        run_network(open_request(request_id, async move {
            let (route, cookie) = session(&kind).await?;
            let play = source::playback(
                &kind,
                &id,
                part_id.as_deref(),
                quality.as_deref(),
                &route,
                cookie.as_deref(),
            )
            .await
            .map_err(error)?;
            open_playback(play, route, crate::live::direct::supports_platform()).await
        }))
        .await
    }

    /// 直连播放失败时复用同一画质和代理配置打开中继。
    pub async fn fallback(handle: String) -> Result<String, String> {
        run_network(async move {
            let id = handle
                .strip_prefix(direct::PREFIX)
                .ok_or("视频直连句柄无效")?;
            let session = playback(id)?;
            let source = session.direct.as_ref().ok_or("当前视频不是直连会话")?;
            let relay = session.relay().await?;
            if source.closed() {
                return Err("视频播放会话已结束".into());
            }
            Ok(relay.local_url.clone())
        })
        .await
    }

    /// 关闭播放会话及其全部本机中继。
    pub fn close(session_id: String) {
        if session_id.trim().is_empty() {
            return;
        }
        let session = SESSIONS
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&session_id);
        if let Some(session) = session
            && let Some(source) = &session.direct
        {
            source.close();
        }
    }
}

async fn session(kind: &str) -> Result<(ProxyRoute, Option<String>), String> {
    let account_site = match kind {
        "bilibili" | "ugc" | "pgc" => Some(SiteId::Bilibili),
        "acfun" | "acfun-article" => Some(SiteId::Acfun),
        _ => None,
    };
    let (settings, cookie) = configured_site_session(account_site).await?;
    Ok((settings.proxy_route(), cookie))
}

async fn open_playback(
    play: source::VideoPlayback,
    route: ProxyRoute,
    allow_direct: bool,
) -> Result<VideoPlayback, String> {
    let direct = if allow_direct {
        direct::Source::new(&play, &route).map(Arc::new)
    } else {
        None
    };
    let session_id = uuid::Uuid::new_v4().to_string();
    let session = Arc::new(PlaybackSession {
        direct,
        play,
        route,
        relay: tokio::sync::OnceCell::new(),
    });
    let play = &session.play;
    let (url, protocol) = if session.direct.is_some() {
        (
            format!("{}{session_id}", direct::PREFIX),
            play.protocol.clone(),
        )
    } else {
        let relay = session.relay().await?;
        let protocol = if play.mode == "dash" {
            "hls".into()
        } else {
            play.protocol.clone()
        };
        (relay.local_url.clone(), protocol)
    };
    let response = VideoPlayback {
        session_id: session_id.clone(),
        mode: "native".into(),
        protocol,
        url: url.clone(),
        mpd_url: String::new(),
        video_url: url,
        audio_url: String::new(),
        duration: play.duration,
        quality: play.quality.clone(),
        quality_label: play.quality_label.clone(),
        qualities: play.qualities.iter().cloned().map(quality).collect(),
        dimension: play.dimension.clone().map(dimension),
        audio_only: play.audio_only,
        headers: BTreeMap::new(),
        tracks: Vec::new(),
    };
    SESSIONS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .insert(session_id, session);
    Ok(response)
}

async fn open_native(play: &source::VideoPlayback, route: &ProxyRoute) -> Result<Relay, String> {
    let url = Url::parse(&play.url).map_err(|_| "视频源地址无效".to_string())?;
    let format = match play.protocol.as_str() {
        "hls" => MediaFormat::Hls,
        _ => MediaFormat::Mp4,
    };
    let local_url = open_media(route, url, format, header_map(&play.headers)?).await?;
    Ok(Relay {
        local_url,
        audio_url: None,
    })
}

async fn open_dash(play: &source::VideoPlayback, route: &ProxyRoute) -> Result<Relay, String> {
    let video = play
        .tracks
        .iter()
        .find(|track| track.role == "video")
        .ok_or_else(|| "DASH 视频缺少视频轨".to_string())
        .and_then(dash_track)?;
    let audio = play
        .tracks
        .iter()
        .find(|track| track.role == "audio")
        .ok_or_else(|| "DASH 视频缺少音频轨，暂不支持无声 DASH 播放".to_string())
        .and_then(dash_track)?;
    let client = media_client(route, header_map(&play.headers)?)?;
    let local_url = RELAY.open_dash(client, video, audio).await?;
    let audio_url = local_url
        .strip_suffix("/index.m3u8")
        .map(|base| format!("{base}/audio.m3u8"));
    Ok(Relay {
        local_url,
        audio_url,
    })
}

fn dash_track(track: &source::VideoPlaybackTrack) -> Result<DashTrack, String> {
    let url = Url::parse(&track.url).map_err(|_| "DASH 轨道地址无效".to_string())?;
    let mut backup_urls = Vec::new();
    for backup in &track.backup_urls {
        if let Ok(url) = Url::parse(backup) {
            backup_urls.push(url);
        }
    }
    Ok(DashTrack {
        url,
        backup_urls,
        initialization: track.initialization.clone(),
        index_range: track.index_range.clone(),
    })
}

#[test]
fn stop_player_cancels_only_its_own_current_or_late_mount() {
    let first = Video::create_player();
    let second = Video::create_player();
    let (send, receive) = std::sync::mpsc::channel();
    let bind = |id| {
        let send = send.clone();
        bind_player(id, move || send.send(id).unwrap());
    };
    bind(second);
    Video::stop_player(first);
    bind(first);
    assert_eq!(receive.try_recv(), Ok(first));
    Video::stop_player(first);
    assert!(receive.try_recv().is_err());
    Video::stop_player(second);
    assert_eq!(receive.try_recv(), Ok(second));
}

#[tokio::test]
async fn open_requests_cancel_before_or_during_resolution_and_retire_on_completion() {
    let early = Video::create_open_request();
    let pending = Video::create_open_request();
    Video::cancel_open(early);
    assert!(open_request(Some(early), async { Ok(()) }).await.is_err());

    let mut opening = std::pin::pin!(open_request(
        Some(pending),
        std::future::pending::<Result<(), String>>()
    ));
    let mut context = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(opening.as_mut().poll(&mut context).is_pending());
    Video::cancel_open(pending);
    Video::cancel_open(pending);
    assert!(matches!(
        opening.poll(&mut context),
        std::task::Poll::Ready(Err(_))
    ));

    let completed = Video::create_open_request();
    assert_eq!(
        open_request(Some(completed), async { Ok(42) }).await,
        Ok(42)
    );
    assert!(!OPEN_REQUESTS.lock().unwrap().contains_key(&completed));
}

#[tokio::test]
async fn video_dubbing_resolves_only_active_playback_audio() {
    let master = "http://127.0.0.1:3001/test/index.m3u8";
    let audio = "http://127.0.0.1:3001/test/audio.m3u8";
    assert!(playback_audio_url(master).await.is_err());
    for (track, expected) in [(None, master), (Some(audio.to_owned()), audio)] {
        let id = uuid::Uuid::new_v4().to_string();
        let session = PlaybackSession {
            direct: None,
            play: Default::default(),
            route: ProxyRoute::Direct,
            relay: tokio::sync::OnceCell::new_with(Some(Relay {
                local_url: master.to_owned(),
                audio_url: track,
            })),
        };
        SESSIONS
            .lock()
            .unwrap()
            .insert(id.clone(), Arc::new(session));
        assert_eq!(playback_audio_url(&id).await.unwrap(), expected);
        Video::close(id.clone());
        assert!(playback_audio_url(&id).await.is_err());
    }
}

fn header_map(headers: &BTreeMap<String, String>) -> Result<HeaderMap, String> {
    let mut map = HeaderMap::new();
    for (name, value) in headers {
        let name = HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| format!("视频请求头名称无效：{name}"))?;
        let value = HeaderValue::from_str(value).map_err(|_| "视频请求头内容无效".to_string())?;
        map.insert(name, value);
    }
    Ok(map)
}

fn error(error: source::VideoError) -> String {
    error.message
}

fn site(value: source::VideoSite) -> VideoSite {
    VideoSite {
        id: value.id,
        label: value.label,
        sections: value.sections.into_iter().map(section).collect(),
    }
}

fn section(value: source::VideoSection) -> VideoSection {
    VideoSection {
        id: value.id,
        label: value.label,
    }
}

fn page_view(value: source::VideoPage) -> VideoPage {
    VideoPage {
        items: value.items.into_iter().map(card).collect(),
        has_more: value.has_more,
        next_cursor: value.next_cursor,
    }
}

fn card(value: source::VideoCard) -> VideoCard {
    VideoCard {
        kind: value.kind,
        site_id: value.site_id,
        id: value.id,
        title: value.title,
        cover: value.cover,
        author: value.author,
        author_id: value.author_id,
        author_avatar: value.author_avatar,
        duration: value.duration,
        published_at: value.published_at,
        play_count: value.play_count,
        danmaku_count: value.danmaku_count,
        comment_count: value.comment_count,
        badge: value.badge,
        reason: value.reason,
        orientation: value.orientation,
        dimension: value.dimension.map(dimension),
        channel_id: value.channel_id,
        channel_name: value.channel_name,
        cid: value.cid,
        aid: value.aid,
    }
}

fn dimension(value: source::VideoDimension) -> VideoDimension {
    VideoDimension {
        width: value.width,
        height: value.height,
        rotate: value.rotate,
    }
}

fn part(value: source::VideoPart) -> VideoPart {
    VideoPart {
        id: value.id,
        part_id: value.part_id,
        index: value.index,
        title: value.title,
        duration: value.duration,
        cover: value.cover,
        bvid: value.bvid,
        aid: value.aid,
        cid: value.cid,
        ep_id: value.ep_id,
        season_id: value.season_id,
    }
}

fn detail(value: source::VideoDetail) -> VideoDetail {
    VideoDetail {
        kind: value.kind,
        site_id: value.site_id,
        id: value.id,
        title: value.title,
        cover: value.cover,
        description: value.description,
        description_spans: value
            .description_spans
            .into_iter()
            .map(description_span)
            .collect(),
        author: value.author,
        author_id: value.author_id,
        author_avatar: value.author_avatar,
        published_at: value.published_at,
        play_count: value.play_count,
        danmaku_count: value.danmaku_count,
        comment_count: value.comment_count,
        tags: value.tags,
        dimension: value.dimension.map(dimension),
        parts: value.parts.into_iter().map(part).collect(),
        collection: value.collection.map(|collection| VideoCollection {
            title: collection.title,
            parts: collection.parts.into_iter().map(part).collect(),
        }),
        related: value.related.into_iter().map(card).collect(),
        article_blocks: value
            .article_blocks
            .into_iter()
            .map(article_block)
            .collect(),
    }
}

fn description_span(value: source::VideoDescriptionSpan) -> VideoDescriptionSpan {
    VideoDescriptionSpan {
        kind: value.kind,
        text: value.text,
        url: value.url,
    }
}

fn chapter(value: source::VideoChapter) -> VideoChapter {
    VideoChapter {
        start_time: value.start_time,
        end_time: value.end_time,
        title: value.title,
    }
}

fn player_meta_view(value: source::VideoPlayerMeta) -> VideoPlayerMeta {
    VideoPlayerMeta {
        subtitles: value.subtitles.into_iter().map(subtitle).collect(),
        chapters: value.chapters.into_iter().map(chapter).collect(),
    }
}

fn quality(value: source::VideoQuality) -> VideoQuality {
    VideoQuality {
        id: value.id,
        label: value.label,
        available: value.available,
    }
}

fn comment_page(value: source::VideoCommentPage) -> VideoCommentPage {
    VideoCommentPage {
        items: value.items.into_iter().map(comment).collect(),
        has_more: value.has_more,
        total: value.total,
        next_page: value.next_page,
    }
}

fn comment(value: source::VideoComment) -> VideoComment {
    VideoComment {
        id: value.id,
        parent_id: value.parent_id,
        author: value.author,
        author_id: value.author_id,
        avatar: value.avatar,
        content: value.content,
        emotes: value
            .emotes
            .into_iter()
            .map(|emote| VideoCommentEmote {
                text: emote.text,
                url: emote.url,
            })
            .collect(),
        created_at: value.created_at,
        like_count: value.like_count,
        is_uploader: value.is_uploader,
        liked_by_up: value.liked_by_up,
        pictures: value.pictures,
        replies: value.replies.into_iter().map(comment).collect(),
        reply_count: value.reply_count,
    }
}

pub(crate) fn danmaku_page(value: source::VideoDanmakuPage) -> VideoDanmakuPage {
    VideoDanmakuPage {
        items: value
            .items
            .into_iter()
            .map(|item| VideoDanmakuItem {
                id: item.id,
                progress_ms: item.progress_ms,
                mode: item.mode,
                font_size: item.font_size,
                color: item.color,
                content: item.content,
                weight: item.weight,
                pool: item.pool,
            })
            .collect(),
        has_more: value.has_more,
        next_segment: value.next_segment,
    }
}

fn subtitle(value: source::VideoSubtitle) -> VideoSubtitle {
    VideoSubtitle {
        lan: value.lan,
        label: value.label,
        url: value.url,
    }
}

fn timeline_preview_view(value: source::VideoTimelinePreview) -> VideoTimelinePreview {
    VideoTimelinePreview {
        images: value.images,
        times: value.times,
        columns: value.columns,
        rows: value.rows,
        width: value.width,
        height: value.height,
    }
}

fn article_block(value: source::VideoArticleBlock) -> VideoArticleBlock {
    VideoArticleBlock {
        kind: value.kind,
        text: value.text,
        level: value.level,
        url: value.url,
        alt: value.alt,
        ordered: value.ordered,
        items: value.items,
        language: value.language,
        inlines: value
            .inlines
            .into_iter()
            .map(|inline| VideoArticleInline {
                kind: inline.kind,
                text: inline.text,
                url: inline.url,
                bold: inline.bold,
                italic: inline.italic,
            })
            .collect(),
    }
}
