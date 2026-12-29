mod content;
mod danmaku;
mod emotes;

use std::collections::BTreeMap;

use reqwest::Client;

use crate::VideoResult;
use crate::model::{
    AcfunArticleBlock, AcfunArticleInline, AcfunCommentPage, AcfunCommentSort, AcfunVideoComment,
    AcfunVideoDanmakuItem, AcfunVideoDetail, AcfunVideoItem, DownloadRequest, DownloadSource,
    MediaProtocol, MediaTrack, VideoArticleBlock, VideoArticleInline, VideoCard, VideoComment,
    VideoCommentPage, VideoDanmakuItem, VideoDanmakuPage, VideoDetail, VideoPage, VideoPart,
    VideoPlayback, VideoPlaybackTrack, VideoQuality, VideoSection, media_error,
};

use self::content::{
    AcfunContentClient, CONTENT_REFERER, CONTENT_USER_AGENT, video_sections_static,
};

pub(crate) fn sections() -> Vec<VideoSection> {
    let mut sections = vec![
        VideoSection {
            id: "recommend".into(),
            label: "推荐".into(),
        },
        VideoSection {
            id: "zone".into(),
            label: "分区".into(),
        },
        VideoSection {
            id: "search".into(),
            label: "搜索".into(),
        },
        VideoSection {
            id: "article".into(),
            label: "文章".into(),
        },
        VideoSection {
            id: "article-search".into(),
            label: "文章搜索".into(),
        },
    ];
    sections.extend(
        video_sections_static()
            .into_iter()
            .map(|section| VideoSection {
                id: format!("zone:{}", section.id),
                label: section.name,
            }),
    );
    sections
}

pub(crate) struct AcfunClient {
    content: AcfunContentClient,
}

impl AcfunClient {
    pub fn new(client: Client) -> Self {
        Self {
            content: AcfunContentClient::new(client),
        }
    }

    pub async fn browse(
        &self,
        section: &str,
        query: Option<&str>,
        page: u32,
        cursor: Option<&str>,
    ) -> VideoResult<VideoPage> {
        let (section, inline) = section
            .split_once(':')
            .map_or((section, None), |(name, value)| (name, Some(value)));
        let query = query
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .or(inline);
        match section {
            "recommend" => self
                .content
                .video_recommend(page, Some(20))
                .await
                .map(page_from_videos),
            "zone" => {
                let id = query.unwrap_or("1");
                self.content
                    .video_section(id, page)
                    .await
                    .map(page_from_videos)
            }
            "search" => {
                let keyword = query.unwrap_or_default();
                self.content
                    .video_search(keyword, page)
                    .await
                    .map(page_from_videos)
            }
            "article" => self
                .content
                .article_feed(query, cursor)
                .await
                .map(page_from_articles),
            "article-search" => {
                let keyword = query.unwrap_or_default();
                self.content
                    .article_search(keyword, page)
                    .await
                    .map(page_from_articles)
            }
            _ => Err(media_error(
                "acfun_section_invalid",
                "不支持的 AcFun 视频栏目",
            )),
        }
    }

    pub async fn search_suggestions(&self, keyword: &str) -> VideoResult<Vec<String>> {
        self.content.video_search_suggestions(keyword).await
    }

    pub async fn detail(&self, kind: &str, id: &str) -> VideoResult<VideoDetail> {
        match kind {
            "acfun" => {
                let detail = self.content.video_detail(id).await?;
                Ok(detail_from_video(detail))
            }
            "acfun-article" => {
                let detail = self.content.article_detail(id).await?;
                Ok(detail_from_article(detail))
            }
            _ => Err(media_error("acfun_kind_invalid", "不支持的 AcFun 类型")),
        }
    }

    pub async fn playback(
        &self,
        id: &str,
        part_id: Option<&str>,
        quality: Option<&str>,
    ) -> VideoResult<VideoPlayback> {
        let source = self.content.video_play_source(id, part_id, quality).await?;
        let qualities = source
            .qualities
            .iter()
            .map(|quality| VideoQuality {
                id: quality.id.clone(),
                label: quality.label.clone(),
                available: quality.available,
            })
            .collect();
        Ok(VideoPlayback {
            session_id: String::new(),
            mode: "native".into(),
            protocol: "hls".into(),
            url: source.url.clone(),
            mpd_url: String::new(),
            video_url: source.url.clone(),
            audio_url: String::new(),
            duration: 0.0,
            quality: source.quality.clone(),
            quality_label: source.quality_label.clone(),
            qualities,
            dimension: None,
            audio_only: false,
            headers: media_headers(),
            tracks: vec![VideoPlaybackTrack {
                role: "video".into(),
                url: source.url,
                backup_urls: Vec::new(),
                codecs: String::new(),
                bandwidth: 0,
                width: None,
                height: None,
                initialization: String::new(),
                index_range: String::new(),
            }],
        })
    }

