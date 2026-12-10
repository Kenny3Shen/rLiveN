//! `AnchorFollows` 通过共享数据库边界的往返验证。
//!
//! fixture 复用 `rlive_follow::SCHEMA` 中的旧版 follows DDL，并在测试中显式
//! 创建数据库；桥本身仍只打开已有库，不创建或修复表。

use std::path::{Path, PathBuf};

use rlive_history::test_support::{TempDir, create_database};
use rlive_native::AnchorFollows;
use rusqlite::{Connection, params};

fn run_in_isolated_profile(setup: impl FnOnce(&Path)) -> bool {
    let current = std::thread::current();
    let name = current.name().expect("test name");
    if std::env::var("RLIVE_ANCHOR_FOLLOWS_TEST_CASE").as_deref() == Ok(name) {
        return false;
    }

    let directory = TempDir::new();
    let path = directory.path().join("rlive.db");
    setup(&path);

    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", name, "--nocapture"])
        .env("RLIVE_ANCHOR_FOLLOWS_TEST_CASE", name)
        .env("RLIVE_DB_PATH", &path)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    true
}

fn initialize_follow_database(path: &Path) -> Connection {
    let connection = create_database(path).unwrap();
    connection.execute_batch(rlive_follow::SCHEMA).unwrap();
    connection
}

fn database_path() -> PathBuf {
    PathBuf::from(std::env::var_os("RLIVE_DB_PATH").unwrap())
}

#[test]
fn anchor_follows_round_trips_on_a_fresh_initialized_database() {
    if run_in_isolated_profile(|path| {
        initialize_follow_database(path);
    }) {
        return;
    }

    let runtime = tokio::runtime::Runtime::new().unwrap();
    assert!(runtime.block_on(AnchorFollows::list()).unwrap().is_empty());

    runtime
        .block_on(AnchorFollows::add(
            " bilibili ".into(),
            " 42 ".into(),
            "主播".into(),
            Some(" https://i0.hdslb.com/face.jpg ".into()),
            None,
        ))
        .unwrap();
    let follows = runtime.block_on(AnchorFollows::list()).unwrap();
    assert_eq!(follows.len(), 1);
    assert_eq!(follows[0].site_id, "bilibili");
    assert_eq!(follows[0].room_id, "42");
    assert_eq!(follows[0].user_name, "主播");
    assert_eq!(follows[0].face, "https://i0.hdslb.com/face.jpg");

    runtime
        .block_on(AnchorFollows::add(
            "bilibili".into(),
            "42".into(),
            "不应覆盖".into(),
            None,
            None,
        ))
        .unwrap();
    let follows = runtime.block_on(AnchorFollows::list()).unwrap();
    assert_eq!(follows.len(), 1);
    assert_eq!(follows[0].user_name, "主播");

    runtime
        .block_on(AnchorFollows::remove("bilibili".into(), "42".into()))
        .unwrap();
    assert!(runtime.block_on(AnchorFollows::list()).unwrap().is_empty());
}

