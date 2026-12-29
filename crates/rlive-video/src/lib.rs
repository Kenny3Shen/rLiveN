//! Bilibili 与 AcFun 视频点播业务。
//!
//! 该 crate 负责站点请求、可播放源解析与字幕配音时间轴。NSH 桥接、本机媒体中继和
//! 账号/代理设置留在 `ext/rlive-native`；下载持久化与视频关注历史不属于这里。

mod acfun;
mod bilibili;
pub mod dubbing;
mod http;
mod model;

pub use model::{
    DownloadRequest, DownloadSource, MediaProtocol, MediaTrack, VideoArticleBlock,
    VideoArticleInline, VideoCard, VideoChapter, VideoComment, VideoCommentEmote, VideoCommentPage,
    VideoDanmakuItem, VideoDanmakuPage, VideoDescriptionSpan, VideoDetail, VideoDimension,
    VideoPage, VideoPart, VideoPlayback, VideoPlaybackTrack, VideoPlayerMeta, VideoQuality,
    VideoSearchFilters, VideoSection, VideoSidebarStats, VideoSite, VideoSubtitle,
    VideoTimelinePreview,
};

pub use rlive_live::error::AppError as VideoError;
pub type VideoResult<T> = Result<T, VideoError>;

use rlive_account::bilibili_app::AppAuth;
use rlive_settings::proxy::ProxyRoute;

use crate::acfun::AcfunClient;
use crate::bilibili::BilibiliClient;

pub const SITE_BILIBILI: &str = "bilibili";
pub const SITE_ACFUN: &str = "acfun";

/// 站点与栏目静态表。
pub fn sites() -> Vec<VideoSite> {
    vec![
        VideoSite {
            id: SITE_BILIBILI.into(),
            label: "哔哩哔哩".into(),
            sections: bilibili::sections(),
        },
        VideoSite {
            id: SITE_ACFUN.into(),
            label: "AcFun".into(),
            sections: acfun::sections(),
        },
    ]
}

pub fn sections(site_id: &str) -> VideoResult<Vec<VideoSection>> {
    match site_id {
        SITE_BILIBILI => Ok(bilibili::sections()),
        SITE_ACFUN => Ok(acfun::sections()),
        _ => Err(VideoError::new("video_site_invalid", "不支持的视频站点")),
    }
}

/// Bilibili 视频搜索可筛选的分区，不含表示全部分区的默认项。
pub fn search_zones() -> Vec<VideoSection> {
    bilibili::search_zones()
}

/// 获取站内视频搜索关键词联想。空白词直接返回空列表，网络失败也不影响直接搜索。
pub async fn search_suggestions(
    site_id: &str,
    keyword: &str,
    route: &ProxyRoute,
) -> VideoResult<Vec<String>> {
    let keyword = keyword.trim();
    if keyword.is_empty() {
        return Ok(Vec::new());
    }
    match site_id {
        SITE_BILIBILI => {
            BilibiliClient::new(route_client(route, None)?, "", route)
                .search_suggestions(keyword)
                .await
        }
        SITE_ACFUN => {
            AcfunClient::new(route_client(route, None)?)
                .search_suggestions(keyword)
                .await
        }
        _ => Err(VideoError::new("video_site_invalid", "不支持的视频站点")),
    }
}

fn route_client(route: &ProxyRoute, cookie: Option<&str>) -> VideoResult<reqwest::Client> {
    let _ = cookie;
    rlive_live::http_client::client_for_route(route)
        .map_err(|error| VideoError::new("video_http_client", error.message))
}

pub async fn browse(
    site_id: &str,
    section: &str,
    query: Option<&str>,
    page: u32,
    cursor: Option<&str>,
    filters: Option<&VideoSearchFilters>,
    route: &ProxyRoute,
    cookie: Option<&str>,
) -> VideoResult<VideoPage> {
    browse_with_recommend_api(
        site_id,
        section,
        query,
        page,
        cursor,
        filters,
        rlive_settings::model::VideoRecommendApi::Web,
        route,
        cookie,
        None,
    )
    .await
}

