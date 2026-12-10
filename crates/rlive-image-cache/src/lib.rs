//! 远程图片的持久缓存与下载策略。
//!
//! 缓存文件保存原始图片字节，并以已加入白名单的上游 URL 的 MD5 摘要作为
//! 文件名。摘要只是缓存键，不是安全边界：调用方必须在下载前校验上游主机。
//! 旧桌面宿主与 Windows NSH 外壳共用这里的两级目录布局、生存期、预算和
//! 图片文件头校验，但各自使用独立的缓存根目录。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};

use md5::{Digest, Md5};
use reqwest::{Client, Url, redirect};
use rlive_settings::proxy::ProxyRoute;
use serde::Serialize;
use tokio::fs;

/// 图片响应与缓存条目共用的单张上限。
pub const MAX_IMAGE_BYTES: usize = 16 * 1024 * 1024;

#[cfg(target_os = "android")]
const CACHE_BUDGET_BYTES: u64 = 64 * 1024 * 1024;
#[cfg(not(target_os = "android"))]
const CACHE_BUDGET_BYTES: u64 = 256 * 1024 * 1024;

const CACHE_TTL: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const TOUCH_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
/// `put` 最多写 `MAX_IMAGE_BYTES` 就立即 rename 提交，因此早于该时限的临时
/// 文件不可能属于进行中的写入，而是某次写入死在 write 与 rename 之间
/// 留下的残余。不加这道年龄阀就会把别人正在写的临时文件当残余回收。
const ORPHAN_TTL: Duration = Duration::from_secs(60 * 60);
const TEMPORARY_SUFFIX: &str = ".tmp";
const SWEEP_WRITE_INTERVAL: u64 = 64;
const SWEEP_TARGET_PERCENT: u64 = 80;

const IMAGE_TIMEOUT: Duration = Duration::from_secs(15);
const IMAGE_CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const IMAGE_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

/// 愿意抓取图片的主机。前端只改写这些 CDN；这份白名单防止下载入口成为
/// 通用代理，任意 IPTV M3U Logo 不会因此获得本机转发能力。
pub const ALLOWED_IMAGE_HOSTS: &[&str] = &[
    "douyucdn.cn",
    "douyu.com",
    "hdslb.com",
    "bilibili.com",
    "biliimg.com",
    "huya.com",
    "msstatic.com",
    "douyin.com",
    "douyinpic.com",
    "douyinliving.com",
    "byteimg.com",
    "jtvnw.net",
    "twitch.tv",
    "7tv.app",
    "ytimg.com",
    "ggpht.com",
    "googleusercontent.com",
    "acfun.cn",
    "aixifan.com",
    "yximgs.com",
    "kwimgs.com",
];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CacheUsage {
    pub bytes: u64,
    pub files: u64,
    pub path: String,
}

#[derive(Debug)]
pub struct ImageCache {
    root: PathBuf,
    writes: AtomicU64,
}

#[derive(Debug)]
struct CacheEntry {
    path: PathBuf,
    bytes: u64,
    modified: SystemTime,
    /// 文件名是 32 位十六进制，即 rename 已经提交。`usage` 只报告这些；
    /// 其余是中断写入留下的临时文件，只有 sweep 才有权回收。
    committed: bool,
}

