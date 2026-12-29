mod danmaku;

use std::borrow::Cow;
use std::collections::{BTreeMap, HashSet};
use std::time::Duration;

use chrono::{DateTime, Local};
use reqwest::{Client, Url, header};
use rlive_account::bilibili_app::AppAuth;
use rlive_live::sites::cookie::cookie_pairs;
use rlive_settings::proxy::ProxyRoute;
use serde_json::Value;

use crate::http::{
    BiliHttp, VIDEO_REFERER, avatar, json_i64, json_i64_opt, json_string, parse_json,
    remote_image_url, strip_tags, video_cover,
};
use crate::model::{
    BiliArchive, BiliEpisode, BiliPage, BiliPlayRequest, BiliPlaySelection, BiliSeason,
    BiliSeasonEpisode, BiliUgcSeason, DownloadRequest, DownloadSource, MediaProtocol, MediaTrack,
    VideoCard, VideoChapter, VideoCollection, VideoComment, VideoCommentEmote, VideoCommentPage,
    VideoDanmakuPage, VideoDescriptionSpan, VideoDetail, VideoDimension, VideoPage, VideoPart,
    VideoPlayback, VideoPlaybackTrack, VideoPlayerMeta, VideoQuality, VideoSearchFilters,
    VideoSection, VideoSidebarStats, VideoSubtitle, VideoTimelinePreview, media_error, orientation,
    visual_dimension,
};
use crate::{VideoError, VideoResult};

const TIMELINE_PREVIEW_URL: &str = "https://api.bilibili.com/x/player/videoshot";
const TIMELINE_NO_THUMBNAILS: i64 = 10008;
const TIMELINE_MAX_SPRITE_IMAGES: usize = 256;
const TIMELINE_MAX_GRID_SIDE: i64 = 100;
const TIMELINE_MAX_GRID_CELLS: i64 = 10_000;
const TIMELINE_MAX_FRAME_EDGE: i64 = 16_384;
const QN_1080P: i64 = 80;
const APP_FEED_URL: &str = "https://app.bilibili.com/x/v2/feed/index";
/// App 推荐每页目标 20 条。
///
/// 单批约 9~11 条，3 批去重后偶尔不足 20；4 批并发可稳定满页，相比串行只多一轮
/// 网络耗时，请求量仍很小，不必继续增加并发批数。
const APP_RECOMMEND_LIMIT: usize = 20;
const MAX_AID: u64 = 1 << 51;
const BV_XOR: u64 = 23_442_827_791_579;
const BV_TABLE: &[u8; 58] = b"FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf";

const ZONES: &[(&str, i64)] = &[
    ("全站", 0),
    ("动画", 1005),
    ("音乐", 1003),
    ("舞蹈", 1004),
    ("游戏", 1008),
    ("知识", 1010),
    ("科技", 1012),
    ("运动", 1018),
    ("汽车", 1013),
    ("美食", 1020),
    ("动物", 1024),
    ("鬼畜", 1007),
    ("时尚", 1014),
    ("娱乐", 1002),
    ("影视", 1001),
];

const SEARCH_ZONES: &[(&str, u32)] = &[
    ("动画", 1),
    ("番剧", 13),
    ("国创", 167),
    ("音乐", 3),
    ("舞蹈", 129),
    ("游戏", 4),
    ("知识", 36),
    ("科技", 188),
    ("运动", 234),
    ("汽车", 223),
    ("生活", 160),
    ("美食", 221),
    ("动物", 217),
    ("鬼畜", 119),
    ("时尚", 115),
    ("资讯", 202),
    ("娱乐", 5),
    ("影视", 181),
    ("纪录片", 177),
    ("电影", 23),
    ("电视剧", 11),
];

const SEARCH_ORDERS: &[&str] = &["", "click", "pubdate", "dm", "stow", "scores"];
const SEARCH_SUGGEST_URL: &str = "https://s.search.bilibili.com/main/suggest";
const SEARCH_SUGGEST_LIMIT: usize = 6;

pub(crate) fn sections() -> Vec<VideoSection> {
    let mut sections = [
        ("recommend", "推荐"),
        ("popular", "热门"),
        ("zone", "分区"),
        ("search", "搜索"),
        ("author", "作者投稿"),
        ("bangumi", "番剧"),
        ("movie", "影视"),
        ("vertical", "竖屏"),
    ]
    .into_iter()
    .map(|(id, label)| VideoSection {
        id: id.into(),
        label: label.into(),
    })
    .collect::<Vec<_>>();
    sections.extend(ZONES.iter().skip(1).map(|(name, rid)| VideoSection {
        id: format!("zone:{rid}"),
        label: format!("分区 · {name}"),
    }));
    sections
}

pub(crate) fn search_zones() -> Vec<VideoSection> {
    SEARCH_ZONES
        .iter()
        .map(|(name, tid)| VideoSection {
            id: tid.to_string(),
            label: (*name).into(),
        })
        .collect()
}

pub(crate) struct BilibiliClient {
    http: BiliHttp,
}

impl BilibiliClient {
    pub fn new(client: Client, cookie: &str, _route: &ProxyRoute) -> Self {
        Self {
            http: BiliHttp::new(client, cookie),
        }
    }

    async fn app_feed_json(
        &self,
        path: &str,
        query: &[(String, String)],
        app_auth: Option<&AppAuth>,
    ) -> VideoResult<Value> {
        let Some(auth) = app_auth else {
            let url = match path {
                "" => APP_FEED_URL,
                "/story" => "https://app.bilibili.com/x/v2/feed/index/story",
                _ => {
                    return Err(media_error(
                        "bilibili_app_feed_path",
                        "不支持的 APP 推荐路径",
                    ));
                }
            };
            return self.http.json_with_buvid(url, query).await;
        };
        let (buvid, _) = self.http.ensure_buvid().await;
        let params = query
            .iter()
            .map(|(key, value)| (key.as_str(), value.clone()))
            .collect::<Vec<_>>();
        let body = auth
            .feed(path, &params, &buvid)
            .await
            .map_err(|error| VideoError {
                code: error.code,
                message: error.message,
                site: error.site,
                retryable: error.retryable,
            })?;
        parse_json(&body, "Bilibili")
    }

    pub async fn browse(
        &self,
        section: &str,
        query: Option<&str>,
        page: u32,
        filters: Option<&VideoSearchFilters>,
    ) -> VideoResult<VideoPage> {
        let (section, inline) = section
            .split_once(':')
            .map_or((section, None), |(name, value)| (name, Some(value)));
        let query = query
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .or(inline);
        match section {
            "recommend" => self.recommend(page).await,
            "popular" => self.popular(page).await,
            "zone" => {
                let rid = query
                    .and_then(|value| value.parse::<i64>().ok())
                    .unwrap_or(0);
                self.zone(rid).await
            }
            "search" => {
                let keyword = query.unwrap_or_default();
                self.search(keyword, page, filters).await
            }
            "author" => {
                let mid = query.unwrap_or_default();
                self.author(mid, page).await
            }
            "bangumi" => self.pgc_index(None, page).await,
            "movie" => self.pgc_index(Some(102), page).await,
            "vertical" => self.shorts(query, false).await,
            _ => Err(media_error("bilibili_section_invalid", "不支持的视频栏目")),
        }
    }

    pub async fn search_suggestions(&self, keyword: &str) -> VideoResult<Vec<String>> {
        let query = [
            ("term".to_string(), keyword.to_string()),
            ("main_ver".to_string(), "v1".to_string()),
            ("highlight".to_string(), String::new()),
        ];
        let value = self.http.public_json(SEARCH_SUGGEST_URL, &query).await?;
        parse_search_suggestions(&value)
    }

    async fn recommend(&self, page: u32) -> VideoResult<VideoPage> {
        let page = page.max(1);
        let mut params = BTreeMap::new();
        params.insert("version".into(), "1".into());
        params.insert("feed_version".into(), "V8".into());
        params.insert("homepage_ver".into(), "1".into());
        params.insert("ps".into(), "20".into());
        params.insert("fresh_idx".into(), page.to_string());
        params.insert("brush".into(), page.to_string());
        params.insert("fresh_type".into(), "4".into());
        let root = self
            .http
            .signed_json(
                "https://api.bilibili.com/x/web-interface/wbi/index/top/feed/rcmd",
                params,
            )
            .await?;
        parse_web_recommend(&root)
    }

    pub async fn app_recommend(
        &self,
        _page: u32,
        app_auth: Option<&AppAuth>,
    ) -> VideoResult<VideoPage> {
        let query = app_feed_params();
        let _ = self.http.ensure_buvid().await;
        let fetch = || self.app_feed_json("", &query, app_auth);
        // 4 批并发对应 APP_RECOMMEND_LIMIT 的满页目标与上游窗口重叠之间的折中。
        let (first, second, third, fourth) = tokio::join!(fetch(), fetch(), fetch(), fetch());
        let results = [first, second, third, fourth]
            .map(|result| result.and_then(|root| parse_app_recommend(&root)));
        collect_app_recommend(results)
    }

    async fn popular(&self, page: u32) -> VideoResult<VideoPage> {
        let root = self
            .http
            .json(
                "https://api.bilibili.com/x/web-interface/popular",
                &[
                    ("pn".into(), page.max(1).to_string()),
                    ("ps".into(), "20".into()),
                ],
            )
            .await?;
        parse_popular(&root)
    }

    async fn zone(&self, rid: i64) -> VideoResult<VideoPage> {
        let mut params = BTreeMap::new();
        params.insert("rid".into(), rid.to_string());
        params.insert("type".into(), "all".into());
        let root = self
            .http
            .signed_json(
                "https://api.bilibili.com/x/web-interface/ranking/v2",
                params,
            )
            .await?;
        parse_zone(&root)
    }

    async fn search(
        &self,
        keyword: &str,
        page: u32,
        filters: Option<&VideoSearchFilters>,
    ) -> VideoResult<VideoPage> {
        let page = page.max(1);
        let (url, params) = search_request(keyword, page, filters)?;
        let root = self.http.signed_json(url, params).await?;
        parse_search(&root, page)
    }

