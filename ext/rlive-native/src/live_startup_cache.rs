use std::fs;
use std::io::Write;
use std::path::Path;
use std::time::Duration;

use rlive_live::models::live::{RoomListPage, SiteId};
use rusqlite::Connection;

const MAX_AGE: Duration = Duration::from_secs(15 * 60);
const MAX_BYTES: u64 = 256 * 1024;

fn cache_path(directory: &Path, site: &SiteId) -> std::path::PathBuf {
    directory.join(format!("public-live-home-{}.json", site.as_str()))
}

#[cfg(target_os = "android")]
pub(crate) fn directory() -> Result<std::path::PathBuf, String> {
    crate::app_storage::cache_directory().map(Path::to_path_buf)
}

#[cfg(windows)]
pub(crate) fn directory() -> Result<std::path::PathBuf, String> {
    crate::native_cache_directory("cache", "nsh-cache")
}

pub(crate) fn save_background(
    directory: std::path::PathBuf,
    site: SiteId,
    rooms: RoomListPage,
) -> tokio::task::JoinHandle<()> {
    use std::collections::HashMap;
    use std::sync::{LazyLock, Mutex};

    static PENDING: LazyLock<Mutex<HashMap<&'static str, RoomListPage>>> =
        LazyLock::new(|| Mutex::new(HashMap::new()));
    static WRITER: Mutex<()> = Mutex::new(());
    PENDING
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .insert(site.as_str(), rooms);
    tokio::task::spawn_blocking(move || {
        let _guard = WRITER.lock().unwrap_or_else(|error| error.into_inner());
        let pending = PENDING
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(site.as_str());
        if let Some(rooms) = pending {
            let _ = save(&directory, &site, &rooms);
        }
    })
}

fn save(directory: &Path, site: &SiteId, rooms: &RoomListPage) -> std::io::Result<()> {
    if rooms.items.iter().any(|room| room.site_id != *site) {
        return Ok(());
    }
    let path = cache_path(directory, site);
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
    let site = SiteId::from_str_loose(site_id)?;
    let path = cache_path(directory, &site);
    let file = fs::File::open(path).ok()?;
    let metadata = file.metadata().ok()?;
    if metadata.len() > MAX_BYTES || metadata.modified().ok()?.elapsed().ok()? >= MAX_AGE {
        return None;
    }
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

    #[tokio::test]
    async fn only_recent_matching_public_rooms_are_reused() {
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
        save(&directory, &SiteId::Bilibili, &page).unwrap();
        let path = cache_path(&directory, &SiteId::Bilibili);
        let set_age = |age| {
            fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(SystemTime::now() - age)
                .unwrap();
        };
        assert_eq!(cached("bilibili").unwrap().items[0].room_id, "1");
        set_age(Duration::from_secs(90));
        assert!(cached("bilibili").is_some());
        assert!(cached("huya").is_none());
        let mut huya = page.clone();
        huya.items[0].site_id = SiteId::Huya;
        huya.items[0].room_id = "2".into();
        let first = save_background(directory.clone(), SiteId::Huya, huya.clone());
        let second = save_background(directory.clone(), SiteId::Bilibili, page.clone());
        huya.items[0].room_id = "3".into();
        let latest = save_background(directory.clone(), SiteId::Huya, huya);
        first.await.unwrap();
        second.await.unwrap();
        latest.await.unwrap();
        assert_eq!(cached("huya").unwrap().items[0].room_id, "3");
        assert_eq!(cached("bilibili").unwrap().items[0].room_id, "1");
        save(&directory, &SiteId::Huya, &RoomListPage::empty()).unwrap();
        assert!(cached("huya").is_none());
        assert!(cached("bilibili").is_some());
        fs::copy(&path, cache_path(&directory, &SiteId::Huya)).unwrap();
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
        fs::File::options()
            .write(true)
            .open(&path)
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
