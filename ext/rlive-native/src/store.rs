use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};

use rusqlite::Connection;

use rlive_history::{
    HistoryError, Result, open_existing_read_only, open_existing_read_write,
    resolve_existing_database,
};

use crate::types::{DanmakuSendHistoryItem, HistoryItem, VideoHistoryItem};

struct DatabaseState {
    pinned: OnceLock<PathBuf>,
    initialization: Mutex<()>,
}

impl DatabaseState {
    const fn new() -> Self {
        Self {
            pinned: OnceLock::new(),
            initialization: Mutex::new(()),
        }
    }

    fn pinned(&self) -> Option<&PathBuf> {
        self.pinned.get()
    }

    fn lock(&self) -> MutexGuard<'_, ()> {
        self.initialization
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

static DATABASE_STATE: DatabaseState = DatabaseState::new();

fn resolve_auto_database(
    state: &DatabaseState,
    resolve: impl FnOnce() -> Result<PathBuf>,
) -> Result<PathBuf> {
    if let Some(path) = state.pinned() {
        return Ok(path.clone());
    }

    let _guard = state.lock();
    if let Some(path) = state.pinned() {
        return Ok(path.clone());
    }

    let resolved = resolve()?;
    match state.pinned.set(resolved) {
        Ok(()) => Ok(state
            .pinned()
            .cloned()
            .expect("database path was just pinned")),
        Err(value) => Ok(state.pinned().cloned().unwrap_or(value)),
    }
}

pub(crate) fn database_path(database_path: Option<&Path>) -> Result<PathBuf> {
    if let Some(path) = database_path {
        return resolve_existing_database(Some(path));
    }
    resolve_auto_database(&DATABASE_STATE, || resolve_existing_database(None))
}

pub(crate) fn creation_target() -> Option<PathBuf> {
    creation_target_with(&DATABASE_STATE, rlive_history::resolve_creation_target)
}

fn creation_target_with(
    state: &DatabaseState,
    resolve: impl FnOnce() -> Option<PathBuf>,
) -> Option<PathBuf> {
    if state.pinned().is_some() {
        return None;
    }
    resolve().filter(|path| path.is_absolute())
}

pub(crate) fn create_database(expected_path: &Path) -> Result<()> {
    create_database_with(
        &DATABASE_STATE,
        expected_path,
        rlive_history::confirm_creation_path,
        create_database_file,
    )
}

fn create_database_file(path: &Path) -> Result<()> {
    rlive_db_schema::create_new_database_with_parents(path).map_err(|error| {
        HistoryError::new(
            "database_creation_failed",
            format!("创建 rLive 数据库失败 {}：{error}", path.display()),
        )
    })
}

fn create_database_with<T>(
    state: &DatabaseState,
    expected_path: &Path,
    confirm: impl FnOnce(&Path) -> Result<PathBuf>,
    create: impl FnOnce(&Path) -> Result<T>,
) -> Result<T> {
    if state.pinned().is_some() {
        return Err(creation_pinned_error());
    }

    let _guard = state.lock();
    if state.pinned().is_some() {
        return Err(creation_pinned_error());
    }

    let target = confirm(expected_path)?;
    let result = create(&target)?;

    if state.pinned.set(target).is_err() {
        let existing = state
            .pinned()
            .map(|path| path.display().to_string())
            .unwrap_or_else(|| "未知路径".to_owned());
        return Err(HistoryError::new(
            "database_creation_pinned",
            format!("rLive 数据库路径已在创建期间固定为：{existing}"),
        ));
    }

    Ok(result)
}

fn creation_pinned_error() -> HistoryError {
    HistoryError::new(
        "database_creation_pinned",
        "已固定使用现有 rLive 数据库，不再创建新的数据库",
    )
}

pub(crate) fn read<T>(
    database_path: Option<&Path>,
    query: impl FnOnce(&Connection) -> Result<T>,
) -> Result<T> {
    let path = self::database_path(database_path)?;
    let connection = open_existing_read_only(&path)?;
    query(&connection)
}

pub(crate) fn write<T>(
    database_path: Option<&Path>,
    operation: impl FnOnce(&Connection) -> Result<T>,
) -> Result<T> {
    operation(&open_for_write(database_path)?)
}

fn open_for_write(database_path: Option<&Path>) -> Result<Connection> {
    open_existing_read_write(&self::database_path(database_path)?)
}

pub(crate) fn write_or_create<T>(
    operation: impl FnOnce(&mut Connection) -> Result<T>,
) -> Result<T> {
    match open_for_write(None) {
        Ok(mut connection) => operation(&mut connection),
        Err(error) if error.code() == "history_database_missing" => {
            let target = creation_target().ok_or(error)?;
            create_database_with(
                &DATABASE_STATE,
                &target,
                rlive_history::confirm_creation_path,
                |path| {
                    rlive_db_schema::create_new_database_with_contents(path, |connection| {
                        operation(connection).map_err(|error| {
                            rlive_db_schema::DbSchemaError::new(error.code(), error.message())
                        })
                    })
                    .map_err(|error| HistoryError::new(error.code(), error.message()))
                },
            )
        }
        Err(error) => Err(error),
    }
}

/// 跨扩展只读访问本次进程已固定的 rLive 数据库。
///
/// 打开、版本与表结构校验仍由历史桥完成；调用方只拿到一次操作内的连接。
/// 该函数会阻塞，调用方必须把它放到阻塞工作线程。
pub fn read_database<T>(
    operation: impl FnOnce(&Connection) -> std::result::Result<T, String>,
) -> std::result::Result<T, String> {
    let path = database_path(None).map_err(|error| error.to_string())?;
    let connection = open_existing_read_only(&path).map_err(|error| error.to_string())?;
    operation(&connection)
}

/// 跨扩展读写访问本次进程已固定的 rLive 数据库。
///
/// 不创建数据库或表；调用方只拿到一次操作内的连接。该函数会阻塞，调用方
/// 必须把它放到阻塞工作线程。
pub fn write_database<T>(
    operation: impl FnOnce(&mut Connection) -> std::result::Result<T, String>,
) -> std::result::Result<T, String> {
    let mut connection = open_for_write(None).map_err(|error| error.to_string())?;
    operation(&mut connection)
}

pub(crate) fn history_list(
    database_path: Option<&Path>,
    site_id: Option<&str>,
) -> Result<Vec<HistoryItem>> {
    read(database_path, |connection| {
        let records = match site_id {
            Some(site_id) => rlive_history::live::list_for_site(connection, site_id)?,
            None => rlive_history::live::list(connection)?,
        };
        Ok(records.into_iter().map(HistoryItem::from).collect())
    })
}

pub(crate) fn history_remove(
    database_path: Option<&Path>,
    site_id: &str,
    room_id: &str,
) -> Result<()> {
    write(database_path, |connection| {
        rlive_history::live::remove(connection, site_id, room_id)
    })
}

pub(crate) fn history_clear(database_path: Option<&Path>) -> Result<()> {
    write(database_path, rlive_history::live::clear)
}

pub(crate) fn video_history_list(database_path: Option<&Path>) -> Result<Vec<VideoHistoryItem>> {
    read(database_path, |connection| {
        Ok(rlive_history::video::list(connection)?
            .into_iter()
            .map(VideoHistoryItem::from)
            .collect())
    })
}

pub(crate) fn video_history_remove(
    database_path: Option<&Path>,
    kind: &str,
    oid: &str,
) -> Result<()> {
    write(database_path, |connection| {
        rlive_history::video::remove(connection, kind, oid)
    })
}

pub(crate) fn video_history_clear(database_path: Option<&Path>) -> Result<()> {
    write(database_path, rlive_history::video::clear)
}

pub(crate) fn danmaku_send_history_list_all(
    database_path: Option<&Path>,
) -> Result<Vec<DanmakuSendHistoryItem>> {
    read(database_path, |connection| {
        Ok(rlive_history::danmaku::list_all(connection)?
            .into_iter()
            .map(DanmakuSendHistoryItem::from)
            .collect())
    })
}

pub(crate) fn danmaku_send_history_list(
    database_path: Option<&Path>,
    site_id: &str,
) -> Result<Vec<DanmakuSendHistoryItem>> {
    read(database_path, |connection| {
        Ok(rlive_history::danmaku::list(connection, site_id)?
            .into_iter()
            .map(DanmakuSendHistoryItem::from)
            .collect())
    })
}

pub(crate) fn danmaku_send_history_clear(
    database_path: Option<&Path>,
    site_id: &str,
) -> Result<()> {
    write(database_path, |connection| {
        rlive_history::danmaku::clear(connection, site_id)
    })
}

pub(crate) fn danmaku_send_history_clear_all(database_path: Option<&Path>) -> Result<()> {
    write(database_path, rlive_history::danmaku::clear_all)
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    use rlive_history::test_support::{TempDir, create_database};

    use super::*;

    struct Fixture {
        _directory: TempDir,
        database: PathBuf,
    }

    impl Fixture {
        fn new() -> Self {
            let directory = TempDir::new();
            let database = directory.path().join("rlive.db");
            let connection = create_database(&database).unwrap();
            connection
                .execute_batch(
                    "INSERT INTO history
                       (site_id, room_id, title, user_name, cover, watched_at)
                     VALUES
                       ('bilibili', '1', '直播一', '主播一', '', 10),
                       ('huya', '2', '直播二', '主播二', '', 20);
                     INSERT INTO video_history
                       (kind, oid, title, cover, author, part_title, bvid, cid,
                        ep_id, aid, part_id, progress, duration, watched_at)
                     VALUES
                       ('ugc', 'BV1', '视频一', '', 'UP', '', 'BV1', 7, '', '42', '', 5, 100, 30);
                     INSERT INTO danmaku_send_history
                       (site_id, content, room_id, room_title, room_user_name, sent_at)
                     VALUES ('bilibili', '你好', '1', '直播一', '主播一', 40);",
                )
                .unwrap();
            Self {
                _directory: directory,
                database,
            }
        }

        fn path(&self) -> &Path {
            &self.database
        }
    }

    #[test]
    fn live_history_lists_filters_removes_and_clears_without_touching_other_tables() {
        let fixture = Fixture::new();
        let rows = history_list(Some(fixture.path()), None).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!((&*rows[0].site_id, rows[0].watched_at), ("huya", 20));

        let filtered = history_list(Some(fixture.path()), Some("bilibili")).unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].title, "直播一");

