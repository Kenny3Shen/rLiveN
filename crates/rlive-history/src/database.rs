use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};

use crate::{HistoryError, Result};

/// 当前主应用的数据库版本。
pub const SCHEMA_VERSION: i64 = 9;
/// 直播观看历史的保留上限，与主应用的修剪触发器一致。
pub const HISTORY_RETENTION_LIMIT: i64 = 2_000;
/// 视频观看历史的保留上限，与主应用的修剪触发器一致。
pub const VIDEO_HISTORY_RETENTION_LIMIT: i64 = 500;

const DB_BUSY_TIMEOUT: Duration = Duration::from_secs(5);

type RequiredTable = (&'static str, &'static [&'static str]);

const REQUIRED_TABLES: &[RequiredTable] = &[
    (
        "history",
        &[
            "site_id",
            "room_id",
            "title",
            "user_name",
            "cover",
            "watched_at",
        ],
    ),
    (
        "video_history",
        &[
            "kind",
            "oid",
            "title",
            "cover",
            "author",
            "part_title",
            "bvid",
            "cid",
            "ep_id",
            "aid",
            "part_id",
            "progress",
            "duration",
            "watched_at",
        ],
    ),
    (
        "danmaku_send_history",
        &[
            "site_id",
            "content",
            "room_id",
            "room_title",
            "room_user_name",
            "sent_at",
        ],
    ),
    ("danmaku_favorites", &["site_id", "content", "added_at"]),
];

/// 只读打开一个已经存在的 rLive 数据库。
///
/// 文件不存在、不是数据库或表结构不完整时返回错误，绝不创建文件或初始化
/// 表结构。读取 WAL 中已经提交的数据时不会改动主应用的表。
pub fn open_existing_read_only(path: &Path) -> Result<Connection> {
    open_existing(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
}

/// 读写打开一个已经存在的 rLive 数据库。
///
/// 不包含 `CREATE` 标志；路径不存在时直接失败，避免把错误的 profile 路径
/// 覆盖成新的空库。
pub fn open_existing_read_write(path: &Path) -> Result<Connection> {
    open_existing(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
}

fn open_existing(path: &Path, flags: OpenFlags) -> Result<Connection> {
    if path.as_os_str().is_empty() {
        return Err(HistoryError::new(
            "history_database_path_invalid",
            "rLive 数据库路径为空",
        ));
    }
    if !path.is_file() {
        return Err(HistoryError::new(
            "history_database_missing",
            format!("未找到现有 rLive 数据库：{}", path.display()),
        ));
    }

    let connection = Connection::open_with_flags(path, flags | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(|error| {
            HistoryError::new(
                "history_database_open",
                format!("打开 rLive 数据库失败 {}：{error}", path.display()),
            )
        })?;
    connection.busy_timeout(DB_BUSY_TIMEOUT).map_err(|error| {
        HistoryError::new(
            "history_database_busy_timeout",
            format!("设置数据库等待超时失败：{error}"),
        )
    })?;
    validate_schema(&connection, path)?;
    Ok(connection)
}

fn validate_schema(connection: &Connection, path: &Path) -> Result<()> {
    let version: i64 = connection
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|error| {
            HistoryError::new(
                "history_database_read",
                format!("读取数据库版本失败 {}：{error}", path.display()),
            )
        })?;
    if version != SCHEMA_VERSION {
        let reason = if version < SCHEMA_VERSION {
            "版本过旧；请先启动当前 rLive 完成升级"
        } else {
            "来自更新版本；请使用与该数据库匹配的 rLive 打开"
        };
        return Err(HistoryError::new(
            "history_database_unsupported",
            format!(
                "rLive 数据库格式版本 {version} 不受支持（{reason}）：{}",
                path.display()
            ),
        ));
    }

    for (table, columns) in REQUIRED_TABLES {
        if !table_exists(connection, table)? {
            return Err(HistoryError::new(
                "history_database_schema",
                format!(
                    "rLive 数据库缺少 {table} 表，未执行任何写入：{}",
                    path.display()
                ),
            ));
        }
        for column in *columns {
            if !column_exists(connection, table, column)? {
                return Err(HistoryError::new(
                    "history_database_schema",
                    format!(
                        "rLive 数据库缺少 {table}.{column} 字段，未执行任何写入：{}",
                        path.display()
                    ),
                ));
            }
        }
    }
    Ok(())
}

fn table_exists(connection: &Connection, table: &str) -> Result<bool> {
    connection
        .query_row(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1",
            [table],
            |_| Ok(()),
        )
        .optional()
        .map(|found| found.is_some())
        .map_err(Into::into)
}

fn column_exists(connection: &Connection, table: &str, column: &str) -> Result<bool> {
    let mut statement = connection
        .prepare(&format!("PRAGMA table_info(\"{table}\")"))
        .map_err(HistoryError::from)?;
    let columns = statement
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(HistoryError::from)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(HistoryError::from)?;
    Ok(columns.iter().any(|name| name == column))
}

trait OptionalRow {
    fn optional(self) -> rusqlite::Result<Option<()>>;
}

impl OptionalRow for rusqlite::Result<()> {
    fn optional(self) -> rusqlite::Result<Option<()>> {
        match self {
            Ok(()) => Ok(Some(())),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(error) => Err(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{TempDir, create_database};

    #[test]
    fn a_missing_database_is_never_created() {
        let directory = TempDir::new();
        let path = directory.path().join("rlive.db");
        let error = open_existing_read_write(&path).unwrap_err();
        assert_eq!(error.code(), "history_database_missing");
        assert!(!path.exists());
    }

    #[test]
    fn an_uninitialized_database_is_left_untouched() {
        let directory = TempDir::new();
        let path = directory.path().join("rlive.db");
        let connection = Connection::open(&path).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE sentinel (value TEXT);
                 INSERT INTO sentinel VALUES ('kept');",
            )
            .unwrap();
        drop(connection);

        let error = open_existing_read_write(&path).unwrap_err();
        assert_eq!(error.code(), "history_database_unsupported");

        let connection = Connection::open(&path).unwrap();
        let value: String = connection
            .query_row("SELECT value FROM sentinel", [], |row| row.get(0))
            .unwrap();
        assert_eq!(value, "kept");
        assert_eq!(
            connection
                .pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn a_newer_database_version_is_rejected_without_touching_it() {
        let directory = TempDir::new();
        let path = directory.path().join("rlive.db");
        let connection = create_database(&path).unwrap();
        connection
            .execute_batch(
                "INSERT INTO history
                   (site_id, room_id, title, user_name, cover, watched_at)
                 VALUES ('bilibili', '1', '保留', '主播', '', 7);
                 PRAGMA user_version = 10;",
            )
            .unwrap();
        drop(connection);

        let error = open_existing_read_write(&path).unwrap_err();
        assert_eq!(error.code(), "history_database_unsupported");

        let connection = Connection::open(&path).unwrap();
        let title: String = connection
            .query_row("SELECT title FROM history WHERE room_id = '1'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(title, "保留");
    }

    #[test]
    fn an_incomplete_schema_is_rejected_without_writing() {
        let directory = TempDir::new();
        let path = directory.path().join("rlive.db");
        let connection = create_database(&path).unwrap();
        connection
            .execute_batch(
                "INSERT INTO history
                   (site_id, room_id, title, user_name, cover, watched_at)
                 VALUES ('bilibili', '1', '保留', '主播', '', 7);
                 DROP TABLE danmaku_send_history;",
            )
            .unwrap();
        drop(connection);

        let error = open_existing_read_write(&path).unwrap_err();
        assert_eq!(error.code(), "history_database_schema");

        let connection = Connection::open(&path).unwrap();
        let title: String = connection
            .query_row("SELECT title FROM history WHERE room_id = '1'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(title, "保留");
    }

    #[test]
    fn a_missing_required_column_is_rejected_without_writing() {
        let directory = TempDir::new();
        let path = directory.path().join("rlive.db");
        let connection = create_database(&path).unwrap();
        connection
            .execute_batch(
                "INSERT INTO video_history
                   (kind, oid, title, watched_at)
                 VALUES ('ugc', 'BV1', '保留', 7);
                 ALTER TABLE video_history DROP COLUMN part_id;",
            )
            .unwrap();
        drop(connection);

        let error = open_existing_read_write(&path).unwrap_err();
        assert_eq!(error.code(), "history_database_schema");

        let connection = Connection::open(&path).unwrap();
        let title: String = connection
            .query_row(
                "SELECT title FROM video_history WHERE kind = 'ugc' AND oid = 'BV1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(title, "保留");
    }

    #[test]
    fn a_wal_database_is_readable_while_the_writer_stays_open() {
        let directory = TempDir::new();
        let path = directory.path().join("rlive.db");
        let writer = create_database(&path).unwrap();
        writer.pragma_update(None, "journal_mode", "WAL").unwrap();
        writer
            .execute(
                "INSERT INTO history (site_id, room_id, title, user_name, cover, watched_at)
                 VALUES ('bilibili', '1', '标题', '主播', '', 7)",
                [],
            )
            .unwrap();

        let reader = open_existing_read_only(&path).unwrap();
        let title: String = reader
            .query_row("SELECT title FROM history WHERE room_id = '1'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(title, "标题");
    }
}
