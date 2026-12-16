use std::path::Path;

use rusqlite::types::ToSqlOutput;
use rusqlite::{Connection, TransactionBehavior, params_from_iter};

use crate::{DbSchemaError, Result, create_new_database_with_contents};

/// 从旧版的一个只读 SQLite 快照向全新的 rLiveN 数据库逐表写入数据，返回迁移的行数。
/// 不复制旧版的数据库对象，也不会合并或覆盖目标。源数据库必须是当前 rLive v9。
pub fn migrate_rlive_database(source: &Path, target: &Path) -> Result<usize> {
    let mut source = rlive_history::open_existing_read_only(source)
        .map_err(|error| DbSchemaError::new("db_migrate_source", error.to_string()))?;
    let snapshot = source.transaction()?;
    create_new_database_with_contents(target, |target| {
        let transaction = target.transaction()?;
        transaction.pragma_update(None, "defer_foreign_keys", true)?;
        let tables = table_names(&transaction)?;
        let mut copied = 0;
        for table in tables {
            copied += copy_table(&snapshot, &transaction, &table)?;
        }
        let foreign_key_error: bool = transaction
            .prepare("PRAGMA foreign_key_check")?
            .query([])?
            .next()?
            .is_some();
        if foreign_key_error {
            return Err(DbSchemaError::new(
                "db_migrate_integrity",
                "迁移数据违反外键约束",
            ));
        }
        transaction.commit()?;
        Ok(copied)
    })
}

/// 用户确认后，用旧版 rLive 的只读快照替换已有 rLiveN 数据库中的数据。
///
/// 替换在目标库的一个写事务内完成，仅处理当前标准表并保留其他表。任何复制、
/// 外键或完整性检查失败都会回滚，原有数据保持不变。源数据库必须是当前 rLive v9。
pub fn replace_rlive_database(source: &Path, target: &Path) -> Result<usize> {
    let mut source = rlive_history::open_existing_read_only(source)
        .map_err(|error| DbSchemaError::new("db_migrate_source", error.to_string()))?;
    let snapshot = source.transaction()?;
    let mut target = rlive_history::open_existing_read_write(target)
        .map_err(|error| DbSchemaError::new("db_replace_target", error.to_string()))?;
    let tables = migration_tables()?;
    let transaction = target.transaction_with_behavior(TransactionBehavior::Immediate)?;
    for table in &tables {
        if !table_exists(&transaction, table)? {
            return Err(DbSchemaError::new(
                "db_replace_target",
                format!("现有 rLiveN 数据库缺少数据表 {table}"),
            ));
        }
    }
    transaction.pragma_update(None, "defer_foreign_keys", true)?;
    for table in &tables {
        transaction.execute(&format!("DELETE FROM {}", quote_identifier(table)), [])?;
    }
    let mut copied = 0;
    for table in &tables {
        copied += copy_table(&snapshot, &transaction, table)?;
    }
    let foreign_key_error: bool = transaction
        .prepare("PRAGMA foreign_key_check")?
        .query([])?
        .next()?
        .is_some();
    if foreign_key_error {
        return Err(DbSchemaError::new(
            "db_migrate_integrity",
            "替换后的数据违反外键约束",
        ));
    }
    transaction.commit()?;
    Ok(copied)
}

fn migration_tables() -> Result<Vec<String>> {
    table_names(&crate::open_in_memory()?)
}