/// 按设置选择 B 站推荐接口；其余栏目和站点不受影响。
pub async fn browse_with_recommend_api(
    site_id: &str,
    section: &str,
    query: Option<&str>,
    page: u32,
    cursor: Option<&str>,
    filters: Option<&VideoSearchFilters>,
    recommend_api: rlive_settings::model::VideoRecommendApi,
    route: &ProxyRoute,
    cookie: Option<&str>,
    app_auth: Option<&AppAuth>,
) -> VideoResult<VideoPage> {
    match site_id {
        SITE_BILIBILI => {
            let client = BilibiliClient::new(
                route_client(route, cookie)?,
                cookie.unwrap_or_default(),
                route,
            );
            if section == "recommend" {
                match recommend_api {
                    rlive_settings::model::VideoRecommendApi::App => {
                        client.app_recommend(page, app_auth).await
                    }
                    rlive_settings::model::VideoRecommendApi::Web => {
                        client.browse(section, query, page, filters).await
                    }
                }
            } else {
                client.browse(section, query, page, filters).await
            }
        }
        SITE_ACFUN => {
            AcfunClient::new(route_client(route, cookie)?)
                .browse(section, query, page, cursor)
                .await
        }
        _ => Err(VideoError::new("video_site_invalid", "不支持的视频站点")),
    }
}

pub async fn shorts(
    site_id: &str,
    seed: Option<&str>,
    more: bool,
    route: &ProxyRoute,
    cookie: Option<&str>,
) -> VideoResult<VideoPage> {
    shorts_filtered(site_id, seed, more, false, route, cookie, None).await
}

/// 获取短视频；`portrait_only` 按旋转后的实际画幅筛选，未知画幅不会当作竖屏。
pub async fn shorts_filtered(
    site_id: &str,
    seed: Option<&str>,
    more: bool,
    portrait_only: bool,
    route: &ProxyRoute,
    cookie: Option<&str>,
    app_auth: Option<&AppAuth>,
) -> VideoResult<VideoPage> {
    match site_id {
        SITE_BILIBILI => {
            BilibiliClient::new(
                route_client(route, cookie)?,
                cookie.unwrap_or_default(),
                route,
            )
            .shorts_filtered(seed, more, portrait_only, app_auth)
            .await
        }
        _ => Err(VideoError::new(
            "video_shorts_unsupported",
            "该站点暂不支持竖屏短视频",
        )),
    }
}

pub async fn detail(
    kind: &str,
    id: &str,
    route: &ProxyRoute,
    cookie: Option<&str>,
) -> VideoResult<VideoDetail> {
    match kind {
        "ugc" | "pgc" => {
            BilibiliClient::new(
                route_client(route, cookie)?,
                cookie.unwrap_or_default(),
                route,
            )
            .detail(kind, id)
            .await
        }
        "acfun" | "acfun-article" => {
            AcfunClient::new(route_client(route, cookie)?)
                .detail(kind, id)
                .await
        }
        _ => Err(VideoError::new("video_kind_invalid", "不支持的视频类型")),
    }
}

pub async fn sidebar_stats(
    bvid: &str,
    cid: i64,
    author_id: Option<&str>,
    route: &ProxyRoute,
) -> VideoResult<VideoSidebarStats> {
    Ok(BilibiliClient::new(route_client(route, None)?, "", route)
        .sidebar_stats(bvid, cid, author_id)
        .await)
}

/// 读取 Bilibili 视频进度缩略图图集索引；无缩略图时返回空预览。
pub async fn timeline_preview(
    bvid: &str,
    aid: &str,
    cid: i64,
    route: &ProxyRoute,
    cookie: Option<&str>,
) -> VideoResult<VideoTimelinePreview> {
    BilibiliClient::new(
        route_client(route, cookie)?,
        cookie.unwrap_or_default(),
        route,
    )
    .timeline_preview(bvid, aid, cid)
    .await
}

pub async fn comments(
    kind: &str,
    id: &str,
    page: u32,
    sort: Option<&str>,
    route: &ProxyRoute,
    cookie: Option<&str>,
) -> VideoResult<VideoCommentPage> {
    match kind {
        "ugc" | "pgc" => {
            BilibiliClient::new(
                route_client(route, cookie)?,
                cookie.unwrap_or_default(),
                route,
            )
            .comments(kind, id, page, sort)
            .await
        }
        "acfun" | "acfun-article" => {
            AcfunClient::new(route_client(route, cookie)?)
                .comments(kind, id, page, sort)
                .await
        }
        _ => Err(VideoError::new(
            "video_comments_unsupported",
            "该视频类型暂不支持评论",
        )),
    }
}

