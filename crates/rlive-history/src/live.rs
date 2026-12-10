use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::HISTORY_RETENTION_LIMIT;
use crate::Result;

/// 一条直播观看记录。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct HistoryRecord {
    pub site_id: String,
    pub room_id: String,
    pub title: String,
    pub user_name: String,
    /// 打开房间时捕获的封面。无封面的平台为空。
    pub cover: String,
    pub watched_at: i64,
}

const LIST_LIMIT: i64 = HISTORY_RETENTION_LIMIT;

fn map_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<HistoryRecord> {
    Ok(HistoryRecord {
        site_id: row.get(0)?,
        room_id: row.get(1)?,
        title: row.get(2)?,
        user_name: row.get(3)?,
        cover: row.get(4)?,
        watched_at: row.get(5)?,
    })
}

/// 按最近观看时间返回全部直播历史。
pub fn list(connection: &Connection) -> Result<Vec<HistoryRecord>> {
    let mut statement = connection.prepare(
        "SELECT site_id, room_id, title, user_name, cover, watched_at
         FROM history
         ORDER BY watched_at DESC, site_id ASC, room_id ASC
         LIMIT ?1",
    )?;
    let rows = statement.query_map(params![LIST_LIMIT], map_record)?;

    let mut records = Vec::new();
    for row in rows {
        records.push(row?);
    }
    Ok(records)
}

/// 返回指定平台的直播历史。
pub fn list_for_site(connection: &Connection, site_id: &str) -> Result<Vec<HistoryRecord>> {
    let mut statement = connection.prepare(
        "SELECT site_id, room_id, title, user_name, cover, watched_at
         FROM history
         WHERE site_id = ?1
         ORDER BY watched_at DESC, room_id ASC
         LIMIT ?2",
    )?;
    let rows = statement.query_map(params![site_id, LIST_LIMIT], map_record)?;

    let mut records = Vec::new();
    for row in rows {
        records.push(row?);
    }
    Ok(records)
}

/// 尽力从本地历史还原房间标题与主播名。
pub fn metadata_for_room(
    connection: &Connection,
    site_id: &str,
    room_id: &str,
) -> Result<Option<(String, String)>> {
    connection
        .query_row(
            "SELECT title, user_name FROM history WHERE site_id = ?1 AND room_id = ?2",
            params![site_id, room_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(Into::into)
}

/// 写入一次直播观看记录，按站点与房间号就地更新。
pub fn upsert(connection: &Connection, record: HistoryRecord) -> Result<()> {
    connection.execute(
        "INSERT INTO history (site_id, room_id, title, user_name, cover, watched_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(site_id, room_id) DO UPDATE SET
           title = excluded.title,
           user_name = excluded.user_name,
           cover = CASE WHEN excluded.cover = '' THEN history.cover ELSE excluded.cover END,
           watched_at = MAX(history.watched_at, excluded.watched_at)",
        params![
            record.site_id,
            record.room_id,
            record.title,
            record.user_name,
            record.cover,
            record.watched_at,
        ],
    )?;
    Ok(())
}

/// 清空全部直播历史。
pub fn clear(connection: &Connection) -> Result<()> {
    connection.execute("DELETE FROM history", [])?;
    Ok(())
}

/// 删除一个直播间的历史。
pub fn remove(connection: &Connection, site_id: &str, room_id: &str) -> Result<()> {
    connection.execute(
        "DELETE FROM history WHERE site_id = ?1 AND room_id = ?2",
        params![site_id, room_id],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::open_in_memory;

    fn record(site: &str, room: &str, watched_at: i64) -> HistoryRecord {
        HistoryRecord {
            site_id: site.into(),
            room_id: room.into(),
            title: room.into(),
            user_name: site.into(),
            cover: "cover".into(),
            watched_at,
        }
    }

    #[test]
    fn revisits_preserve_time_and_artwork_while_history_is_scoped_and_ordered() {
        let connection = open_in_memory().unwrap();
        for (site, room, time) in [
            ("bilibili", "middle", 20),
            ("huya", "newest", 30),
            ("douyu", "oldest", 10),
        ] {
            upsert(&connection, record(site, room, time)).unwrap();
        }
        let mut revisit = record("bilibili", "middle", 5);
        revisit.cover.clear();
        revisit.title = "更新".into();
        upsert(&connection, revisit).unwrap();
        let rows = list(&connection).unwrap();
        assert_eq!(
            rows.iter().map(|row| &*row.room_id).collect::<Vec<_>>(),
            ["newest", "middle", "oldest"]
        );
        assert_eq!((&*rows[1].cover, rows[1].watched_at), ("cover", 20));
        assert_eq!(
            metadata_for_room(&connection, "bilibili", "middle").unwrap(),
            Some(("更新".into(), "bilibili".into()))
        );
        assert!(
            metadata_for_room(&connection, "huya", "middle")
                .unwrap()
                .is_none()
        );
        remove(&connection, "bilibili", "middle").unwrap();
        assert_eq!(list(&connection).unwrap().len(), 2);
        clear(&connection).unwrap();
        assert!(list(&connection).unwrap().is_empty());
    }

    #[test]
    fn global_list_exposes_the_full_retention_window_and_prunes_oldest() {
        let connection = open_in_memory().unwrap();
        upsert(&connection, record("huya", "old", 0)).unwrap();
        for index in 1..HISTORY_RETENTION_LIMIT {
            upsert(&connection, record("bilibili", &index.to_string(), index)).unwrap();
        }
        let rows = list(&connection).unwrap();
        assert_eq!(rows.len() as i64, HISTORY_RETENTION_LIMIT);
        assert_eq!(rows.last().unwrap().room_id, "old");
        assert_eq!(list_for_site(&connection, "huya").unwrap().len(), 1);
        upsert(
            &connection,
            record("bilibili", "latest", HISTORY_RETENTION_LIMIT),
        )
        .unwrap();
        assert_eq!(
            list(&connection).unwrap().len() as i64,
            HISTORY_RETENTION_LIMIT
        );
        assert!(
            metadata_for_room(&connection, "huya", "old")
                .unwrap()
                .is_none()
        );
        assert_eq!(list(&connection).unwrap()[0].room_id, "latest");
    }
}