impl ImageCache {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            writes: AtomicU64::new(0),
        }
    }

    pub async fn get(&self, url: &str) -> Option<(Vec<u8>, &'static str)> {
        let path = self.path_for(url);
        let metadata = match fs::metadata(&path).await {
            Ok(metadata) if metadata.is_file() && metadata.len() <= MAX_IMAGE_BYTES as u64 => {
                metadata
            }
            Ok(_) => return None,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
            Err(error) => {
                tracing::debug!(error = %error, "image cache metadata read failed");
                return None;
            }
        };

        let bytes = match fs::read(&path).await {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
            Err(error) => {
                tracing::debug!(error = %error, "image cache read failed");
                return None;
            }
        };
        let content_type = match sniff_image_type(&bytes) {
            Some(content_type) => content_type,
            None => {
                let _ = fs::remove_file(&path).await;
                return None;
            }
        };

        if metadata
            .modified()
            .ok()
            .and_then(|modified| SystemTime::now().duration_since(modified).ok())
            .is_some_and(|age| age > TOUCH_INTERVAL)
        {
            touch_file(path.clone()).await;
        }

        Some((bytes, content_type))
    }

    /// 写入一张已通过调用方主机校验的图片。
    pub async fn put(&self, url: &str, bytes: &[u8]) {
        if bytes.len() > MAX_IMAGE_BYTES || sniff_image_type(bytes).is_none() {
            return;
        }

        let key = cache_key(url);
        let path = self.path_for_key(&key);
        let Some(parent) = path.parent() else {
            return;
        };
        if let Err(error) = fs::create_dir_all(parent).await {
            tracing::debug!(error = %error, "create image cache directory failed");
            return;
        }

        let temporary = parent.join(temporary_file_name(&key));
        if let Err(error) = fs::write(&temporary, bytes).await {
            tracing::debug!(error = %error, "write image cache temporary file failed");
            let _ = fs::remove_file(&temporary).await;
            return;
        }

        let committed = match fs::rename(&temporary, &path).await {
            Ok(()) => true,
            Err(error) => {
                // Windows 上 rename 会拒绝已存在的目标。如果是另一个请求赢得了竞争，
                // 期望的缓存条目已经存在，直接丢弃临时文件即可。
                let target_exists = fs::metadata(&path).await.is_ok();
                if !target_exists {
                    tracing::debug!(error = %error, "commit image cache file failed");
                }
                let _ = fs::remove_file(&temporary).await;
                target_exists
            }
        };

        if committed {
            let writes = self.writes.fetch_add(1, Ordering::Relaxed) + 1;
            if writes.is_multiple_of(SWEEP_WRITE_INTERVAL) {
                self.sweep().await;
            }
        }
    }

    /// 只报告已提交的缓存条目。中断写入留下的临时文件不计入：
    /// 它们是下一次清扫会回收的垃圾，不是用户能受益的缓存内容。
    pub async fn usage(&self) -> CacheUsage {
        let entries = self.snapshot().await;
        let committed = entries.iter().filter(|entry| entry.committed);
        CacheUsage {
            bytes: committed
                .clone()
                .fold(0_u64, |total, entry| total.saturating_add(entry.bytes)),
            files: committed.count() as u64,
            path: display_path(&self.root),
        }
    }

    pub async fn clear(&self) -> std::io::Result<()> {
        match fs::remove_dir_all(&self.root).await {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        // 重建空目录，使设置页报告的路径仍可浏览；创建失败不覆盖删除结果。
        let _ = fs::create_dir_all(&self.root).await;
        self.writes.store(0, Ordering::Relaxed);
        Ok(())
    }

    pub async fn ensure_root(&self) -> std::io::Result<()> {
        fs::create_dir_all(&self.root).await
    }

    pub async fn sweep(&self) {
        self.sweep_inner(CACHE_BUDGET_BYTES).await;
    }

    async fn sweep_inner(&self, budget: u64) {
        let now = SystemTime::now();
        let cutoff = now.checked_sub(CACHE_TTL).unwrap_or(SystemTime::UNIX_EPOCH);
        let orphan_cutoff = now
            .checked_sub(ORPHAN_TTL)
            .unwrap_or(SystemTime::UNIX_EPOCH);
        let snapshot = self.snapshot().await;
        let mut survivors = Vec::new();
        let mut total = 0_u64;

        for entry in snapshot {
            // 未提交的临时文件不占预算（它们不是可用缓存），够老就回收。
            if !entry.committed {
                if entry.modified < orphan_cutoff {
                    remove_entry(&entry.path).await;
                }
                continue;
            }
            if entry.modified < cutoff && remove_entry(&entry.path).await {
                continue;
            }
            total = total.saturating_add(entry.bytes);
            survivors.push(entry);
        }

        if total <= budget {
            return;
        }

        survivors.sort_by_key(|entry| entry.modified);
        let target = budget.saturating_mul(SWEEP_TARGET_PERCENT) / 100;
        for entry in survivors {
            if total <= target {
                break;
            }
            if remove_entry(&entry.path).await {
                total = total.saturating_sub(entry.bytes);
            }
        }
    }

    fn path_for(&self, url: &str) -> PathBuf {
        self.path_for_key(&cache_key(url))
    }

    fn path_for_key(&self, key: &str) -> PathBuf {
        self.root.join(&key[..2]).join(key)
    }

    /// 在一个阻塞任务里遍历两层缓存树。目录可能持有数千个文件，
    /// 而 `tokio::fs` 遍历会为每次 `read_dir` 和每次 `metadata`
    /// 分别派发一个阻塞任务。
    async fn snapshot(&self) -> Vec<CacheEntry> {
        let root = self.root.clone();
        tokio::task::spawn_blocking(move || collect_snapshot(&root))
            .await
            .unwrap_or_default()
    }
}

