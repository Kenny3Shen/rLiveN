use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use tempfile::NamedTempFile;

use crate::error::{DbSchemaError, Result};

/// 在目标路径创建一份完整的当前版本 rLive 数据库。
///
/// 目标父目录必须已经存在；需要连同父目录一起创建时显式调用
/// [`create_new_database_with_parents`]。目标文件或它的 `-wal`、`-shm`、
/// `-journal` sidecar 存在时返回错误，不会打开、迁移或覆盖原有文件。
///
/// 数据库先写入同目录的临时文件，沿用生产 schema 初始化路径，关闭 SQLite
/// 后再用 [`NamedTempFile::persist_noclobber`] 无覆盖发布。临时库不启用 WAL，
/// 失败时删除临时文件及其 sidecar。
pub fn create_new_database(path: &Path) -> Result<()> {
    create_new_database_inner(path, false, |_| Ok(()))
}

/// 与 [`create_new_database`] 相同，但会先创建缺失的父目录。
pub fn create_new_database_with_parents(path: &Path) -> Result<()> {
    create_new_database_with_contents(path, |_| Ok(()))
}

/// 在同目录临时库写入初始数据；只有初始化和完整性检查都通过才无覆盖发布。
pub fn create_new_database_with_contents<T>(
    path: &Path,
    initialize: impl FnOnce(&mut Connection) -> Result<T>,
) -> Result<T> {
    create_new_database_inner(path, true, initialize)
}

fn create_new_database_inner<T>(
    path: &Path,
    create_parents: bool,
    initialize: impl FnOnce(&mut Connection) -> Result<T>,
) -> Result<T> {
    validate_target_path(path)?;
    ensure_target_available(path)?;

    let parent = parent_directory(path);
    if create_parents {
        fs::create_dir_all(parent)
            .map_err(|error| io_error("db_create_parent", "创建数据库父目录失败", parent, error))?;
    } else if !parent.is_dir() {
        return Err(DbSchemaError::new(
            "db_create_parent_missing",
            format!(
                "数据库父目录不存在或不是目录：{}；请使用 create_new_database_with_parents 显式创建",
                parent.display()
            ),
        ));
    }

    // 第一次检查只避免无谓工作；发布前会再检查目标与 sidecar。
    ensure_target_available(path)?;

    let temporary = TemporaryDatabase::new(parent)?;
    let result = initialize_temporary_database(temporary.path(), initialize)?;
    remove_sidecars(temporary.path()).map_err(|error| {
        io_error(
            "db_create_cleanup",
            "清理临时数据库 sidecar 失败",
            temporary.path(),
            error,
        )
    })?;
    temporary.as_file().sync_all().map_err(|error| {
        io_error(
            "db_create_sync",
            "同步临时数据库失败",
            temporary.path(),
            error,
        )
    })?;

    ensure_target_available(path)?;
    temporary.persist_noclobber(path)?;
    sync_parent_directory(path)?;
    Ok(result)
}

fn initialize_temporary_database<T>(
    path: &Path,
    initialize: impl FnOnce(&mut Connection) -> Result<T>,
) -> Result<T> {
    let mut connection = crate::schema::open_for_creation(path)?;
    let result = initialize(&mut connection)?;
    let integrity: String = connection
        .query_row("PRAGMA quick_check", [], |row| row.get(0))
        .map_err(|error| {
            DbSchemaError::new(
                "db_create_check",
                format!("检查临时数据库失败 {}: {error}", path.display()),
            )
        })?;
    if integrity != "ok" {
        return Err(DbSchemaError::new(
            "db_create_check",
            format!("临时数据库完整性检查失败 {}: {integrity}", path.display()),
        ));
    }
    close_connection(connection, path)?;
    Ok(result)
}

fn close_connection(connection: Connection, path: &Path) -> Result<()> {
    if let Err((connection, error)) = connection.close() {
        drop(connection);
        return Err(DbSchemaError::new(
            "db_create_close",
            format!("关闭临时数据库失败 {}: {error}", path.display()),
        ));
    }
    Ok(())
}

