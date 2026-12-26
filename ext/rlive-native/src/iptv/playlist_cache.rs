use std::collections::HashMap;
use std::fs;
use std::io::{BufReader, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use rlive_iptv::IptvChannel;
use rlive_settings::proxy::ProxyRoute;
use sha2::{Digest, Sha256};

const FRESH_FOR: Duration = Duration::from_secs(24 * 60 * 60);
const MAX_AGE: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MAX_CACHE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_CHANNELS: usize = 4_000;
const CUSTOM_MEMORY_TTL: Duration = Duration::from_secs(5 * 60);
const MAX_MEMORY_ENTRIES: usize = 4;
const MAX_MEMORY_TOTAL_CHANNELS: usize = 8_000;

pub(crate) fn route_key(route: &ProxyRoute) -> String {
    let digest = Sha256::digest(format!("{route:?}").as_bytes());
    hex_lower(&digest)
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(output, "{byte:02x}");
    }
    output
}

const BUILTIN_SOURCES: [(&str, &str); 4] = [
    (
        "https://iptv-org.github.io/iptv/languages/zho.m3u",
        "chinese",
    ),
    (
        "https://iptv-org.github.io/iptv/countries/cn.m3u",
        "mainland",
    ),
    (
        "https://iptv-org.github.io/iptv/regions/eas.m3u",
        "east-asia",
    ),
    (
        "https://iptv-org.github.io/iptv/categories/general.m3u",
        "general",
    ),
];

fn builtin_key(source_url: &str) -> Option<&'static str> {
    BUILTIN_SOURCES
        .iter()
        .find(|(url, _)| *url == source_url)
        .map(|(_, key)| *key)
}

fn usable(channels: &[IptvChannel]) -> bool {
    !channels.is_empty() && channels.len() <= MAX_CHANNELS
}

fn cache_path(directory: &Path, key: &str) -> PathBuf {
    directory.join(format!("iptv-playlist-{key}.json"))
}

fn memory_key(route_key: &str, source_url: &str) -> String {
    format!("{route_key}:{source_url}")
}

pub(crate) enum CacheTarget {
    Disk { path: PathBuf, route_key: String },
    Memory { key: String },
    None,
}

pub(crate) fn target(directory: Option<PathBuf>, route_key: &str, source_url: &str) -> CacheTarget {
    if let Some(key) = builtin_key(source_url) {
        if let Some(directory) = directory {
            return CacheTarget::Disk {
                path: cache_path(&directory, key),
                route_key: route_key.to_owned(),
            };
        }
        return CacheTarget::None;
    }
    CacheTarget::Memory {
        key: memory_key(route_key, source_url),
    }
}

#[derive(serde::Deserialize, serde::Serialize)]
struct CachedPlaylist {
    route_key: String,
    channels: Vec<IptvChannel>,
}

#[derive(serde::Serialize)]
struct CachedPlaylistRef<'a> {
    route_key: &'a str,
    channels: &'a [IptvChannel],
}

fn read_cache(path: &Path, expected_route: &str) -> Option<(Duration, Vec<IptvChannel>)> {
    let file = fs::File::open(path).ok()?;
    let metadata = file.metadata().ok()?;
    let age = metadata.modified().ok()?.elapsed().ok()?;
    if age >= MAX_AGE || metadata.len() > MAX_CACHE_BYTES {
        return None;
    }
    let cached: CachedPlaylist = serde_json::from_reader(BufReader::new(file)).ok()?;
    if cached.route_key != expected_route {
        return None;
    }
    usable(&cached.channels).then_some((age, cached.channels))
}

fn save_cache(path: &Path, route_key: &str, channels: &[IptvChannel]) -> std::io::Result<()> {
    if !usable(channels) {
        return Ok(());
    }
    let data = serde_json::to_vec(&CachedPlaylistRef {
        route_key,
        channels,
    })?;
    if data.len() as u64 > MAX_CACHE_BYTES {
        return Ok(());
    }
    let directory = path
        .parent()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "缓存路径缺少目录"))?;
    fs::create_dir_all(directory)?;
    let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
    temporary.write_all(&data)?;
    temporary.persist(path)?;
    Ok(())
}

#[derive(Clone)]
struct MemoryEntry {
    fetched_at: Instant,
    channels: Vec<IptvChannel>,
}

#[derive(Default)]
struct MemoryCache {
    entries: HashMap<String, MemoryEntry>,
}

