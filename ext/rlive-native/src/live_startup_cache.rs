use std::fs;
use std::io::Write;
use std::path::Path;
use std::time::Duration;

use rlive_live::models::live::{RoomListPage, SiteId};
use rusqlite::Connection;

const CACHE_FILE: &str = "public-live-home.json";
const MAX_AGE: Duration = Duration::from_secs(15 * 60);
const MAX_BYTES: u64 = 256 * 1024;

#[cfg(target_os = "android")]
pub(crate) fn directory() -> Result<std::path::PathBuf, String> {
    crate::app_storage::cache_directory().map(Path::to_path_buf)
}

#[cfg(windows)]
pub(crate) fn directory() -> Result<std::path::PathBuf, String> {
    crate::native_cache_directory("cache", "nsh-cache")
}

#[cfg(any(target_os = "android", windows))]
pub(crate) fn save_background(rooms: RoomListPage) {
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static LATEST: AtomicUsize = AtomicUsize::new(0);
    static WRITER: Mutex<()> = Mutex::new(());
    let generation = LATEST.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
    tokio::task::spawn_blocking(move || {
        let _guard = WRITER.lock().unwrap_or_else(|error| error.into_inner());
        if generation == LATEST.load(Ordering::Relaxed)
            && let Ok(path) = directory()
        {
            let _ = save(&path, &rooms);
        }
    });
}

fn save(directory: &Path, rooms: &RoomListPage) -> std::io::Result<()> {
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

pub(crate) fn allows_public_bilibili(connection: &Connection) -> rlive_history::Result<bool> {
    Ok(!connection.table_exists(Some("main"), "bilibili_app_auth")?
        || connection.query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM bilibili_app_auth)",
            [],
            |row| row.get::<_, bool>(0),
        )?)
}

pub(crate) fn load(
    directory: &Path,
    site_id: &str,
    allows_bilibili: impl FnOnce() -> bool,
) -> Option<RoomListPage> {
    let path = directory.join(CACHE_FILE);
    let file = fs::File::open(path).ok()?;
    let metadata = file.metadata().ok()?;
    if metadata.len() > MAX_BYTES || metadata.modified().ok()?.elapsed().ok()? >= MAX_AGE {
        return None;
    }
    let site = SiteId::from_str_loose(site_id)?;
    if site == SiteId::Bilibili && !allows_bilibili() {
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
        let cached = |site| {
            load(&directory, site, || {
                allows_public_bilibili(&connection).unwrap()
            })
        };
        assert!(load(&directory, "bilibili", || panic!("未命中不应打开数据库")).is_none());
        assert!(!directory.exists());
        let page: RoomListPage = serde_json::from_value(serde_json::json!({
            "items": [{"site_id":"bilibili", "room_id":"1", "title":"测试", "online":3,
                "user_name":"主播", "cover":""}], "has_more":true
        }))
        .unwrap();
        save(&directory, &page).unwrap();
        let path = directory.join(CACHE_FILE);
        let set_age = |age| {
            fs::File::open(&path)
                .unwrap()
                .set_modified(SystemTime::now() - age)
                .unwrap();
        };
        assert_eq!(cached("bilibili").unwrap().items[0].room_id, "1");
        set_age(Duration::from_secs(90));
        assert!(cached("bilibili").is_some());
        assert!(cached("huya").is_none());
        connection
            .execute_batch("CREATE TABLE bilibili_app_auth AS SELECT 1 AS singleton")
            .unwrap();
        assert!(cached("bilibili").is_none());
        connection
            .execute_batch("DELETE FROM bilibili_app_auth")
            .unwrap();
        set_age(MAX_AGE);
        assert!(cached("bilibili").is_none());
        fs::File::open(&path)
            .unwrap()
            .set_modified(SystemTime::now() + MAX_AGE)
            .unwrap();
        assert!(cached("bilibili").is_none());
        fs::write(&path, vec![0; MAX_BYTES as usize + 1]).unwrap();
        assert!(load(&directory, "bilibili", || panic!("超限不应打开数据库")).is_none());
        fs::write(path, b"{").unwrap();
        assert!(cached("bilibili").is_none());
    }
}
