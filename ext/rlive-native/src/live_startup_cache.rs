use std::fs;
use std::io::Write;
use std::path::Path;
use std::time::Duration;

use rlive_live::models::live::{RoomListPage, SiteId};
use rusqlite::Connection;

const CACHE_FILE: &str = "public-live-home.json";
const MAX_AGE: Duration = Duration::from_secs(60);
const MAX_BYTES: u64 = 256 * 1024;

#[cfg(target_os = "android")]
pub(crate) fn directory() -> Result<std::path::PathBuf, String> {
    crate::app_storage::cache_directory().map(Path::to_path_buf)
}

#[cfg(windows)]
pub(crate) fn directory() -> Result<std::path::PathBuf, String> {
    crate::native_cache_directory("cache", "nsh-cache")
}

pub(crate) fn save(directory: &Path, rooms: &RoomListPage) -> std::io::Result<()> {
    let path = directory.join(CACHE_FILE);
    let data = serde_json::to_vec(rooms)?;
    if rooms.items.is_empty() || data.len() as u64 > MAX_BYTES {
        return fs::remove_file(path);
    }
    fs::create_dir_all(directory)?;
    let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
    temporary.write_all(&data)?;
    temporary.persist(path)?;
    Ok(())
}

pub(crate) fn load(
    directory: &Path,
    connection: &Connection,
    site_id: &str,
) -> Option<RoomListPage> {
    let path = directory.join(CACHE_FILE);
    let file = fs::File::open(path).ok()?;
    let metadata = file.metadata().ok()?;
    if metadata.len() > MAX_BYTES || metadata.modified().ok()?.elapsed().ok()? >= MAX_AGE {
        return None;
    }
    let site = SiteId::from_str_loose(site_id)?;
    if site == SiteId::Bilibili
        && connection
            .table_exists(Some("main"), "bilibili_app_auth")
            .ok()?
        && connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM bilibili_app_auth)",
                [],
                |row| row.get::<_, bool>(0),
            )
            .ok()?
    {
        return None;
    }
    let page: RoomListPage = serde_json::from_reader(std::io::BufReader::new(file)).ok()?;
    if page.items.is_empty() || page.items.iter().any(|room| room.site_id != site) {
        return None;
    }
    Some(page)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::SystemTime;

    #[test]
    fn only_recent_matching_public_rooms_are_reused() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("nsh-cache");
        let connection = Connection::open_in_memory().unwrap();
        let cached = |site| load(&directory, &connection, site);
        assert!(cached("bilibili").is_none());
        assert!(!directory.exists());
        let page: RoomListPage = serde_json::from_value(serde_json::json!({
            "items": [{"site_id":"bilibili", "room_id":"1", "title":"测试", "online":3,
                "user_name":"主播", "cover":""}], "has_more":true
        }))
        .unwrap();
        save(&directory, &page).unwrap();
        assert_eq!(cached("bilibili").unwrap().items[0].room_id, "1");
        assert!(cached("huya").is_none());
        connection
            .execute_batch("CREATE TABLE bilibili_app_auth AS SELECT 1 AS singleton")
            .unwrap();
        assert!(cached("bilibili").is_none());
        connection
            .execute_batch("DELETE FROM bilibili_app_auth")
            .unwrap();
        let path = directory.join(CACHE_FILE);
        fs::File::open(&path)
            .unwrap()
            .set_modified(SystemTime::now() - MAX_AGE)
            .unwrap();
        assert!(cached("bilibili").is_none());
        fs::write(path, b"{").unwrap();
        assert!(cached("bilibili").is_none());
    }
}
