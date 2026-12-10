use rusqlite::{Connection, params};
use serde::Serialize;

use crate::Result;

/// 一条刻意保存、可复用的发送消息。收藏与发送历史刻意相互独立，
/// 因此清空历史绝不会丢弃用户选择保留的消息。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DanmakuFavoriteRecord {
    pub site_id: String,
    pub content: String,
    pub added_at: i64,
}

fn map_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<DanmakuFavoriteRecord> {
    Ok(DanmakuFavoriteRecord {
        site_id: row.get(0)?,
        content: row.get(1)?,
        added_at: row.get(2)?,
    })
}

pub fn list(connection: &Connection, site_id: &str) -> Result<Vec<DanmakuFavoriteRecord>> {
    let mut statement = connection.prepare(
        "SELECT site_id, content, added_at
         FROM danmaku_favorites
         WHERE site_id = ?1
         ORDER BY added_at DESC, rowid DESC",
    )?;
    let rows = statement.query_map(params![site_id], map_record)?;

    let mut records = Vec::new();
    for row in rows {
        records.push(row?);
    }
    Ok(records)
}

/// 添加收藏，或把已有收藏移到其平台列表顶部。
pub fn upsert(connection: &Connection, site_id: &str, content: &str, added_at: i64) -> Result<()> {
    connection.execute(
        "INSERT INTO danmaku_favorites (site_id, content, added_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(site_id, content) DO UPDATE SET
           added_at = MAX(danmaku_favorites.added_at, excluded.added_at)",
        params![site_id, content, added_at],
    )?;
    Ok(())
}

pub fn remove(connection: &Connection, site_id: &str, content: &str) -> Result<()> {
    connection.execute(
        "DELETE FROM danmaku_favorites WHERE site_id = ?1 AND content = ?2",
        params![site_id, content],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::open_in_memory;

    #[test]
    fn favorites_are_deduplicated_and_scoped_to_their_platform() {
        let connection = open_in_memory().unwrap();
        upsert(&connection, "bilibili", "你好", 10).unwrap();
        upsert(&connection, "bilibili", "第二条", 20).unwrap();
        upsert(&connection, "huya", "你好", 30).unwrap();
        upsert(&connection, "bilibili", "你好", 40).unwrap();

        assert_eq!(
            list(&connection, "bilibili").unwrap(),
            vec![
                DanmakuFavoriteRecord {
                    site_id: "bilibili".into(),
                    content: "你好".into(),
                    added_at: 40,
                },
                DanmakuFavoriteRecord {
                    site_id: "bilibili".into(),
                    content: "第二条".into(),
                    added_at: 20,
                },
            ]
        );
        assert_eq!(
            list(&connection, "huya").unwrap(),
            vec![DanmakuFavoriteRecord {
                site_id: "huya".into(),
                content: "你好".into(),
                added_at: 30,
            }]
        );
    }

    #[test]
    fn removing_a_favorite_does_not_affect_other_platforms() {
        let connection = open_in_memory().unwrap();
        upsert(&connection, "bilibili", "你好", 10).unwrap();
        upsert(&connection, "huya", "你好", 20).unwrap();

        remove(&connection, "bilibili", "你好").unwrap();

        assert!(list(&connection, "bilibili").unwrap().is_empty());
        assert_eq!(list(&connection, "huya").unwrap().len(), 1);
    }
}
