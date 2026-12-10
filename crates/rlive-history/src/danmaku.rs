use rusqlite::{Connection, params};
use serde::Serialize;

use crate::Result;

/// 每个平台保留的已发送弹幕条数上限。
pub const MAX_RECORDS_PER_SITE: i64 = 50;

/// 一条确认发送成功的弹幕记录。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DanmakuSendHistoryRecord {
    pub site_id: String,
    pub content: String,
    /// 消息发往的房间。不可得时为空。
    pub room_id: String,
    /// 发送时捕获的房间标题。
    pub room_title: String,
    /// 与房间标题一起捕获的主播名。
    pub room_user_name: String,
    pub sent_at: i64,
}

fn map_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<DanmakuSendHistoryRecord> {
    Ok(DanmakuSendHistoryRecord {
        site_id: row.get(0)?,
        content: row.get(1)?,
        room_id: row.get(2)?,
        room_title: row.get(3)?,
        room_user_name: row.get(4)?,
        sent_at: row.get(5)?,
    })
}

/// 返回某平台最近确认发送的消息。
pub fn list(connection: &Connection, site_id: &str) -> Result<Vec<DanmakuSendHistoryRecord>> {
    let mut statement = connection.prepare(
        "SELECT site_id, content, room_id, room_title, room_user_name, sent_at
         FROM danmaku_send_history
         WHERE site_id = ?1
         ORDER BY sent_at DESC, content ASC
         LIMIT ?2",
    )?;
    let rows = statement.query_map(params![site_id, MAX_RECORDS_PER_SITE], map_record)?;

    let mut records = Vec::new();
    for row in rows {
        records.push(row?);
    }
    Ok(records)
}

/// 返回所有平台的消息，最新的在前。
pub fn list_all(connection: &Connection) -> Result<Vec<DanmakuSendHistoryRecord>> {
    let mut statement = connection.prepare(
        "SELECT site_id, content, room_id, room_title, room_user_name, sent_at
         FROM danmaku_send_history
         ORDER BY sent_at DESC, site_id ASC, content ASC",
    )?;
    let rows = statement.query_map([], map_record)?;

    let mut records = Vec::new();
    for row in rows {
        records.push(row?);
    }
    Ok(records)
}

/// 存储一条经平台确认的发出消息。
pub fn record(
    connection: &Connection,
    site_id: &str,
    content: &str,
    room_id: &str,
    room_title: &str,
    room_user_name: &str,
    sent_at: i64,
) -> Result<()> {
    connection.execute(
        "INSERT INTO danmaku_send_history
           (site_id, content, room_id, room_title, room_user_name, sent_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(site_id, content) DO UPDATE SET
           sent_at = MAX(danmaku_send_history.sent_at, excluded.sent_at),
           room_id = CASE
             WHEN excluded.sent_at >= danmaku_send_history.sent_at THEN excluded.room_id
             ELSE danmaku_send_history.room_id
           END,
           room_title = CASE
             WHEN excluded.sent_at >= danmaku_send_history.sent_at THEN excluded.room_title
             ELSE danmaku_send_history.room_title
           END,
           room_user_name = CASE
             WHEN excluded.sent_at >= danmaku_send_history.sent_at THEN excluded.room_user_name
             ELSE danmaku_send_history.room_user_name
           END",
        params![
            site_id,
            content,
            room_id,
            room_title,
            room_user_name,
            sent_at
        ],
    )?;

    connection.execute(
        "DELETE FROM danmaku_send_history
         WHERE rowid IN (
           SELECT rowid
           FROM danmaku_send_history
           WHERE site_id = ?1
           ORDER BY sent_at DESC, content ASC
           LIMIT -1 OFFSET ?2
         )",
        params![site_id, MAX_RECORDS_PER_SITE],
    )?;
    Ok(())
}

/// 清空某平台的发送历史。
pub fn clear(connection: &Connection, site_id: &str) -> Result<()> {
    connection.execute(
        "DELETE FROM danmaku_send_history WHERE site_id = ?1",
        params![site_id],
    )?;
    Ok(())
}

/// 清空全部平台的发送历史。
pub fn clear_all(connection: &Connection) -> Result<()> {
    connection.execute("DELETE FROM danmaku_send_history", [])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::open_in_memory;

    #[test]
    fn sends_are_deduplicated_scoped_and_ordered_without_stale_relabeling() {
        let connection = open_in_memory().unwrap();
        for (site, content, room, time) in [
            ("bilibili", "你好", "first", 10),
            ("bilibili", "第二条", "first", 20),
            ("douyu", "你好", "other", 20),
            ("huya", "你好", "other", 20),
            ("bilibili", "你好", "new", 40),
            ("bilibili", "你好", "stale", 5),
        ] {
            record(&connection, site, content, room, room, room, time).unwrap();
        }
        let rows = list(&connection, "bilibili").unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].content, "你好");
        assert_eq!(rows[0].sent_at, 40);
        assert_eq!(
            (
                &*rows[0].room_id,
                &*rows[0].room_title,
                &*rows[0].room_user_name
            ),
            ("new", "new", "new")
        );
        let timeline = list_all(&connection).unwrap();
        assert_eq!(
            timeline
                .iter()
                .map(|record| (&*record.site_id, record.sent_at))
                .collect::<Vec<_>>(),
            [
                ("bilibili", 40),
                ("bilibili", 20),
                ("douyu", 20),
                ("huya", 20)
            ]
        );
        clear(&connection, "bilibili").unwrap();
        assert!(list(&connection, "bilibili").unwrap().is_empty());
        assert_eq!(list_all(&connection).unwrap().len(), 2);
        clear_all(&connection).unwrap();
        assert!(list_all(&connection).unwrap().is_empty());
    }

    #[test]
    fn retention_prunes_oldest_sends_only_within_their_platform() {
        let connection = open_in_memory().unwrap();
        record(&connection, "huya", "保留", "room", "标题", "主播", 0).unwrap();
        for index in 0..=MAX_RECORDS_PER_SITE {
            record(
                &connection,
                "bilibili",
                &index.to_string(),
                "room",
                "标题",
                "主播",
                index,
            )
            .unwrap();
        }
        let rows = list(&connection, "bilibili").unwrap();
        assert_eq!(rows.len(), MAX_RECORDS_PER_SITE as usize);
        assert_eq!(rows.first().unwrap().sent_at, MAX_RECORDS_PER_SITE);
        assert_eq!(rows.last().unwrap().sent_at, 1);
        assert_eq!(list(&connection, "huya").unwrap().len(), 1);
    }
}
