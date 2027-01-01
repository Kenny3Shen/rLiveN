use std::collections::{HashMap, hash_map::Entry};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use base64::{Engine, engine::general_purpose::STANDARD};
use hashlink::LinkedHashMap;
use nsh_core::element::reveal_path;
use nsh_core::prelude::*;
use reqwest::{Client, Url};
use rlive_image_cache::{
    ALLOWED_IMAGE_HOSTS, CacheUsage, ImageCache as DiskCache, host_is_allowed, image_client,
    image_request, limited_image_bytes, sniff_image_type,
};
use rlive_settings::proxy::ProxyRoute;
use tokio::sync::{Mutex, OnceCell, Semaphore, oneshot};

use crate::{native_cache_directory, run_network, settings::configured_proxy_route};

static CACHE: OnceCell<NativeImages> = OnceCell::const_new();
const MEMORY_CACHE_BYTES: usize = 64 * 1024 * 1024;
const MEMORY_CACHE_TTL: Duration = Duration::from_secs(30 * 60);

struct MemoryCache {
    max_bytes: usize,
    ttl: Duration,
    bytes: usize,
    entries: LinkedHashMap<String, (Instant, Arc<str>)>,
}

impl MemoryCache {
    fn new(max_bytes: usize, ttl: Duration) -> Self {
        Self {
            max_bytes,
            ttl,
            bytes: 0,
            entries: LinkedHashMap::new(),
        }
    }

    fn get_at(&mut self, key: &str, now: Instant) -> Option<Arc<str>> {
        let (created, source) = self.entries.to_back(key)?;
        if now.saturating_duration_since(*created) < self.ttl {
            return Some(Arc::clone(source));
        }
        self.bytes -= source.len();
        self.entries.remove(key);
        None
    }

    fn insert_at(&mut self, key: String, source: Arc<str>, now: Instant) {
        if source.len() > self.max_bytes {
            return;
        }
        self.bytes += source.len();
        if let Some((_, previous)) = self.entries.insert(key, (now, source)) {
            self.bytes -= previous.len();
        }
        while self.bytes > self.max_bytes {
            let Some((_, (_, removed))) = self.entries.pop_front() else {
                break;
            };
            self.bytes -= removed.len();
        }
    }

    fn clear(&mut self) {
        self.entries.clear();
        self.bytes = 0;
    }
}

type RequestKey = (u64, String);
type Waiter = oneshot::Sender<Option<Arc<str>>>;

#[derive(Default)]
struct Coalescer {
    pending: StdMutex<HashMap<RequestKey, Vec<Waiter>>>,
}

struct LeaderGuard<'a> {
    requests: &'a Coalescer,
    key: Option<RequestKey>,
}

impl LeaderGuard<'_> {
    fn finish(&mut self) -> Option<Vec<Waiter>> {
        let key = self.key.take()?;
        lock_memory(&self.requests.pending).remove(&key)
    }
}

impl Drop for LeaderGuard<'_> {
    fn drop(&mut self) {
        self.finish();
    }
}

impl Coalescer {
    async fn coalesce(
        &self,
        url: String,
        generation: u64,
        load: impl Future<Output = Option<Arc<str>>>,
    ) -> Option<Arc<str>> {
        let key = (generation, url);
        let waiter = match lock_memory(&self.pending).entry(key.clone()) {
            Entry::Occupied(mut entry) => {
                let (sender, receiver) = oneshot::channel();
                entry.get_mut().push(sender);
                Some(receiver)
            }
            Entry::Vacant(entry) => {
                entry.insert(Vec::new());
                None
            }
        };
        if let Some(waiter) = waiter {
            return waiter.await.ok().flatten();
        }
        let mut guard = LeaderGuard {
            requests: self,
            key: Some(key),
        };
        let result = load.await;
        for waiter in guard.finish()? {
            let _ = waiter.send(result.clone());
        }
        result
    }

    fn clear(&self) {
        lock_memory(&self.pending).clear();
    }
}

