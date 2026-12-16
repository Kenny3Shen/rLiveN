//! `Database` 创建入口在隔离环境中的真实建库验证。
//!
//! 每个用例在子进程里设置 `RLIVE_DB_PATH` / `RLIVE_DATA_DIR`，避免固定路径
//! 缓存、用户 APPDATA 或其他测试进程影响创建判断。

use std::path::{Path, PathBuf};
use std::process::Command;

use rlive_history::test_support::TempDir;
use rlive_native::{Database, History, LiveCaptionPreferences, LiveCaptions, Settings};
use rlive_settings::model::{AppSettings, ProxyMode};

fn in_child() -> bool {
    let name = std::thread::current().name().expect("test name").to_owned();
    std::env::var("RLIVE_DATABASE_TEST_CASE").as_deref() == Ok(name.as_str())
}

fn run_isolated(configure: impl FnOnce(&mut Command)) -> bool {
    if in_child() {
        return false;
    }

    let name = std::thread::current().name().expect("test name").to_owned();
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args(["--exact", &name, "--nocapture"])
        .env("RLIVE_DATABASE_TEST_CASE", &name)
        .env_remove("RLIVE_DB_PATH")
        .env_remove("RLIVE_DATA_DIR")
        .env_remove("APPDATA");
    configure(&mut command);

    let output = command.output().unwrap();
    assert!(
        output.status.success(),
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    true
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Runtime::new().unwrap()
}

fn table_exists(connection: &rusqlite::Connection, table: &str) -> bool {
    connection
        .query_row(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1",
            [table],
            |_| Ok(()),
        )
        .is_ok()
}

fn assert_full_schema(database: &Path) {
    let connection = rlive_history::open_existing_read_write(database).unwrap();
    for table in [
        "history",
        "video_history",
        "danmaku_send_history",
        "danmaku_favorites",
        "settings_kv",
        "cookies",
        "follows",
        "tags",
        "iptv_favorites",
        "iptv_favorite_groups",
        "recording_watch_progress",
        "video_follow_groups",
        "video_follows",
        "bilibili_app_auth",
    ] {
        assert!(
            table_exists(&connection, table),
            "missing table {table} in {}",
            database.display()
        );
    }
}

#[test]
fn creation_uses_the_configured_data_dir_and_pins_the_full_database() {
    let directory = TempDir::new();
    let data_dir = directory.path().join("profile");
    let database = data_dir.join("rlive.db");

    if run_isolated(|command| {
        command.env("RLIVE_DATA_DIR", &data_dir);
    }) {
        assert!(database.is_file());
        assert_full_schema(&database);
        return;
    }

    let data_dir = PathBuf::from(std::env::var_os("RLIVE_DATA_DIR").unwrap());
    let database = data_dir.join("rlive.db");
    let runtime = runtime();
    let target = runtime
        .block_on(Database::creation_target())
        .unwrap()
        .expect("data dir should be available for creation");
    assert_eq!(PathBuf::from(&target), database);

    runtime.block_on(Database::create(target)).unwrap();
    assert!(database.is_file());
    assert_full_schema(&database);
    assert!(
        runtime
            .block_on(Database::creation_target())
            .unwrap()
            .is_none(),
        "a pinned database must not offer another creation target"
    );
    assert!(
        runtime
            .block_on(History::history_list(None))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn live_caption_resources_ready_leaves_missing_database_and_assets_absent() {
    let directory = TempDir::new();
    let data_dir = directory.path().join("profile");
    if run_isolated(|command| {
        command.env("RLIVE_DATA_DIR", &data_dir);
    }) {
        assert!(!data_dir.exists());
        return;
    }

    let data_dir = PathBuf::from(std::env::var_os("RLIVE_DATA_DIR").unwrap());
    assert!(!runtime().block_on(LiveCaptions::resources_ready()).unwrap());
    assert!(!data_dir.exists());
}

#[test]
fn live_caption_preferences_preserve_v9_settings() {
    let directory = TempDir::new();
    let data_dir = directory.path().join("profile");
    let database = data_dir.join("rlive.db");

    if run_isolated(|command| {
        command.env("RLIVE_DATA_DIR", &data_dir);
    }) {
        assert!(database.is_file());
        return;
    }

    let data_dir = PathBuf::from(std::env::var_os("RLIVE_DATA_DIR").unwrap());
    let database = data_dir.join("rlive.db");
    let runtime = runtime();

    let defaults = runtime
        .block_on(Settings::get_live_caption_preferences())
        .unwrap();
    assert_eq!(defaults, LiveCaptionPreferences::default());
    assert!(
        !database.exists(),
        "reading preferences must not create a database"
    );

    runtime
        .block_on(Database::create(database.to_string_lossy().into_owned()))
        .unwrap();
    let version: i64 = rlive_history::open_existing_read_only(&database)
        .unwrap()
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap();
    assert_eq!(version, 9);

    let settings = AppSettings {
        asr_enabled: true,
        asr_model: "xasr".into(),
        asr_provider: "cpu".into(),
        asr_vad_enabled: true,
        asr_punctuation_enabled: true,
        asr_speaker_diarization_enabled: false,
        asr_hotwords: vec!["旧热词".into()],
        asr_window_seconds: 0.5,
        asr_font_size: 28,
        asr_translation_enabled: true,
        asr_translation_from: "ja".into(),
        asr_translation_to: "zh-CN".into(),
        proxy_mode: ProxyMode::Custom,
        proxy: Some("http://127.0.0.1:7890".into()),
        ..AppSettings::default()
    };
    let mut value = serde_json::to_value(&settings).unwrap();
    value["future_setting"] = serde_json::json!({"enabled": true});
    value["asr_future_field"] = serde_json::json!("keep");
    let connection = rlive_history::open_existing_read_write(&database).unwrap();
    connection
        .execute(
            "INSERT INTO settings_kv (key, value) VALUES (?1, ?2)",
            rusqlite::params![rlive_settings::SETTINGS_KEY, value.to_string()],
        )
        .unwrap();
    drop(connection);

    let read = runtime
        .block_on(Settings::get_live_caption_preferences())
        .unwrap();
    assert_eq!(read.model, "xasr");
    assert_eq!(read.provider, "cpu");
    assert_eq!(read.hotwords, vec!["旧热词"]);
    assert_eq!(read.window_seconds, 0.5);
    assert_eq!(read.font_size, 28);
    assert!(read.translation_enabled);
    assert_eq!(read.translation_from, "ja");
    assert_eq!(read.translation_to, "zh-CN");

    let saved = runtime
        .block_on(Settings::set_live_caption_preferences(
            LiveCaptionPreferences {
                model: "whisper".into(),
                provider: "vulkan".into(),
                vad_enabled: false,
                punctuation_enabled: false,
                speaker_enabled: true,
                hotwords: vec![
                    "  Alpha  ".into(),
                    "alpha".into(),
                    "a\nb".into(),
                    "x".repeat(81),
                    "世界".into(),
                ],
                window_seconds: 5.0,
                font_size: 99,
                ..read
            },
        ))
        .unwrap();
    assert_eq!(saved.model, "qwen3");
    assert_eq!(saved.provider, "auto");
    assert!(!saved.vad_enabled);
    assert!(!saved.punctuation_enabled);
    assert!(saved.speaker_enabled);
    assert_eq!(saved.hotwords, vec!["Alpha", "ab", "世界"]);
    assert_eq!(saved.window_seconds, 1.0);
    assert_eq!(saved.font_size, 48);
    assert_eq!(
        runtime
            .block_on(Settings::get_live_caption_preferences())
            .unwrap(),
        saved
    );

    let connection = rlive_history::open_existing_read_only(&database).unwrap();
    let raw: String = connection
        .query_row(
            "SELECT value FROM settings_kv WHERE key = ?1",
            [rlive_settings::SETTINGS_KEY],
            |row| row.get(0),
        )
        .unwrap();
    let value: serde_json::Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(value["asr_enabled"], true);
    assert_eq!(value["asr_translation_enabled"], true);
    assert_eq!(value["asr_translation_from"], "ja");
    assert_eq!(value["asr_translation_to"], "zh-CN");
    assert_eq!(value["proxy_mode"], "custom");
    assert_eq!(value["proxy"], "http://127.0.0.1:7890");
    assert_eq!(value["future_setting"]["enabled"], true);
    assert_eq!(value["asr_future_field"], "keep");
    assert_eq!(value["asr_vad_enabled"], false);
    assert_eq!(value["asr_punctuation_enabled"], false);
    assert_eq!(value["asr_speaker_diarization_enabled"], true);
    assert!(value["asr_hotwords"].is_array());
    assert_eq!(
        value["asr_hotwords"],
        serde_json::json!(["Alpha", "ab", "世界"])
    );
    assert_eq!(value["asr_window_seconds"], 1.0);
    assert_eq!(value["asr_font_size"], 48);
}

#[test]
fn creation_rejects_an_existing_empty_file_without_overwriting_it() {
    let directory = TempDir::new();
    let data_dir = directory.path().join("profile");
    std::fs::create_dir_all(&data_dir).unwrap();
    let database = data_dir.join("rlive.db");
    std::fs::write(&database, []).unwrap();

    if run_isolated(|command| {
        command.env("RLIVE_DATA_DIR", &data_dir);
    }) {
        assert_eq!(std::fs::read(&database).unwrap(), Vec::<u8>::new());
        return;
    }

    let data_dir = PathBuf::from(std::env::var_os("RLIVE_DATA_DIR").unwrap());
    let database = data_dir.join("rlive.db");
    let runtime = runtime();
    assert!(
        runtime
            .block_on(Database::creation_target())
            .unwrap()
            .is_none(),
        "an existing empty file must block creation"
    );
    let error = runtime
        .block_on(Database::create(database.to_string_lossy().into_owned()))
        .unwrap_err();
    assert!(
        error.contains("database_creation_unavailable"),
        "unexpected error: {error}"
    );
    assert_eq!(std::fs::read(&database).unwrap(), Vec::<u8>::new());
}

#[test]
fn creation_via_db_path_creates_a_missing_absolute_parent() {
    let directory = TempDir::new();
    let database = directory.path().join("missing/parent/rlive.db");

    if run_isolated(|command| {
        command.env("RLIVE_DB_PATH", &database);
    }) {
        assert!(database.is_file());
        assert_full_schema(&database);
        return;
    }

    let database = PathBuf::from(std::env::var_os("RLIVE_DB_PATH").unwrap());
    let runtime = runtime();
    let target = runtime
        .block_on(Database::creation_target())
        .unwrap()
        .expect("a missing absolute parent should be creatable");
    assert_eq!(PathBuf::from(&target), database);

    runtime.block_on(Database::create(target)).unwrap();
    assert!(database.is_file());
    assert_full_schema(&database);
}

#[test]
fn creation_rejects_a_candidate_with_a_stale_sidecar() {
    let directory = TempDir::new();
    let database = directory.path().join("rlive.db");
    let sidecar = directory.path().join("rlive.db-wal");
    std::fs::write(&sidecar, b"stale wal").unwrap();

    if run_isolated(|command| {
        command.env("RLIVE_DB_PATH", &database);
    }) {
        assert!(!database.exists());
        assert_eq!(std::fs::read(&sidecar).unwrap(), b"stale wal");
        return;
    }

    let database = PathBuf::from(std::env::var_os("RLIVE_DB_PATH").unwrap());
    let sidecar = PathBuf::from(format!("{}-wal", database.display()));
    let runtime = runtime();
    assert!(
        runtime
            .block_on(Database::creation_target())
            .unwrap()
            .is_none(),
        "a stale sidecar must block creation"
    );
    let error = runtime
        .block_on(Database::create(database.to_string_lossy().into_owned()))
        .unwrap_err();
    assert!(
        error.contains("database_creation_unavailable"),
        "unexpected error: {error}"
    );
    assert!(!database.exists());
    assert_eq!(std::fs::read(&sidecar).unwrap(), b"stale wal");
}

#[test]
fn creation_rejects_a_path_that_does_not_match_the_recomputed_target() {
    let directory = TempDir::new();
    let data_dir = directory.path().join("profile");
    let expected = data_dir.join("rlive.db");
    let other = directory.path().join("other.db");

    if run_isolated(|command| {
        command.env("RLIVE_DATA_DIR", &data_dir);
    }) {
        assert!(!expected.exists());
        assert!(!other.exists());
        return;
    }

    let data_dir = PathBuf::from(std::env::var_os("RLIVE_DATA_DIR").unwrap());
    let expected = data_dir.join("rlive.db");
    let other = data_dir.parent().unwrap().join("other.db");
    let runtime = runtime();
    let target = runtime
        .block_on(Database::creation_target())
        .unwrap()
        .expect("missing data dir should be available for creation");
    assert_eq!(PathBuf::from(&target), expected);

    let mismatch = runtime
        .block_on(Database::create(other.to_string_lossy().into_owned()))
        .unwrap_err();
    assert!(
        mismatch.contains("database_creation_path_mismatch"),
        "unexpected error: {mismatch}"
    );

    let invalid = runtime
        .block_on(Database::create("relative.db".into()))
        .unwrap_err();
    assert!(
        invalid.contains("database_creation_path_invalid"),
        "unexpected error: {invalid}"
    );

    assert!(!expected.exists());
    assert!(!other.exists());
}

#[cfg(windows)]
fn create_legacy_database(path: &Path) {
    let connection = rlive_db_schema::open(path).unwrap();
    connection
        .execute(
            "INSERT INTO history
             (site_id, room_id, title, user_name, cover, watched_at)
             VALUES ('bilibili', 'sample-room', '旧版记录', '旧版主播', '', 1)",
            [],
        )
        .unwrap();
    drop(connection);
}

#[cfg(windows)]
fn run_with_legacy_database(directory: &TempDir, configure: impl FnOnce(&mut Command)) -> bool {
    run_isolated(|command| {
        let root = directory.path();
        let app_data = root.join("roaming");
        std::fs::create_dir_all(app_data.join("rlive")).unwrap();
        create_legacy_database(&app_data.join("rlive/rlive.db"));
        command
            .env("APPDATA", app_data)
            .env("LOCALAPPDATA", root.join("local"))
            .env("ProgramFiles", root.join("programs"));
        configure(command);
    })
}

#[cfg(windows)]
#[test]
fn first_automatic_access_migrates_the_legacy_database_once() {
    let directory = TempDir::new();
    if run_with_legacy_database(&directory, |_| {}) {
        assert_full_schema(&directory.path().join("roaming/rliven/rlive.db"));
        return;
    }

    let app_data = PathBuf::from(std::env::var_os("APPDATA").unwrap());
    let legacy = app_data.join("rlive/rlive.db");
    let target = app_data.join("rliven/rlive.db");
    assert!(!target.exists());
    let runtime = runtime();
    let migrated = runtime.block_on(History::history_list(None)).unwrap();
    assert_eq!(migrated.len(), 1);
    assert_eq!(migrated[0].site_id, "bilibili");
    assert_eq!(migrated[0].room_id, "sample-room");
    assert_eq!(migrated[0].title, "旧版记录");
    assert_eq!(migrated[0].user_name, "旧版主播");
    assert!(target.is_file());
    assert!(legacy.is_file());

    rlive_history::open_existing_read_write(&target)
        .unwrap()
        .execute("UPDATE history SET title = '新版记录'", [])
        .unwrap();
    let again = runtime.block_on(History::history_list(None)).unwrap();
    assert_eq!(again[0].title, "新版记录");
    let legacy_title: String = rlive_history::open_existing_read_only(&legacy)
        .unwrap()
        .query_row("SELECT title FROM history", [], |row| row.get(0))
        .unwrap();
    assert_eq!(legacy_title, "旧版记录");
}

#[cfg(windows)]
#[test]
fn incompatible_legacy_database_blocks_empty_creation_and_allows_retry() {
    let directory = TempDir::new();
    if run_with_legacy_database(&directory, |_| {}) {
        return;
    }
    let app_data = PathBuf::from(std::env::var_os("APPDATA").unwrap());
    let legacy = app_data.join("rlive/rlive.db");
    let target = app_data.join("rliven/rlive.db");
    let old = rusqlite::Connection::open(&legacy).unwrap();
    old.pragma_update(None, "user_version", 8).unwrap();
    let runtime = runtime();
    let error = runtime.block_on(History::history_list(None)).unwrap_err();
    assert!(error.contains("database_migration_failed"));
    assert!(
        runtime
            .block_on(Database::creation_target())
            .unwrap()
            .is_none()
    );
    assert!(!target.exists());
    old.pragma_update(None, "user_version", 9).unwrap();
    let history = runtime.block_on(History::history_list(None)).unwrap();
    assert_eq!(history[0].room_id, "sample-room");
    assert!(target.is_file());
}

#[cfg(windows)]
#[test]
fn explicit_data_directory_does_not_migrate_an_automatic_legacy_database() {
    let directory = TempDir::new();
    let isolated = directory.path().join("isolated");

    if run_with_legacy_database(&directory, |command| {
        command.env("RLIVE_DATA_DIR", &isolated);
    }) {
        assert!(!isolated.exists());
        assert!(!directory.path().join("roaming/rliven").exists());
        return;
    }

    let error = runtime().block_on(History::history_list(None)).unwrap_err();
    assert!(
        error.contains("history_database_missing"),
        "unexpected error: {error}"
    );
}
