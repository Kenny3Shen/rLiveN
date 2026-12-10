//! 收藏桥通过共享数据库边界的往返验证。

use std::collections::HashMap;
use std::path::PathBuf;

use rlive_history::test_support::{TempDir, create_database};
use rlive_iptv_native::{Iptv, IptvChannel, PlaybackProtocol};
use rusqlite::Connection;
use serde_json::json;
use uuid::Uuid;

fn run_in_isolated_profile() -> bool {
    let current = std::thread::current();
    let name = current.name().expect("test name");
    if std::env::var("RLIVE_FAVORITES_TEST_CASE").as_deref() == Ok(name) {
        return false;
    }

    let directory = TempDir::new();
    let path = directory.path().join("rlive.db");
    let database = create_database(&path).unwrap();
    database
        .execute_batch(rlive_iptv::favorites::SCHEMA)
        .unwrap();
    database
        .execute(
            "INSERT INTO iptv_favorites
               (source_id, channel_url, channel_id, name, group_name,
                favorite_group_id, logo, protocol, headers, updated_at)
             VALUES
               ('chinese', 'https://media.example/legacy.m3u8', 'legacy-1',
                '旧收藏频道', '新闻', NULL, NULL, NULL, ?1, 10)",
            [json!({
                "User-Agent": "LegacyAgent",
                "Referer": "https://portal.example/watch",
                "Cookie": "not-forwarded",
            })
            .to_string()],
        )
        .unwrap();
    drop(database);

    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", name, "--nocapture"])
        .env("RLIVE_FAVORITES_TEST_CASE", name)
        .env("RLIVE_DB_PATH", path)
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

fn channel(
    id: &str,
    name: &str,
    url: &str,
    protocol: PlaybackProtocol,
    user_agent: Option<&str>,
    referer: Option<&str>,
) -> IptvChannel {
    IptvChannel {
        id: id.into(),
        name: name.into(),
        group: "新闻".into(),
        url: url.into(),
        logo: Some("https://media.example/logo.png".into()),
        protocol,
        user_agent: user_agent.map(Into::into),
        referer: referer.map(Into::into),
    }
}

#[test]
fn favorites_round_trip_through_the_shared_database_boundary() {
    if run_in_isolated_profile() {
        return;
    }

    let path = PathBuf::from(std::env::var_os("RLIVE_DB_PATH").unwrap());
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let legacy_url = "https://media.example/legacy.m3u8";

    let legacy = runtime
        .block_on(Iptv::list_favorites("chinese".into()))
        .unwrap();
    assert_eq!(legacy.len(), 1);
    assert_eq!(legacy[0].id, "legacy-1");
    assert_eq!(legacy[0].protocol, PlaybackProtocol::Hls);
    assert_eq!(legacy[0].user_agent.as_deref(), Some("LegacyAgent"));
    assert_eq!(
        legacy[0].referer.as_deref(),
        Some("https://portal.example/watch")
    );

    let database = Connection::open(&path).unwrap();
    let stored_protocol: Option<String> = database
        .query_row(
            "SELECT protocol FROM iptv_favorites WHERE channel_url = ?1",
            [legacy_url],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored_protocol, None);

    let updated = channel(
        "legacy-1",
        "更新后的旧收藏",
        legacy_url,
        PlaybackProtocol::Native,
        Some("BridgeAgent"),
        None,
    );
    runtime
        .block_on(Iptv::add_favorite(" chinese ".into(), updated))
        .unwrap();

    let rows = runtime
        .block_on(Iptv::list_favorites("chinese".into()))
        .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].name, "更新后的旧收藏");
    assert_eq!(rows[0].protocol, PlaybackProtocol::Native);
    assert_eq!(rows[0].user_agent.as_deref(), Some("BridgeAgent"));
    assert!(rows[0].referer.is_none());

    let (protocol, raw_headers): (Option<String>, String) = database
        .query_row(
            "SELECT protocol, headers FROM iptv_favorites WHERE channel_url = ?1",
            [legacy_url],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(protocol.as_deref(), Some("native"));
    let headers: HashMap<String, String> = serde_json::from_str(&raw_headers).unwrap();
    assert_eq!(
        headers,
        HashMap::from([("user-agent".to_string(), "BridgeAgent".to_string())])
    );

    let second_url = "https://media.example/second.m3u8";
    let second = channel(
        "second-1",
        "第二条收藏",
        second_url,
        PlaybackProtocol::Hls,
        Some("SecondAgent"),
        Some("https://portal.example/second"),
    );
    runtime
        .block_on(Iptv::add_favorite("chinese".into(), second))
        .unwrap();
    assert_eq!(
        runtime
            .block_on(Iptv::list_favorites("chinese".into()))
            .unwrap()
            .len(),
        2
    );

    runtime
        .block_on(Iptv::remove_favorite("chinese".into(), second_url.into()))
        .unwrap();
    let rows = runtime
        .block_on(Iptv::list_favorites("chinese".into()))
        .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].url, legacy_url);
}