    pub async fn download_source(&self, request: DownloadRequest) -> VideoResult<DownloadSource> {
        let source = self
            .content
            .video_play_source(
                &request.id,
                request.part_id.as_deref(),
                request.quality.as_deref(),
            )
            .await?;
        Ok(DownloadSource {
            protocol: MediaProtocol::Hls,
            url: source.url.clone(),
            backup_urls: Vec::new(),
            headers: media_headers(),
            duration: 0.0,
            quality: source.quality.clone(),
            quality_label: source.quality_label.clone(),
            tracks: vec![MediaTrack {
                role: "video".into(),
                url: source.url,
                ..MediaTrack::default()
            }],
            audio_only: false,
        })
    }

    pub async fn comments(
        &self,
        kind: &str,
        id: &str,
        page: u32,
        sort: Option<&str>,
    ) -> VideoResult<VideoCommentPage> {
        let sort = if sort == Some("hot") {
            AcfunCommentSort::Hot
        } else {
            AcfunCommentSort::Time
        };
        let page = match kind {
            "acfun" => self.content.video_comments(id, page, sort).await?,
            "acfun-article" => self.content.article_comments(id, page, sort).await?,
            _ => return Err(media_error("acfun_kind_invalid", "不支持的 AcFun 类型")),
        };
        Ok(self.content.with_emotes(comment_page(page)).await)
    }

    pub async fn comment_replies(
        &self,
        kind: &str,
        id: &str,
        root_id: &str,
        page: u32,
    ) -> VideoResult<VideoCommentPage> {
        let cursor = page.to_string();
        let page = match kind {
            "acfun" => {
                self.content
                    .video_comment_replies(id, root_id, Some(&cursor))
                    .await?
            }
            "acfun-article" => {
                self.content
                    .article_comment_replies(id, root_id, Some(&cursor))
                    .await?
            }
            _ => return Err(media_error("acfun_kind_invalid", "不支持的 AcFun 类型")),
        };
        Ok(self.content.with_emotes(comment_reply_page(page)).await)
    }

    pub async fn danmaku(&self, id: &str, part_id: Option<&str>) -> VideoResult<VideoDanmakuPage> {
        let part_id = part_id
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| media_error("acfun_danmaku_part", "AcFun 弹幕缺少分 P"))?;
        let items = self.content.video_danmaku(id, part_id).await?;
        Ok(VideoDanmakuPage {
            items: items.into_iter().map(danmaku_item).collect(),
            has_more: false,
            next_segment: None,
        })
    }
}

fn media_headers() -> BTreeMap<String, String> {
    BTreeMap::from([
        ("Referer".into(), CONTENT_REFERER.into()),
        ("User-Agent".into(), CONTENT_USER_AGENT.into()),
    ])
}

fn page_from_videos(page: crate::model::AcfunVideoListPage) -> VideoPage {
    VideoPage {
        items: page.items.into_iter().map(card_from_video).collect(),
        has_more: page.has_more,
        next_cursor: page.next_page.map(|page| page.to_string()),
    }
}

fn page_from_articles(page: crate::model::AcfunArticleListPage) -> VideoPage {
    VideoPage {
        items: page.items.into_iter().map(card_from_article).collect(),
        has_more: page.has_more,
        next_cursor: page.next_cursor,
    }
}

fn card_from_video(item: AcfunVideoItem) -> VideoCard {
    VideoCard {
        kind: "acfun".into(),
        site_id: "acfun".into(),
        id: item.id,
        title: item.title,
        cover: item.cover,
        author: item.author,
        author_id: item.author_id,
        author_avatar: item.author_avatar,
        duration: item.duration_sec as i64,
        published_at: item.published_at as i64,
        play_count: item.play_count as i64,
        danmaku_count: Some(item.danmaku_count as i64),
        comment_count: item.comment_count.map(|value| value as i64),
        badge: None,
        reason: None,
        orientation: "unknown".into(),
        dimension: None,
        channel_id: item.channel_id,
        channel_name: item.channel_name,
        cid: None,
        aid: None,
    }
}

fn card_from_article(item: crate::model::AcfunArticleItem) -> VideoCard {
    VideoCard {
        kind: "acfun-article".into(),
        site_id: "acfun".into(),
        id: item.id,
        title: item.title,
        cover: item.cover.unwrap_or_default(),
        author: item.author,
        author_id: item.author_id,
        author_avatar: None,
        duration: 0,
        published_at: item.published_at as i64,
        play_count: item.view_count as i64,
        danmaku_count: None,
        comment_count: Some(item.comment_count as i64),
        badge: None,
        reason: Some(item.summary),
        orientation: "landscape".into(),
        dimension: None,
        channel_id: item.channel_id,
        channel_name: item.channel_name,
        cid: None,
        aid: None,
    }
}