fn lock_memory<T>(mutex: &StdMutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

struct NativeImages {
    disk: DiskCache,
    downloads: Semaphore,
    generation: Mutex<u64>,
    client: Mutex<Option<(ProxyRoute, Client)>>,
    memory: StdMutex<MemoryCache>,
    requests: Coalescer,
}

impl NativeImages {
    async fn get() -> Result<&'static Self, String> {
        CACHE
            .get_or_try_init(|| async {
                let disk =
                    DiskCache::new(native_cache_directory("cache", "nsh-cache")?.join("images"));
                disk.sweep().await;
                Ok(Self {
                    disk,
                    downloads: Semaphore::new(6),
                    generation: Mutex::new(0),
                    client: Mutex::new(None),
                    memory: StdMutex::new(MemoryCache::new(MEMORY_CACHE_BYTES, MEMORY_CACHE_TTL)),
                    requests: Coalescer::default(),
                })
            })
            .await
    }

    async fn client(&self) -> Option<Client> {
        let route = tokio::task::spawn_blocking(configured_proxy_route)
            .await
            .ok()?
            .ok()?;
        let mut slot = self.client.lock().await;
        if let Some((current, client)) = slot.as_ref()
            && *current == route
        {
            return Some(client.clone());
        }
        let client = image_client(&route, ALLOWED_IMAGE_HOSTS).ok()?;
        *slot = Some((route, client.clone()));
        Some(client)
    }

    async fn source(&self, url: Url) -> Option<String> {
        let key = url.as_str();
        let generation = *self.generation.lock().await;
        let cached = lock_memory(&self.memory).get_at(key, Instant::now());
        if let Some(source) = cached {
            return Some(source.to_string());
        }
        self.requests
            .coalesce(key.to_owned(), generation, async {
                if let Some(source) = lock_memory(&self.memory).get_at(key, Instant::now()) {
                    return Some(source);
                }
                let _permit = self.downloads.acquire().await.ok()?;
                if *self.generation.lock().await != generation {
                    return None;
                }
                let cached = self.disk.get(key).await;
                let downloaded = cached.is_none();
                let (bytes, content_type) = match cached {
                    Some(image) => image,
                    None => {
                        let client = self.client().await?;
                        let response = image_request(&client, url.clone()).send().await.ok()?;
                        if !response.status().is_success() {
                            return None;
                        }
                        let bytes = limited_image_bytes(response).await.ok()?;
                        let content_type = sniff_image_type(&bytes)?;
                        (bytes, content_type)
                    }
                };
                let source: Arc<str> = image_source(&bytes, content_type).into();
                let current = self.generation.lock().await;
                if *current != generation {
                    return None;
                }
                lock_memory(&self.memory).insert_at(key.to_owned(), source.clone(), Instant::now());
                if downloaded {
                    self.disk.put(key, &bytes).await;
                }
                Some(source)
            })
            .await
            .map(|source| source.to_string())
    }

    async fn usage(&self) -> Result<ImageCacheUsage, String> {
        self.disk
            .ensure_root()
            .await
            .map_err(|error| format!("无法打开图片缓存目录：{error}"))?;
        Ok(self.disk.usage().await.into())
    }
}

#[cfg(any(windows, target_os = "android"))]
pub(crate) fn overlay_image(key: &str) -> Option<Arc<str>> {
    static REQUESTS: LazyLock<StdMutex<LinkedHashMap<String, Instant>>> = LazyLock::new(StdMutex::default);
    use std::sync::LazyLock;
    let now = Instant::now();
    if let Some(images) = CACHE.get()
        && let Some(source) = lock_memory(&images.memory).get_at(key, now)
    {
        return Some(source);
    }
    let mut requests = lock_memory(&REQUESTS);
    if requests.get(key).is_some_and(|last| now.duration_since(*last) < Duration::from_secs(10)) {
        return None;
    }
    static LIMIT: Semaphore = Semaphore::const_new(64);
    let permit = LIMIT.try_acquire().ok()?;
    let url = safe_image_url(key)?;
    requests.insert(key.to_owned(), now);
    if requests.len() > 256 {
        requests.pop_front();
    }
    drop(requests);
    let _ = crate::network::spawn_network(async move {
        let _permit = permit;
        if let Ok(images) = NativeImages::get().await {
            images.source(url).await;
        }
    });
    None
}

