use std::time::{SystemTime, UNIX_EPOCH};

use nsh_core::prelude::*;
use rlive_history::{HistoryError, Result as HistoryResult};

use crate::store;

/// 一条本机保存的弹幕收藏。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DanmakuFavoriteItem {
    /// 平台标识。
    pub site_id: String,
    /// 弹幕正文。
    pub content: String,
    /// 收藏时间，Unix 毫秒。
    pub added_at: i64,
}

impl From<rlive_history::danmaku_favorite::DanmakuFavoriteRecord> for DanmakuFavoriteItem {
    fn from(record: rlive_history::danmaku_favorite::DanmakuFavoriteRecord) -> Self {
        Self {
            site_id: record.site_id,
            content: record.content,
            added_at: record.added_at,
        }
    }
}

fn normalize_site_id(site_id: &str) -> HistoryResult<String> {
    let site_id = site_id.trim();
    if !rlive_settings::site::is_known_site_id(site_id) {
        return Err(HistoryError::new(
            "invalid_danmaku_favorite_site",
            "不支持的直播平台",
        ));
    }
    Ok(site_id.to_owned())
}

fn normalize_content(content: &str) -> HistoryResult<String> {
    let content = content.trim();
    if content.is_empty() {
        return Err(HistoryError::new(
            "invalid_danmaku_favorite",
            "弹幕内容不能为空",
        ));
    }
    Ok(content.to_owned())
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(i64::MAX as u128) as i64)
        .unwrap_or_default()
}

/// 本机弹幕收藏。
#[module]
pub struct DanmakuFavorites;

#[module]
impl DanmakuFavorites {
    /// 返回某平台保存的弹幕，最新的在前。
    pub async fn list(site_id: String) -> Result<Vec<DanmakuFavoriteItem>, String> {
        crate::run(move || {
            let site_id = normalize_site_id(&site_id)?;
            store::read(None, |connection| {
                rlive_history::danmaku_favorite::list(connection, &site_id)
                    .map(|records| records.into_iter().map(DanmakuFavoriteItem::from).collect())
            })
        })
        .await
    }

    /// 保存一条弹幕；重复收藏会更新收藏时间并移到列表顶部。
    pub async fn add(site_id: String, content: String) -> Result<(), String> {
        crate::run(move || {
            let site_id = normalize_site_id(&site_id)?;
            let content = normalize_content(&content)?;
            let added_at = now_millis();
            store::write(None, |connection| {
                rlive_history::danmaku_favorite::upsert(connection, &site_id, &content, added_at)
            })
        })
        .await
    }

    /// 删除一条弹幕收藏；不存在时也视为成功。
    pub async fn remove(site_id: String, content: String) -> Result<(), String> {
        crate::run(move || {
            let site_id = normalize_site_id(&site_id)?;
            let content = normalize_content(&content)?;
            store::write(None, |connection| {
                rlive_history::danmaku_favorite::remove(connection, &site_id, &content)
            })
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_platform_and_trims_content() {
        assert_eq!(normalize_site_id(" bilibili ").unwrap(), "bilibili");
        assert_eq!(
            normalize_site_id("unknown").unwrap_err().code(),
            "invalid_danmaku_favorite_site"
        );
        assert_eq!(normalize_content(" 你好 ").unwrap(), "你好");
        assert_eq!(
            normalize_content("   ").unwrap_err().code(),
            "invalid_danmaku_favorite"
        );
    }

    #[test]
    fn converts_records_to_the_exported_item() {
        let item =
            DanmakuFavoriteItem::from(rlive_history::danmaku_favorite::DanmakuFavoriteRecord {
                site_id: "huya".into(),
                content: "你好".into(),
                added_at: 42,
            });
        assert_eq!(
            item,
            DanmakuFavoriteItem {
                site_id: "huya".into(),
                content: "你好".into(),
                added_at: 42,
            }
        );
    }
}