pub async fn comment_replies(
    kind: &str,
    id: &str,
    root_id: &str,
    page: u32,
    route: &ProxyRoute,
    cookie: Option<&str>,
) -> VideoResult<VideoCommentPage> {
    match kind {
        "ugc" | "pgc" => {
            BilibiliClient::new(
                route_client(route, cookie)?,
                cookie.unwrap_or_default(),
                route,
            )
            .comment_replies(kind, id, root_id, page)
            .await
        }
        "acfun" | "acfun-article" => {
            AcfunClient::new(route_client(route, cookie)?)
                .comment_replies(kind, id, root_id, page)
                .await
        }
        _ => Err(VideoError::new(
            "video_comments_unsupported",
            "该视频类型暂不支持评论回复",
        )),
    }
}

pub async fn danmaku(
    kind: &str,
    id: &str,
    part_id: Option<&str>,
    segment: Option<i64>,
    route: &ProxyRoute,
    cookie: Option<&str>,
) -> VideoResult<VideoDanmakuPage> {
    match kind {
        "ugc" | "pgc" => {
            BilibiliClient::new(
                route_client(route, cookie)?,
                cookie.unwrap_or_default(),
                route,
            )
            .danmaku(kind, id, part_id, segment)
            .await
        }
        "acfun" => {
            AcfunClient::new(route_client(route, cookie)?)
                .danmaku(id, part_id)
                .await
        }
        _ => Err(VideoError::new(
            "video_danmaku_unsupported",
            "该视频类型暂不支持弹幕",
        )),
    }
}

pub async fn subtitles(
    kind: &str,
    id: &str,
    part_id: Option<&str>,
    route: &ProxyRoute,
    cookie: Option<&str>,
) -> VideoResult<Vec<VideoSubtitle>> {
    player_meta(kind, id, part_id, route, cookie)
        .await
        .map(|meta| meta.subtitles)
}

pub async fn player_meta(
    kind: &str,
    id: &str,
    part_id: Option<&str>,
    route: &ProxyRoute,
    cookie: Option<&str>,
) -> VideoResult<VideoPlayerMeta> {
    match kind {
        "ugc" | "pgc" => {
            BilibiliClient::new(
                route_client(route, cookie)?,
                cookie.unwrap_or_default(),
                route,
            )
            .player_meta(kind, id, part_id)
            .await
        }
        _ => Ok(VideoPlayerMeta::default()),
    }
}

pub async fn subtitle(url: &str, route: &ProxyRoute, cookie: Option<&str>) -> VideoResult<String> {
    BilibiliClient::new(
        route_client(route, cookie)?,
        cookie.unwrap_or_default(),
        route,
    )
    .fetch_subtitle(url)
    .await
}

/// 解析可播放源。播放器桥接只使用本机地址；下载方使用直链。
pub async fn playback(
    kind: &str,
    id: &str,
    part_id: Option<&str>,
    quality: Option<&str>,
    route: &ProxyRoute,
    cookie: Option<&str>,
) -> VideoResult<VideoPlayback> {
    match kind {
        "ugc" | "pgc" => {
            BilibiliClient::new(
                route_client(route, cookie)?,
                cookie.unwrap_or_default(),
                route,
            )
            .playback(kind, id, part_id, quality)
            .await
        }
        "acfun" => {
            AcfunClient::new(route_client(route, cookie)?)
                .playback(id, part_id, quality)
                .await
        }
        _ => Err(VideoError::new(
            "video_playback_unsupported",
            "该视频类型暂不支持播放",
        )),
    }
}

/// 下载 Agent 的稳定直链接口。URL 不经过本机媒体中继。
pub async fn resolve_download_source(
    request: DownloadRequest,
    route: &ProxyRoute,
    cookie: Option<&str>,
) -> VideoResult<DownloadSource> {
    match request.kind.as_str() {
        "ugc" | "pgc" => {
            BilibiliClient::new(
                route_client(route, cookie)?,
                cookie.unwrap_or_default(),
                route,
            )
            .download_source(request)
            .await
        }
        "acfun" => {
            AcfunClient::new(route_client(route, cookie)?)
                .download_source(request)
                .await
        }
        _ => Err(VideoError::new(
            "video_download_unsupported",
            "该视频类型暂不支持下载",
        )),
    }
}