fn image_source(bytes: &[u8], content_type: &str) -> String {
    let mut source = format!("data:{content_type};base64,");
    STANDARD.encode_string(bytes, &mut source);
    source
}

pub(crate) fn safe_image_url(value: &str) -> Option<Url> {
    let value = value.trim();
    let mut url = if value.starts_with("//") {
        Url::parse(&format!("https:{value}")).ok()?
    } else {
        Url::parse(value).ok()?
    };
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || !host_is_allowed(url.host_str()?, ALLOWED_IMAGE_HOSTS)
    {
        return None;
    }
    url.set_scheme("https").ok()?;
    url.set_fragment(None);
    Some(url)
}

/// 本机缓存目录及占用。
#[derive(Debug, Clone, JsObject)]
pub struct ImageCacheUsage {
    pub bytes: u64,
    pub files: u64,
    pub path: String,
}

impl From<CacheUsage> for ImageCacheUsage {
    fn from(usage: CacheUsage) -> Self {
        Self {
            bytes: usage.bytes,
            files: usage.files,
            path: usage.path,
        }
    }
}

/// Windows 原生版的独立图片缓存。
#[module]
pub struct ImageCache;

#[module]
impl ImageCache {
    /// 从独立内存与磁盘缓存读取允许 CDN 下的图片，返回经文件头验真的 `data:` URI。
    ///
    /// 同一 URL 的并发请求共用一次读取或下载；内存缓存最多保留 64 MiB、30 分钟。
    /// 非白名单地址、网络失败或非图片响应返回 `null`，调用方显示名字首字。
    pub async fn source(url: String) -> Result<Option<String>, String> {
        let Some(url) = safe_image_url(&url) else {
            return Ok(None);
        };
        run_network(async move { Ok(NativeImages::get().await?.source(url).await) }).await
    }

    /// 返回原生图片缓存的文件数、字节数与可浏览目录。
    pub async fn usage() -> Result<ImageCacheUsage, String> {
        run_network(async {
            let cache = NativeImages::get().await?;
            let _guard = cache.generation.lock().await;
            cache.usage().await
        })
        .await
    }

    /// 清空原生图片的内存与磁盘缓存，并让进行中的请求不再写回。
    pub async fn clear() -> Result<ImageCacheUsage, String> {
        run_network(async {
            let cache = NativeImages::get().await?;
            let mut generation = cache.generation.lock().await;
            *generation += 1;
            lock_memory(&cache.memory).clear();
            cache.requests.clear();
            cache
                .disk
                .clear()
                .await
                .map_err(|error| format!("清除图片缓存失败：{error}"))?;
            cache.usage().await
        })
        .await
    }