fn validate_target_path(path: &Path) -> Result<()> {
    if path.as_os_str().is_empty() || path.file_name().is_none() {
        return Err(DbSchemaError::new(
            "db_create_path_invalid",
            "数据库目标路径无效",
        ));
    }
    Ok(())
}

fn ensure_target_available(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(_) => return Err(target_exists_error(path)),
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => {
            return Err(io_error(
                "db_create_stat",
                "检查数据库目标路径失败",
                path,
                error,
            ));
        }
    }

    for suffix in ["-wal", "-shm", "-journal"] {
        let sidecar = sidecar_path(path, suffix);
        match fs::symlink_metadata(&sidecar) {
            Ok(_) => {
                return Err(DbSchemaError::new(
                    "db_create_sidecar",
                    format!(
                        "数据库目标旁存在旧事务文件，拒绝创建：{}",
                        sidecar.display()
                    ),
                ));
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => {
                return Err(io_error(
                    "db_create_stat",
                    "检查数据库 sidecar 失败",
                    &sidecar,
                    error,
                ));
            }
        }
    }
    Ok(())
}

fn target_exists_error(path: &Path) -> DbSchemaError {
    DbSchemaError::new(
        "db_create_exists",
        format!("数据库已存在，未打开或覆盖：{}", path.display()),
    )
}

fn parent_directory(path: &Path) -> &Path {
    path.parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
}

fn io_error(code: &str, action: &str, path: &Path, error: io::Error) -> DbSchemaError {
    DbSchemaError::new(code, format!("{action} {}: {error}", path.display()))
}

