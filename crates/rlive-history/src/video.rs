use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::{HistoryError, Result, VIDEO_HISTORY_RETENTION_LIMIT};

/// 一条视频观看记录。
///
/// 按作品去重，主键是 `(kind, oid)`；同一作品换分集只更新这一行。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct VideoHistoryRecord {
    /// 作品类型：`ugc`、`pgc` 或 `acfun`。
    pub kind: String,
    /// 作品标识：UGC 为 bvid，PGC 为 season_id，AcFun 为 dougaId。
    pub oid: String,
    /// 作品标题（不含分集名）。
    pub title: String,
    /// 作品封面。
    pub cover: String,
    /// UGC 的 UP 主名；PGC 没有单一作者，为空。
    pub author: String,
    /// 最后观看的分 P 或分集标题。
    pub part_title: String,
    /// 续播用：最后观看分集所属的 bvid。
    pub bvid: String,
    /// 续播用：取流键 cid。
    pub cid: i64,
    /// 续播用：PGC 的 ep_id；UGC 为空。
    pub ep_id: String,
    /// 评论区的 oid（aid）。取不到时为空。
    pub aid: String,
    /// AcFun 分 P 的内部 videoId；B 站记录为空。
    #[serde(default)]
    pub part_id: String,
    /// 该分集已观看到的秒数。
    pub progress: f64,
    /// 该分集总时长秒数。上游未给出时为 0。
    pub duration: f64,
    /// 最后观看时间，Unix 毫秒。
    pub watched_at: i64,
}

const LIST_LIMIT: i64 = VIDEO_HISTORY_RETENTION_LIMIT;

const VIDEO_HISTORY_COLUMNS: &str = "kind, oid, title, cover, author, part_title, bvid, cid, ep_id, aid, part_id, progress, duration, watched_at";

fn validate_identity(kind: &str, oid: &str) -> Result<()> {
    if !matches!(kind, "ugc" | "pgc" | "acfun") {
        return Err(HistoryError::new(
            "video_history_kind_invalid",
            format!("不支持的视频历史类型：{kind}"),
        ));
    }
    if oid.trim().is_empty() {
        return Err(HistoryError::new(
            "video_history_oid_invalid",
            "视频历史缺少作品标识",
        ));
    }
    Ok(())
}

fn map_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<VideoHistoryRecord> {
    Ok(VideoHistoryRecord {
        kind: row.get(0)?,
        oid: row.get(1)?,
        title: row.get(2)?,
        cover: row.get(3)?,
        author: row.get(4)?,
        part_title: row.get(5)?,
        bvid: row.get(6)?,
        cid: row.get(7)?,
        ep_id: row.get(8)?,
        aid: row.get(9)?,
        part_id: row.get(10)?,
        progress: row.get(11)?,
        duration: row.get(12)?,
        watched_at: row.get(13)?,
    })
}

/// 按最近观看时间返回视频历史。
pub fn list(connection: &Connection) -> Result<Vec<VideoHistoryRecord>> {
    let mut statement = connection.prepare(&format!(
        "SELECT {VIDEO_HISTORY_COLUMNS}
         FROM video_history
         ORDER BY watched_at DESC, kind ASC, oid ASC
         LIMIT ?1"
    ))?;
    let rows = statement.query_map(params![LIST_LIMIT], map_record)?;

    let mut records = Vec::new();
    for row in rows {
        records.push(row?);
    }
    Ok(records)
}

/// 查单个作品的观看记录。
pub fn find(connection: &Connection, kind: &str, oid: &str) -> Result<Option<VideoHistoryRecord>> {
    validate_identity(kind, oid)?;
    connection
        .query_row(
            &format!(
                "SELECT {VIDEO_HISTORY_COLUMNS}
                 FROM video_history
                 WHERE kind = ?1 AND oid = ?2"
            ),
            params![kind, oid],
            map_record,
        )
        .optional()
        .map_err(Into::into)
}

/// 写入一次观看上报，按 `(kind, oid)` 就地更新。
pub fn upsert(connection: &Connection, record: VideoHistoryRecord) -> Result<()> {
    validate_identity(&record.kind, &record.oid)?;
    connection.execute(
        "INSERT INTO video_history (
           kind, oid, title, cover, author, part_title, bvid, cid, ep_id, aid,
           part_id, progress, duration, watched_at
         )
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(kind, oid) DO UPDATE SET
           progress = excluded.progress,
           duration = CASE
             WHEN excluded.duration > 0 THEN excluded.duration
             ELSE video_history.duration
           END,
           title = CASE WHEN excluded.title = '' THEN video_history.title ELSE excluded.title END,
           cover = CASE WHEN excluded.cover = '' THEN video_history.cover ELSE excluded.cover END,
           author = excluded.author,
           part_title = excluded.part_title,
           bvid = excluded.bvid,
           ep_id = excluded.ep_id,
           aid = excluded.aid,
           cid = excluded.cid,
           part_id = CASE
             WHEN excluded.part_id = '' THEN video_history.part_id
             ELSE excluded.part_id
           END,
           watched_at = MAX(video_history.watched_at, excluded.watched_at)",
        params![
            record.kind,
            record.oid,
            record.title,
            record.cover,
            record.author,
            record.part_title,
            record.bvid,
            record.cid,
            record.ep_id,
            record.aid,
            record.part_id,
            record.progress,
            record.duration,
            record.watched_at,
        ],
    )?;
    Ok(())
}

/// 删除单个作品的观看记录。
pub fn remove(connection: &Connection, kind: &str, oid: &str) -> Result<()> {
    validate_identity(kind, oid)?;
    connection.execute(
        "DELETE FROM video_history WHERE kind = ?1 AND oid = ?2",
        params![kind, oid],
    )?;
    Ok(())
}

