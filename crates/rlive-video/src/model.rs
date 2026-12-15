use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use rlive_live::error::AppError as VideoError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VideoSite {
    pub id: String,
    pub label: String,
    pub sections: Vec<VideoSection>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VideoSection {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VideoSearchFilters {
    pub order: String,
    pub duration: u32,
    pub zone: u32,
    pub pub_time: String,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct VideoPage {
    pub items: Vec<VideoCard>,
    pub has_more: bool,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq)]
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
    pub cid: Option<i64>,
    pub aid: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct VideoDimension {
    pub width: i64,
    pub height: i64,
    pub rotate: i64,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct VideoPart {
    pub id: String,
    /// 站点原始分 P 标识；UGC 为 cid，PGC 为 epId，AcFun 为内部 videoId。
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

#[derive(Debug, Clone, Default, PartialEq)]
pub struct VideoCollection {
    pub title: String,
    pub parts: Vec<VideoPart>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VideoSidebarStats {
    pub follower_count: Option<i64>,
    pub archive_count: Option<i64>,
    pub online_total: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq)]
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

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoDescriptionSpan {
    pub kind: String,
    pub text: String,
    pub url: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoChapter {
    pub start_time: f64,
    pub end_time: f64,
    pub title: String,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct VideoPlayerMeta {
    pub subtitles: Vec<VideoSubtitle>,
    pub chapters: Vec<VideoChapter>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VideoQuality {
    pub id: String,
    pub label: String,
    pub available: bool,
}

#[derive(Debug, Clone, Default, PartialEq)]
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

#[derive(Debug, Clone, Default, PartialEq)]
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

#[derive(Debug, Clone, Default, PartialEq)]
pub struct VideoCommentEmote {
    pub text: String,
    pub url: String,
}

#[derive(Debug, Clone, Default, PartialEq)]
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

#[derive(Debug, Clone, Default, PartialEq)]
pub struct VideoCommentPage {
    pub items: Vec<VideoComment>,
    pub has_more: bool,
    pub total: i64,
    pub next_page: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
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

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VideoDanmakuPage {
    pub items: Vec<VideoDanmakuItem>,
    pub has_more: bool,
    pub next_segment: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VideoSubtitle {
    pub lan: String,
    pub label: String,
    pub url: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VideoTimelinePreview {
    pub images: Vec<String>,
    pub times: Vec<i64>,
    pub columns: i64,
    pub rows: i64,
    pub width: i64,
    pub height: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VideoArticleInline {
    pub kind: String,
    pub text: String,
    pub url: Option<String>,
    pub bold: bool,
    pub italic: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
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

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct DownloadRequest {
    pub kind: String,
    pub id: String,
    pub part_id: Option<String>,
    pub quality: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaProtocol {
    Mp4,
    Hls,
    Dash,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct MediaTrack {
    pub role: String,
    pub url: String,
    pub backup_urls: Vec<String>,
    pub codecs: String,
    pub bandwidth: i64,
    pub width: Option<i64>,
    pub height: Option<i64>,
    /// 旧版 SegmentBase 的初始化段 range，如 `0-999`。
    pub initialization: String,
    /// 旧版 SegmentBase 的 sidx range，如 `1000-1200`。
    pub index_range: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct DownloadSource {
    pub protocol: MediaProtocol,
    pub url: String,
    pub backup_urls: Vec<String>,
    pub headers: BTreeMap<String, String>,
    pub duration: f64,
    pub quality: String,
    pub quality_label: String,
    pub tracks: Vec<MediaTrack>,
    pub audio_only: bool,
}

impl DownloadSource {
    pub fn empty(protocol: MediaProtocol) -> Self {
        Self {
            protocol,
            ..Self::default()
        }
    }
}

impl Default for MediaProtocol {
    fn default() -> Self {
        Self::Mp4
    }
}

// ---------------------------------------------------------------------------
// Bilibili 内部模型
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
pub(crate) struct BiliArchive {
    pub bvid: String,
    pub aid: String,
    pub cid: i64,
    pub title: String,
    pub cover: String,
    pub desc: String,
    pub desc_v2: Vec<serde_json::Value>,
    pub tags: Vec<String>,
    pub author: String,
    pub author_face: Option<String>,
    pub author_mid: Option<String>,
    pub view: i64,
    pub danmaku: i64,
    pub reply: i64,
    pub pubdate: i64,
    pub duration: i64,
    pub dimension: Option<VideoDimension>,
    pub pages: Vec<BiliPage>,
    pub ugc_season: Option<BiliUgcSeason>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct BiliPage {
    pub page: i64,
    pub cid: i64,
    pub part: String,
    pub duration: i64,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct BiliUgcSeason {
    pub title: String,
    pub episodes: Vec<BiliSeasonEpisode>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct BiliSeasonEpisode {
    pub bvid: String,
    pub cid: i64,
    pub title: String,
    pub aid: String,
    pub duration: i64,
    pub cover: String,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct BiliSeason {
    pub season_id: String,
    pub title: String,
    pub cover: String,
    pub evaluate: String,
    pub episodes: Vec<BiliEpisode>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct BiliEpisode {
    pub ep_id: String,
    pub aid: String,
    pub cid: i64,
    pub bvid: String,
    pub title: String,
    pub long_title: String,
    pub cover: String,
    pub duration: i64,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct BiliPlayRequest {
    pub bvid: Option<String>,
    pub cid: i64,
    pub ep_id: Option<String>,
    pub qn: Option<i64>,
    pub audio_only: bool,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct BiliPlaySelection {
    pub video: MediaTrack,
    pub audio: Option<MediaTrack>,
    pub quality: String,
    pub quality_label: String,
    pub qualities: Vec<VideoQuality>,
    pub duration: f64,
    pub dimension: Option<VideoDimension>,
}

pub(crate) fn visual_dimension(width: i64, height: i64, rotate: i64) -> Option<VideoDimension> {
    if width <= 0 || height <= 0 {
        return None;
    }
    Some(VideoDimension {
        width,
        height,
        rotate,
    })
}

pub(crate) fn orientation(dimension: Option<VideoDimension>) -> String {
    let Some(dimension) = dimension else {
        return "unknown".into();
    };
    let (width, height) = if dimension.rotate % 2 == 0 {
        (dimension.width, dimension.height)
    } else {
        (dimension.height, dimension.width)
    };
    if width > height {
        "landscape".into()
    } else if height > width {
        "portrait".into()
    } else {
        "square".into()
    }
}

pub(crate) fn media_error(code: &str, message: impl Into<String>) -> VideoError {
    VideoError::new(code, message).with_site("video")
}

// ---------------------------------------------------------------------------
// AcFun 内部模型（字段与原 IPC 模型保持同构，便于复用旧解析）
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct AcfunVideoItem {
    pub id: String,
    pub title: String,
    pub cover: String,
    pub author: String,
    pub author_id: Option<String>,
    pub author_avatar: Option<String>,
    pub duration_sec: u64,
    pub play_count: u64,
    pub danmaku_count: u64,
    pub comment_count: Option<u64>,
    pub published_at: u64,
    pub channel_id: Option<String>,
    pub channel_name: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct AcfunVideoListPage {
    pub items: Vec<AcfunVideoItem>,
    pub has_more: bool,
    pub next_page: Option<u32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct AcfunVideoSection {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct AcfunVideoPart {
    pub id: String,
    pub index: u32,
    pub title: String,
    pub duration_sec: u64,
    pub cover: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct AcfunVideoDetail {
    pub item: AcfunVideoItem,
    pub description: String,
    pub tags: Vec<String>,
    pub parts: Vec<AcfunVideoPart>,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum AcfunCommentSort {
    Hot,
    #[default]
    Time,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct AcfunVideoComment {
    pub id: String,
    pub parent_id: Option<String>,
    pub author: String,
    pub author_id: Option<String>,
    pub avatar: Option<String>,
    pub content: String,
    pub created_at: u64,
    pub like_count: u64,
    pub is_uploader: bool,
    pub pictures: Vec<String>,
    pub reply_to_name: Option<String>,
    pub replies: Vec<AcfunVideoComment>,
    pub reply_count: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct AcfunCommentPage {
    pub items: Vec<AcfunVideoComment>,
    pub has_more: bool,
    pub next_page: Option<u32>,
    pub total: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct AcfunCommentReplyPage {
    pub items: Vec<AcfunVideoComment>,
    pub has_more: bool,
    pub next_cursor: Option<String>,
    pub total: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct AcfunVideoQuality {
    pub id: String,
    pub label: String,
    pub available: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct AcfunVideoDanmakuItem {
    pub id: String,
    pub progress: u64,
    pub mode: u32,
    pub size: u32,
    pub color: u32,
    pub content: String,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct AcfunArticleChannel {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct AcfunArticleItem {
    pub id: String,
    pub title: String,
    pub summary: String,
    pub cover: Option<String>,
    pub author: String,
    pub author_id: Option<String>,
    pub view_count: u64,
    pub comment_count: u64,
    pub published_at: u64,
    pub channel_id: Option<String>,
    pub channel_name: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct AcfunArticleListPage {
    pub items: Vec<AcfunArticleItem>,
    pub has_more: bool,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum AcfunArticleInline {
    Text {
        text: String,
        #[serde(default)]
        bold: bool,
        #[serde(default)]
        italic: bool,
    },
    Link {
        text: String,
        url: String,
        #[serde(default)]
        bold: bool,
        #[serde(default)]
        italic: bool,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum AcfunArticleBlock {
    Paragraph {
        text: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        inlines: Vec<AcfunArticleInline>,
    },
    Heading {
        level: u8,
        text: String,
    },
    Image {
        url: String,
        #[serde(default)]
        alt: Option<String>,
    },
    Link {
        text: String,
        url: String,
    },
    Quote {
        text: String,
    },
    List {
        ordered: bool,
        items: Vec<String>,
    },
    Code {
        text: String,
        #[serde(default)]
        language: Option<String>,
    },
    Divider,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct AcfunArticleDetail {
    pub item: AcfunArticleItem,
    pub tags: Vec<String>,
    pub blocks: Vec<AcfunArticleBlock>,
}