impl MemoryCache {
    fn get(&mut self, source_url: &str) -> Option<Vec<IptvChannel>> {
        self.entries
            .retain(|_, entry| entry.fetched_at.elapsed() < CUSTOM_MEMORY_TTL);
        self.entries
            .get(source_url)
            .map(|entry| entry.channels.clone())
    }

    fn put(&mut self, source_url: String, channels: Vec<IptvChannel>) {
        if !usable(&channels) {
            return;
        }
        self.entries
            .retain(|_, entry| entry.fetched_at.elapsed() < CUSTOM_MEMORY_TTL);
        self.entries.insert(
            source_url,
            MemoryEntry {
                fetched_at: Instant::now(),
                channels,
            },
        );
        while self.entries.len() > MAX_MEMORY_ENTRIES
            || self
                .entries
                .values()
                .map(|entry| entry.channels.len())
                .sum::<usize>()
                > MAX_MEMORY_TOTAL_CHANNELS
        {
            let Some(oldest) = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.fetched_at)
                .map(|(url, _)| url.clone())
            else {
                break;
            };
            self.entries.remove(&oldest);
        }
    }
}

static CUSTOM_MEMORY: std::sync::LazyLock<std::sync::Mutex<MemoryCache>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(MemoryCache::default()));

pub(crate) async fn load_or_fetch<F>(
    target: CacheTarget,
    force_refresh: bool,
    fetch: F,
) -> Result<Vec<IptvChannel>, String>
where
    F: Future<Output = Result<Vec<IptvChannel>, String>> + Send,
{
    let mut stale = None;

    if !force_refresh {
        match &target {
            CacheTarget::Disk { path, route_key } => {
                let path = path.clone();
                let route_key = route_key.clone();
                if let Ok(Some((age, channels))) =
                    tokio::task::spawn_blocking(move || read_cache(&path, &route_key)).await
                {
                    if age < FRESH_FOR {
                        return Ok(channels);
                    }
                    stale = Some(channels);
                }
            }
            CacheTarget::Memory { key } => {
                let mut memory = CUSTOM_MEMORY
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                if let Some(channels) = memory.get(key) {
                    return Ok(channels);
                }
            }
            CacheTarget::None => {}
        }
    }

    match fetch.await {
        Ok(channels) if usable(&channels) => {
            match target {
                CacheTarget::Disk { path, route_key } => {
                    let data = channels.clone();
                    let _ =
                        tokio::task::spawn_blocking(move || save_cache(&path, &route_key, &data))
                            .await;
                }
                CacheTarget::Memory { key } => {
                    let mut memory = CUSTOM_MEMORY
                        .lock()
                        .unwrap_or_else(|error| error.into_inner());
                    memory.put(key, channels.clone());
                }
                CacheTarget::None => {}
            }
            Ok(channels)
        }
        Ok(_) => stale.ok_or_else(|| "未获取到可用频道列表".to_owned()),
        Err(error) => stale.ok_or(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::SystemTime;

    fn channel(name: &str) -> IptvChannel {
        IptvChannel {
            id: "1".into(),
            name: name.into(),
            group: "测试".into(),
            logo: None,
            url: "https://example.test/live.m3u8".into(),
            protocol: rlive_iptv::PlaybackProtocol::Hls,
            headers: HashMap::new(),
        }
    }

    fn cache_target(directory: Option<PathBuf>, route: &str, source: &str) -> CacheTarget {
        target(directory, route, source)
    }

    #[tokio::test]
    async fn builtin_sources_keep_independent_fresh_and_stale_disk_cache() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().to_path_buf();
        let chinese = BUILTIN_SOURCES[0].0;
        let mainland = BUILTIN_SOURCES[1].0;
        let options = || Some(directory.clone());

        let first = load_or_fetch(cache_target(options(), "route-a", chinese), false, async {
            Ok(vec![channel("中文")])
        })
        .await
        .unwrap();
        assert_eq!(first[0].name, "中文");
        let hit = load_or_fetch(cache_target(options(), "route-a", chinese), false, async {
            panic!("有效磁盘缓存不应联网")
        })
        .await
        .unwrap();
        assert_eq!(hit[0].name, "中文");

        let other = load_or_fetch(cache_target(options(), "route-a", mainland), false, async {
            Ok(vec![channel("大陆")])
        })
        .await
        .unwrap();
        assert_eq!(other[0].name, "大陆");
        assert_ne!(
            cache_path(&directory, "chinese"),
            cache_path(&directory, "mainland")
        );

        let path = cache_path(&directory, "chinese");
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(SystemTime::now() - FRESH_FOR)
            .unwrap();
        let fallback = load_or_fetch(cache_target(options(), "route-a", chinese), false, async {
            Err("断网".into())
        })
        .await
        .unwrap();
        assert_eq!(fallback[0].name, "中文");
        let refreshed = load_or_fetch(cache_target(options(), "route-a", chinese), false, async {
            Ok(vec![channel("新中文")])
        })
        .await
        .unwrap();
        assert_eq!(refreshed[0].name, "新中文");

        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(SystemTime::now() - MAX_AGE)
            .unwrap();
        let error = load_or_fetch(cache_target(options(), "route-a", chinese), false, async {
            Err("断网".into())
        })
        .await
        .unwrap_err();
        assert_eq!(error, "断网");
    }

    #[tokio::test]
    async fn changing_proxy_route_does_not_reuse_old_builtin_cache() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().to_path_buf();
        let source = BUILTIN_SOURCES[0].0;
        load_or_fetch(
            cache_target(Some(directory.clone()), "route-a", source),
            false,
            async { Ok(vec![channel("代理A")]) },
        )
        .await
        .unwrap();

        let changed = load_or_fetch(
            cache_target(Some(directory.clone()), "route-b", source),
            false,
            async { Ok(vec![channel("代理B")]) },
        )
        .await
        .unwrap();
        assert_eq!(changed[0].name, "代理B");

        let hit = load_or_fetch(
            cache_target(Some(directory), "route-b", source),
            false,
            async { panic!("新代理缓存应命中") },
        )
        .await
        .unwrap();
        assert_eq!(hit[0].name, "代理B");
    }

    #[tokio::test]
    async fn forced_refresh_skips_cache_and_does_not_hide_failure() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().to_path_buf();
        let source = BUILTIN_SOURCES[2].0;
        load_or_fetch(
            cache_target(Some(directory.clone()), "route-a", source),
            false,
            async { Ok(vec![channel("东亚洲")]) },
        )
        .await
        .unwrap();

        let refreshed = load_or_fetch(
            cache_target(Some(directory.clone()), "route-a", source),
            true,
            async { Ok(vec![channel("东亚洲新版")]) },
        )
        .await
        .unwrap();
        assert_eq!(refreshed[0].name, "东亚洲新版");
        let error = load_or_fetch(
            cache_target(Some(directory), "route-a", source),
            true,
            async { Err("刷新失败".into()) },
        )
        .await
        .unwrap_err();
        assert_eq!(error, "刷新失败");
    }

    #[tokio::test]
    async fn custom_sources_use_bounded_memory_and_never_write_disk() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().to_path_buf();
        let source = "https://private.example.test/list.m3u?token=secret";
        let options = || Some(directory.clone());
        let first = load_or_fetch(cache_target(options(), "route-a", source), false, async {
            Ok(vec![channel("私人")])
        })
        .await
        .unwrap();
        assert_eq!(first[0].name, "私人");
        let hit = load_or_fetch(cache_target(options(), "route-a", source), false, async {
            panic!("短期内存缓存不应联网")
        })
        .await
        .unwrap();
        assert_eq!(hit[0].name, "私人");
        assert!(fs::read_dir(&directory).unwrap().next().is_none());

        let changed = load_or_fetch(cache_target(options(), "route-b", source), false, async {
            Ok(vec![channel("新代理")])
        })
        .await
        .unwrap();
        assert_eq!(changed[0].name, "新代理");
        assert!(fs::read_dir(&directory).unwrap().next().is_none());

        let error = load_or_fetch(cache_target(options(), "route-b", source), true, async {
            Err("手动刷新失败".into())
        })
        .await
        .unwrap_err();
        assert_eq!(error, "手动刷新失败");
    }

    #[test]
    fn memory_cache_evicts_oldest_entries_and_caps_total_channels() {
        let mut cache = MemoryCache::default();
        for index in 0..=MAX_MEMORY_ENTRIES {
            cache.put(format!("u{index}"), vec![channel(&format!("频道{index}"))]);
        }
        assert_eq!(cache.entries.len(), MAX_MEMORY_ENTRIES);
        assert!(!cache.entries.contains_key("u0"));
        let large = vec![channel("满载"); MAX_CHANNELS];
        cache.put("large-1".into(), large.clone());
        cache.put("large-2".into(), large.clone());
        cache.put("large-3".into(), large);
        assert!(cache.entries.contains_key("large-3"));
        assert!(cache.entries.len() <= MAX_MEMORY_ENTRIES);
        assert!(
            cache
                .entries
                .values()
                .map(|entry| entry.channels.len())
                .sum::<usize>()
                <= MAX_MEMORY_TOTAL_CHANNELS
        );
    }
}
