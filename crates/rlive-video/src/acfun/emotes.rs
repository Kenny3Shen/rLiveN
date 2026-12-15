use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

use regex::Regex;
use serde_json::Value;
use tokio::sync::Mutex;

use super::content::{AcfunContentClient, safe_media_url};
use crate::{VideoComment, VideoCommentEmote, VideoCommentPage};

type Catalog = HashMap<u64, String>;

static EMOTE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\[emot=([a-z0-9_]+),([0-9]+)/\]").expect("valid AcFun emote")
});

struct CachedCatalog {
    urls: Arc<Catalog>,
    refresh_at: Instant,
}

static CATALOG: Mutex<Option<CachedCatalog>> = Mutex::const_new(None);

impl AcfunContentClient {
    async fn emote_catalog(&self) -> Arc<Catalog> {
        let mut cache = CATALOG.lock().await;
        if let Some(entry) = cache.as_ref()
            && Instant::now() < entry.refresh_at
        {
            return entry.urls.clone();
        }
        let request = self.post_form("/rest/pc-direct/emotion/getUserEmotion", &[], "AcFun 表情");
        let urls = match tokio::time::timeout(Duration::from_secs(5), request).await {
            Ok(Ok(value)) => parse_catalog(&value),
            _ => Catalog::new(),
        };
        let (urls, ttl) = if urls.is_empty() {
            let previous = cache.take().map(|entry| entry.urls).unwrap_or_default();
            (previous, Duration::from_secs(60))
        } else {
            (Arc::new(urls), Duration::from_secs(6 * 3600))
        };
        *cache = Some(CachedCatalog {
            urls: urls.clone(),
            refresh_at: Instant::now() + ttl,
        });
        urls
    }

    pub(super) async fn with_emotes(&self, mut page: VideoCommentPage) -> VideoCommentPage {
        let catalog = if page.items.iter().any(needs_catalog) {
            self.emote_catalog().await
        } else {
            Arc::default()
        };
        for comment in &mut page.items {
            resolve_emotes(comment, &catalog);
        }
        page
    }
}

fn parse_catalog(value: &Value) -> Catalog {
    let Some(packages) = value["emotionPackageList"].as_array() else {
        return Catalog::new();
    };
    packages
        .iter()
        .filter_map(|package| package["emotions"].as_array())
        .flatten()
        .filter_map(|item| {
            let id = item["id"].as_u64()?;
            let url = ["bigImageInfo", "smallImageInfo"]
                .into_iter()
                .find_map(|field| {
                    let image = &item[field];
                    image["thumbnailImageCdnUrl"]
                        .as_str()
                        .and_then(safe_media_url)
                        .or_else(|| {
                            safe_media_url(image["thumbnailImage"]["cdnUrls"][0]["url"].as_str()?)
                        })
                })?;
            Some((id, url))
        })
        .collect()
}

fn needs_catalog(comment: &VideoComment) -> bool {
    EMOTE
        .captures_iter(&comment.content)
        .any(|parts| parts[1].eq_ignore_ascii_case("acfun"))
        || comment.replies.iter().any(needs_catalog)
}

fn resolve_emotes(comment: &mut VideoComment, catalog: &Catalog) {
    let mut seen = HashSet::new();
    for parts in EMOTE.captures_iter(&comment.content) {
        let (text, [pack, number]) = parts.extract();
        if !seen.insert(text) {
            continue;
        }
        let url = if pack.eq_ignore_ascii_case("acfun") {
            let Some(url) = number.parse::<u64>().ok().and_then(|id| catalog.get(&id)) else {
                continue;
            };
            url.clone()
        } else {
            format!(
                "https://cdn.aixifan.com/dotnet/20130418/umeditor/dialogs/emotion/images/{pack}/{number}.gif"
            )
        };
        comment.emotes.push(VideoCommentEmote {
            text: text.to_owned(),
            url,
        });
    }
    for reply in &mut comment.replies {
        resolve_emotes(reply, catalog);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn comment_emotes_use_package_images_and_preserve_repeated_codes() {
        let catalog = parse_catalog(&json!({"emotionPackageList": [{"emotions": [
            {"id": 2791, "bigImageInfo": {"thumbnailImageCdnUrl": "http://tx-free-imgs2.acfun.cn/a"}},
            {"id": 1680, "smallImageInfo": {"thumbnailImage": {"cdnUrls": [{"url": "//imgs.aixifan.com/b"}]}}},
            {"id": 31, "bigImageInfo": {"thumbnailImageCdnUrl": "file:///bad"}}
        ]}]}));
        assert_eq!(catalog.len(), 2);
        let content = "正文[emot=acfun,2791/][emot=acfun,2791/][emot=acfun,31/]";
        let mut comment = VideoComment {
            content: content.into(),
            replies: vec![VideoComment {
                content: "[emot=acfun,1680/]".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        resolve_emotes(&mut comment, &catalog);
        assert_eq!(comment.content, content);
        assert_eq!(comment.emotes.len(), 1);
        assert_eq!(comment.emotes[0].text, "[emot=acfun,2791/]");
        assert_eq!(comment.emotes[0].url, "https://tx-free-imgs2.acfun.cn/a");
        assert_eq!(
            comment.replies[0].emotes[0].url,
            "https://imgs.aixifan.com/b"
        );
    }

    #[test]
    fn comment_emotes_handle_missing_catalog_and_legacy_codes() {
        let mut comment = VideoComment {
            content: "[emot=ac,03/][emot=../ac,01/]".into(),
            ..Default::default()
        };
        assert!(!needs_catalog(&comment));
        comment.replies.push(VideoComment {
            content: "[emot=acfun,2791/]".into(),
            ..Default::default()
        });
        assert!(needs_catalog(&comment));
        resolve_emotes(&mut comment, &parse_catalog(&json!({"result": 11})));
        assert_eq!(comment.emotes.len(), 1);
        assert!(comment.emotes[0].url.ends_with("/ac/03.gif"));
        assert!(comment.replies[0].emotes.is_empty());
        assert_eq!(comment.replies[0].content, "[emot=acfun,2791/]");
    }
}