#[test]
fn anchor_follows_preserves_an_existing_legacy_configuration() {
    if run_in_isolated_profile(|path| {
        let connection = initialize_follow_database(path);
        connection
            .execute(
                "INSERT INTO follows
                   (site_id, room_id, user_name, face, tag_ids, auto_record,
                    live_status, live_started_at, updated_at)
                 VALUES ('bilibili', '42', '旧主播', 'legacy-face', ?1, 1, 1, 77, 10)",
                params![r#"["keep"]"#],
            )
            .unwrap();
    }) {
        return;
    }

    let runtime = tokio::runtime::Runtime::new().unwrap();
    runtime
        .block_on(AnchorFollows::add(
            "bilibili".into(),
            "42".into(),
            "新名字".into(),
            Some("new-face".into()),
            None,
        ))
        .unwrap();

    let follows = runtime.block_on(AnchorFollows::list()).unwrap();
    assert_eq!(follows.len(), 1);
    assert_eq!(follows[0].user_name, "旧主播");

    let database = Connection::open(database_path()).unwrap();
    let stored: (String, String, String, bool, Option<i32>, Option<i64>, i64) = database
        .query_row(
            "SELECT user_name, face, tag_ids, auto_record, live_status,
                    live_started_at, updated_at
             FROM follows WHERE site_id = 'bilibili' AND room_id = '42'",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(stored.0, "旧主播");
    assert_eq!(stored.1, "legacy-face");
    assert_eq!(stored.2, r#"["keep"]"#);
    assert!(stored.3);
    assert_eq!(stored.4, Some(1));
    assert_eq!(stored.5, Some(77));
    assert_eq!(stored.6, 10);
}

#[test]
fn anchor_follows_manages_tags_without_touching_other_follow_fields() {
    if run_in_isolated_profile(|path| {
        let connection = initialize_follow_database(path);
        connection
            .execute(
                "INSERT INTO follows
                   (site_id, room_id, user_name, face, tag_ids, auto_record,
                    live_status, live_started_at, updated_at)
                 VALUES ('bilibili', '42', '旧主播', 'legacy-face', '[]', 1, 1, 77, 10)",
                [],
            )
            .unwrap();
    }) {
        return;
    }

    let runtime = tokio::runtime::Runtime::new().unwrap();
    let first = runtime
        .block_on(AnchorFollows::save_tag(" 收藏 ".into(), None))
        .unwrap();
    let second = runtime
        .block_on(AnchorFollows::save_tag("稍后看".into(), None))
        .unwrap();
    assert_eq!(first.name, "收藏");
    assert_eq!(
        runtime.block_on(AnchorFollows::list_tags()).unwrap(),
        [first.clone(), second.clone()]
    );

    runtime
        .block_on(AnchorFollows::set_tags(
            " bilibili ".into(),
            " 42 ".into(),
            vec![
                first.id.clone(),
                second.id.clone(),
                first.id.clone(),
                second.id.clone(),
            ],
        ))
        .unwrap();
    let follows = runtime.block_on(AnchorFollows::list()).unwrap();
    assert_eq!(follows.len(), 1);
    assert_eq!(follows[0].tag_ids, [first.id.clone(), second.id.clone()]);

    let database = Connection::open(database_path()).unwrap();
    let stored: (String, String, bool, Option<i32>, Option<i64>, i64) = database
        .query_row(
            "SELECT user_name, face, auto_record, live_status, live_started_at, updated_at
             FROM follows WHERE site_id = 'bilibili' AND room_id = '42'",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(stored.0, "旧主播");
    assert_eq!(stored.1, "legacy-face");
    assert!(stored.2);
    assert_eq!(stored.3, Some(1));
    assert_eq!(stored.4, Some(77));
    assert_eq!(stored.5, 10);

    let error = runtime
        .block_on(AnchorFollows::set_tags(
            "bilibili".into(),
            "42".into(),
            vec![first.id.clone(), "missing".into()],
        ))
        .unwrap_err();
    assert!(error.contains("not_found"), "unexpected error: {error}");
    let follows = runtime.block_on(AnchorFollows::list()).unwrap();
    assert_eq!(follows[0].tag_ids, [first.id.clone(), second.id.clone()]);

    let renamed = runtime
        .block_on(AnchorFollows::save_tag(
            " 已改名 ".into(),
            Some(first.id.clone()),
        ))
        .unwrap();
    assert_eq!(renamed.id, first.id);
    assert_eq!(renamed.name, "已改名");

    runtime
        .block_on(AnchorFollows::remove_tag(first.id.clone()))
        .unwrap();
    assert_eq!(
        runtime.block_on(AnchorFollows::list_tags()).unwrap(),
        [second.clone()]
    );
    let follows = runtime.block_on(AnchorFollows::list()).unwrap();
    assert_eq!(follows[0].tag_ids, [second.id]);
}

#[test]
fn anchor_follows_does_not_resurrect_a_deleted_tag_during_rename() {
    if run_in_isolated_profile(|path| {
        initialize_follow_database(path);
    }) {
        return;
    }

    let runtime = tokio::runtime::Runtime::new().unwrap();
    let tag = runtime
        .block_on(AnchorFollows::save_tag("收藏".into(), None))
        .unwrap();
    runtime
        .block_on(AnchorFollows::remove_tag(tag.id.clone()))
        .unwrap();
    assert!(
        runtime
            .block_on(AnchorFollows::list_tags())
            .unwrap()
            .is_empty()
    );

    let error = runtime
        .block_on(AnchorFollows::save_tag("复活".into(), Some(tag.id)))
        .unwrap_err();
    assert!(error.contains("not_found"), "unexpected error: {error}");
    assert!(
        runtime
            .block_on(AnchorFollows::list_tags())
            .unwrap()
            .is_empty()
    );
}