        history_remove(Some(fixture.path()), "bilibili", "1").unwrap();
        assert_eq!(history_list(Some(fixture.path()), None).unwrap().len(), 1);
        history_clear(Some(fixture.path())).unwrap();
        assert!(history_list(Some(fixture.path()), None).unwrap().is_empty());
        assert_eq!(video_history_list(Some(fixture.path())).unwrap().len(), 1);
        assert_eq!(
            danmaku_send_history_list_all(Some(fixture.path()))
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn video_history_lists_removes_and_clears_without_touching_other_tables() {
        let fixture = Fixture::new();
        let rows = video_history_list(Some(fixture.path())).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((&*rows[0].kind, &*rows[0].oid), ("ugc", "BV1"));
        assert_eq!(rows[0].part_id, "");

        video_history_remove(Some(fixture.path()), "ugc", "BV1").unwrap();
        assert!(video_history_list(Some(fixture.path())).unwrap().is_empty());
        assert_eq!(history_list(Some(fixture.path()), None).unwrap().len(), 2);

        video_history_clear(Some(fixture.path())).unwrap();
        assert_eq!(
            danmaku_send_history_list_all(Some(fixture.path()))
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn danmaku_history_lists_and_clears_all_sites() {
        let fixture = Fixture::new();
        let rows = danmaku_send_history_list_all(Some(fixture.path())).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].content, "你好");
        danmaku_send_history_clear_all(Some(fixture.path())).unwrap();
        assert!(
            danmaku_send_history_list_all(Some(fixture.path()))
                .unwrap()
                .is_empty()
        );
        assert_eq!(history_list(Some(fixture.path()), None).unwrap().len(), 2);
        assert_eq!(video_history_list(Some(fixture.path())).unwrap().len(), 1);
    }

    #[test]
    fn writes_reject_a_missing_database_without_creating_it() {
        let directory = TempDir::new();
        let path = directory.path().join("rlive.db");
        let error = history_clear(Some(&path)).unwrap_err();
        assert_eq!(error.code(), "history_database_missing");
        assert!(!path.exists());
    }

    #[test]
    fn the_first_successful_resolution_is_reused_without_rescanning() {
        let first = PathBuf::from("first.db");
        let second = PathBuf::from("second.db");
        let state = DatabaseState::new();
        let calls = Cell::new(0);

        let resolved = resolve_auto_database(&state, || {
            calls.set(calls.get() + 1);
            Ok(first.clone())
        })
        .unwrap();
        assert_eq!(resolved, first);

        let resolved = resolve_auto_database(&state, || {
            calls.set(calls.get() + 1);
            Ok(second)
        })
        .unwrap();
        assert_eq!(resolved, first);
        assert_eq!(calls.get(), 1);
    }

    #[test]
    fn a_pinned_missing_database_never_falls_back_to_another_candidate() {
        let first = TempDir::new();
        let second = TempDir::new();
        let first_database = first.path().join("rlive.db");
        let second_database = second.path().join("rlive.db");
        create_database(&first_database).unwrap();
        create_database(&second_database).unwrap();
        let state = DatabaseState::new();

        let selected = resolve_auto_database(&state, || {
            Ok::<_, rlive_history::HistoryError>(first_database)
        })
        .unwrap();
        std::fs::remove_file(&selected).unwrap();

        let selected_again = resolve_auto_database(&state, || Ok(second_database.clone())).unwrap();
        assert_eq!(selected_again, selected);
        assert_eq!(
            rlive_history::open_existing_read_write(&selected_again)
                .unwrap_err()
                .code(),
            "history_database_missing"
        );
        assert!(second_database.is_file());
    }

    #[test]
    fn creation_is_unavailable_once_a_database_has_been_pinned() {
        let directory = TempDir::new();
        let database = directory.path().join("rlive.db");
        create_database(&database).unwrap();
        let state = DatabaseState::new();
        state.pinned.set(database.clone()).unwrap();
        std::fs::remove_file(&database).unwrap();

        assert_eq!(
            creation_target_with(&state, || Some(PathBuf::from("/tmp/other.db"))),
            None
        );
    }

    #[test]
    fn creation_rejects_a_pinned_database_without_falling_back() {
        let directory = TempDir::new();
        let database = directory.path().join("rlive.db");
        create_database(&database).unwrap();
        let state = DatabaseState::new();
        state.pinned.set(database.clone()).unwrap();
        std::fs::remove_file(&database).unwrap();
        let created = Cell::new(false);

        let error = create_database_with(
            &state,
            &database,
            |_| Ok(database.clone()),
            |_| {
                created.set(true);
                Ok(())
            },
        )
        .unwrap_err();

        assert_eq!(error.code(), "database_creation_pinned");
        assert!(!created.get());
        assert!(!database.exists());
    }

    #[test]
    fn creation_rejects_a_different_path_before_writing() {
        let directory = TempDir::new();
        let target = directory.path().join("expected.db");
        let requested = directory.path().join("other.db");
        let state = DatabaseState::new();
        let created = Cell::new(false);

        let error = create_database_with(
            &state,
            &requested,
            |_| {
                Err(HistoryError::new(
                    "database_creation_path_mismatch",
                    "路径不一致",
                ))
            },
            |_| {
                created.set(true);
                Ok(())
            },
        )
        .unwrap_err();

        assert_eq!(error.code(), "database_creation_path_mismatch");
        assert!(!created.get());
        assert!(!target.exists());
        assert!(!requested.exists());
        assert!(state.pinned().is_none());
    }

    #[test]
    fn creation_pins_the_new_database_only_after_writing() {
        let directory = TempDir::new();
        let target = directory.path().join("rlive.db");
        let state = DatabaseState::new();

        create_database_with(
            &state,
            &target,
            |_| Ok(target.clone()),
            |path| {
                std::fs::write(path, b"created").unwrap();
                Ok(())
            },
        )
        .unwrap();

        assert!(target.is_file());
        assert_eq!(state.pinned(), Some(&target));
    }

    #[test]
    fn explicit_creation_never_writes_after_a_pin_wins() {
        let state = Arc::new(DatabaseState::new());
        let target = PathBuf::from("/tmp/new.db");
        let existing = PathBuf::from("/tmp/existing.db");
        let created = Arc::new(AtomicBool::new(false));

        let guard = state.lock();
        let worker_state = Arc::clone(&state);
        let worker_created = Arc::clone(&created);
        let worker = std::thread::spawn(move || {
            create_database_with(
                &worker_state,
                &target,
                |_| Ok(target.clone()),
                |_| {
                    worker_created.store(true, Ordering::SeqCst);
                    Ok(())
                },
            )
        });

        state.pinned.set(existing).unwrap();
        drop(guard);

        let error = worker.join().unwrap().unwrap_err();
        assert_eq!(error.code(), "database_creation_pinned");
        assert!(!created.load(Ordering::SeqCst));
    }

    #[test]
    fn a_failed_pin_after_publish_is_reported_as_an_error() {
        let state = DatabaseState::new();
        let target = PathBuf::from("/tmp/new.db");
        let existing = PathBuf::from("/tmp/existing.db");

        let error = create_database_with(
            &state,
            &target,
            |_| Ok(target.clone()),
            |_| {
                state.pinned.set(existing.clone()).unwrap();
                Ok(())
            },
        )
        .unwrap_err();

        assert_eq!(error.code(), "database_creation_pinned");
        assert!(error.message().contains(&existing.display().to_string()));
    }
}