    async fn author(&self, mid: &str, page: u32) -> VideoResult<VideoPage> {
        let mid = mid.trim();
        if mid.is_empty() || !mid.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(media_error("bilibili_author_invalid", "UP 主 UID 无效"));
        }
        let mut params = BTreeMap::new();
        params.insert("mid".into(), mid.into());
        params.insert("ps".into(), "30".into());
        params.insert("tid".into(), "0".into());
        params.insert("pn".into(), page.max(1).to_string());
        params.insert("keyword".into(), String::new());
        params.insert("order".into(), "pubdate".into());
        let root = self
            .http
            .signed_json("https://api.bilibili.com/x/space/wbi/arc/search", params)
            .await?;
        parse_author(&root)
    }

    async fn pgc_index(&self, index_type: Option<i64>, page: u32) -> VideoResult<VideoPage> {
        let mut query = vec![
            ("st".into(), "1".into()),
            ("season_type".into(), "1".into()),
            ("order".into(), "3".into()),
            ("sort".into(), "0".into()),
            ("pagesize".into(), "20".into()),
            ("type".into(), "1".into()),
            ("page".into(), page.max(1).to_string()),
        ];
        for key in [
            "season_version",
            "spoken_language_type",
            "area",
            "is_finish",
            "copyright",
            "season_status",
            "season_month",
            "year",
            "style_id",
            "producer_id",
            "is_hd",
        ] {
            query.push((key.into(), "-1".into()));
        }
        if let Some(index_type) = index_type {
            query.push(("index_type".into(), index_type.to_string()));
        }
        let root = self
            .http
            .json("https://api.bilibili.com/pgc/season/index/result", &query)
            .await?;
        parse_pgc_index(&root)
    }

    pub async fn shorts(&self, seed: Option<&str>, more: bool) -> VideoResult<VideoPage> {
        self.shorts_filtered(seed, more, false, None).await
    }

    pub async fn shorts_filtered(
        &self,
        seed: Option<&str>,
        more: bool,
        portrait_only: bool,
        app_auth: Option<&AppAuth>,
    ) -> VideoResult<VideoPage> {
        let batches = if portrait_only {
            if more { 7 } else { 5 }
        } else if more {
            4
        } else {
            2
        };
        let seed = seed
            .map(str::trim)
            .filter(|value| !value.is_empty() && *value != "0");
        let mut seen = seed.into_iter().map(str::to_owned).collect::<HashSet<_>>();
        let mut items = Vec::new();
        let mut last_error = None;
        let goal = shorts_batch_goal(more, portrait_only);
        for _ in 0..batches {
            let mut query = vec![("pull".into(), "1".into())];
            if let Some(seed) = seed {
                query.push(("bvid".into(), seed.into()));
                query.push(("display_id".into(), "1".into()));
            }
            let result = self
                .app_feed_json("/story", &query, app_auth)
                .await
                .and_then(|root| parse_story(&root));
            match result {
                Ok(page) => {
                    for item in page.items {
                        if !short_card_allowed(&item, portrait_only) {
                            continue;
                        }
                        if seen.insert(item.id.clone()) {
                            items.push(item);
                        }
                    }
                    if items.len() >= goal {
                        break;
                    }
                }
                Err(error) => last_error = Some(error),
            }
        }
        if items.is_empty() {
            return Err(last_error
                .unwrap_or_else(|| media_error("bilibili_shorts_empty", "短视频流未返回内容")));
        }
        Ok(VideoPage {
            items,
            has_more: true,
            next_cursor: None,
        })
    }

    pub async fn detail(&self, kind: &str, id: &str) -> VideoResult<VideoDetail> {
        match kind {
            "ugc" => self.detail_ugc(id).await,
            "pgc" => self.detail_pgc(id).await,
            _ => Err(media_error("bilibili_kind_invalid", "不支持的视频类型")),
        }
    }

    pub async fn sidebar_stats(
        &self,
        bvid: &str,
        cid: i64,
        author_id: Option<&str>,
    ) -> VideoSidebarStats {
        let author = async {
            let id = author_id.filter(|id| id.parse::<u64>().is_ok_and(|value| value > 0))?;
            self.http
                .public_json(
                    "https://api.bilibili.com/x/web-interface/card",
                    &[("mid".into(), id.into()), ("photo".into(), "false".into())],
                )
                .await
                .ok()
        };
        let online = async {
            if cid <= 0
                || bvid.len() != 12
                || !bvid.starts_with("BV")
                || !bvid.bytes().all(|byte| byte.is_ascii_alphanumeric())
            {
                return None;
            }
            self.http
                .public_json(
                    "https://api.bilibili.com/x/player/online/total",
                    &[
                        ("bvid".into(), bvid.into()),
                        ("cid".into(), cid.to_string()),
                    ],
                )
                .await
                .ok()
        };
        let (author, online) = tokio::join!(author, online);
        parse_sidebar_stats(author.as_ref(), online.as_ref())
    }

    pub async fn timeline_preview(
        &self,
        bvid: &str,
        aid: &str,
        cid: i64,
    ) -> VideoResult<VideoTimelinePreview> {
        let query = timeline_preview_query(bvid, aid, cid)?;
        let root = self
            .http
            .json_unchecked(TIMELINE_PREVIEW_URL, &query)
            .await?;
        parse_timeline_preview(&root)
    }

    async fn detail_ugc(&self, bvid: &str) -> VideoResult<VideoDetail> {
        let archive = self.archive(bvid).await?;
        let related = self
            .related(&archive.bvid)
            .await
            .map(|page| page.items)
            .unwrap_or_default();
        let mut parts = archive
            .pages
            .iter()
            .map(|page| VideoPart {
                id: page.cid.to_string(),
                part_id: page.cid.to_string(),
                index: page.page,
                title: if page.part.trim().is_empty() {
                    format!("P{}", page.page)
                } else {
                    page.part.clone()
                },
                duration: page.duration,
                cover: (!archive.cover.is_empty()).then(|| archive.cover.clone()),
                bvid: Some(archive.bvid.clone()),
                aid: Some(archive.aid.clone()),
                cid: Some(page.cid),
                ep_id: None,
                season_id: None,
            })
            .collect::<Vec<_>>();
        if parts.is_empty() {
            parts.push(VideoPart {
                id: archive.cid.to_string(),
                part_id: archive.cid.to_string(),
                index: 1,
                title: archive.title.clone(),
                duration: archive.duration,
                cover: (!archive.cover.is_empty()).then(|| archive.cover.clone()),
                bvid: Some(archive.bvid.clone()),
                aid: Some(archive.aid.clone()),
                cid: Some(archive.cid),
                ep_id: None,
                season_id: None,
            });
        }
        let description_spans = description_spans(&archive);
        Ok(VideoDetail {
            kind: "ugc".into(),
            site_id: "bilibili".into(),
            id: archive.bvid.clone(),
            title: archive.title,
            cover: archive.cover,
            description_spans,
            description: archive.desc,
            author: archive.author,
            author_id: archive.author_mid,
            author_avatar: archive.author_face,
            published_at: archive.pubdate,
            play_count: archive.view,
            danmaku_count: archive.danmaku,
            comment_count: archive.reply,
            tags: archive.tags,
            dimension: archive.dimension,
            parts,
            collection: archive.ugc_season.map(|season| VideoCollection {
                title: season.title,
                parts: season
                    .episodes
                    .into_iter()
                    .enumerate()
                    .map(|(index, episode)| VideoPart {
                        id: episode.cid.to_string(),
                        part_id: episode.cid.to_string(),
                        index: (index + 1) as i64,
                        title: episode.title,
                        duration: episode.duration,
                        cover: (!episode.cover.is_empty()).then_some(episode.cover),
                        bvid: Some(episode.bvid),
                        aid: (!episode.aid.is_empty()).then_some(episode.aid),
                        cid: Some(episode.cid),
                        ep_id: None,
                        season_id: None,
                    })
                    .collect(),
            }),
            related,
            article_blocks: Vec::new(),
        })
    }

    async fn detail_pgc(&self, id: &str) -> VideoResult<VideoDetail> {
        let season = self.season_for_work(id).await?;
        let parts = season
            .episodes
            .iter()
            .enumerate()
            .map(|(index, episode)| VideoPart {
                id: episode.ep_id.clone(),
                part_id: episode.ep_id.clone(),
                index: (index + 1) as i64,
                title: if episode.long_title.trim().is_empty() {
                    episode.title.clone()
                } else {
                    episode.long_title.clone()
                },
                duration: episode.duration,
                cover: (!episode.cover.is_empty()).then(|| episode.cover.clone()),
                bvid: (!episode.bvid.is_empty()).then(|| episode.bvid.clone()),
                aid: (!episode.aid.is_empty()).then(|| episode.aid.clone()),
                cid: Some(episode.cid),
                ep_id: Some(episode.ep_id.clone()),
                season_id: Some(season.season_id.clone()),
            })
            .collect();
        Ok(VideoDetail {
            kind: "pgc".into(),
            site_id: "bilibili".into(),
            id: season.season_id.clone(),
            title: season.title,
            cover: season.cover,
            description: season.evaluate,
            description_spans: Vec::new(),
            author: String::new(),
            author_id: None,
            author_avatar: None,
            published_at: 0,
            play_count: 0,
            danmaku_count: 0,
            comment_count: 0,
            tags: Vec::new(),
            dimension: None,
            parts,
            collection: None,
            related: Vec::new(),
            article_blocks: Vec::new(),
        })
    }

    async fn related(&self, bvid: &str) -> VideoResult<VideoPage> {
        let root = self
            .http
            .json(
                "https://api.bilibili.com/x/web-interface/archive/related",
                &[("bvid".into(), bvid.into())],
            )
            .await?;
        let items = root
            .get("data")
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(card_from_item).collect())
            .unwrap_or_default();
        Ok(VideoPage {
            items,
            has_more: false,
            next_cursor: None,
        })
    }

    async fn archive(&self, bvid: &str) -> VideoResult<BiliArchive> {
        if bvid.trim().is_empty() {
            return Err(media_error("bilibili_archive_missing", "稿件详情缺少 bvid"));
        }
        let mut params = BTreeMap::new();
        if let Some(aid) = bvid.strip_prefix("av") {
            params.insert("aid".into(), aid.into());
        } else {
            params.insert("bvid".into(), bvid.into());
        }
        let detail = self
            .http
            .signed_json("https://api.bilibili.com/x/web-interface/view", params)
            .await?;
        let mut archive = parse_archive(&detail)?;
        let tags = self
            .http
            .public_json(
                "https://api.bilibili.com/x/tag/archive/tags",
                &[("bvid".into(), archive.bvid.clone())],
            )
            .await;
        if let Ok(tags) = tags {
            archive.tags = parse_archive_tags(&tags);
        }
        Ok(archive)
    }

    pub async fn player_meta(
        &self,
        kind: &str,
        id: &str,
        part_id: Option<&str>,
    ) -> VideoResult<VideoPlayerMeta> {
        let cid = self.resolve_cid(kind, id, part_id).await?;
        if cid <= 0 {
            return Err(media_error(
                "bilibili_cid_missing",
                "播放器元数据请求缺少有效的 cid",
            ));
        }
        let mut params = BTreeMap::new();
        params.insert("cid".into(), cid.to_string());
        match kind {
            "ugc" => {
                params.insert("bvid".into(), id.into());
            }
            "pgc" => {
                let ep = part_id.unwrap_or(id).trim_start_matches("ep");
                params.insert("ep_id".into(), ep.into());
            }
            _ => {
                return Err(media_error("bilibili_kind_invalid", "不支持的视频类型"));
            }
        }
        let root = self
            .http
            .signed_json("https://api.bilibili.com/x/player/wbi/v2", params)
            .await?;
        Ok(parse_player_meta(&root))
    }

    async fn season(
        &self,
        season_id: Option<&str>,
        ep_id: Option<&str>,
    ) -> VideoResult<BiliSeason> {
        let query = match (season_id, ep_id) {
            (Some(season_id), _) if !season_id.trim().is_empty() => {
                vec![("season_id".into(), season_id.trim().into())]
            }
            (_, Some(ep_id)) if !ep_id.trim().is_empty() => {
                vec![("ep_id".into(), ep_id.trim().into())]
            }
            _ => {
                return Err(media_error(
                    "bilibili_season_missing",
                    "season 查询缺少 season_id 与 ep_id",
                ));
            }
        };
        let root = self
            .http
            .json("https://api.bilibili.com/pgc/view/web/season", &query)
            .await?;
        parse_season(&root)
    }

    async fn season_for_work(&self, id: &str) -> VideoResult<BiliSeason> {
        if let Some(episode_id) = id.strip_prefix("ep") {
            return self.season(None, Some(episode_id)).await;
        }
        if let Some(season_id) = id.strip_prefix("ss") {
            return self.season(Some(season_id), None).await;
        }
        match self.season(Some(id), None).await {
            Ok(season) if !season.episodes.is_empty() => Ok(season),
            _ => self.season(None, Some(id)).await,
        }
    }

    async fn episode(&self, id: &str, part_id: Option<&str>) -> VideoResult<BiliEpisode> {
        let requested = part_id
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| value.trim_start_matches("ep"))
            .or_else(|| id.strip_prefix("ep"));
        let season = match requested {
            Some(episode_id) => self.season(None, Some(episode_id)).await?,
            None => self.season_for_work(id).await?,
        };
        season
            .episodes
            .into_iter()
            .find(|episode| requested.is_none_or(|episode_id| episode.ep_id == episode_id))
            .ok_or_else(|| media_error("bilibili_pgc_empty", "找不到指定的可播放分集"))
    }

    pub async fn playback(
        &self,
        kind: &str,
        id: &str,
        part_id: Option<&str>,
        quality: Option<&str>,
    ) -> VideoResult<VideoPlayback> {
        let request = self.play_request(kind, id, part_id, quality).await?;
        let selection = self.play_selection(&request, true).await?;
        let headers = media_headers();
        let tracks = tracks_from_selection(&selection);
        let is_dash = selection.video.index_range != "" || selection.audio.is_some();
        let url = if !is_dash {
            selection.video.url.clone()
        } else {
            String::new()
        };
        Ok(VideoPlayback {
            session_id: String::new(),
            mode: if is_dash {
                "dash".into()
            } else {
                "native".into()
            },
            protocol: if is_dash { "dash".into() } else { "mp4".into() },
            url,
            mpd_url: String::new(),
            video_url: selection.video.url.clone(),
            audio_url: selection
                .audio
                .as_ref()
                .map(|track| track.url.clone())
                .unwrap_or_default(),
            duration: selection.duration,
            quality: selection.quality,
            quality_label: selection.quality_label,
            qualities: selection.qualities,
            dimension: selection.dimension,
            audio_only: request.audio_only,
            headers,
            tracks,
        })
    }

    async fn play_request(
        &self,
        kind: &str,
        id: &str,
        part_id: Option<&str>,
        quality: Option<&str>,
    ) -> VideoResult<BiliPlayRequest> {
        let qn = quality
            .and_then(|value| value.parse::<i64>().ok())
            .filter(|value| *value > 0)
            .or_else(|| {
                cookie_pairs(self.http.cookie())
                    .iter()
                    .any(|(name, value)| name == "SESSDATA" && !value.is_empty())
                    .then_some(QN_1080P)
            });
        match kind {
            "ugc" => {
                let mut cid = part_id
                    .and_then(|value| value.parse::<i64>().ok())
                    .unwrap_or(0);
                if cid <= 0 {
                    cid = self.archive(id).await?.cid;
                }
                Ok(BiliPlayRequest {
                    bvid: Some(id.into()),
                    cid,
                    ep_id: None,
                    qn,
                    audio_only: false,
                })
            }
            "pgc" => {
                let episode = self.episode(id, part_id).await?;
                Ok(BiliPlayRequest {
                    bvid: (!episode.bvid.is_empty()).then_some(episode.bvid),
                    cid: episode.cid,
                    ep_id: Some(episode.ep_id),
                    qn,
                    audio_only: false,
                })
            }
            _ => Err(media_error("bilibili_kind_invalid", "不支持的视频类型")),
        }
    }

    async fn play_selection(
        &self,
        request: &BiliPlayRequest,
        for_playback: bool,
    ) -> VideoResult<BiliPlaySelection> {
        if request.cid <= 0 {
            return Err(media_error("bilibili_cid_missing", "播放请求缺少 cid"));
        }
        let html5 = self.play_url(request, true).await?;
        if let Some([part]) = html5
            .get("durl")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
        {
            let urls = durl_urls(part);
            let url = if for_playback {
                available_progressive(self.http.client(), &urls).await
            } else {
                urls.first()
            };
            if let Some(url) = url.cloned() {
                let actual = json_i64_opt(html5.get("quality"));
                if request.qn.is_some_and(|target| target > actual)
                    && let Ok(dash) = self.dash_selection(request).await
                    && is_dash_upgrade(&dash, actual, for_playback)
                {
                    return Ok(dash);
                }
                let duration = part
                    .get("length")
                    .and_then(Value::as_f64)
                    .map(|millis| millis / 1000.0)
                    .unwrap_or(0.0);
                let mut qualities = accepted_qualities(&html5, |quality| quality <= actual);
                include_quality(&mut qualities, actual);
                return Ok(BiliPlaySelection {
                    video: MediaTrack {
                        role: "video".into(),
                        backup_urls: urls
                            .into_iter()
                            .filter(|candidate| candidate != &url)
                            .collect(),
                        url,
                        ..MediaTrack::default()
                    },
                    audio: None,
                    quality: actual.to_string(),
                    quality_label: quality_label(actual),
                    qualities,
                    duration,
                    dimension: None,
                });
            }
        }
        self.dash_selection(request).await
    }

    async fn dash_selection(
        &self,
        request: &BiliPlayRequest,
    ) -> VideoResult<BiliPlaySelection> {
        let dash = self.play_url(request, false).await?;
        parse_dash_selection(&dash, request)
    }

    async fn play_url(&self, request: &BiliPlayRequest, html5: bool) -> VideoResult<Value> {
        let mut params = BTreeMap::new();
        params.insert("cid".into(), request.cid.to_string());
        params.insert(
            "qn".into(),
            request
                .qn
                .unwrap_or(if html5 { 64 } else { 112 })
                .to_string(),
        );
        params.insert("fnver".into(), "0".into());
        if html5 {
            params.insert("fnval".into(), "1".into());
            params.insert("platform".into(), "html5".into());
            params.insert("high_quality".into(), "1".into());
        } else {
            params.insert("fnval".into(), "4048".into());
            params.insert("fourk".into(), "1".into());
        }
        let (url, data) = match request.ep_id.as_deref().filter(|value| !value.is_empty()) {
            Some(ep_id) => {
                params.insert("ep_id".into(), ep_id.into());
                if !html5 {
                    params.insert("support_multi_audio".into(), "true".into());
                }
                let root = self
                    .http
                    .signed_json("https://api.bilibili.com/pgc/player/web/v2/playurl", params)
                    .await?;
                let data = root.pointer("/result/video_info").cloned().ok_or_else(|| {
                    media_error(
                        "bilibili_pgc_forbidden",
                        "PGC playurl 缺少 video_info，可能受版权或地区限制",
                    )
                })?;
                ("pgc", data)
            }
            None => {
                let bvid = request
                    .bvid
                    .as_deref()
                    .filter(|value| !value.is_empty())
                    .ok_or_else(|| media_error("bilibili_bvid_missing", "UGC 播放请求缺少 bvid"))?;
                params.insert("bvid".into(), bvid.into());
                params.insert("try_look".into(), "1".into());
                let root = self
                    .http
                    .signed_json("https://api.bilibili.com/x/player/wbi/playurl", params)
                    .await?;
                let data = root.get("data").cloned().ok_or_else(|| {
                    media_error("bilibili_playurl_missing", "UGC playurl 缺少 data")
                })?;
                ("ugc", data)
            }
        };
        let _ = url;
        Ok(data)
    }

    pub async fn download_source(&self, request: DownloadRequest) -> VideoResult<DownloadSource> {
        let play = self
            .play_request(
                &request.kind,
                &request.id,
                request.part_id.as_deref(),
                request.quality.as_deref(),
            )
            .await?;
        let selection = self.play_selection(&play, false).await?;
        let tracks = media_tracks_from_selection(&selection);
        let is_dash = selection.video.index_range != "" || selection.audio.is_some();
        Ok(DownloadSource {
            protocol: if is_dash {
                MediaProtocol::Dash
            } else {
                MediaProtocol::Mp4
            },
            url: if is_dash {
                String::new()
            } else {
                selection.video.url.clone()
            },
            backup_urls: selection.video.backup_urls.clone(),
            headers: media_headers(),
            duration: selection.duration,
            quality: selection.quality,
            quality_label: selection.quality_label,
            tracks,
            audio_only: play.audio_only,
        })
    }

    pub async fn comments(
        &self,
        kind: &str,
        id: &str,
        page: u32,
        sort: Option<&str>,
    ) -> VideoResult<VideoCommentPage> {
        let aid = self.comment_oid(kind, id).await?;
        if aid.is_empty() {
            return Err(media_error("bilibili_comment_oid", "评论缺少 aid"));
        }
        let mode = if sort == Some("time") { 2 } else { 3 };
        let mut params = BTreeMap::new();
        params.insert("type".into(), "1".into());
        params.insert("oid".into(), aid);
        params.insert("mode".into(), mode.to_string());
        params.insert("ps".into(), "20".into());
        params.insert(
            "next".into(),
            if page <= 1 {
                "0".into()
            } else {
                page.to_string()
            },
        );
        let url = "https://api.bilibili.com/x/v2/reply/wbi/main";
        let root = if self.http.cookie().contains("SESSDATA") {
            self.http.signed_json(url, params).await?
        } else {
            self.http.public_signed_json(url, params).await?
        };
        parse_comments(&root)
    }

    pub async fn comment_replies(
        &self,
        kind: &str,
        id: &str,
        root_id: &str,
        page: u32,
    ) -> VideoResult<VideoCommentPage> {
        let aid = self.comment_oid(kind, id).await?;
        let root = self
            .http
            .json(
                "https://api.bilibili.com/x/v2/reply/reply",
                &[
                    ("type".into(), "1".into()),
                    ("oid".into(), aid),
                    ("root".into(), root_id.into()),
                    ("pn".into(), page.max(1).to_string()),
                    ("ps".into(), "20".into()),
                    ("sort".into(), "2".into()),
                ],
            )
            .await?;
        parse_comment_replies(&root, page.max(1), 20)
    }

    async fn comment_oid(&self, kind: &str, id: &str) -> VideoResult<String> {
        let id = id.trim();
        if id.bytes().all(|byte| byte.is_ascii_digit()) && !id.is_empty() {
            return Ok(id.to_string());
        }
        match kind {
            "ugc" => {
                let archive = self.archive(id).await?;
                Ok(archive.aid)
            }
            "pgc" => {
                let season = match self.season(Some(id), None).await {
                    Ok(season) if !season.episodes.is_empty() => season,
                    _ => self.season(None, Some(id.trim_start_matches("ep"))).await?,
                };
                season
                    .episodes
                    .first()
                    .map(|episode| episode.aid.clone())
                    .filter(|aid| !aid.is_empty())
                    .ok_or_else(|| media_error("bilibili_comment_oid", "该剧集没有评论 aid"))
            }
            _ => Err(media_error("bilibili_kind_invalid", "不支持的视频类型")),
        }
    }

    pub async fn danmaku(
        &self,
        kind: &str,
        id: &str,
        part_id: Option<&str>,
        segment: Option<i64>,
    ) -> VideoResult<VideoDanmakuPage> {
        let cid = self.resolve_cid(kind, id, part_id).await?;
        self.video_danmaku(cid, segment.unwrap_or(1)).await
    }

    async fn resolve_cid(&self, kind: &str, id: &str, part_id: Option<&str>) -> VideoResult<i64> {
        match kind {
            "ugc" => match part_id.and_then(|value| value.parse::<i64>().ok()) {
                Some(cid) if cid > 0 => Ok(cid),
                _ => Ok(self.archive(id).await?.cid),
            },
            "pgc" => Ok(self.episode(id, part_id).await?.cid),
            _ => Err(media_error("bilibili_kind_invalid", "不支持的视频类型")),
        }
    }

    async fn video_danmaku(&self, cid: i64, segment: i64) -> VideoResult<VideoDanmakuPage> {
        let response = self
            .http
            .client()
            .get("https://api.bilibili.com/x/v2/dm/web/seg.so")
            .query(&[
                ("type", "1".to_string()),
                ("oid", cid.to_string()),
                ("segment_index", segment.max(1).to_string()),
            ])
            .header(
                "user-agent",
                rlive_live::sites::bilibili::api::DEFAULT_USER_AGENT,
            )
            .header("referer", VIDEO_REFERER)
            .send()
            .await
            .map_err(|error| media_error("bilibili_danmaku_http", error.to_string()))?;
        if response.status().as_u16() == 304 {
            return Ok(VideoDanmakuPage {
                items: Vec::new(),
                has_more: false,
                next_segment: None,
            });
        }
        if !response.status().is_success() {
            return Err(media_error(
                "bilibili_danmaku_http",
                format!("弹幕接口返回 HTTP {}", response.status().as_u16()),
            ));
        }
        let bytes = response
            .bytes()
            .await
            .map_err(|error| media_error("bilibili_danmaku_body", error.to_string()))?;
        let items = danmaku::decode(&bytes)?;
        Ok(VideoDanmakuPage {
            items,
            has_more: true,
            next_segment: Some(segment.max(1) + 1),
        })
    }

    pub async fn fetch_subtitle(&self, url: &str) -> VideoResult<String> {
        self.http.text(&subtitle_url(url)).await
    }
}