fn detail_from_video(detail: AcfunVideoDetail) -> VideoDetail {
    let item = detail.item;
    VideoDetail {
        kind: "acfun".into(),
        site_id: "acfun".into(),
        id: item.id,
        title: item.title,
        cover: item.cover,
        description: detail.description,
        description_spans: Vec::new(),
        author: item.author,
        author_id: item.author_id,
        author_avatar: item.author_avatar,
        published_at: item.published_at as i64,
        play_count: item.play_count as i64,
        danmaku_count: item.danmaku_count as i64,
        comment_count: item.comment_count.unwrap_or(0) as i64,
        tags: detail.tags,
        dimension: None,
        parts: detail
            .parts
            .into_iter()
            .map(|part| VideoPart {
                id: part.id.clone(),
                part_id: part.id,
                index: part.index as i64,
                title: part.title,
                duration: part.duration_sec as i64,
                cover: part.cover,
                bvid: None,
                aid: None,
                cid: None,
                ep_id: None,
                season_id: None,
            })
            .collect(),
        collection: None,
        related: Vec::new(),
        article_blocks: Vec::new(),
    }
}

fn detail_from_article(detail: crate::model::AcfunArticleDetail) -> VideoDetail {
    let item = detail.item;
    VideoDetail {
        kind: "acfun-article".into(),
        site_id: "acfun".into(),
        id: item.id,
        title: item.title.clone(),
        cover: item.cover.clone().unwrap_or_default(),
        description: item.summary,
        description_spans: Vec::new(),
        author: item.author,
        author_id: item.author_id,
        author_avatar: None,
        published_at: item.published_at as i64,
        play_count: item.view_count as i64,
        danmaku_count: 0,
        comment_count: item.comment_count as i64,
        tags: detail.tags,
        dimension: None,
        parts: Vec::new(),
        collection: None,
        related: Vec::new(),
        article_blocks: detail.blocks.into_iter().map(article_block).collect(),
    }
}

fn article_block(block: AcfunArticleBlock) -> VideoArticleBlock {
    match block {
        AcfunArticleBlock::Paragraph { text, inlines } => VideoArticleBlock {
            kind: "paragraph".into(),
            text,
            inlines: inlines.into_iter().map(article_inline).collect(),
            ..VideoArticleBlock::default()
        },
        AcfunArticleBlock::Heading { level, text } => VideoArticleBlock {
            kind: "heading".into(),
            text,
            level: level as i32,
            ..VideoArticleBlock::default()
        },
        AcfunArticleBlock::Image { url, alt } => VideoArticleBlock {
            kind: "image".into(),
            url,
            alt,
            ..VideoArticleBlock::default()
        },
        AcfunArticleBlock::Link { text, url } => VideoArticleBlock {
            kind: "link".into(),
            text,
            url,
            ..VideoArticleBlock::default()
        },
        AcfunArticleBlock::Quote { text } => VideoArticleBlock {
            kind: "quote".into(),
            text,
            ..VideoArticleBlock::default()
        },
        AcfunArticleBlock::List { ordered, items } => VideoArticleBlock {
            kind: "list".into(),
            ordered,
            items,
            ..VideoArticleBlock::default()
        },
        AcfunArticleBlock::Code { text, language } => VideoArticleBlock {
            kind: "code".into(),
            text,
            language,
            ..VideoArticleBlock::default()
        },
        AcfunArticleBlock::Divider => VideoArticleBlock {
            kind: "divider".into(),
            ..VideoArticleBlock::default()
        },
    }
}

fn article_inline(inline: AcfunArticleInline) -> VideoArticleInline {
    match inline {
        AcfunArticleInline::Text { text, bold, italic } => VideoArticleInline {
            kind: "text".into(),
            text,
            bold,
            italic,
            ..VideoArticleInline::default()
        },
        AcfunArticleInline::Link {
            text,
            url,
            bold,
            italic,
        } => VideoArticleInline {
            kind: "link".into(),
            text,
            url: Some(url),
            bold,
            italic,
        },
    }
}

fn comment_page(page: AcfunCommentPage) -> VideoCommentPage {
    VideoCommentPage {
        items: page.items.into_iter().map(comment).collect(),
        has_more: page.has_more,
        total: page.total as i64,
        next_page: page.next_page.map(|page| page as i64),
    }
}

fn comment_reply_page(page: crate::model::AcfunCommentReplyPage) -> VideoCommentPage {
    VideoCommentPage {
        items: page.items.into_iter().map(comment).collect(),
        has_more: page.has_more,
        total: page.total as i64,
        next_page: page.next_cursor.and_then(|value| value.parse().ok()),
    }
}

fn comment(item: AcfunVideoComment) -> VideoComment {
    VideoComment {
        id: item.id,
        parent_id: item.parent_id,
        author: item.author,
        author_id: item.author_id,
        avatar: item.avatar,
        content: item.content,
        emotes: Vec::new(),
        created_at: item.created_at as i64,
        like_count: item.like_count as i64,
        is_uploader: item.is_uploader,
        liked_by_up: false,
        pictures: item.pictures,
        replies: item.replies.into_iter().map(comment).collect(),
        reply_count: item.reply_count as i64,
    }
}

fn danmaku_item(item: AcfunVideoDanmakuItem) -> VideoDanmakuItem {
    VideoDanmakuItem {
        id: item.id,
        progress_ms: item.progress as i64,
        mode: item.mode as i32,
        font_size: item.size as i32,
        color: item.color,
        content: item.content,
        weight: 0,
        pool: 0,
    }
}