/// 构建带 native-tls、图片超时和给定代理路由的客户端。
///
/// 重定向只能落在同一白名单内；否则经一个允许主机 302 到任意地址即可
/// 绕过上游校验。超过五次重定向时停止，让调用方看到未成功的响应。
pub fn image_client(
    route: &ProxyRoute,
    allowed_hosts: &'static [&'static str],
) -> Result<Client, reqwest::Error> {
    let policy = redirect::Policy::custom(move |attempt| {
        let next = attempt.url();
        let previous = attempt.previous().last();
        if attempt.previous().len() >= 5
            || !matches!(next.scheme(), "http" | "https")
            || !next.username().is_empty()
            || next.password().is_some()
            || !host_is_allowed(next.host_str().unwrap_or_default(), allowed_hosts)
            || (next.scheme() == "http" && previous.is_some_and(|url| url.scheme() == "https"))
            || (next.port().is_some()
                && !previous.is_some_and(|url| url.host() == next.host() && url.port() == next.port()))
        {
            attempt.stop()
        } else {
            attempt.follow()
        }
    });
    route
        .apply_to_client(
            Client::builder()
                .use_native_tls()
                .timeout(IMAGE_TIMEOUT)
                .connect_timeout(IMAGE_CONNECT_TIMEOUT)
                .redirect(policy)
                .referer(false)
                .user_agent(IMAGE_USER_AGENT),
        )?
        .build()
}

/// 构造带平台 Referer 的图片请求。调用方仍需先校验 URL 主机。
pub fn image_request(client: &Client, url: Url) -> reqwest::RequestBuilder {
    let referer = referer_for(url.host_str().unwrap_or_default());
    let mut request = client.get(url);
    if let Some(referer) = referer {
        request = request.header("referer", referer);
    }
    request
}

#[derive(Debug)]
pub enum ImageBodyError {
    TooLarge,
    Read(reqwest::Error),
}