    /// 在系统文件管理器中显示原生图片缓存目录。
    pub async fn reveal() -> Result<(), String> {
        let usage = Self::usage().await?;
        reveal_path(usage.path)
            .await
            .map_err(|_| "无法在文件资源管理器中显示图片缓存目录。".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::sync::Notify;

    #[test]
    fn memory_cache_evicts_least_recent_and_expires_entries() {
        let now = Instant::now();
        let mut cache = MemoryCache::new(10, Duration::from_secs(60));
        cache.insert_at("a".into(), "1234".into(), now);
        cache.insert_at("b".into(), "5678".into(), now);
        assert_eq!(
            cache.get_at("a", now + Duration::from_secs(1)).as_deref(),
            Some("1234")
        );
        cache.insert_at("c".into(), "abcd".into(), now + Duration::from_secs(2));
        assert!(cache.get_at("b", now + Duration::from_secs(2)).is_none());
        assert_eq!(cache.bytes, 8);
        assert_eq!(
            cache.get_at("a", now + Duration::from_secs(59)).as_deref(),
            Some("1234")
        );
        assert!(cache.get_at("c", now + Duration::from_secs(62)).is_none());
        assert_eq!(cache.bytes, 4);
        cache.insert_at("large".into(), "x".repeat(11).into(), now);
        assert!(cache.get_at("large", now).is_none());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn coalesces_concurrent_loads_and_retries_after_failure() {
        let requests = Arc::new(Coalescer::default());
        let gate = Arc::new(Notify::new());
        let started = Arc::new(Notify::new());
        let calls = Arc::new(AtomicUsize::new(0));
        let first = {
            let (requests, gate, started, calls) = (
                Arc::clone(&requests),
                Arc::clone(&gate),
                Arc::clone(&started),
                Arc::clone(&calls),
            );
            tokio::spawn(async move {
                requests
                    .coalesce("a".into(), 0, async move {
                        calls.fetch_add(1, Ordering::Relaxed);
                        started.notify_one();
                        gate.notified().await;
                        Some("data:image/png;base64,AA==".into())
                    })
                    .await
            })
        };
        started.notified().await;
        let second = {
            let (requests, calls) = (Arc::clone(&requests), Arc::clone(&calls));
            tokio::spawn(async move {
                requests
                    .coalesce("a".into(), 0, async move {
                        calls.fetch_add(1, Ordering::Relaxed);
                        Some("duplicate".into())
                    })
                    .await
            })
        };
        tokio::task::yield_now().await;
        gate.notify_one();
        assert_eq!(
            first.await.unwrap().as_deref(),
            Some("data:image/png;base64,AA==")
        );
        assert_eq!(
            second.await.unwrap().as_deref(),
            Some("data:image/png;base64,AA==")
        );
        assert_eq!(calls.load(Ordering::Relaxed), 1);

        assert_eq!(requests.coalesce("a".into(), 0, async { None }).await, None);
        assert_eq!(
            requests
                .coalesce("a".into(), 0, async { Some("retry".into()) })
                .await
                .as_deref(),
            Some("retry")
        );
        assert_eq!(calls.load(Ordering::Relaxed), 1);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn clearing_wakes_waiters_and_does_not_remove_new_flight() {
        let requests = Arc::new(Coalescer::default());
        let started = Arc::new(Notify::new());
        let gate = Arc::new(Notify::new());
        let new_started = Arc::new(Notify::new());
        let new_gate = Arc::new(Notify::new());
        let old = {
            let (requests, started, gate) = (
                Arc::clone(&requests),
                Arc::clone(&started),
                Arc::clone(&gate),
            );
            tokio::spawn(async move {
                requests
                    .coalesce("a".into(), 0, async move {
                        started.notify_one();
                        gate.notified().await;
                        Some("old".into())
                    })
                    .await
            })
        };
        started.notified().await;
        let waiter = {
            let requests = Arc::clone(&requests);
            tokio::spawn(async move {
                requests
                    .coalesce("a".into(), 0, async {
                        panic!("等待中的请求不应联网")
                    })
                    .await
            })
        };
        tokio::task::yield_now().await;
        requests.clear();
        assert_eq!(waiter.await.unwrap(), None);
        let new = {
            let (requests, new_started, new_gate) = (
                Arc::clone(&requests),
                Arc::clone(&new_started),
                Arc::clone(&new_gate),
            );
            tokio::spawn(async move {
                requests
                    .coalesce("a".into(), 1, async move {
                        new_started.notify_one();
                        new_gate.notified().await;
                        Some("new".into())
                    })
                    .await
            })
        };
        new_started.notified().await;
        gate.notify_one();
        assert_eq!(old.await.unwrap(), None);
        assert!(
            requests
                .pending
                .lock()
                .unwrap()
                .contains_key(&(1, "a".into()))
        );
        new_gate.notify_one();
        assert_eq!(new.await.unwrap().as_deref(), Some("new"));
    }
}