fn media_headers() -> BTreeMap<String, String> {
    BTreeMap::from([
        (
            "User-Agent".to_string(),
            rlive_live::sites::bilibili::api::DEFAULT_USER_AGENT.to_string(),
        ),
        ("Referer".to_string(), VIDEO_REFERER.to_string()),
    ])
}

fn timeline_preview_query(bvid: &str, aid: &str, cid: i64) -> VideoResult<Vec<(String, String)>> {
    if cid <= 0 {
        return Err(media_error(
            "bilibili_timeline_id",
            "视频进度缩略图缺少有效的 cid",
        ));
    }
    let bvid = bvid.trim();
    let aid = aid.trim();
    let mut query = vec![
        ("index".into(), "1".into()),
        ("cid".into(), cid.to_string()),
    ];
    if valid_bvid(bvid) {
        query.push(("bvid".into(), bvid.into()));
    } else if valid_aid(aid) {
        query.push(("aid".into(), aid.into()));
    } else {
        return Err(media_error(
            "bilibili_timeline_id",
            "视频进度缩略图需要有效的 bvid 或 aid",
        ));
    }
    Ok(query)
}

fn valid_bvid(value: &str) -> bool {
    value.len() == 12
        && value.starts_with("BV")
        && value
            .bytes()
            .skip(2)
            .all(|byte| byte.is_ascii_alphanumeric())
}

fn valid_aid(value: &str) -> bool {
    !value.is_empty()
        && value.bytes().all(|byte| byte.is_ascii_digit())
        && value.parse::<u64>().is_ok_and(|aid| aid > 0)
}

fn parse_timeline_preview(root: &Value) -> VideoResult<VideoTimelinePreview> {
    let code = root
        .get("code")
        .and_then(Value::as_i64)
        .ok_or_else(|| media_error("bilibili_timeline_shape", "videoshot 缺少 code"))?;
    if code == TIMELINE_NO_THUMBNAILS {
        return Ok(VideoTimelinePreview::default());
    }
    if code != 0 {
        let message = root
            .get("message")
            .or_else(|| root.get("msg"))
            .map(json_string)
            .filter(|message| !message.is_empty())
            .unwrap_or_else(|| format!("code={code}"));
        return Err(media_error("bilibili_timeline_api", message));
    }
    let data = root
        .get("data")
        .and_then(Value::as_object)
        .ok_or_else(|| media_error("bilibili_timeline_shape", "videoshot 缺少 data"))?;
    let Some(images) = data.get("image") else {
        return Ok(VideoTimelinePreview::default());
    };
    let Some(index) = data.get("index") else {
        return Ok(VideoTimelinePreview::default());
    };
    let images = images
        .as_array()
        .ok_or_else(|| media_error("bilibili_timeline_shape", "videoshot image 不是数组"))?;
    let index = index
        .as_array()
        .ok_or_else(|| media_error("bilibili_timeline_shape", "videoshot index 不是数组"))?;
    if images.is_empty() || index.len() <= 1 {
        return Ok(VideoTimelinePreview::default());
    }
    if index[0].as_i64() != Some(0) {
        return Err(media_error(
            "bilibili_timeline_index",
            "videoshot index 首项不是 0 哨兵",
        ));
    }
    let columns = timeline_dimension(data.get("img_x_len"), "img_x_len", TIMELINE_MAX_GRID_SIDE)?;
    let rows = timeline_dimension(data.get("img_y_len"), "img_y_len", TIMELINE_MAX_GRID_SIDE)?;
    let width = timeline_dimension(
        data.get("img_x_size"),
        "img_x_size",
        TIMELINE_MAX_FRAME_EDGE,
    )?;
    let height = timeline_dimension(
        data.get("img_y_size"),
        "img_y_size",
        TIMELINE_MAX_FRAME_EDGE,
    )?;
    let cells = columns
        .checked_mul(rows)
        .filter(|cells| *cells <= TIMELINE_MAX_GRID_CELLS)
        .ok_or_else(|| media_error("bilibili_timeline_shape", "videoshot 图集网格超出范围"))?;
    if images.len() > TIMELINE_MAX_SPRITE_IMAGES {
        return Err(media_error(
            "bilibili_timeline_shape",
            "videoshot 图集数量超出范围",
        ));
    }
    let capacity = cells
        .checked_mul(images.len() as i64)
        .ok_or_else(|| media_error("bilibili_timeline_shape", "videoshot 图集容量溢出"))?;
    if index.len() as i64 - 1 > capacity {
        return Err(media_error(
            "bilibili_timeline_index",
            "videoshot 时间索引超出图集容量",
        ));
    }
    let mut urls = Vec::with_capacity(images.len());
    for (position, value) in images.iter().enumerate() {
        let raw = value.as_str().ok_or_else(|| {
            media_error(
                "bilibili_timeline_url",
                format!("videoshot 第 {} 张图片地址不是字符串", position + 1),
            )
        })?;
        let url = timeline_image_url(raw).ok_or_else(|| {
            media_error(
                "bilibili_timeline_url",
                format!("videoshot 第 {} 张图片地址无效", position + 1),
            )
        })?;
        urls.push(url);
    }
    let mut times = Vec::with_capacity(index.len() - 1);
    let mut previous = 0;
    for value in index.iter().skip(1) {
        let second = value
            .as_i64()
            .filter(|second| *second >= 0)
            .ok_or_else(|| media_error("bilibili_timeline_index", "videoshot index 含无效秒数"))?;
        if second < previous {
            return Err(media_error(
                "bilibili_timeline_index",
                "videoshot index 秒数未按顺序排列",
            ));
        }
        previous = second;
        times.push(second);
    }
    Ok(VideoTimelinePreview {
        images: urls,
        times,
        columns,
        rows,
        width,
        height,
    })
}

fn timeline_dimension(value: Option<&Value>, field: &str, max: i64) -> VideoResult<i64> {
    value
        .and_then(Value::as_i64)
        .filter(|value| *value > 0 && *value <= max)
        .ok_or_else(|| media_error("bilibili_timeline_shape", format!("videoshot {field} 无效")))
}

fn timeline_image_url(raw: &str) -> Option<String> {
    let url = remote_image_url(raw);
    let parsed = Url::parse(&url).ok()?;
    if parsed.scheme() != "https"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port().is_some_and(|port| port != 443)
        || parsed.path().is_empty()
        || parsed.path() == "/"
    {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    if host != "hdslb.com" && !host.ends_with(".hdslb.com") {
        return None;
    }
    Some(url)
}

fn quality_label(qn: i64) -> String {
    match qn {
        6 => "240P",
        16 => "360P",
        32 => "480P",
        64 => "720P",
        74 => "720P60",
        QN_1080P => "1080P",
        112 => "1080P+",
        116 => "1080P60",
        120 => "4K",
        125 => "HDR",
        126 => "杜比视界",
        127 => "8K",
        _ => "自动",
    }
    .to_string()
}

fn durl_urls(item: &Value) -> Vec<String> {
    let mut urls = Vec::new();
    if let Some(url) = item
        .get("url")
        .map(json_string)
        .filter(|url| !url.is_empty())
    {
        urls.push(url);
    }
    if let Some(backups) = item.get("backup_url").and_then(Value::as_array) {
        for url in backups
            .iter()
            .map(json_string)
            .filter(|url| !url.is_empty())
        {
            if !urls.contains(&url) {
                urls.push(url);
            }
        }
    }
    urls
}

async fn available_progressive<'urls>(
    client: &Client,
    urls: &'urls [String],
) -> Option<&'urls String> {
    for url in urls.iter().take(3) {
        if mp4_prefix_available(client, url).await {
            return Some(url);
        }
    }
    None
}

async fn mp4_prefix_available(client: &Client, raw_url: &str) -> bool {
    let Ok(url) = Url::parse(raw_url) else {
        return false;
    };
    if !matches!(url.scheme(), "https" | "http")
        || !url.path().to_ascii_lowercase().ends_with(".mp4")
    {
        return false;
    }
    let Ok(mut response) = client
        .get(url)
        .header(
            header::USER_AGENT,
            rlive_live::sites::bilibili::api::DEFAULT_USER_AGENT,
        )
        .header(header::REFERER, VIDEO_REFERER)
        .header(header::ACCEPT_ENCODING, "identity")
        .header(header::RANGE, "bytes=0-7")
        .timeout(Duration::from_secs(4))
        .send()
        .await
    else {
        return false;
    };
    if !response.status().is_success() {
        return false;
    }
    let mut prefix = [0; 8];
    let mut filled = 0;
    while filled < prefix.len() {
        let Ok(Some(chunk)) = response.chunk().await else {
            return false;
        };
        let size = chunk.len().min(prefix.len() - filled);
        prefix[filled..filled + size].copy_from_slice(&chunk[..size]);
        filled += size;
    }
    matches!(
        &prefix[4..],
        b"ftyp" | b"moov" | b"mdat" | b"free" | b"wide"
    )
}

fn tracks_from_selection(selection: &BiliPlaySelection) -> Vec<VideoPlaybackTrack> {
    let mut tracks = vec![track_view(&selection.video)];
    if let Some(audio) = &selection.audio {
        tracks.push(track_view(audio));
    }
    tracks
}

fn media_tracks_from_selection(selection: &BiliPlaySelection) -> Vec<MediaTrack> {
    let mut tracks = vec![selection.video.clone()];
    if let Some(audio) = &selection.audio {
        tracks.push(audio.clone());
    }
    tracks
}

fn track_view(track: &MediaTrack) -> VideoPlaybackTrack {
    VideoPlaybackTrack {
        role: track.role.clone(),
        url: track.url.clone(),
        backup_urls: track.backup_urls.clone(),
        codecs: track.codecs.clone(),
        bandwidth: track.bandwidth,
        width: track.width,
        height: track.height,
        initialization: track.initialization.clone(),
        index_range: track.index_range.clone(),
    }
}

fn is_dash_upgrade(selection: &BiliPlaySelection, actual: i64, playback: bool) -> bool {
    let usable = |track: &MediaTrack| {
        !track.url.is_empty()
            && (!playback || (!track.initialization.is_empty() && !track.index_range.is_empty()))
    };
    selection.quality.parse::<i64>().is_ok_and(|qn| qn > actual)
        && usable(&selection.video)
        && selection.audio.as_ref().is_some_and(usable)
}