#[test]
fn favorite_library_keeps_sources_separate_and_preserves_ungrouped_favorites() {
    if run_in_isolated_profile() {
        return;
    }

    let runtime = tokio::runtime::Runtime::new().unwrap();
    let legacy_url = "https://media.example/legacy.m3u8";

    runtime
        .block_on(Iptv::add_favorite(
            "global".into(),
            channel(
                "global-1",
                "同一地址的其他来源",
                legacy_url,
                PlaybackProtocol::Hls,
                None,
                None,
            ),
        ))
        .unwrap();

    let library = runtime.block_on(Iptv::list_favorite_library()).unwrap();
    assert_eq!(library.favorites.len(), 2);
    assert!(library.groups.is_empty());
    let chinese = library
        .favorites
        .iter()
        .find(|favorite| favorite.source_id == "chinese")
        .unwrap();
    let global = library
        .favorites
        .iter()
        .find(|favorite| favorite.source_id == "global")
        .unwrap();
    assert_eq!(chinese.channel.url, legacy_url);
    assert_eq!(global.channel.url, legacy_url);
    assert_eq!(chinese.favorite_group_id, None);
    assert_eq!(global.favorite_group_id, None);

    let group = runtime
        .block_on(Iptv::save_favorite_group(" 新闻 ".into(), None))
        .unwrap();
    assert_eq!(group.name, "新闻");
    let uuid = Uuid::parse_str(&group.id).unwrap();
    assert_eq!(uuid.get_version_num(), 4);

    let renamed = runtime
        .block_on(Iptv::save_favorite_group(
            "要闻".into(),
            Some(group.id.clone()),
        ))
        .unwrap();
    assert_eq!(renamed.id, group.id);
    assert_eq!(renamed.name, "要闻");

    runtime
        .block_on(Iptv::set_favorite_group(
            "chinese".into(),
            legacy_url.into(),
            Some(group.id.clone()),
        ))
        .unwrap();
    let library = runtime.block_on(Iptv::list_favorite_library()).unwrap();
    assert_eq!(library.groups.len(), 1);
    let chinese = library
        .favorites
        .iter()
        .find(|favorite| favorite.source_id == "chinese")
        .unwrap();
    let global = library
        .favorites
        .iter()
        .find(|favorite| favorite.source_id == "global")
        .unwrap();
    assert_eq!(
        chinese.favorite_group_id.as_deref(),
        Some(group.id.as_str())
    );
    assert_eq!(global.favorite_group_id, None);

    runtime
        .block_on(Iptv::set_favorite_group(
            "chinese".into(),
            legacy_url.into(),
            None,
        ))
        .unwrap();
    let ungrouped = runtime.block_on(Iptv::list_favorite_library()).unwrap();
    let chinese = ungrouped
        .favorites
        .iter()
        .find(|favorite| favorite.source_id == "chinese")
        .unwrap();
    assert_eq!(chinese.favorite_group_id, None);

    runtime
        .block_on(Iptv::set_favorite_group(
            "chinese".into(),
            legacy_url.into(),
            Some(group.id.clone()),
        ))
        .unwrap();
    runtime
        .block_on(Iptv::remove_favorite_group(group.id.clone()))
        .unwrap();
    let library = runtime.block_on(Iptv::list_favorite_library()).unwrap();
    assert!(library.groups.is_empty());
    assert_eq!(library.favorites.len(), 2);
    let chinese = library
        .favorites
        .iter()
        .find(|favorite| favorite.source_id == "chinese")
        .unwrap();
    assert_eq!(chinese.favorite_group_id, None);
    assert_eq!(chinese.channel.url, legacy_url);
    assert!(
        library
            .favorites
            .iter()
            .any(|favorite| favorite.source_id == "global")
    );
}