fn table_names(connection: &Connection) -> Result<Vec<String>> {
    Ok(connection
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name")?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

fn quote_identifier(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn copy_table(source: &Connection, target: &Connection, table: &str) -> Result<usize> {
    if !table_exists(source, table)? {
        return Err(DbSchemaError::new(
            "db_migrate_table",
            format!("旧库缺少数据表 {table}"),
        ));
    }
    let columns = target
        .prepare("SELECT name FROM pragma_table_xinfo(?1) WHERE hidden = 0 ORDER BY cid")?
        .query_map([table], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let columns: Vec<_> = columns
        .iter()
        .map(|column| quote_identifier(column))
        .collect();
    let select_columns = columns
        .iter()
        .map(|column| format!("source.{column}"))
        .collect::<Vec<_>>()
        .join(", ");
    let placeholders = vec!["?"; columns.len()].join(", ");
    let column_count = columns.len();
    let table_id = quote_identifier(table);
    let mut read = source.prepare(&format!(
        "SELECT {select_columns} FROM {table_id} AS source"
    ))?;
    let mut rows = read.query([])?;
    let mut insert = target.prepare(&format!(
        "INSERT INTO {table_id} ({}) VALUES ({placeholders})",
        columns.join(", ")
    ))?;
    let mut count = 0;
    while let Some(row) = rows.next()? {
        let values = (0..column_count)
            .map(|column| row.get_ref(column).map(ToSqlOutput::Borrowed))
            .collect::<rusqlite::Result<Vec<_>>>()?;
        insert.execute(params_from_iter(values))?;
        count += 1;
    }
    let target_count: i64 =
        target.query_row(&format!("SELECT count(*) FROM {table_id}"), [], |row| {
            row.get(0)
        })?;
    if usize::try_from(target_count).ok() != Some(count) {
        return Err(DbSchemaError::new(
            "db_migrate_count",
            format!("表 {table} 的迁移前后行数不一致"),
        ));
    }
    Ok(count)
}

fn table_exists(connection: &Connection, table: &str) -> Result<bool> {
    Ok(connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1)",
        [table],
        |row| row.get(0),
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_committed_wal_into_a_fresh_schema_without_overwriting() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("old.db");
        let target = directory.path().join("new.db");
        let old = crate::open(&source).unwrap();
        old.execute_batch(
            "PRAGMA wal_autocheckpoint = 0;
             CREATE TABLE upstream_only (value TEXT);
             INSERT INTO settings_kv VALUES ('sample', 'initial');
             INSERT INTO cookies VALUES ('bilibili', 'sample-cookie', 1);
             INSERT INTO history VALUES ('bilibili', '1', '测试房间', '测试主播', '', 1);",
        )
        .unwrap();
        assert!(
            source
                .with_file_name("old.db-wal")
                .metadata()
                .unwrap()
                .len()
                > 0
        );

        assert_eq!(migrate_rlive_database(&source, &target).unwrap(), 3);
        let migrated = rlive_history::open_existing_read_only(&target).unwrap();
        assert!(
            !table_names(&migrated)
                .unwrap()
                .iter()
                .any(|name| name == "upstream_only")
        );
        assert_eq!(
            migrated
                .query_row("SELECT value FROM settings_kv", [], |row| row
                    .get::<_, String>(0))
                .unwrap(),
            "initial"
        );
        assert_eq!(
            migrated
                .query_row("SELECT cookie FROM cookies", [], |row| row
                    .get::<_, String>(0))
                .unwrap(),
            "sample-cookie"
        );
        assert_eq!(
            migrated
                .query_row("SELECT room_id FROM history", [], |row| row
                    .get::<_, String>(0))
                .unwrap(),
            "1"
        );
        old.execute("UPDATE settings_kv SET value = 'changed'", [])
            .unwrap();
        assert!(migrate_rlive_database(&source, &target).is_err());
        assert_eq!(
            migrated
                .query_row("SELECT value FROM settings_kv", [], |row| row
                    .get::<_, String>(0))
                .unwrap(),
            "initial"
        );
    }

    #[test]
    fn missing_source_column_does_not_publish_a_partial_database() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("old.db");
        let target = directory.path().join("new.db");
        let old = crate::open(&source).unwrap();
        old.execute_batch("ALTER TABLE cookies RENAME COLUMN cookie TO other;")
            .unwrap();
        assert!(migrate_rlive_database(&source, &target).is_err());
        assert!(!target.exists());
    }

    #[test]
    fn replacement_replaces_standard_tables_in_place_and_preserves_unrelated_data() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("old.db");
        let target = directory.path().join("existing.db");
        let old = crate::open(&source).unwrap();
        old.execute_batch(
            "CREATE TABLE upstream_only (value TEXT);
             INSERT INTO upstream_only VALUES ('ignored');
             INSERT INTO settings_kv VALUES ('sample', 'imported');
             INSERT INTO history VALUES ('bilibili', 'imported-room', '导入房间', '导入主播', '', 2);",
        )
        .unwrap();

        let existing = crate::open(&target).unwrap();
        existing
            .execute_batch(
                "CREATE TABLE unrelated (value TEXT);
                 INSERT INTO unrelated VALUES ('keep');
                 INSERT INTO settings_kv VALUES ('old', 'replaced');
                 INSERT INTO history VALUES ('bilibili', 'old-room', '旧房间', '旧主播', '', 1);",
            )
            .unwrap();

        assert_eq!(replace_rlive_database(&source, &target).unwrap(), 2);
        assert_eq!(table_names(&existing).unwrap(), {
            let mut tables = migration_tables().unwrap();
            tables.push("unrelated".to_owned());
            tables.sort();
            tables
        });
        assert_eq!(
            existing
                .query_row(
                    "SELECT group_concat(key || '=' || value) FROM settings_kv",
                    [],
                    |row| row.get::<_, String>(0),
                )
                .unwrap(),
            "sample=imported"
        );
        assert_eq!(
            existing
                .query_row("SELECT room_id FROM history", [], |row| row
                    .get::<_, String>(0))
                .unwrap(),
            "imported-room"
        );
        assert_eq!(
            existing
                .query_row("SELECT value FROM unrelated", [], |row| row
                    .get::<_, String>(0))
                .unwrap(),
            "keep"
        );
        assert!(!table_exists(&existing, "upstream_only").unwrap());
        assert_eq!(
            old.query_row("SELECT room_id FROM history", [], |row| row
                .get::<_, String>(0))
                .unwrap(),
            "imported-room"
        );
    }

    #[test]
    fn replacement_rolls_back_on_invalid_source() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("old.db");
        let target = directory.path().join("existing.db");
        let old = crate::open(&source).unwrap();
        old.execute_batch(
            "INSERT INTO settings_kv VALUES ('sample', 'imported');
             ALTER TABLE cookies RENAME COLUMN cookie TO other;",
        )
        .unwrap();
        let existing = crate::open(&target).unwrap();
        existing
            .execute_batch(
                "CREATE TABLE unrelated (value TEXT);
                 INSERT INTO unrelated VALUES ('keep');
                 INSERT INTO settings_kv VALUES ('old', 'preserved');
                 INSERT INTO history VALUES ('bilibili', 'old-room', '旧房间', '旧主播', '', 1);",
            )
            .unwrap();

        assert!(replace_rlive_database(&source, &target).is_err());
        assert_eq!(
            existing
                .query_row("SELECT value FROM settings_kv", [], |row| row
                    .get::<_, String>(0))
                .unwrap(),
            "preserved"
        );
        assert_eq!(
            existing
                .query_row("SELECT room_id FROM history", [], |row| row
                    .get::<_, String>(0))
                .unwrap(),
            "old-room"
        );
        assert_eq!(
            existing
                .query_row("SELECT value FROM unrelated", [], |row| row
                    .get::<_, String>(0))
                .unwrap(),
            "keep"
        );
    }
}