fn parse_dash_selection(
    data: &Value,
    request: &BiliPlayRequest,
) -> VideoResult<BiliPlaySelection> {
    let dash = data
        .get("dash")
        .ok_or_else(|| media_error("bilibili_dash_missing", "playurl 缺少 DASH 数据"))?;
    let videos = dash
        .get("video")
        .and_then(Value::as_array)
        .filter(|items| !items.is_empty())
        .ok_or_else(|| media_error("bilibili_dash_empty", "DASH 缺少视频轨"))?;
    let mut tracks = BTreeMap::<i64, MediaTrack>::new();
    for item in videos {
        let qn = json_i64_opt(item.get("id"));
        let track = dash_track(item, "video");
        if qn > 0
            && !track.url.is_empty()
            && tracks.get(&qn).is_none_or(|previous| {
                (track.height, track.bandwidth) > (previous.height, previous.bandwidth)
            })
        {
            tracks.insert(qn, track);
        }
    }
    let requested = request.qn.unwrap_or(112);
    let (&selected_qn, video) = tracks
        .range(..=requested)
        .next_back()
        .or_else(|| tracks.first_key_value())
        .ok_or_else(|| {
            media_error("bilibili_dash_empty", "DASH 缺少可用视频轨")
        })?;
    let audio = dash
        .get("audio")
        .and_then(Value::as_array)
        .and_then(|items| {
            items
                .iter()
                .max_by_key(|item| json_i64_opt(item.get("bandwidth")))
        });
    let mut qualities = accepted_qualities(data, |quality| tracks.contains_key(&quality));
    for &qn in tracks.keys().rev() {
        include_quality(&mut qualities, qn);
    }
    let dimension = visual_dimension(video.width.unwrap_or(0), video.height.unwrap_or(0), 0);
    Ok(BiliPlaySelection {
        video: video.clone(),
        audio: audio.map(|audio| dash_track(audio, "audio")),
        quality: selected_qn.to_string(),
        quality_label: quality_label(selected_qn),
        qualities,
        duration: data
            .get("timelength")
            .and_then(Value::as_f64)
            .map(|millis| millis / 1000.0)
            .or_else(|| dash.get("duration").and_then(Value::as_f64))
            .unwrap_or(0.0),
        dimension,
    })
}

fn include_quality(qualities: &mut Vec<VideoQuality>, qn: i64) {
    let id = qn.to_string();
    if qn > 0 && !qualities.iter().any(|entry| entry.id == id) {
        qualities.push(VideoQuality {
            id,
            label: quality_label(qn),
            available: true,
        });
    }
}

fn accepted_qualities(data: &Value, available: impl Fn(i64) -> bool) -> Vec<VideoQuality> {
    let Some(ids) = data.get("accept_quality").and_then(Value::as_array) else {
        return Vec::new();
    };
    let descriptions = data.get("accept_description").and_then(Value::as_array);
    ids.iter()
        .enumerate()
        .filter_map(|(index, id)| {
            let quality = json_i64(id);
            (quality > 0).then(|| VideoQuality {
                id: quality.to_string(),
                label: descriptions
                    .and_then(|items| items.get(index))
                    .map(json_string)
                    .filter(|label| !label.is_empty())
                    .unwrap_or_else(|| quality_label(quality)),
                available: available(quality),
            })
        })
        .collect()
}

fn dash_track(rep: &Value, role: &str) -> MediaTrack {
    let candidates = stream_candidates(rep);
    let segment_base = rep.get("segment_base").or_else(|| rep.get("SegmentBase"));
    let initialization = segment_base
        .and_then(|base| {
            base.get("initialization")
                .or_else(|| base.get("Initialization"))
        })
        .map(json_string)
        .unwrap_or_default();
    let index_range = segment_base
        .and_then(|base| base.get("index_range").or_else(|| base.get("indexRange")))
        .map(json_string)
        .unwrap_or_default();
    MediaTrack {
        role: role.into(),
        url: candidates.first().cloned().unwrap_or_default(),
        backup_urls: candidates.into_iter().skip(1).collect(),
        codecs: rep.get("codecs").map(json_string).unwrap_or_default(),
        bandwidth: json_i64_opt(rep.get("bandwidth")),
        width: (role == "video").then(|| json_i64_opt(rep.get("width"))),
        height: (role == "video").then(|| json_i64_opt(rep.get("height"))),
        initialization,
        index_range,
    }
}

fn stream_candidates(rep: &Value) -> Vec<String> {
    let mut candidates = Vec::new();
    for key in ["base_url", "baseUrl"] {
        if let Some(url) = rep
            .get(key)
            .map(json_string)
            .filter(|url| reqwest::Url::parse(url).is_ok())
            && !candidates.contains(&url)
        {
            candidates.push(url);
        }
    }
    for key in ["backup_url", "backupUrl"] {
        if let Some(list) = rep.get(key).and_then(Value::as_array) {
            for url in list
                .iter()
                .map(json_string)
                .filter(|url| !url.is_empty() && reqwest::Url::parse(url).is_ok())
            {
                if !candidates.contains(&url) {
                    candidates.push(url);
                }
            }
        }
    }
    candidates
}

fn card_from_item(item: &Value) -> Option<VideoCard> {
    let bvid = item.get("bvid").map(json_string).unwrap_or_default();
    if bvid.is_empty() {
        return None;
    }
    let owner = item.get("owner");
    let stat = item.get("stat");
    let dimension = parse_dimension(item.get("dimension"));
    Some(VideoCard {
        kind: "ugc".into(),
        site_id: "bilibili".into(),
        id: bvid,
        title: strip_tags(&item.get("title").map(json_string).unwrap_or_default()),
        cover: video_cover(&item.get("pic").map(json_string).unwrap_or_default()),
        author: owner
            .and_then(|owner| owner.get("name"))
            .map(json_string)
            .filter(|name| !name.is_empty())
            .or_else(|| item.get("author").map(json_string))
            .unwrap_or_default(),
        author_id: owner
            .and_then(|owner| owner.get("mid"))
            .or_else(|| item.get("mid"))
            .map(json_string)
            .filter(|mid| !mid.is_empty() && mid != "0"),
        author_avatar: owner
            .and_then(|owner| owner.get("face"))
            .map(json_string)
            .and_then(|face| avatar(&face)),
        duration: item_duration(item),
        published_at: item
            .get("pubdate")
            .map(json_i64)
            .filter(|value| *value > 0)
            .unwrap_or_else(|| created_to_unix(item.get("created"))),
        play_count: stat
            .and_then(|stat| stat.get("view"))
            .map(json_i64)
            .filter(|value| *value > 0)
            .or_else(|| item.get("play").map(json_i64))
            .unwrap_or(0),
        danmaku_count: stat
            .and_then(|stat| stat.get("danmaku"))
            .map(json_i64)
            .filter(|value| *value >= 0)
            .or_else(|| item.get("video_review").map(json_i64)),
        comment_count: stat
            .and_then(|stat| stat.get("reply"))
            .map(json_i64)
            .or_else(|| item.get("comment").map(json_i64))
            .or_else(|| item.get("review").map(json_i64)),
        badge: item
            .get("badge")
            .map(json_string)
            .filter(|value| !value.is_empty()),
        reason: rcmd_reason(item),
        orientation: orientation(dimension),
        dimension,
        channel_id: None,
        channel_name: item
            .get("tname")
            .map(json_string)
            .filter(|value| !value.is_empty()),
        cid: None,
        aid: None,
    })
}

fn story_card(item: &Value) -> Option<VideoCard> {
    let bvid = item.get("bvid").map(json_string).unwrap_or_default();
    let cid = item.pointer("/player_args/cid").map(json_i64).unwrap_or(0);
    if bvid.is_empty() || cid <= 0 {
        return None;
    }
    let owner = item.get("owner");
    let stat = item.get("stat");
    let cover = item
        .get("cover")
        .map(json_string)
        .filter(|value| !value.is_empty())
        .or_else(|| item.get("ff_cover").map(json_string))
        .unwrap_or_default();
    let dimension = parse_dimension(item.get("dimension"));
    Some(VideoCard {
        kind: "ugc".into(),
        site_id: "bilibili".into(),
        id: bvid,
        title: item.get("title").map(json_string).unwrap_or_default(),
        cover: video_cover(&cover),
        author: owner
            .and_then(|owner| owner.get("name"))
            .map(json_string)
            .unwrap_or_default(),
        author_id: owner
            .and_then(|owner| owner.get("mid"))
            .map(json_string)
            .filter(|mid| !mid.is_empty() && mid != "0"),
        author_avatar: owner
            .and_then(|owner| owner.get("face"))
            .map(json_string)
            .and_then(|face| avatar(&face)),
        duration: item.get("duration").map(json_i64).unwrap_or(0),
        published_at: item.get("pubdate").map(json_i64).unwrap_or(0),
        play_count: stat
            .and_then(|stat| stat.get("view"))
            .map(json_i64)
            .unwrap_or(0),
        danmaku_count: stat.and_then(|stat| stat.get("danmaku")).map(json_i64),
        comment_count: stat.and_then(|stat| stat.get("reply")).map(json_i64),
        badge: None,
        reason: None,
        orientation: orientation(dimension),
        dimension,
        channel_id: None,
        channel_name: None,
        cid: Some(cid),
        aid: item
            .pointer("/player_args/aid")
            .map(json_string)
            .filter(|value| !value.is_empty() && value != "0"),
    })
}

fn short_card_allowed(card: &VideoCard, portrait_only: bool) -> bool {
    !portrait_only || card.orientation == "portrait"
}

/// 竖屏首屏拿到一条即可交给前端队列继续预取；续页凑到三条再早停，避免一次请求等满整批。
fn shorts_batch_goal(more: bool, portrait_only: bool) -> usize {
    match (more, portrait_only) {
        (false, _) => 1,
        (true, true) => 3,
        (true, false) => 2,
    }
}

/// 合并 App 推荐的多批结果；单批空页或失败不能覆盖后续有效批次。
fn collect_app_recommend(
    results: impl IntoIterator<Item = VideoResult<Vec<VideoCard>>>,
) -> VideoResult<VideoPage> {
    let mut items = Vec::with_capacity(APP_RECOMMEND_LIMIT);
    let mut seen = HashSet::new();
    let mut last_error = None;
    let mut saw_response = false;
    for result in results {
        match result {
            Ok(cards) => {
                saw_response = true;
                for card in cards {
                    if seen.insert(card.id.clone()) {
                        items.push(card);
                        if items.len() >= APP_RECOMMEND_LIMIT {
                            break;
                        }
                    }
                }
            }
            Err(error) => last_error = Some(error),
        }
        if items.len() >= APP_RECOMMEND_LIMIT {
            break;
        }
    }
    if items.is_empty() {
        return Err(if saw_response {
            media_error(
                "bilibili_app_recommend_empty",
                "App API 推荐流未返回可播放视频",
            )
        } else {
            last_error.unwrap_or_else(|| {
                media_error(
                    "bilibili_app_recommend_empty",
                    "App API 推荐流未返回可播放视频",
                )
            })
        });
    }
    Ok(VideoPage {
        has_more: true,
        items,
        next_cursor: None,
    })
}

fn parse_web_recommend(root: &Value) -> VideoResult<VideoPage> {
    let items = root
        .pointer("/data/item")
        .and_then(Value::as_array)
        .ok_or_else(|| media_error("bilibili_recommend_shape", "推荐流缺少 data.item"))?
        .iter()
        .filter(|item| item.get("goto").map(json_string).as_deref() == Some("av"))
        .filter(|item| item.get("owner").is_some())
        .filter_map(card_from_item)
        .collect::<Vec<_>>();
    Ok(VideoPage {
        has_more: !items.is_empty(),
        items,
        next_cursor: None,
    })
}

fn app_feed_params() -> Vec<(String, String)> {
    [
        ("build", "8130300"),
        ("mobi_app", "android"),
        ("platform", "android"),
        ("device", "phone"),
        ("style", "2"),
        ("column", "4"),
    ]
    .into_iter()
    .map(|(key, value)| (key.into(), value.into()))
    .collect()
}

fn parse_app_recommend(root: &Value) -> VideoResult<Vec<VideoCard>> {
    let items = root
        .pointer("/data/items")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            media_error(
                "bilibili_app_recommend_shape",
                "App API 推荐缺少 data.items",
            )
        })?;
    Ok(items.iter().filter_map(app_recommend_card).collect())
}

fn app_recommend_card(item: &Value) -> Option<VideoCard> {
    let goto = item.get("goto").map(json_string)?;
    if !matches!(goto.as_str(), "av" | "vertical_av") || app_ad(item) {
        return None;
    }
    let uri = item
        .get("uri")
        .map(json_string)
        .and_then(|raw| Url::parse(&raw).ok())
        .filter(|url| {
            url.scheme() == "bilibili" && matches!(url.host_str(), Some("video" | "story"))
        });
    let query = |key: &str| {
        uri.as_ref().and_then(|url| {
            let mut values = url.query_pairs().filter(|(name, _)| name == key);
            let value = values.next()?.1;
            values.next().is_none().then_some(value)
        })
    };
    let raw_aid = item
        .get("param")
        .or_else(|| item.pointer("/player_args/aid"))
        .or_else(|| item.pointer("/args/aid"))
        .cloned()
        .or_else(|| {
            uri.as_ref()?
                .path()
                .trim_start_matches('/')
                .parse::<u64>()
                .ok()
                .map(Value::from)
        })?;
    let aid = match raw_aid {
        Value::String(value) if value.bytes().all(|byte| byte.is_ascii_digit()) => {
            value.parse::<u64>().ok()?
        }
        Value::Number(value) => value.as_u64()?,
        _ => return None,
    };
    let id = aid_to_bvid(aid)?;
    let cid = item
        .pointer("/player_args/cid")
        .and_then(json_u64)
        .or_else(|| query("cid").and_then(|value| value.parse::<u64>().ok()))
        .and_then(|value| i64::try_from(value).ok())
        .filter(|value| *value > 0);
    let dimension = parse_dimension(item.get("dimension")).or_else(|| {
        let width = query("player_width")?.parse::<i64>().ok()?;
        let height = query("player_height")?.parse::<i64>().ok()?;
        let rotate = query("player_rotate")
            .and_then(|value| value.parse::<i64>().ok())
            .unwrap_or(0);
        visual_dimension(width, height, rotate)
    });
    let author_value = item
        .get("up_args")
        .filter(|value| value.get("up_name").is_some())
        .or_else(|| item.get("args"))
        .or_else(|| item.get("owner"));
    let cover = video_cover(&item.get("cover").map(json_string).unwrap_or_default());
    Some(VideoCard {
        kind: "ugc".into(),
        site_id: "bilibili".into(),
        id,
        title: strip_tags(&item.get("title").map(json_string).unwrap_or_default()),
        cover,
        author: author_value
            .and_then(|value| value.get("up_name"))
            .map(json_string)
            .unwrap_or_default(),
        author_id: author_value
            .and_then(|value| value.get("up_id"))
            .map(json_string)
            .filter(|value| !value.is_empty() && value != "0"),
        author_avatar: author_value
            .and_then(|value| value.get("up_face"))
            .map(json_string)
            .and_then(|face| avatar(&face)),
        duration: item
            .pointer("/player_args/duration")
            .map(json_i64)
            .unwrap_or(0)
            .max(0),
        published_at: item.get("pubdate").map(json_i64).unwrap_or(0).max(0),
        play_count: app_cover_count(item, 1),
        danmaku_count: [item.get("cover_left_icon_1"), item.get("cover_left_icon_2")]
            .into_iter()
            .flatten()
            .any(|icon| json_u64(icon) == Some(3))
            .then(|| app_cover_count(item, 3)),
        comment_count: None,
        badge: None,
        reason: item
            .get("rcmd_reason")
            .map(json_string)
            .filter(|value| !value.is_empty())
            .or_else(|| item.pointer("/rcmd_reason_style/text").map(json_string)),
        orientation: orientation(dimension),
        dimension,
        channel_id: None,
        channel_name: None,
        cid,
        aid: Some(aid.to_string()),
    })
}

fn app_ad(item: &Value) -> bool {
    item.get("card_goto")
        .map(json_string)
        .is_some_and(|value| value.starts_with("ad"))
        || [
            "/is_ad",
            "/is_advertisement",
            "/ad_info/is_ad",
            "/ad_info/is_advertisement",
        ]
        .iter()
        .any(|pointer| {
            item.pointer(pointer).is_some_and(|value| {
                value.as_bool() == Some(true)
                    || value.as_i64().is_some_and(|number| number > 0)
                    || value
                        .as_str()
                        .is_some_and(|text| text.eq_ignore_ascii_case("true") || text == "1")
            })
        })
}

