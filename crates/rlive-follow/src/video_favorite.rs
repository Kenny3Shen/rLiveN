//! 视频收藏：在 `settings_kv` 的独立键空间里保存每个作品的元数据。
//!
//! 不新增表、不改数据库版本：一个作品一行 `video_favorite:<kind>:<id>`，
//! 值为 JSON。读取按首次收藏时间倒序，同一时间按插入顺序的倒序（rowid）。
//! 收藏与直播关注、视频关注和观看历史彼此独立，也不写 `app_settings`。

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::{FollowError, Result};

/// 收藏键前缀；只有带这个前缀的 `settings_kv` 行才是收藏数据。
pub const KEY_PREFIX: &str = "video_favorite:";

const MAX_ID_CHARS: usize = 64;
const MAX_TITLE_CHARS: usize = 512;
const MAX_URL_CHARS: usize = 2_048;
const MAX_AUTHOR_CHARS: usize = 256;
const MAX_AUTHOR_ID_CHARS: usize = 64;

/// 一个收藏作品的元数据与首次收藏时间。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct VideoFavoriteRecord {
    /// 作品类型：`ugc`、`pgc` 或 `acfun`。
    pub kind: String,
    /// 作品标识：UGC 为 bvid，PGC 为 season_id，AcFun 为 dougaId。
    pub id: String,
    /// 作品标题。
    pub title: String,
    /// 作品封面。
    #[serde(default)]
    pub cover: String,
    /// UGC 的作者名；PGC 为空。
    #[serde(default)]
    pub author: String,
    /// 作者 UID；没有时为空。
    #[serde(default)]
    pub author_id: Option<String>,
    /// 作品时长，秒；未知为 0。
    #[serde(default)]
    pub duration: f64,
    /// 首次收藏时间，Unix 毫秒；更新元数据时不改变。
    #[serde(default)]
    pub saved_at: i64,
}

/// 拼出一个作品的收藏键。
pub fn favorite_key(kind: &str, id: &str) -> String {
    format!("{KEY_PREFIX}{kind}:{id}")
}

fn parse_key(key: &str) -> Option<(&str, &str)> {
    key.strip_prefix(KEY_PREFIX)?.split_once(':')
}

/// 校验并整理待保存的收藏元数据；保存时间由调用方提供。
pub fn normalize_record(mut record: VideoFavoriteRecord) -> Result<VideoFavoriteRecord> {
    record.kind = record.kind.trim().to_owned();
    if !matches!(record.kind.as_str(), "ugc" | "pgc" | "acfun") {
        return Err(FollowError::new(
            "invalid_video_favorite",
            "视频收藏仅支持 B 站视频、番剧与 AcFun 视频",
        ));
    }
    record.id = record.id.trim().to_owned();
    if record.id.is_empty() || record.id.chars().count() > MAX_ID_CHARS || record.id.contains(':') {
        return Err(FollowError::new(
            "invalid_video_favorite",
            "视频收藏的作品标识无效",
        ));
    }
    record.title = record.title.trim().to_owned();
    if record.title.is_empty() {
        return Err(FollowError::new(
            "invalid_video_favorite",
            "视频收藏缺少作品标题",
        ));
    }
    if record.title.chars().count() > MAX_TITLE_CHARS {
        return Err(FollowError::new(
            "invalid_video_favorite",
            "视频收藏标题过长",
        ));
    }
    record.cover = record.cover.trim().to_owned();
    if record.cover.chars().count() > MAX_URL_CHARS {
        return Err(FollowError::new(
            "invalid_video_favorite",
            "视频收藏封面地址过长",
        ));
    }
    record.author = record.author.trim().to_owned();
    if record.author.chars().count() > MAX_AUTHOR_CHARS {
        return Err(FollowError::new(
            "invalid_video_favorite",
            "视频收藏作者名过长",
        ));
    }
    record.author_id = record
        .author_id
        .map(|author_id| author_id.trim().to_owned())
        .filter(|author_id| !author_id.is_empty());
    if record
        .author_id
        .as_deref()
        .is_some_and(|author_id| author_id.chars().count() > MAX_AUTHOR_ID_CHARS)
    {
        return Err(FollowError::new(
            "invalid_video_favorite",
            "视频收藏作者标识过长",
        ));
    }
    if !record.duration.is_finite() || record.duration < 0.0 {
        record.duration = 0.0;
    }
    Ok(record)
}