/// 读取完整图片体并限制单张大小，避免错误端点把任意大文件读入内存。
pub async fn limited_image_bytes(
    mut response: reqwest::Response,
) -> Result<Vec<u8>, ImageBodyError> {
    if response
        .content_length()
        .is_some_and(|length| length > MAX_IMAGE_BYTES as u64)
    {
        return Err(ImageBodyError::TooLarge);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(ImageBodyError::Read)? {
        if bytes.len().saturating_add(chunk.len()) > MAX_IMAGE_BYTES {
            return Err(ImageBodyError::TooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub fn host_is_allowed(host: &str, allowed_hosts: &'static [&'static str]) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    allowed_hosts.iter().any(|suffix| {
        host == *suffix
            || host
                .strip_suffix(*suffix)
                .is_some_and(|prefix| prefix.ends_with('.'))
    })
}

pub fn referer_for(host: &str) -> Option<&'static str> {
    if host.ends_with("douyucdn.cn") || host.ends_with("douyu.com") {
        Some("https://www.douyu.com/")
    } else if host.ends_with("hdslb.com")
        || host.ends_with("bilibili.com")
        || host.ends_with("biliimg.com")
    {
        Some("https://live.bilibili.com/")
    } else if host.ends_with("huya.com") || host.ends_with("msstatic.com") {
        Some("https://www.huya.com/")
    } else if host.ends_with("douyin.com")
        || host.ends_with("douyinpic.com")
        || host.ends_with("douyinliving.com")
        || host.ends_with("byteimg.com")
    {
        Some("https://www.douyin.com/")
    } else if host.ends_with("acfun.cn")
        || host.ends_with("aixifan.com")
        || host.ends_with("yximgs.com")
        || host.ends_with("kwimgs.com")
    {
        Some("https://www.acfun.cn/")
    } else if host.ends_with("ytimg.com")
        || host.ends_with("ggpht.com")
        || host.ends_with("googleusercontent.com")
    {
        Some("https://www.youtube.com/")
    } else {
        None
    }
}

pub fn sniff_image_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF8") {
        Some("image/gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" && &bytes[8..12] == b"avif" {
        Some("image/avif")
    } else if bytes.starts_with(b"BM") {
        Some("image/bmp")
    } else {
        None
    }
}

fn collect_snapshot(root: &Path) -> Vec<CacheEntry> {
    let mut entries = Vec::new();
    let directories = match std::fs::read_dir(root) {
        Ok(directories) => directories,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return entries,
        Err(error) => {
            tracing::debug!(error = %error, "read image cache directory failed");
            return entries;
        }
    };

    for directory in directories {
        let directory = match directory {
            Ok(directory) => directory,
            Err(error) => {
                tracing::debug!(error = %error, "read image cache subdirectory failed");
                continue;
            }
        };
        let is_directory = match directory.file_type() {
            Ok(file_type) => file_type.is_dir(),
            Err(error) => {
                tracing::debug!(error = %error, "read image cache entry type failed");
                false
            }
        };
        if !is_directory {
            continue;
        }

        let files = match std::fs::read_dir(directory.path()) {
            Ok(files) => files,
            Err(error) => {
                tracing::debug!(error = %error, "read image cache files failed");
                continue;
            }
        };
        for file in files {
            let file = match file {
                Ok(file) => file,
                Err(error) => {
                    tracing::debug!(error = %error, "read image cache file entry failed");
                    continue;
                }
            };
            let name = file.file_name();
            let Some(name) = name.to_str() else {
                continue;
            };
            // 遍历是纯读路径：`usage` 也走这里，在这里删文件会把别人正在写入的
            // 临时文件删掉，导致其 rename 拿到 NotFound、缓存条目永不出现。
            // 回收只在 `sweep_inner` 里做，且带年龄阈值。
            let committed = is_cache_file_name(name);
            let metadata = match file.metadata() {
                Ok(metadata) if metadata.is_file() => metadata,
                Ok(_) => continue,
                Err(error) => {
                    tracing::debug!(error = %error, "read image cache file metadata failed");
                    continue;
                }
            };
            entries.push(CacheEntry {
                path: file.path(),
                bytes: metadata.len(),
                modified: metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                committed,
            });
        }
    }
    entries
}

fn cache_key(url: &str) -> String {
    hex::encode(Md5::digest(url.as_bytes()))
}

fn is_cache_file_name(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn temporary_file_name(key: &str) -> String {
    format!("{key}{TEMPORARY_SUFFIX}")
}

fn display_path(path: &Path) -> String {
    let path = path.to_string_lossy();
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    path.strip_prefix(r"\\?\").unwrap_or(&path).to_owned()
}

async fn touch_file(path: PathBuf) {
    let result = tokio::task::spawn_blocking(move || {
        std::fs::OpenOptions::new()
            .write(true)
            .open(path)
            .and_then(|file| file.set_modified(SystemTime::now()))
    })
    .await;
    if let Ok(Err(error)) = result {
        tracing::debug!(error = %error, "touch image cache file failed");
    }
}

async fn remove_entry(path: &Path) -> bool {
    match fs::remove_file(path).await {
        Ok(()) => true,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
        Err(error) => {
            tracing::debug!(error = %error, "remove image cache file failed");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{ImageCache, cache_key, is_cache_file_name, sniff_image_type, temporary_file_name};
    use std::fs::OpenOptions;
    use std::time::{Duration, SystemTime};
    use uuid::Uuid;

    fn test_root() -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "rlive-image-cache-test-{}",
            Uuid::new_v4().simple()
        ))
    }

    fn set_modified(path: &std::path::Path, age: Duration) {
        OpenOptions::new()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(SystemTime::now() - age)
            .unwrap();
    }

    #[test]
    fn cache_key_is_hex_only() {
        let key = cache_key("https://i0.hdslb.com/path/头像.png?x=1");
        assert_eq!(key.len(), 32);
        assert!(is_cache_file_name(&key));
        assert!(!key.contains('/'));
        assert!(!key.contains('\\'));
    }

    #[test]
    fn image_type_sniffing_accepts_known_formats_only() {
        assert_eq!(
            sniff_image_type(b"\x89PNG\r\n\x1a\nbody"),
            Some("image/png")
        );
        assert_eq!(sniff_image_type(b"\xff\xd8\xffbody"), Some("image/jpeg"));
        assert_eq!(sniff_image_type(b"GIF89abody"), Some("image/gif"));
        assert_eq!(sniff_image_type(b"RIFFxxxxWEBPbody"), Some("image/webp"));
        assert_eq!(sniff_image_type(b"xxxxftypavifbody"), Some("image/avif"));
        assert_eq!(sniff_image_type(b"BMbody"), Some("image/bmp"));
        assert_eq!(sniff_image_type(b"<!doctype html>"), None);
    }

    #[tokio::test]
    async fn put_get_usage_and_clear_round_trip() {
        let root = test_root();
        let cache = ImageCache::new(root.clone());
        let bytes = b"\x89PNG\r\n\x1a\ncache";

        cache.put("https://example.com/a.png", bytes).await;
        assert_eq!(
            cache.get("https://example.com/a.png").await,
            Some((bytes.to_vec(), "image/png"))
        );
        assert_eq!(cache.get("https://example.com/missing.png").await, None);
        assert_eq!(cache.usage().await.bytes, bytes.len() as u64);
        assert_eq!(cache.usage().await.files, 1);

        cache
            .put("https://example.com/not-image", b"text/html")
            .await;
        assert_eq!(cache.usage().await.files, 1);
        cache.clear().await.unwrap();
        assert_eq!(cache.usage().await.files, 0);
        cache.clear().await.unwrap();
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn sweep_removes_expired_entries_and_oldest_entries_over_budget() {
        let root = test_root();
        let cache = ImageCache::new(root.clone());
        let bytes = b"BMcache";
        cache.put("https://example.com/expired", bytes).await;
        let expired_path = cache.path_for("https://example.com/expired");
        set_modified(&expired_path, Duration::from_secs(31 * 24 * 60 * 60));
        cache.sweep().await;
        assert_eq!(cache.usage().await.files, 0);

        cache.put("https://example.com/old", bytes).await;
        cache.put("https://example.com/middle", bytes).await;
        cache.put("https://example.com/new", bytes).await;
        set_modified(
            &cache.path_for("https://example.com/old"),
            Duration::from_secs(3 * 60),
        );
        set_modified(
            &cache.path_for("https://example.com/middle"),
            Duration::from_secs(2 * 60),
        );
        set_modified(
            &cache.path_for("https://example.com/new"),
            Duration::from_secs(60),
        );
        cache.sweep_inner(16).await;
        assert_eq!(cache.get("https://example.com/old").await, None);
        assert_eq!(cache.get("https://example.com/middle").await, None);
        assert!(cache.get("https://example.com/new").await.is_some());
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn usage_never_reclaims_and_sweep_only_reclaims_old_orphans() {
        let root = test_root();
        let cache = ImageCache::new(root.clone());
        cache
            .put("https://example.com/kept.png", b"\x89PNG\r\n\x1a\ncache")
            .await;

        let stale_key = cache_key("https://example.com/interrupted.png");
        let fresh_key = cache_key("https://example.com/in-flight.png");
        let directory = root.join(&stale_key[..2]);
        std::fs::create_dir_all(&directory).unwrap();
        let stale = directory.join(temporary_file_name(&stale_key));
        // 与 stale 同目录，以便一次遍历就能同时看到两者。
        let fresh = directory.join(temporary_file_name(&fresh_key));
        let unrelated = directory.join("keep-me.txt");
        for path in [&stale, &fresh, &unrelated] {
            std::fs::write(path, b"partial").unwrap();
        }
        set_modified(&stale, Duration::from_secs(2 * 60 * 60));
        set_modified(&unrelated, Duration::from_secs(2 * 60 * 60));

        // `usage` 是纯读路径。它曾经在遍历里直接删非缓存命名的文件，
        // 于是设置页刷一次缓存占用就会删掉此刻正在写入的临时文件，
        // 让那次 `put` 的 rename 静默拿到 NotFound。
        let usage = cache.usage().await;
        assert_eq!(usage.files, 1, "usage 不得把临时文件计入已提交条目");
        assert_eq!(usage.bytes, b"\x89PNG\r\n\x1a\ncache".len() as u64);
        assert!(
            stale.exists(),
            "usage 回收了陈旧临时文件，该职责只属于 sweep"
        );
        assert!(fresh.exists(), "usage 删掉了正在写入的临时文件");
        assert!(unrelated.exists(), "usage 删掉了非缓存命名的文件");

        // sweep 才有回收权，且只回收早于 ORPHAN_TTL 的残余：
        // 新鲜的临时文件可能属于并发进行中的写入。
        cache.sweep().await;
        assert!(!stale.exists(), "陈旧临时文件未被 sweep 回收");
        assert!(fresh.exists(), "sweep 回收了可能正在写入的新鲜临时文件");
        assert!(!unrelated.exists(), "sweep 保留了无缓存命名的陈旧文件");

        assert_eq!(cache.usage().await.files, 1);
        assert!(cache.get("https://example.com/kept.png").await.is_some());
        let _ = std::fs::remove_dir_all(root);
    }
}