/// 清空全部视频历史。
pub fn clear(connection: &Connection) -> Result<()> {
    connection.execute("DELETE FROM video_history", [])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::open_in_memory;

    fn record(kind: &str, oid: &str, watched_at: i64) -> VideoHistoryRecord {
        VideoHistoryRecord {
            kind: kind.into(),
            oid: oid.into(),
            title: format!("title-{oid}"),
            cover: format!("https://example.com/{oid}.jpg"),
            author: "UP 主".into(),
            part_title: String::new(),
            bvid: oid.into(),
            cid: 1,
            ep_id: String::new(),
            aid: "42".into(),
            part_id: String::new(),
            progress: 10.0,
            duration: 100.0,
            watched_at,
        }
    }

    #[test]
    fn upsert_list_find_and_remove_roundtrip() {
        let connection = open_in_memory().unwrap();
        upsert(&connection, record("ugc", "BV1", 10)).unwrap();
        upsert(&connection, record("pgc", "BV1", 20)).unwrap();

        let rows = list(&connection).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].kind, "pgc");
        assert_eq!(rows[1].kind, "ugc");
        assert_eq!(
            find(&connection, "ugc", "BV1").unwrap().unwrap().watched_at,
            10
        );
        assert_eq!(
            find(&connection, "pgc", "BV1").unwrap().unwrap().watched_at,
            20
        );
        assert!(find(&connection, "ugc", "BV404").unwrap().is_none());

        remove(&connection, "ugc", "BV1").unwrap();
        let rows = list(&connection).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].kind, "pgc");
        clear(&connection).unwrap();
        assert!(list(&connection).unwrap().is_empty());
    }

    #[test]
    fn revisiting_a_work_updates_progress_and_part_in_place() {
        let connection = open_in_memory().unwrap();
        let mut item = record("pgc", "ss1", 100);
        item.progress = 500.0;
        item.cid = 111;
        item.part_title = "第 5 话".into();
        upsert(&connection, item.clone()).unwrap();

        item.progress = 30.0;
        item.cid = 222;
        item.part_title = "第 1 话".into();
        item.watched_at = 90;
        upsert(&connection, item).unwrap();

        let rows = list(&connection).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].progress, 30.0);
        assert_eq!(rows[0].cid, 222);
        assert_eq!(rows[0].part_title, "第 1 话");
        assert_eq!(rows[0].watched_at, 100);
    }

    #[test]
    fn reporting_without_metadata_keeps_the_recorded_title_and_cover() {
        let connection = open_in_memory().unwrap();
        upsert(&connection, record("ugc", "BV1", 10)).unwrap();

        let mut heartbeat = record("ugc", "BV1", 20);
        heartbeat.title = String::new();
        heartbeat.cover = String::new();
        heartbeat.duration = 0.0;
        heartbeat.progress = 66.0;
        upsert(&connection, heartbeat).unwrap();

        let stored = find(&connection, "ugc", "BV1").unwrap().unwrap();
        assert_eq!(stored.title, "title-BV1");
        assert_eq!(stored.cover, "https://example.com/BV1.jpg");
        assert_eq!(stored.duration, 100.0);
        assert_eq!(stored.progress, 66.0);
    }

    #[test]
    fn acfun_part_id_is_updated_independently_from_bilibili_fields() {
        let connection = open_in_memory().unwrap();
        let mut item = record("acfun", "49004803", 100);
        item.bvid = String::new();
        item.cid = 0;
        item.aid = String::new();
        item.part_id = "123456".into();
        item.part_title = "第二集".into();
        upsert(&connection, item.clone()).unwrap();

        item.part_id = "654321".into();
        item.part_title = "第三集".into();
        upsert(&connection, item.clone()).unwrap();

        let stored = find(&connection, "acfun", "49004803").unwrap().unwrap();
        assert_eq!(stored.part_id, "654321");
        assert_eq!(stored.part_title, "第三集");
        assert!(stored.bvid.is_empty());
        assert_eq!(stored.cid, 0);

        item.part_id = String::new();
        upsert(&connection, item).unwrap();
        assert_eq!(
            find(&connection, "acfun", "49004803")
                .unwrap()
                .unwrap()
                .part_id,
            "654321"
        );
    }

    #[test]
    fn rejects_unknown_history_kinds_and_empty_oids() {
        let connection = open_in_memory().unwrap();
        let error = upsert(&connection, record("youtube", "video", 1)).unwrap_err();
        assert_eq!(error.code(), "video_history_kind_invalid");
        let error = find(&connection, "acfun", " ").unwrap_err();
        assert_eq!(error.code(), "video_history_oid_invalid");
    }

    #[test]
    fn history_stays_within_the_storage_limit() {
        let connection = open_in_memory().unwrap();
        for index in 0..=VIDEO_HISTORY_RETENTION_LIMIT {
            upsert(&connection, record("ugc", &format!("BV{index:05}"), index)).unwrap();
        }

        let count: i64 = connection
            .query_row("SELECT count(*) FROM video_history", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, VIDEO_HISTORY_RETENTION_LIMIT);
        assert_eq!(
            list(&connection).unwrap().len() as i64,
            VIDEO_HISTORY_RETENTION_LIMIT
        );
        assert!(find(&connection, "ugc", "BV00000").unwrap().is_none());
        assert!(
            find(
                &connection,
                "ugc",
                &format!("BV{VIDEO_HISTORY_RETENTION_LIMIT:05}")
            )
            .unwrap()
            .is_some()
        );
    }
}