/// 返回全部收藏，最近收藏的在前；同一毫秒收藏时后写入的在前。
///
/// 键与 JSON 内容不一致、或 JSON 已损坏的行会被跳过，不影响其余收藏。
pub fn list(connection: &Connection) -> Result<Vec<VideoFavoriteRecord>> {
    let mut statement = connection
        .prepare("SELECT key, value, rowid FROM settings_kv WHERE key GLOB ?1")
        .map_err(FollowError::from)?;
    let rows = statement
        .query_map([format!("{KEY_PREFIX}*")], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(FollowError::from)?;

    let mut favorites = Vec::new();
    for row in rows {
        let (key, value, rowid) = row.map_err(FollowError::from)?;
        let Some((kind, id)) = parse_key(&key) else {
            continue;
        };
        let Ok(record) = serde_json::from_str::<VideoFavoriteRecord>(&value) else {
            continue;
        };
        if record.kind != kind || record.id != id {
            continue;
        }
        favorites.push((rowid, record));
    }
    favorites.sort_by(|left, right| {
        right
            .1
            .saved_at
            .cmp(&left.1.saved_at)
            .then_with(|| right.0.cmp(&left.0))
    });
    Ok(favorites.into_iter().map(|(_, record)| record).collect())
}

/// 收藏或取消收藏一个作品。
///
/// 首次收藏用 `now` 作为保存时间；已有记录只更新展示信息，保留原保存时间。
/// 取消收藏只删除该作品自己的键。
pub fn set(
    connection: &Connection,
    record: VideoFavoriteRecord,
    favorite: bool,
    now: i64,
) -> Result<()> {
    let record = normalize_record(record)?;
    let key = favorite_key(&record.kind, &record.id);
    if !favorite {
        connection
            .execute("DELETE FROM settings_kv WHERE key = ?1", params![key])
            .map_err(FollowError::from)?;
        return Ok(());
    }

    let saved_at = saved_at(connection, &key)?
        .filter(|saved_at| *saved_at > 0)
        .unwrap_or(now.max(0));
    let record = VideoFavoriteRecord { saved_at, ..record };
    let value = serde_json::to_string(&record).map_err(|error| {
        FollowError::new(
            "invalid_video_favorite",
            format!("视频收藏无法序列化：{error}"),
        )
    })?;
    connection
        .execute(
            "INSERT INTO settings_kv (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(FollowError::from)?;
    Ok(())
}

fn saved_at(connection: &Connection, key: &str) -> Result<Option<i64>> {
    let value = connection
        .query_row(
            "SELECT value FROM settings_kv WHERE key = ?1",
            [key],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(FollowError::from)?;
    Ok(value
        .and_then(|value| serde_json::from_str::<VideoFavoriteRecord>(&value).ok())
        .map(|record| record.saved_at))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connection() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch("CREATE TABLE settings_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);")
            .unwrap();
        connection
    }

    fn record(kind: &str, id: &str) -> VideoFavoriteRecord {
        VideoFavoriteRecord {
            kind: kind.into(),
            id: id.into(),
            title: format!("标题 {id}"),
            cover: "https://example.test/cover.jpg".into(),
            author: "作者".into(),
            author_id: Some("42".into()),
            duration: 120.0,
            saved_at: 0,
        }
    }

    #[test]
    fn favorites_keep_first_saved_time_and_order_by_time_then_rowid() {
        let connection = connection();
        set(&connection, record("ugc", "BV1"), true, 100).unwrap();
        set(&connection, record("pgc", "ss1"), true, 200).unwrap();
        set(&connection, record("acfun", "49004803"), true, 300).unwrap();

        let mut refreshed = record("ugc", "BV1");
        refreshed.title = "新标题".into();
        set(&connection, refreshed, true, 400).unwrap();

        let favorites = list(&connection).unwrap();
        assert_eq!(
            favorites
                .iter()
                .map(|favorite| favorite.id.as_str())
                .collect::<Vec<_>>(),
            ["49004803", "ss1", "BV1"]
        );
        assert_eq!(favorites[2].title, "新标题");
        assert_eq!(favorites[2].saved_at, 100);
        assert_eq!(favorite_key("ugc", "BV1"), "video_favorite:ugc:BV1");
    }

    #[test]
    fn favorites_with_the_same_saved_time_put_the_newest_row_first() {
        let connection = connection();
        set(&connection, record("ugc", "BV1"), true, 50).unwrap();
        set(&connection, record("ugc", "BV2"), true, 50).unwrap();
        assert_eq!(
            list(&connection)
                .unwrap()
                .iter()
                .map(|favorite| favorite.id.as_str())
                .collect::<Vec<_>>(),
            ["BV2", "BV1"]
        );
    }

    #[test]
    fn unfavorite_removes_only_its_own_key() {
        let connection = connection();
        connection
            .execute(
                "INSERT INTO settings_kv (key, value) VALUES (?1, ?2)",
                params!["app_settings", r#"{"keep":true}"#],
            )
            .unwrap();
        set(&connection, record("ugc", "BV1"), true, 10).unwrap();
        set(&connection, record("ugc", "BV1"), false, 20).unwrap();

        assert!(list(&connection).unwrap().is_empty());
        let value: String = connection
            .query_row(
                "SELECT value FROM settings_kv WHERE key = 'app_settings'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(value, r#"{"keep":true}"#);
    }

    #[test]
    fn invalid_records_are_rejected_before_writing() {
        let connection = connection();
        for invalid in [
            record("acfun-article", "42"),
            record("ugc", ""),
            record("ugc", "BV:1"),
            record("other", "BV1"),
        ] {
            assert_eq!(
                set(&connection, invalid, true, 10).unwrap_err().code(),
                "invalid_video_favorite"
            );
        }
        let mut blank = record("ugc", "BV1");
        blank.title = "   ".into();
        assert_eq!(
            set(&connection, blank, true, 10).unwrap_err().code(),
            "invalid_video_favorite"
        );
        assert!(list(&connection).unwrap().is_empty());

        let mut negative = record("ugc", "BV2");
        negative.duration = -5.0;
        set(&connection, negative, true, 10).unwrap();
        assert_eq!(list(&connection).unwrap()[0].duration, 0.0);
    }

    #[test]
    fn corrupted_or_mismatched_rows_are_skipped() {
        let connection = connection();
        set(&connection, record("ugc", "BV1"), true, 10).unwrap();
        connection
            .execute(
                "INSERT INTO settings_kv (key, value) VALUES ('video_favorite:ugc:BV2', '{oops')",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO settings_kv (key, value) VALUES ('video_favorite:ugc:BV3', ?1)",
                params![serde_json::to_string(&record("ugc", "BV9")).unwrap()],
            )
            .unwrap();

        let favorites = list(&connection).unwrap();
        assert_eq!(favorites.len(), 1);
        assert_eq!(favorites[0].id, "BV1");
    }
}