fn json_u64(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| {
        value.as_str().and_then(|text| {
            (!text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit()))
                .then(|| text.parse().ok())
                .flatten()
        })
    })
}

fn aid_to_bvid(aid: u64) -> Option<String> {
    if aid == 0 || aid >= MAX_AID {
        return None;
    }
    let mut value = (MAX_AID | aid) ^ BV_XOR;
    let mut bvid = *b"BV1000000000";
    for index in (3..12).rev() {
        if value == 0 {
            break;
        }
        bvid[index] = BV_TABLE[(value % 58) as usize];
        value /= 58;
    }
    bvid.swap(3, 9);
    bvid.swap(4, 7);
    String::from_utf8(bvid.to_vec()).ok()
}

fn app_cover_count(item: &Value, icon: u64) -> i64 {
    if item.get("cover_left_icon_1").and_then(json_u64) == Some(icon) {
        return item
            .get("cover_left_text_1")
            .map(json_string)
            .as_deref()
            .and_then(display_count)
            .unwrap_or(0);
    }
    if item.get("cover_left_icon_2").and_then(json_u64) == Some(icon) {
        return item
            .get("cover_left_text_2")
            .map(json_string)
            .as_deref()
            .and_then(display_count)
            .unwrap_or(0);
    }
    0
}

fn display_count(raw: &str) -> Option<i64> {
    let text = raw.trim();
    let (number, scale) = text
        .strip_suffix('万')
        .map(|value| (value, 10_000.0))
        .or_else(|| text.strip_suffix('亿').map(|value| (value, 100_000_000.0)))
        .unwrap_or((text, 1.0));
    let value = number
        .parse::<f64>()
        .ok()
        .filter(|value| value.is_finite() && *value >= 0.0)?;
    Some((value * scale).round() as i64)
}

fn parse_popular(root: &Value) -> VideoResult<VideoPage> {
    let items = root
        .pointer("/data/list")
        .and_then(Value::as_array)
        .ok_or_else(|| media_error("bilibili_popular_shape", "热门缺少 data.list"))?
        .iter()
        .filter_map(card_from_item)
        .collect::<Vec<_>>();
    let no_more = root
        .pointer("/data/no_more")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    Ok(VideoPage {
        items,
        has_more: !no_more,
        next_cursor: None,
    })
}

fn parse_zone(root: &Value) -> VideoResult<VideoPage> {
    let items = root
        .pointer("/data/list")
        .and_then(Value::as_array)
        .ok_or_else(|| media_error("bilibili_zone_shape", "分区榜缺少 data.list"))?
        .iter()
        .filter_map(card_from_item)
        .collect::<Vec<_>>();
    Ok(VideoPage {
        items,
        has_more: false,
        next_cursor: None,
    })
}

fn pub_time_window(pub_time: &str, now: DateTime<Local>) -> Option<(i64, i64)> {
    let days_back = match pub_time {
        "day" => 0,
        "week" => 6,
        "halfYear" => 179,
        _ => return None,
    };
    let today = now.date_naive();
    let begin_date = today - chrono::Duration::days(days_back);
    let begin = begin_date
        .and_hms_opt(0, 0, 0)?
        .and_local_timezone(Local)
        .single()?
        .timestamp();
    let end = today
        .and_hms_opt(23, 59, 59)?
        .and_local_timezone(Local)
        .single()?
        .timestamp();
    Some((begin, end))
}

fn search_filter_query(
    filters: Option<&VideoSearchFilters>,
    now: DateTime<Local>,
) -> BTreeMap<String, String> {
    let order = filters.map_or("", |filters| filters.order.trim());
    let order = if SEARCH_ORDERS.contains(&order) {
        order
    } else {
        ""
    };
    let duration = filters.map_or(0, |filters| filters.duration.min(4));
    let zone = filters.map_or(0, |filters| filters.zone);
    let mut query = BTreeMap::from([
        ("order".into(), order.into()),
        ("duration".into(), duration.to_string()),
        ("tids".into(), zone.to_string()),
    ]);
    if let Some((begin, end)) = filters.and_then(|filters| pub_time_window(&filters.pub_time, now))
    {
        query.insert("pubtime_begin_s".into(), begin.to_string());
        query.insert("pubtime_end_s".into(), end.to_string());
    }
    query
}

fn search_request(
    keyword: &str,
    page: u32,
    filters: Option<&VideoSearchFilters>,
) -> VideoResult<(&'static str, BTreeMap<String, String>)> {
    let keyword = keyword.trim();
    if keyword.is_empty() {
        return Err(media_error("bilibili_search_empty", "搜索缺少关键词"));
    }
    let mut params = BTreeMap::from([
        ("search_type".into(), "video".into()),
        ("keyword".into(), keyword.into()),
        ("page".into(), page.to_string()),
    ]);
    params.extend(search_filter_query(filters, Local::now()));
    Ok((
        "https://api.bilibili.com/x/web-interface/wbi/search/type",
        params,
    ))
}

fn parse_search_suggestions(value: &Value) -> VideoResult<Vec<String>> {
    let Some(tags) = value.get("result").and_then(|result| result.get("tag")) else {
        return Ok(Vec::new());
    };
    let tags = tags
        .as_array()
        .ok_or_else(|| media_error("bilibili_suggest_shape", "Bilibili 搜索联想缺少候选数组"))?;
    let mut seen = HashSet::new();
    Ok(tags
        .iter()
        .filter_map(|tag| {
            tag.as_str()
                .or_else(|| tag.get("value")?.as_str())
                .or_else(|| tag.get("term")?.as_str())
        })
        .map(|value| strip_tags(value).trim().to_owned())
        .filter(|value| !value.is_empty() && seen.insert(value.clone()))
        .take(SEARCH_SUGGEST_LIMIT)
        .collect())
}

#[cfg(test)]
mod search_tests {
    use super::*;

    #[test]
    fn search_accepts_missing_results_only_for_zero_matches() {
        let empty = serde_json::json!({"data": {"numResults": 0, "numPages": 0}});
        assert_eq!(parse_search(&empty, 1).unwrap(), VideoPage::default());
        let malformed = serde_json::json!({"data": {"numResults": 2, "numPages": 1}});
        assert_eq!(
            parse_search(&malformed, 1).unwrap_err().code,
            "bilibili_search_shape"
        );
    }

    #[test]
    fn parses_clean_unique_search_suggestions() {
        let value = serde_json::json!({
            "code": 0,
            "result": {
                "tag": [
                    {"value": " 动画 ", "term": "动画"},
                    {"value": "<em class=\"suggest_high_light\">动画</em>电影"},
                    {"value": "动画"},
                    {"value": " "},
                    {"term": "动画制作教程"},
                    "动画短片"
                ]
            }
        });
        assert_eq!(
            parse_search_suggestions(&value).unwrap(),
            ["动画", "动画电影", "动画制作教程", "动画短片"]
        );
        assert_eq!(
            parse_search_suggestions(&serde_json::json!({"result": {}})).unwrap(),
            Vec::<String>::new()
        );
        assert_eq!(
            parse_search_suggestions(&serde_json::json!({"result": {"tag": "bad"}}))
                .unwrap_err()
                .code,
            "bilibili_suggest_shape"
        );
    }

    fn local_dt(year: i32, month: u32, day: u32, hour: u32) -> DateTime<Local> {
        chrono::NaiveDate::from_ymd_opt(year, month, day)
            .unwrap()
            .and_hms_opt(hour, 0, 0)
            .unwrap()
            .and_local_timezone(Local)
            .single()
            .unwrap()
    }

    #[test]
    fn search_uses_wbi_video_endpoint_with_default_filters() {
        let (url, params) = search_request("  动画 & 游戏  ", 2, None).unwrap();
        assert_eq!(
            url,
            "https://api.bilibili.com/x/web-interface/wbi/search/type"
        );
        assert_eq!(params["search_type"], "video");
        assert_eq!(params["keyword"], "动画 & 游戏");
        assert_eq!(params["page"], "2");
        assert_eq!(params["order"], "");
        assert_eq!(params["duration"], "0");
        assert_eq!(params["tids"], "0");
        assert_eq!(
            search_request("  ", 1, None).unwrap_err().code,
            "bilibili_search_empty"
        );
    }

    #[test]
    fn search_filter_query_accepts_known_filters() {
        let filters = VideoSearchFilters {
            order: "click".into(),
            duration: 3,
            zone: 36,
            pub_time: "day".into(),
        };
        let query = search_filter_query(Some(&filters), local_dt(2026, 9, 6, 12));
        assert_eq!(query["order"], "click");
        assert_eq!(query["duration"], "3");
        assert_eq!(query["tids"], "36");
        assert_eq!(
            query["pubtime_begin_s"],
            local_dt(2026, 9, 6, 0).timestamp().to_string()
        );
        assert_eq!(
            query["pubtime_end_s"],
            (local_dt(2026, 9, 6, 23).timestamp() + 59 * 60 + 59).to_string()
        );
    }

    #[test]
    fn search_filter_query_sanitizes_unknown_values() {
        let filters = VideoSearchFilters {
            order: "hack".into(),
            duration: 9,
            zone: 36,
            pub_time: "lastYear".into(),
        };
        let query = search_filter_query(Some(&filters), local_dt(2026, 9, 6, 12));
        assert_eq!(query["order"], "");
        assert_eq!(query["duration"], "4");
        assert_eq!(query["tids"], "36");
        assert!(!query.contains_key("pubtime_begin_s"));
        assert!(!query.contains_key("pubtime_end_s"));
    }

    #[test]
    fn pub_time_window_spans_local_natural_days() {
        let (begin, end) = pub_time_window("day", local_dt(2026, 9, 6, 12)).unwrap();
        assert_eq!(begin, local_dt(2026, 9, 6, 0).timestamp());
        assert_eq!(end, local_dt(2026, 9, 6, 23).timestamp() + 59 * 60 + 59);

        let (begin, _) = pub_time_window("week", local_dt(2026, 9, 6, 12)).unwrap();
        assert_eq!(begin, local_dt(2026, 8, 31, 0).timestamp());

        let (begin, _) = pub_time_window("halfYear", local_dt(2026, 9, 6, 12)).unwrap();
        assert_eq!(begin, local_dt(2026, 3, 11, 0).timestamp());

        assert!(pub_time_window("month", local_dt(2026, 9, 6, 12)).is_none());
    }

    #[test]
    fn search_zones_exclude_default_and_keep_search_tids() {
        let zones = search_zones();
        assert_eq!(zones.len(), SEARCH_ZONES.len());
        assert_eq!(
            zones[0],
            VideoSection {
                id: "1".into(),
                label: "动画".into(),
            }
        );
        assert_eq!(
            zones.last(),
            Some(&VideoSection {
                id: "11".into(),
                label: "电视剧".into(),
            })
        );
        assert!(
            zones
                .iter()
                .all(|zone| zone.id != "0" && !zone.label.is_empty())
        );
    }
}

fn parse_search(root: &Value, page: u32) -> VideoResult<VideoPage> {
    let items = match root.pointer("/data/result") {
        Some(Value::Array(items)) => items,
        None | Some(Value::Null) if root["data"]["numResults"].as_u64() == Some(0) => {
            return Ok(VideoPage::default());
        }
        _ => return Err(media_error("bilibili_search_shape", "搜索缺少 data.result")),
    };
    let mut seen = HashSet::new();
    let items = items
        .iter()
        .filter(|item| item.get("type").map(json_string).as_deref() == Some("video"))
        .filter_map(card_from_item)
        .filter(|item| seen.insert(item.id.clone()))
        .collect::<Vec<_>>();
    let num_pages = root
        .pointer("/data/numPages")
        .and_then(Value::as_u64)
        .unwrap_or(1) as u32;
    Ok(VideoPage {
        items,
        has_more: page < num_pages,
        next_cursor: None,
    })
}