fn sidecar_path(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

fn remove_sidecars(path: &Path) -> io::Result<()> {
    for suffix in ["-wal", "-shm", "-journal"] {
        match fs::remove_file(sidecar_path(path, suffix)) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

#[cfg(unix)]
fn sync_parent_directory(path: &Path) -> Result<()> {
    let parent = parent_directory(path);
    fs::File::open(parent)
        .and_then(|directory| directory.sync_all())
        .map_err(|error| io_error("db_create_sync", "同步数据库父目录失败", parent, error))
}

#[cfg(not(unix))]
fn sync_parent_directory(_path: &Path) -> Result<()> {
    Ok(())
}

struct TemporaryDatabase {
    file: Option<NamedTempFile>,
}

impl TemporaryDatabase {
    fn new(parent: &Path) -> Result<Self> {
        let file = NamedTempFile::new_in(parent)
            .map_err(|error| io_error("db_create_temp", "创建数据库临时文件失败", parent, error))?;
        Ok(Self { file: Some(file) })
    }

    fn path(&self) -> &Path {
        self.file
            .as_ref()
            .expect("temporary database file exists")
            .path()
    }

    fn as_file(&self) -> &std::fs::File {
        self.file
            .as_ref()
            .expect("temporary database file exists")
            .as_file()
    }

    fn persist_noclobber(mut self, target: &Path) -> Result<()> {
        let file = self.file.take().expect("temporary database file exists");
        match file.persist_noclobber(target) {
            Ok(file) => {
                file.sync_all().map_err(|error| {
                    io_error("db_create_sync", "同步已发布数据库失败", target, error)
                })?;
                Ok(())
            }
            Err(error) => {
                let kind = error.error.kind();
                drop(error.file);
                if kind == ErrorKind::AlreadyExists {
                    Err(target_exists_error(target))
                } else {
                    Err(io_error(
                        "db_create_publish",
                        "发布数据库失败",
                        target,
                        error.error,
                    ))
                }
            }
        }
    }
}

impl Drop for TemporaryDatabase {
    fn drop(&mut self) {
        if let Some(file) = &self.file {
            let _ = remove_sidecars(file.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::{Arc, Barrier};
    use std::thread;
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "rlive-db-schema-create-test-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn snapshot(path: &Path) -> (i64, Vec<(String, String, String, Option<String>)>) {
        let connection = Connection::open(path).unwrap();
        let version: i64 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        let mut statement = connection
            .prepare(
                "SELECT type, name, tbl_name, sql
                 FROM sqlite_schema
                 WHERE name NOT LIKE 'sqlite_%'
                 ORDER BY type, name",
            )
            .unwrap();
        let schema = statement
            .query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .unwrap()
            .collect::<std::result::Result<Vec<_>, _>>()
            .unwrap();
        (version, schema)
    }

    fn directory_entries(path: &Path) -> Vec<String> {
        let mut entries = fs::read_dir(path)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        entries.sort();
        entries
    }

    #[test]
    fn created_database_matches_open_and_leaves_no_sidecars() {
        let dir = TempDir::new();
        let created = dir.path().join("created.db");
        let opened = dir.path().join("opened.db");

        create_new_database(&created).unwrap();

        assert_eq!(directory_entries(dir.path()), vec!["created.db"]);

        let opened_connection = crate::schema::open(&opened).unwrap();
        drop(opened_connection);
        assert_eq!(snapshot(&created), snapshot(&opened));
    }

    #[test]
    fn existing_target_is_never_opened_or_overwritten() {
        let dir = TempDir::new();
        let target = dir.path().join("existing.db");
        fs::write(&target, b"sentinel database bytes").unwrap();
        let sidecar = sidecar_path(&target, "-wal");
        fs::write(&sidecar, b"sentinel wal").unwrap();

        let error = create_new_database(&target).unwrap_err();

        assert_eq!(error.code(), "db_create_exists");
        assert_eq!(fs::read(&target).unwrap(), b"sentinel database bytes");
        assert_eq!(fs::read(&sidecar).unwrap(), b"sentinel wal");
        assert_eq!(
            directory_entries(dir.path()),
            vec!["existing.db", "existing.db-wal"]
        );
    }

    #[test]
    fn stale_sidecar_without_target_is_rejected() {
        let dir = TempDir::new();
        let target = dir.path().join("stale.db");
        let sidecar = sidecar_path(&target, "-journal");
        fs::write(&sidecar, b"old transaction").unwrap();

        let error = create_new_database(&target).unwrap_err();

        assert_eq!(error.code(), "db_create_sidecar");
        assert!(!target.exists());
        assert_eq!(fs::read(&sidecar).unwrap(), b"old transaction");
        assert_eq!(directory_entries(dir.path()), vec!["stale.db-journal"]);
    }

    #[test]
    fn concurrent_creation_publishes_exactly_one_complete_database() {
        let dir = TempDir::new();
        let target = dir.path().join("race.db");
        let barrier = Arc::new(Barrier::new(4));
        let mut workers = Vec::new();
        for _ in 0..4 {
            let barrier = Arc::clone(&barrier);
            let target = target.clone();
            workers.push(thread::spawn(move || {
                barrier.wait();
                create_new_database(&target)
            }));
        }

        let results = workers
            .into_iter()
            .map(|worker| worker.join().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
        assert!(
            results
                .iter()
                .filter_map(|result| result.as_ref().err())
                .all(|error| error.code() == "db_create_exists")
        );
        assert_eq!(directory_entries(dir.path()), vec!["race.db"]);

        let connection = crate::schema::open(&target).unwrap();
        let version: i64 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, crate::schema::SCHEMA_VERSION);
        let integrity: String = connection
            .query_row("PRAGMA quick_check", [], |row| row.get(0))
            .unwrap();
        assert_eq!(integrity, "ok");
    }

    #[test]
    fn missing_parent_requires_explicit_parent_creation() {
        let dir = TempDir::new();
        let nested = dir.path().join("nested");
        let target = nested.join("rlive.db");

        let error = create_new_database(&target).unwrap_err();
        assert_eq!(error.code(), "db_create_parent_missing");
        assert!(!nested.exists());

        create_new_database_with_parents(&target).unwrap();
        assert!(target.is_file());
        assert_eq!(directory_entries(&nested), vec!["rlive.db"]);
    }
}