fn parse_author(root: &Value) -> VideoResult<VideoPage> {
    let items = root
        .pointer("/data/list/vlist")
        .and_then(Value::as_array)
        .ok_or_else(|| media_error("bilibili_author_shape", "作者投稿缺少 vlist"))?
        .iter()
        .filter_map(card_from_item)
        .collect::<Vec<_>>();
    let page = root.pointer("/data/page");
    let count = page
        .and_then(|p| p.get("count"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let pn = page
        .and_then(|p| p.get("pn"))
        .and_then(Value::as_u64)
        .unwrap_or(1);
    let ps = page
        .and_then(|p| p.get("ps"))
        .and_then(Value::as_u64)
        .unwrap_or(30);
    Ok(VideoPage {
        items,
        has_more: pn * ps < count,
        next_cursor: None,
    })
}

fn parse_pgc_index(root: &Value) -> VideoResult<VideoPage> {
    let items = root
        .pointer("/data/list")
        .and_then(Value::as_array)
        .ok_or_else(|| media_error("bilibili_pgc_shape", "PGC 索引缺少 data.list"))?;
    let items = items
        .iter()
        .filter_map(|item| {
            let season_id = item.get("season_id").map(json_string)?;
            if season_id.is_empty() {
                return None;
            }
            Some(VideoCard {
                kind: "pgc".into(),
                site_id: "bilibili".into(),
                id: season_id,
                title: item.get("title").map(json_string).unwrap_or_default(),
                cover: video_cover(&item.get("cover").map(json_string).unwrap_or_default()),
                author: String::new(),
                author_id: None,
                author_avatar: None,
                duration: 0,
                published_at: 0,
                play_count: 0,
                danmaku_count: None,
                comment_count: None,
                badge: item
                    .get("badge")
                    .map(json_string)
                    .filter(|value| !value.is_empty()),
                reason: item
                    .get("index_show")
                    .map(json_string)
                    .filter(|value| !value.is_empty()),
                orientation: "landscape".into(),
                dimension: None,
                channel_id: None,
                channel_name: None,
                cid: None,
                aid: None,
            })
        })
        .collect::<Vec<_>>();
    let has_more = root
        .pointer("/data/has_next")
        .map(|value| value.as_bool().unwrap_or_else(|| json_i64(value) != 0))
        .unwrap_or(false);
    Ok(VideoPage {
        items,
        has_more,
        next_cursor: None,
    })
}

fn parse_story(root: &Value) -> VideoResult<VideoPage> {
    let items = root
        .pointer("/data/items")
        .and_then(Value::as_array)
        .ok_or_else(|| media_error("bilibili_story_shape", "短视频流缺少 data.items"))?;
    let items = items
        .iter()
        .filter(|item| {
            item.get("card_goto")
                .or_else(|| item.get("goto"))
                .map(json_string)
                .as_deref()
                == Some("vertical_av")
        })
        .filter_map(story_card)
        .collect::<Vec<_>>();
    Ok(VideoPage {
        has_more: !items.is_empty(),
        items,
        next_cursor: None,
    })
}

fn parse_archive(root: &Value) -> VideoResult<BiliArchive> {
    let data = root
        .get("data")
        .ok_or_else(|| media_error("bilibili_archive_shape", "稿件详情缺少 data"))?;
    let owner = data.get("owner");
    let stat = data.get("stat");
    let cid = data
        .get("cid")
        .map(json_i64)
        .filter(|cid| *cid > 0)
        .or_else(|| data.pointer("/pages/0/cid").map(json_i64))
        .unwrap_or(0);
    Ok(BiliArchive {
        bvid: data.get("bvid").map(json_string).unwrap_or_default(),
        aid: data.get("aid").map(json_string).unwrap_or_default(),
        cid,
        title: data.get("title").map(json_string).unwrap_or_default(),
        cover: video_cover(&data.get("pic").map(json_string).unwrap_or_default()),
        desc: data.get("desc").map(json_string).unwrap_or_default(),
        desc_v2: data
            .get("desc_v2")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        tags: Vec::new(),
        author: owner
            .and_then(|owner| owner.get("name"))
            .map(json_string)
            .unwrap_or_default(),
        author_face: owner
            .and_then(|owner| owner.get("face"))
            .map(json_string)
            .and_then(|face| avatar(&face)),
        author_mid: owner
            .and_then(|owner| owner.get("mid"))
            .map(json_string)
            .filter(|mid| !mid.is_empty() && mid != "0"),
        view: stat
            .and_then(|stat| stat.get("view"))
            .map(json_i64)
            .unwrap_or(0),
        danmaku: stat
            .and_then(|stat| stat.get("danmaku"))
            .map(json_i64)
            .unwrap_or(0),
        reply: stat
            .and_then(|stat| stat.get("reply"))
            .map(json_i64)
            .unwrap_or(0),
        pubdate: data.get("pubdate").map(json_i64).unwrap_or(0),
        duration: data.get("duration").map(json_i64).unwrap_or(0),
        dimension: parse_dimension(data.get("dimension")),
        pages: parse_pages(data),
        ugc_season: parse_ugc_season(data),
    })
}

fn parse_pages(data: &Value) -> Vec<BiliPage> {
    let mut pages = data
        .get("pages")
        .and_then(Value::as_array)
        .map(|pages| {
            pages
                .iter()
                .filter_map(|page| {
                    let cid = page.get("cid").map(json_i64).unwrap_or(0);
                    (cid > 0).then(|| BiliPage {
                        page: page.get("page").map(json_i64).unwrap_or(0),
                        cid,
                        part: page.get("part").map(json_string).unwrap_or_default(),
                        duration: page.get("duration").map(json_i64).unwrap_or(0),
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if pages.len() < 2 {
        pages.clear();
    }
    pages
}

fn parse_ugc_season(data: &Value) -> Option<BiliUgcSeason> {
    let season = data.get("ugc_season")?;
    let title = season.get("title").map(json_string).unwrap_or_default();
    let mut episodes = Vec::new();
    let mut seen = HashSet::new();
    for section in season.get("sections").and_then(Value::as_array)? {
        for episode in section
            .get("episodes")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let bvid = episode.get("bvid").map(json_string).unwrap_or_default();
            let cid = episode
                .get("cid")
                .map(json_i64)
                .filter(|cid| *cid > 0)
                .unwrap_or_else(|| episode.pointer("/page/cid").map(json_i64).unwrap_or(0));
            if bvid.is_empty() || cid <= 0 || !seen.insert(bvid.clone()) {
                continue;
            }
            let title = ["/title", "/long_title", "/arc/title"]
                .into_iter()
                .filter_map(|pointer| episode.pointer(pointer).map(json_string))
                .find(|value| !value.trim().is_empty())
                .unwrap_or_default();
            episodes.push(BiliSeasonEpisode {
                bvid,
                cid,
                title,
                aid: episode.get("aid").map(json_string).unwrap_or_default(),
                duration: episode
                    .pointer("/arc/duration")
                    .map(json_i64)
                    .or_else(|| episode.pointer("/page/duration").map(json_i64))
                    .unwrap_or(0),
                cover: video_cover(
                    &episode
                        .get("cover")
                        .or_else(|| episode.pointer("/arc/pic"))
                        .map(json_string)
                        .unwrap_or_default(),
                ),
            });
        }
    }
    (episodes.len() > 1).then_some(BiliUgcSeason { title, episodes })
}

fn parse_season(root: &Value) -> VideoResult<BiliSeason> {
    let result = root
        .get("result")
        .ok_or_else(|| media_error("bilibili_season_shape", "season 缺少 result"))?;
    let episodes = result
        .get("episodes")
        .and_then(Value::as_array)
        .map(|episodes| {
            episodes
                .iter()
                .map(|episode| BiliEpisode {
                    ep_id: episode
                        .get("ep_id")
                        .or_else(|| episode.get("id"))
                        .map(json_string)
                        .unwrap_or_default(),
                    aid: episode.get("aid").map(json_string).unwrap_or_default(),
                    cid: episode.get("cid").map(json_i64).unwrap_or(0),
                    bvid: episode.get("bvid").map(json_string).unwrap_or_default(),
                    title: episode.get("title").map(json_string).unwrap_or_default(),
                    long_title: episode
                        .get("long_title")
                        .map(json_string)
                        .unwrap_or_default(),
                    cover: video_cover(&episode.get("cover").map(json_string).unwrap_or_default()),
                    duration: episode.get("duration").map(json_i64).unwrap_or(0) / 1000,
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(BiliSeason {
        season_id: result.get("season_id").map(json_string).unwrap_or_default(),
        title: result.get("title").map(json_string).unwrap_or_default(),
        cover: video_cover(&result.get("cover").map(json_string).unwrap_or_default()),
        evaluate: result.get("evaluate").map(json_string).unwrap_or_default(),
        episodes,
    })
}

fn parse_sidebar_stats(author: Option<&Value>, online: Option<&Value>) -> VideoSidebarStats {
    let author_count = |field| {
        let value = author?.get("data")?.get(field)?;
        value
            .as_i64()
            .or_else(|| value.as_str()?.parse().ok())
            .filter(|count| *count >= 0)
    };
    let online_total = online
        .and_then(|value| value.get("data"))
        .filter(|data| data.pointer("/show_switch/total").and_then(Value::as_bool) != Some(false))
        .and_then(|data| data.get("total"))
        .map(json_string)
        .map(|value| value.trim().to_string())
        .filter(|value| value.trim_end_matches('+').parse::<u64>().is_ok());
    VideoSidebarStats {
        follower_count: author_count("follower"),
        archive_count: author_count("archive_count"),
        online_total,
    }
}

fn parse_archive_tags(root: &Value) -> Vec<String> {
    root.get("data")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let name = item.get("tag_name").map(json_string)?;
                    let name = name.trim();
                    (!name.is_empty()).then(|| name.to_string())
                })
                .collect()
        })
        .unwrap_or_default()
}

fn description_spans(archive: &BiliArchive) -> Vec<VideoDescriptionSpan> {
    let mut spans = Vec::new();
    let mut plain = String::new();
    for item in archive.desc_v2.iter() {
        let raw = item.get("raw_text").map(json_string).unwrap_or_default();
        let url = item.get("url").map(json_string).unwrap_or_default();
        match item.get("type").map(json_i64).unwrap_or_default() {
            2 if !raw.trim().is_empty() => {
                if !plain.trim().is_empty() {
                    spans.push(VideoDescriptionSpan {
                        kind: "text".into(),
                        text: std::mem::take(&mut plain),
                        ..Default::default()
                    });
                }
                spans.push(VideoDescriptionSpan {
                    kind: if url.is_empty() { "text" } else { "link" }.into(),
                    text: raw,
                    url,
                    ..Default::default()
                });
            }
            _ => plain.push_str(&raw),
        }
    }
    if !plain.trim().is_empty() {
        spans.push(VideoDescriptionSpan {
            kind: "text".into(),
            text: plain,
            ..Default::default()
        });
    }
    if spans.is_empty() {
        spans.push(VideoDescriptionSpan {
            kind: "text".into(),
            text: archive.desc.clone(),
            ..Default::default()
        });
    }
    spans
}

#[cfg(test)]
fn description_spans_from_raw(raw: &str, desc_v2: Value) -> Vec<VideoDescriptionSpan> {
    let mut archive = BiliArchive::default();
    archive.desc = raw.to_string();
    archive.desc_v2 = desc_v2.as_array().cloned().unwrap_or_default();
    description_spans(&archive)
}

fn parse_chapters(value: Option<&Value>) -> Vec<VideoChapter> {
    let mut chapters = value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let start_time = item.get("from")?.as_f64()?;
            let end_time = item.get("to")?.as_f64()?;
            if !start_time.is_finite()
                || start_time < 0.0
                || !end_time.is_finite()
                || end_time <= start_time
            {
                return None;
            }
            let title = item.get("content")?.as_str()?.trim();
            if title.is_empty() {
                return None;
            }
            Some(VideoChapter {
                start_time,
                end_time,
                title: title.to_string(),
            })
        })
        .collect::<Vec<_>>();
    chapters.sort_by(|left, right| left.start_time.total_cmp(&right.start_time));
    chapters
}

fn parse_player_meta(root: &Value) -> VideoPlayerMeta {
    VideoPlayerMeta {
        subtitles: parse_subtitles(root.pointer("/data/subtitle/subtitles")),
        chapters: parse_chapters(root.pointer("/data/view_points")),
    }
}

fn parse_dimension(value: Option<&Value>) -> Option<VideoDimension> {
    let value = value?;
    visual_dimension(
        json_i64_opt(value.get("width")),
        json_i64_opt(value.get("height")),
        json_i64_opt(value.get("rotate")),
    )
}

fn item_duration(item: &Value) -> i64 {
    let duration = duration_value(item.get("duration"));
    if duration > 0 {
        duration
    } else {
        duration_value(item.get("length"))
    }
}

fn duration_value(value: Option<&Value>) -> i64 {
    let Some(value) = value else { return 0 };
    match value {
        Value::Number(_) => json_i64(value),
        Value::String(raw) => raw
            .split(':')
            .rev()
            .enumerate()
            .map(|(index, part)| {
                part.trim()
                    .parse::<i64>()
                    .map(|part| part * 60_i64.pow(index as u32))
                    .unwrap_or(0)
            })
            .sum(),
        _ => 0,
    }
}

fn created_to_unix(value: Option<&Value>) -> i64 {
    let Some(value) = value else { return 0 };
    let secs = json_i64(value);
    if secs > 0 {
        return secs;
    }
    chrono::NaiveDateTime::parse_from_str(&json_string(value), "%Y-%m-%d %H:%M")
        .map(|date| date.and_utc().timestamp() - 8 * 3600)
        .unwrap_or(0)
}

fn rcmd_reason(item: &Value) -> Option<String> {
    let raw = item.get("rcmd_reason")?;
    let text = match raw {
        Value::String(text) => text.clone(),
        Value::Object(_) => raw.get("content").map(json_string)?,
        _ => return None,
    };
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

fn parse_comments(root: &Value) -> VideoResult<VideoCommentPage> {
    let data = root
        .get("data")
        .ok_or_else(|| media_error("bilibili_comment_shape", "评论缺少 data"))?;
    let cursor = data.get("cursor");
    let upper_mid = comment_upper_mid(data);
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    let push = |reply: &Value, items: &mut Vec<VideoComment>, seen: &mut HashSet<String>| {
        let comment = comment_from_item(reply, &upper_mid);
        if !comment.id.is_empty() && seen.insert(comment.id.clone()) {
            items.push(comment);
        }
    };
    if let Some(replies) = data.get("top_replies").and_then(Value::as_array) {
        for reply in replies {
            push(reply, &mut items, &mut seen);
        }
    }
    if let Some(upper) = data.pointer("/top/upper").filter(|upper| upper.is_object()) {
        push(upper, &mut items, &mut seen);
    }
    if let Some(replies) = data.get("replies").and_then(Value::as_array) {
        for reply in replies {
            push(reply, &mut items, &mut seen);
        }
    }
    Ok(VideoCommentPage {
        total: cursor
            .and_then(|cursor| cursor.get("all_count"))
            .map(json_i64)
            .unwrap_or(items.len() as i64),
        next_page: cursor
            .and_then(|cursor| cursor.get("next"))
            .map(json_i64)
            .filter(|next| *next > 0),
        has_more: !cursor
            .and_then(|cursor| cursor.get("is_end"))
            .and_then(Value::as_bool)
            .unwrap_or(true)
            && !items.is_empty(),
        items,
    })
}

fn parse_comment_replies(root: &Value, page: u32, page_size: i64) -> VideoResult<VideoCommentPage> {
    let data = root
        .get("data")
        .ok_or_else(|| media_error("bilibili_reply_shape", "二级回复缺少 data"))?;
    let upper_mid = comment_upper_mid(data);
    let items = data
        .get("replies")
        .and_then(Value::as_array)
        .map(|replies| {
            replies
                .iter()
                .map(|reply| comment_from_item(reply, &upper_mid))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let total = data
        .pointer("/page/count")
        .map(json_i64)
        .or_else(|| data.pointer("/page/acount").map(json_i64))
        .unwrap_or(items.len() as i64);
    Ok(VideoCommentPage {
        items,
        has_more: (page as i64) * page_size < total,
        total,
        next_page: Some(page as i64 + 1),
    })
}

fn comment_upper_mid(data: &Value) -> String {
    data.pointer("/upper/mid")
        .map(json_string)
        .filter(|mid| !mid.is_empty() && mid != "0")
        .or_else(|| {
            data.pointer("/top/upper/member/mid")
                .map(json_string)
                .filter(|mid| !mid.is_empty() && mid != "0")
        })
        .unwrap_or_default()
}

fn comment_from_item(item: &Value, upper_mid: &str) -> VideoComment {
    let member = item.get("member");
    let content = item.get("content");
    let mid = member
        .and_then(|member| member.get("mid"))
        .map(json_string)
        .unwrap_or_default();
    VideoComment {
        id: item.get("rpid").map(json_string).unwrap_or_default(),
        parent_id: item
            .get("parent")
            .map(json_string)
            .filter(|value| value != "0"),
        author: member
            .and_then(|member| member.get("uname"))
            .map(json_string)
            .unwrap_or_default(),
        author_id: (!mid.is_empty()).then_some(mid.clone()),
        avatar: member
            .and_then(|member| member.get("avatar"))
            .or_else(|| member.and_then(|member| member.get("face")))
            .map(json_string)
            .and_then(|face| avatar(&face)),
        content: content
            .and_then(|content| content.get("message"))
            .map(json_string)
            .unwrap_or_default(),
        emotes: comment_emotes(content),
        created_at: item.get("ctime").map(json_i64).unwrap_or(0),
        like_count: item.get("like").map(json_i64).unwrap_or(0),
        is_uploader: !upper_mid.is_empty() && mid == upper_mid,
        liked_by_up: item
            .get("up_action")
            .and_then(|action| action.get("like"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        pictures: content
            .and_then(|content| content.get("pictures"))
            .and_then(Value::as_array)
            .map(|pictures| {
                pictures
                    .iter()
                    .filter_map(|picture| picture.get("img_src").map(json_string))
                    .filter(|url| !url.is_empty())
                    .map(|url| crate::http::remote_image_url(&url))
                    .collect()
            })
            .unwrap_or_default(),
        replies: item
            .get("replies")
            .and_then(Value::as_array)
            .map(|replies| {
                replies
                    .iter()
                    .map(|reply| comment_from_item(reply, upper_mid))
                    .collect()
            })
            .unwrap_or_default(),
        reply_count: item.get("rcount").map(json_i64).unwrap_or(0),
    }
}

fn comment_emotes(content: Option<&Value>) -> Vec<VideoCommentEmote> {
    let Some(emotes) = content.and_then(|value| value.get("emote")?.as_object()) else {
        return Vec::new();
    };
    emotes
        .iter()
        .filter_map(|(key, emote)| {
            let text = if key.starts_with('[') && key.ends_with(']') {
                key.as_str()
            } else {
                emote.get("text")?.as_str()?
            };
            let raw = emote.get("url")?.as_str()?.trim();
            if text.trim().is_empty()
                || !(raw.starts_with("https://")
                    || raw.starts_with("http://")
                    || raw.starts_with("//"))
            {
                return None;
            }
            let url = Url::parse(&remote_image_url(raw)).ok()?;
            Some(VideoCommentEmote {
                text: text.to_owned(),
                url: url.into(),
            })
        })
        .collect()
}

fn subtitle_url<'a>(url: impl Into<Cow<'a, str>>) -> Cow<'a, str> {
    let url = url.into();
    if url.starts_with("//") {
        Cow::Owned(format!("https:{url}"))
    } else {
        url
    }
}

fn parse_subtitles(list: Option<&Value>) -> Vec<VideoSubtitle> {
    let mut subtitles = Vec::new();
    for item in list.and_then(Value::as_array).into_iter().flatten() {
        let url = item
            .get("subtitle_url")
            .map(json_string)
            .unwrap_or_default();
        if url.is_empty() {
            continue;
        }
        subtitles.push(VideoSubtitle {
            lan: item.get("lan").map(json_string).unwrap_or_default(),
            label: item.get("lan_doc").map(json_string).unwrap_or_default(),
            url: subtitle_url(url).into_owned(),
        });
    }
    subtitles
}

#[cfg(test)]
mod tests {
    use super::*;
    use rlive_live::sites::bilibili::api::now_unix;

    #[tokio::test]
    async fn skips_missing_and_non_media_progressive_sources() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let root = format!("http://{}", listener.local_addr().unwrap());
        let origin = tokio::spawn(async move {
            let mp4_prefix = b"\x00\x00\x00\x20ftyp".as_slice();
            for (path, status, body) in [
                ("/missing.mp4", "404 Not Found", mp4_prefix),
                ("/invalid.mp4", "206 Partial Content", &b"not mp4!"[..]),
                ("/backup.mp4", "206 Partial Content", mp4_prefix),
            ] {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    request.push(stream.read_u8().await.unwrap());
                }
                let request = String::from_utf8(request).unwrap().to_ascii_lowercase();
                assert!(request.starts_with(&format!("get {path} ")));
                assert!(request.contains("\r\nrange: bytes=0-7\r\n"));
                let mut response = format!("HTTP/1.1 {status}\r\nContent-Length: 8\r\nContent-Type: video/mp4\r\nConnection: close\r\n\r\n").into_bytes();
                response.extend_from_slice(body);
                stream.write_all(&response).await.unwrap();
            }
        });
        let client = Client::builder().no_proxy().build().unwrap();
        let urls = [
            format!("{root}/missing.mp4"),
            format!("{root}/invalid.mp4"),
            format!("{root}/backup.mp4"),
        ];
        assert_eq!(available_progressive(&client, &urls).await, Some(&urls[2]));
        origin.await.unwrap();
    }

    #[test]
    fn archive_pages_and_collection_keep_their_own_playback_ids() {
        let root = serde_json::json!({
            "data": {
                "bvid": "BV1first",
                "cid": 10,
                "pages": [{"cid": 10, "page": 1}, {"cid": 11, "page": 2}],
                "ugc_season": {
                    "title": "中文歌",
                    "sections": [{"episodes": [
                        {"bvid": "BV1other", "cid": 20, "title": "合集首集"},
                        {"bvid": "BV1first", "page": {"cid": 10, "duration": 70}},
                        {"bvid": "BV1other", "cid": 20}
                    ]}]
                }
            }
        });
        let archive = parse_archive(&root).unwrap();
        assert_eq!(
            archive
                .pages
                .iter()
                .map(|page| page.cid)
                .collect::<Vec<_>>(),
            [10, 11]
        );
        let collection = archive.ugc_season.unwrap();
        assert_eq!(collection.title, "中文歌");
        assert_eq!(collection.episodes.len(), 2);
        assert_eq!(collection.episodes[0].bvid, "BV1other");
        assert_eq!(collection.episodes[0].cid, 20);
        assert_eq!(collection.episodes[0].title, "合集首集");
        assert_eq!(collection.episodes[1].bvid, "BV1first");
        assert_eq!(collection.episodes[1].cid, 10);
        assert_eq!(collection.episodes[1].duration, 70);
    }

    #[test]
    fn sidebar_stats_keep_zero_and_respect_platform_visibility() {
        let author = serde_json::json!({"data": {"follower": "317000", "archive_count": 0}});
        let online = serde_json::json!({"data": {"total": "10+", "show_switch": {"total": true}}});
        let stats = parse_sidebar_stats(Some(&author), Some(&online));
        assert_eq!(stats.follower_count, Some(317000));
        assert_eq!(stats.archive_count, Some(0));
        assert_eq!(stats.online_total.as_deref(), Some("10+"));
        let hidden = serde_json::json!({"data": {"total": "51", "count": "2", "show_switch": {"total": false}}});
        assert_eq!(
            parse_sidebar_stats(None, Some(&hidden)),
            VideoSidebarStats::default()
        );
    }

    #[test]
    fn description_spans_keep_only_typed_links() {
        let spans = description_spans_from_raw(
            "plain fallback",
            serde_json::json!([
                { "type": 1, "raw_text": "简介 " },
                { "type": 2, "raw_text": "时间轴", "url": "https://example.com" },
                { "type": 2, "raw_text": "普通高亮" }
            ]),
        );
        assert_eq!(spans.len(), 3);
        assert_eq!(spans[0], VideoDescriptionSpan { kind: "text".into(), text: "简介 ".into(), url: String::new() });
        assert_eq!(spans[1].kind, "link");
        assert_eq!(spans[1].text, "时间轴");
        assert_eq!(spans[1].url, "https://example.com");
        assert_eq!(spans[2].kind, "text");
    }

    #[test]
    fn player_meta_accepts_missing_empty_or_non_array_view_points() {
        for root in [
            serde_json::json!(null),
            serde_json::json!({}),
            serde_json::json!({ "data": null }),
            serde_json::json!({ "data": {} }),
            serde_json::json!({ "data": { "view_points": null } }),
            serde_json::json!({ "data": { "view_points": [] } }),
            serde_json::json!({ "data": { "view_points": {} } }),
            serde_json::json!({ "data": { "view_points": "章节" } }),
            serde_json::json!({ "data": { "view_points": 1 } }),
            serde_json::json!({ "data": { "view_points": true } }),
        ] {
            let meta = parse_player_meta(&root);
            assert!(meta.chapters.is_empty(), "不应补造章节：{root}");
            assert!(meta.subtitles.is_empty());
        }
    }

    #[test]
    fn player_meta_skips_invalid_ranges_and_sorts_chapters() {
        let root = serde_json::json!({ "data": { "view_points": [
            { "from": 120.5, "to": 180, "content": " 第二段 " },
            null,
            { "to": 30, "content": "缺少起点" },
            { "from": 0, "content": "缺少终点" },
            { "from": -1, "to": 10, "content": "负数起点" },
            { "from": 0, "to": 0, "content": "零长" },
            { "from": 20, "to": 10, "content": "倒序" },
            { "from": 0, "to": 10, "content": "   " },
            { "from": 0, "to": 10, "content": "开场" }
        ] } });
        let chapters = parse_player_meta(&root).chapters;
        assert_eq!(chapters.len(), 2);
        assert_eq!(chapters[0].title, "开场");
        assert_eq!(chapters[0].start_time, 0.0);
        assert_eq!(chapters[0].end_time, 10.0);
        assert_eq!(chapters[1].title, "第二段");
        assert_eq!(chapters[1].start_time, 120.5);
        assert_eq!(chapters[1].end_time, 180.0);
    }

    #[test]
    fn absolute_subtitle_urls_are_borrowed_unchanged() {
        for url in [
            "http://example.com/sub.json",
            "https://example.com/sub.json",
        ] {
            assert!(matches!(subtitle_url(url), Cow::Borrowed(value) if value == url));
        }
    }

    #[test]
    fn player_meta_parses_subtitles_and_chapters_from_one_response() {
        let root = serde_json::json!({
            "data": {
                "subtitle": { "subtitles": [{
                    "lan": "zh-CN",
                    "lan_doc": "中文",
                    "subtitle_url": "//example.com/subtitle.json"
                }] },
                "view_points": [{ "from": 0, "to": 120, "content": "开场" }]
            }
        });
        let meta = parse_player_meta(&root);
        assert_eq!(meta.subtitles.len(), 1);
        assert_eq!(meta.subtitles[0].label, "中文");
        assert_eq!(meta.subtitles[0].url, "https://example.com/subtitle.json");
        assert_eq!(meta.chapters.len(), 1);
        assert_eq!(meta.chapters[0].title, "开场");
    }

    #[test]
    fn popular_cards_keep_comment_and_danmaku_counts() {
        let root = serde_json::json!({
            "code": 0,
            "data": {
                "no_more": true,
                "list": [{
                    "aid": 117_191_437_455_648_i64,
                    "bvid": "BV1test",
                    "cid": 41_473_934_959_i64,
                    "title": "标题",
                    "pic": "http://i1.hdslb.com/a.jpg",
                    "duration": 258,
                    "pubdate": 1_788_226_200_i64,
                    "owner": { "name": "UP", "mid": 123, "face": "" },
                    "stat": { "view": 100, "danmaku": 7, "reply": 9 },
                    "rcmd_reason": { "content": "热门" }
                }]
            }
        });
        let page = parse_popular(&root).unwrap();
        assert!(!page.has_more);
        let item = &page.items[0];
        assert_eq!(item.id, "BV1test");
        assert_eq!(item.comment_count, Some(9));
        assert_eq!(item.danmaku_count, Some(7));
        assert_eq!(item.cover, "https://i1.hdslb.com/a.jpg@480w.webp");
        assert_eq!(item.reason.as_deref(), Some("热门"));
    }

    #[test]
    fn story_cards_keep_orientation_and_playable_keys() {
        let root = serde_json::json!({
            "code": 0,
            "data": { "items": [{
                "card_goto": "vertical_av",
                "bvid": "BV1story",
                "player_args": { "aid": 42, "cid": 99 },
                "title": "竖屏",
                "cover": "//i0.hdslb.com/story.jpg",
                "duration": 12,
                "dimension": { "width": 1080, "height": 1920, "rotate": 0 },
                "owner": { "name": "UP", "mid": "7", "fans": 8 },
                "stat": { "view": 3, "danmaku": 4, "reply": 5 }
            }]}
        });
        let page = parse_story(&root).unwrap();
        let item = &page.items[0];
        assert_eq!(item.orientation, "portrait");
        assert_eq!(item.comment_count, Some(5));
        assert_eq!(item.dimension.unwrap().height, 1920);
        assert_eq!(item.cid, Some(99));
        assert_eq!(item.aid.as_deref(), Some("42"));
    }

    #[test]
    fn author_cards_use_space_vlist_shape() {
        let root = serde_json::json!({
            "code": 0,
            "data": {
                "page": { "count": 41, "pn": 1, "ps": 30 },
                "list": { "vlist": [{
                    "bvid": "BV1author",
                    "title": "<em class=\"keyword\">投稿</em>",
                    "pic": "//i0.hdslb.com/author.jpg",
                    "author": "UP",
                    "mid": 123,
                    "play": 12,
                    "comment": 3,
                    "video_review": 4,
                    "created": 1_700_000_000,
                    "length": "03:20",
                    "tname": "动画"
                }]}
            }
        });
        let page = parse_author(&root).unwrap();
        assert!(page.has_more);
        let item = &page.items[0];
        assert_eq!(item.id, "BV1author");
        assert_eq!(item.title, "投稿");
        assert_eq!(item.author_id.as_deref(), Some("123"));
        assert_eq!(item.duration, 200);
        assert_eq!(item.comment_count, Some(3));
        assert_eq!(item.danmaku_count, Some(4));
        assert_eq!(item.channel_name.as_deref(), Some("动画"));
    }

    #[test]
    fn comments_are_joined_and_marked_as_uploader() {
        let root = serde_json::json!({
            "code": 0,
            "data": {
                "upper": { "mid": "7" },
                "cursor": { "all_count": 2, "next": 20, "is_end": false },
                "top_replies": [{
                    "rpid": 1,
                    "member": { "mid": "7", "uname": "UP", "avatar": "" },
                    "content": { "message": "置顶" },
                    "ctime": 10,
                    "like": 2,
                    "rcount": 0
                }],
                "replies": [{
                    "rpid": 2,
                    "member": { "mid": "8", "uname": "观众", "avatar": "" },
                    "content": { "message": "回复", "pictures": [{"img_src": "//i0.hdslb.com/c.jpg"}] },
                    "ctime": 11,
                    "like": 0,
                    "rcount": 1
                }]
            }
        });
        let page = parse_comments(&root).unwrap();
        assert_eq!(page.items.len(), 2);
        assert!(page.items[0].is_uploader);
        assert_eq!(page.items[1].pictures, ["https://i0.hdslb.com/c.jpg"]);
        assert_eq!(page.next_page, Some(20));
        assert!(page.has_more);
    }

    #[test]
    fn comments_preserve_original_text_and_normalize_nested_emotes() {
        let root = serde_json::json!({
            "code": 0,
            "data": {
                "upper": { "mid": "7" },
                "cursor": { "all_count": 1, "next": 0, "is_end": true },
                "replies": [{
                    "rpid": 1,
                    "member": { "mid": "8", "uname": "观众" },
                    "content": {
                        "message": "看[大笑][无效]",
                        "emote": {
                            "laugh": { "text": "[大笑]", "url": "//i0.hdslb.com/emote.png" },
                            "missing_url": { "text": "[缺少地址]" },
                            "invalid_url": { "text": "[无效]", "url": "/relative.png" }
                        }
                    },
                    "replies": [{
                        "rpid": 2,
                        "member": { "mid": "9", "uname": "回复者" },
                        "content": {
                            "message": "[赞]",
                            "emote": {
                                "[赞]": { "url": "http://i0.hdslb.com/like.png" }
                            }
                        }
                    }]
                }]
            }
        });
        let page = parse_comments(&root).unwrap();
        let comment = &page.items[0];
        assert_eq!(comment.content, "看[大笑][无效]");
        assert_eq!(comment.emotes.len(), 1);
        assert_eq!(comment.emotes[0].text, "[大笑]");
        assert_eq!(comment.emotes[0].url, "https://i0.hdslb.com/emote.png");
        let reply = &comment.replies[0];
        assert_eq!(reply.content, "[赞]");
        assert_eq!(reply.emotes[0].text, "[赞]");
        assert_eq!(reply.emotes[0].url, "https://i0.hdslb.com/like.png");
    }

    #[test]
    fn comments_keep_up_likes_for_roots_and_replies() {
        let root = serde_json::json!({
            "code": 0,
            "data": {
                "upper": { "mid": "7" },
                "cursor": { "all_count": 3, "next": 0, "is_end": true },
                "replies": [{
                    "rpid": 1,
                    "member": { "mid": "8", "uname": "观众" },
                    "content": { "message": "主评论" },
                    "up_action": { "like": true, "reply": false },
                    "replies": [
                        {
                            "rpid": 2,
                            "member": { "mid": "9", "uname": "回复者" },
                            "content": { "message": "被点赞的回复" },
                            "up_action": { "like": true, "reply": true }
                        },
                        {
                            "rpid": 3,
                            "member": { "mid": "10", "uname": "回复者" },
                            "content": { "message": "未被点赞的回复" },
                            "up_action": { "like": false, "reply": true }
                        }
                    ]
                }]
            }
        });
        let page = parse_comments(&root).unwrap();
        let comment = &page.items[0];
        assert!(comment.liked_by_up);
        assert!(comment.replies[0].liked_by_up);
        assert!(!comment.replies[1].liked_by_up);
    }

    #[test]
    fn dash_quality_menu_uses_returned_tracks_not_requested_ceiling() {
        let data = serde_json::json!({
            "accept_quality": [112, 80, 64, 32],
            "dash": {
                "video": [
                    {"id": 80, "baseUrl": "https://upos.example/hd.m4s"},
                    {"id": 64, "baseUrl": "https://upos.example/sd.m4s"}
                ],
                "audio": [{"baseUrl": "https://upos.example/a.m4s"}]
            }
        });
        let request = BiliPlayRequest {
            qn: Some(64),
            ..Default::default()
        };
        let selection = parse_dash_selection(&data, &request).unwrap();
        assert_eq!(selection.quality, "64");
        assert_eq!(
            selection
                .qualities
                .iter()
                .filter(|entry| entry.available)
                .map(|entry| entry.id.as_str())
                .collect::<Vec<_>>(),
            ["80", "64"]
        );
    }

    #[tokio::test]
    async fn web_session_defaults_to_1080p_without_overriding_manual_quality() {
        let client = Client::builder().no_proxy().build().unwrap();
        let expired = format!("SESSDATA=hash%2C{}%2Ctail", now_unix() - 60);
        let valid = format!("SESSDATA=hash%2C{}%2Ctail", now_unix() + 3600);
        for (cookie, quality, expected) in [
            (String::new(), None, None),
            ("buvid3=device; SESSDATA=".to_string(), None, None),
            ("other=SESSDATA=test".to_string(), None, None),
            (expired, None, None),
            (valid.clone(), None, Some(80)),
            (format!("Cookie: {valid}"), None, Some(80)),
            (valid, Some("64"), Some(64)),
        ] {
            let bili = BilibiliClient::new(client.clone(), &cookie, &ProxyRoute::Direct);
            let request = bili
                .play_request("ugc", "BV1test", Some("42"), quality)
                .await
                .unwrap();
            assert_eq!(request.qn, expected);
        }
    }

    #[test]
    fn dash_playback_ranks_all_supported_media_tracks() {
        let data = serde_json::json!({
            "accept_quality": [120, 80],
            "dash": {
                "video": [
                    {"id": 120, "baseUrl": "https://upos.example/4k.m4s", "codecs": "av01.0.13M.08"},
                    {"id": 80, "baseUrl": "https://upos.example/hevc.m4s", "codecs": "hev1.1.6.L120", "bandwidth": 4000},
                    {"id": 80, "baseUrl": "https://upos.example/avc.m4s", "codecs": "avc1.640028", "bandwidth": 3000}
                ]
            }
        });
        let request = BiliPlayRequest {
            qn: Some(120),
            ..Default::default()
        };
        let selection = parse_dash_selection(&data, &request).unwrap();
        assert_eq!(selection.quality, "120");
        assert_eq!(selection.video.codecs, "av01.0.13M.08");
    }

    #[test]
    fn only_usable_higher_dash_tracks_replace_a_working_mp4() {
        let mut data = serde_json::json!({
            "accept_quality": [112, 64],
            "dash": {
                "video": [{
                    "id": 80, "baseUrl": "https://upos.example/hd.m4s",
                    "SegmentBase": { "Initialization": "0-999", "indexRange": "1000-1200" }
                }],
                "audio": [{
                    "baseUrl": "https://upos.example/a.m4s",
                    "SegmentBase": { "Initialization": "0-799", "indexRange": "800-900" }
                }]
            }
        });
        let request = BiliPlayRequest {
            qn: Some(80),
            ..Default::default()
        };
        let hd = parse_dash_selection(&data, &request).unwrap();
        assert!(is_dash_upgrade(&hd, 64, true));
        assert!(!is_dash_upgrade(&hd, 80, true));
        let available = |id: &str| {
            hd.qualities
                .iter()
                .any(|entry| entry.id == id && entry.available)
        };
        assert!(available("80"));
        assert!(!available("112"));

        data["dash"]["video"][0]["id"] = 64.into();
        let sd = parse_dash_selection(&data, &request).unwrap();
        assert!(!is_dash_upgrade(&sd, 64, true));
        data["dash"]["video"][0]["id"] = 80.into();
        data["dash"]["audio"][0]["SegmentBase"] = Value::Null;
        let missing_index = parse_dash_selection(&data, &request).unwrap();
        assert!(!is_dash_upgrade(&missing_index, 64, true));
        data["dash"]["audio"] = Value::Null;
        let silent = parse_dash_selection(&data, &request).unwrap();
        assert!(!is_dash_upgrade(&silent, 64, true));
    }

    #[test]
    fn dash_tracks_keep_segment_base_ranges() {
        let data = serde_json::json!({
            "timelength": 90_000,
            "accept_quality": [80, 64],
            "accept_description": ["1080P", "720P"],
            "dash": {
                "duration": 90,
                "video": [{
                    "id": 80, "base_url": "https://upos.example/v.m4s",
                    "backup_url": ["https://backup.example/v.m4s"],
                    "codecs": "avc1.640033", "bandwidth": 1000,
                    "width": 1920, "height": 1080,
                    "segment_base": { "initialization": "0-999", "index_range": "1000-1200" }
                }],
                "audio": [{
                    "id": 30280, "base_url": "https://upos.example/a.m4s",
                    "codecs": "mp4a.40.2", "bandwidth": 128,
                    "segment_base": { "initialization": "0-799", "index_range": "800-900" }
                }]
            }
        });
        let request = BiliPlayRequest {
            bvid: Some("BV1test".into()),
            cid: 1,
            ep_id: None,
            qn: None,
            audio_only: false,
        };
        let selection = parse_dash_selection(&data, &request).unwrap();
        assert_eq!(selection.video.initialization, "0-999");
        assert_eq!(selection.video.index_range, "1000-1200");
        assert_eq!(
            selection.video.backup_urls,
            ["https://backup.example/v.m4s"]
        );
        assert_eq!(selection.audio.unwrap().index_range, "800-900");
        assert_eq!(selection.quality, "80");
    }

    #[test]
    fn timeline_preview_uses_cid_with_bvid_or_aid() {
        let query = timeline_preview_query("BV1xx411c7mD", "170001", 42).unwrap();
        assert_eq!(query[0], ("index".into(), "1".into()));
        assert_eq!(query[1], ("cid".into(), "42".into()));
        assert_eq!(query[2], ("bvid".into(), "BV1xx411c7mD".into()));

        let query = timeline_preview_query("", "170001", 42).unwrap();
        assert_eq!(query[2], ("aid".into(), "170001".into()));

        assert_eq!(
            timeline_preview_query("", "", 42).unwrap_err().code,
            "bilibili_timeline_id"
        );
        assert_eq!(
            timeline_preview_query("BV1xx411c7mD", "170001", 0)
                .unwrap_err()
                .code,
            "bilibili_timeline_id"
        );
    }

    #[test]
    fn timeline_preview_drops_index_sentinel_and_normalizes_images() {
        let root = serde_json::json!({
            "code": 0,
            "data": {
                "img_x_len": 10,
                "img_y_len": 10,
                "img_x_size": 480,
                "img_y_size": 270,
                "image": [
                    "//bimp.hdslb.com/videoshot/one-0001.jpg",
                    "http://i0.hdslb.com/videoshot/one-0002.jpg"
                ],
                "index": [0, 0, 5, 11, 17]
            }
        });
        let preview = parse_timeline_preview(&root).unwrap();
        assert_eq!(
            preview.images,
            [
                "https://bimp.hdslb.com/videoshot/one-0001.jpg",
                "https://i0.hdslb.com/videoshot/one-0002.jpg"
            ]
        );
        assert_eq!(preview.times, [0, 5, 11, 17]);
        assert_eq!(preview.columns, 10);
        assert_eq!(preview.rows, 10);
        assert_eq!(preview.width, 480);
        assert_eq!(preview.height, 270);
    }

    #[test]
    fn timeline_preview_degrades_when_platform_has_no_thumbnails() {
        let root = serde_json::json!({
            "code": 10008,
            "message": "稿件的缩略图不存在",
            "data": { "index": [], "video_shots": {}, "indexs": {} }
        });
        assert_eq!(
            parse_timeline_preview(&root).unwrap(),
            VideoTimelinePreview::default()
        );

        let root = serde_json::json!({
            "code": 0,
            "data": {
                "img_x_len": 10,
                "img_y_len": 10,
                "img_x_size": 480,
                "img_y_size": 270,
                "image": [],
                "index": []
            }
        });
        assert_eq!(
            parse_timeline_preview(&root).unwrap(),
            VideoTimelinePreview::default()
        );
    }

    #[test]
    fn timeline_preview_rejects_invalid_urls_and_indices() {
        let root = serde_json::json!({
            "code": 0,
            "data": {
                "img_x_len": 10,
                "img_y_len": 10,
                "img_x_size": 480,
                "img_y_size": 270,
                "image": ["https://example.com/thumb.jpg"],
                "index": [0, 0, 5]
            }
        });
        assert_eq!(
            parse_timeline_preview(&root).unwrap_err().code,
            "bilibili_timeline_url"
        );

        let root = serde_json::json!({
            "code": 0,
            "data": {
                "img_x_len": 10,
                "img_y_len": 10,
                "img_x_size": 480,
                "img_y_size": 270,
                "image": ["https://bimp.hdslb.com/videoshot/one-0001.jpg"],
                "index": [0, 0, 5, 4]
            }
        });
        assert_eq!(
            parse_timeline_preview(&root).unwrap_err().code,
            "bilibili_timeline_index"
        );

        let root = serde_json::json!({
            "code": 0,
            "data": {
                "img_x_len": 1,
                "img_y_len": 1,
                "img_x_size": 480,
                "img_y_size": 270,
                "image": ["https://bimp.hdslb.com/videoshot/one-0001.jpg"],
                "index": [0, 0, 5]
            }
        });
        assert_eq!(
            parse_timeline_preview(&root).unwrap_err().code,
            "bilibili_timeline_index"
        );
    }

    #[test]
    fn app_recommend_converts_aid_and_keeps_playable_fields() {
        let root = serde_json::json!({
            "data": { "items": [
                {
                    "goto": "vertical_av", "param": "170001",
                    "player_args": { "aid": 170001, "cid": 99, "duration": 61 },
                    "title": "App 推荐", "cover": "//i0.hdslb.com/a.jpg",
                    "up_args": { "up_id": 42, "up_name": "作者", "up_face": "//i0.hdslb.com/face.jpg" },
                    "dimension": { "width": 1080, "height": 1920, "rotate": 0 },
                    "cover_left_icon_1": 1, "cover_left_text_1": "77.4万",
                    "rcmd_reason": "热门推荐"
                },
                { "goto": "ad_av", "param": "455017605" },
                { "goto": "live", "param": "882584971" },
                { "goto": "av", "param": "bad", "player_args": { "cid": 1 } },
                { "goto": "av", "param": "455017605", "is_ad": true, "player_args": { "cid": 1 } }
            ] }
        });
        let items = parse_app_recommend(&root).unwrap();
        assert_eq!(items.len(), 1);
        let card = &items[0];
        assert_eq!(card.id, "BV17x411w7KC");
        assert_eq!(card.cid, Some(99));
        assert_eq!(card.aid.as_deref(), Some("170001"));
        assert_eq!(card.author, "作者");
        assert_eq!(card.author_id.as_deref(), Some("42"));
        assert_eq!(card.play_count, 774000);
        assert_eq!(card.orientation, "portrait");
        assert_eq!(card.reason.as_deref(), Some("热门推荐"));
        assert!(card.cover.starts_with("https://i0.hdslb.com/"));
    }

    #[test]
    fn app_recommend_reads_uri_dimensions_only_without_inventing_keys() {
        let root = serde_json::json!({
            "data": { "items": [{
                "goto": "av", "param": "170001",
                "uri": "bilibili://video/170001?cid=123&player_width=1080&player_height=1920&player_rotate=0",
                "title": "URI"
            }] }
        });
        let card = &parse_app_recommend(&root).unwrap()[0];
        assert_eq!(card.cid, Some(123));
        assert_eq!(card.orientation, "portrait");
        let root = serde_json::json!({
            "data": { "items": [{ "goto": "av", "param": "170001", "uri": "https://example.com/" }] }
        });
        let card = &parse_app_recommend(&root).unwrap()[0];
        assert_eq!(card.cid, None);
        assert_eq!(card.orientation, "unknown");
    }

    fn app_card(id: &str) -> VideoCard {
        VideoCard {
            id: id.into(),
            ..Default::default()
        }
    }

    #[test]
    fn app_recommend_uses_later_batches_after_leading_failure_or_empty() {
        let leading_results: [VideoResult<Vec<VideoCard>>; 2] = [
            Err(media_error("bilibili_http", "首批失败")),
            Ok(Vec::new()),
        ];
        for leading in leading_results {
            let page = collect_app_recommend([
                leading,
                Ok(vec![app_card("BV1first"), app_card("BV1first")]),
                Ok(vec![app_card("BV1second")]),
                Ok(Vec::new()),
            ])
            .unwrap();
            let ids = page
                .items
                .iter()
                .map(|card| card.id.as_str())
                .collect::<Vec<_>>();
            assert_eq!(ids, ["BV1first", "BV1second"]);
            assert!(page.has_more);
        }
    }

    #[test]
    fn app_recommend_deduplicates_caps_and_keeps_errors_when_nothing_is_usable() {
        let mut middle = (0..25)
            .map(|index| app_card(&format!("BV{index:02}")))
            .collect::<Vec<_>>();
        middle.insert(0, app_card("BVdup"));
        let page = collect_app_recommend([
            Ok(vec![app_card("BVdup")]),
            Ok(middle),
            Ok(vec![app_card("BVlater")]),
        ])
        .unwrap();
        assert_eq!(page.items.len(), APP_RECOMMEND_LIMIT);
        assert_eq!(page.items[0].id, "BVdup");
        assert!(page.items.iter().all(|card| card.id != "BVlater"));

        let empty = collect_app_recommend([
            Ok(Vec::new()),
            Err(media_error("bilibili_http", "后续失败")),
        ])
        .unwrap_err();
        assert_eq!(empty.code, "bilibili_app_recommend_empty");

        let failed = collect_app_recommend([
            Err(media_error("bilibili_http", "首批失败")),
            Err(media_error("bilibili_api", "最后一错")),
        ])
        .unwrap_err();
        assert_eq!(failed.code, "bilibili_api");
        assert_eq!(failed.message, "最后一错");
    }

    #[test]
    fn short_portrait_filter_uses_rotated_visual_dimensions() {
        let portrait = story_card(&serde_json::json!({
            "bvid": "BV1story", "player_args": { "cid": 99 },
            "dimension": { "width": 1920, "height": 1080, "rotate": 1 }
        }))
        .unwrap();
        let landscape = story_card(&serde_json::json!({
            "bvid": "BV1other", "player_args": { "cid": 100 },
            "dimension": { "width": 1920, "height": 1080, "rotate": 0 }
        }))
        .unwrap();
        let unknown = story_card(&serde_json::json!({
            "bvid": "BV1unknown", "player_args": { "cid": 101 }
        }))
        .unwrap();
        assert!(short_card_allowed(&portrait, true));
        assert!(!short_card_allowed(&landscape, true));
        assert!(!short_card_allowed(&unknown, true));
        assert!(short_card_allowed(&landscape, false));
        assert!(short_card_allowed(&unknown, false));
    }

    #[test]
    fn short_batch_goals_keep_portrait_first_page_fast_and_stop_more_at_three() {
        assert_eq!(shorts_batch_goal(false, true), 1);
        assert_eq!(shorts_batch_goal(true, true), 3);
        assert_eq!(shorts_batch_goal(false, false), 1);
        assert_eq!(shorts_batch_goal(true, false), 2);
    }
}
