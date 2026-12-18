use base64::{Engine, engine::general_purpose::STANDARD};
use nsh_core::element::reveal_path;
use nsh_core::prelude::*;
use reqwest::{Client, Url};
use rlive_image_cache::{
    ALLOWED_IMAGE_HOSTS, CacheUsage, ImageCache as DiskCache, host_is_allowed, image_client,
    image_request, limited_image_bytes, sniff_image_type,
};
use rlive_settings::proxy::ProxyRoute;
use tokio::sync::{Mutex, OnceCell, Semaphore};

use crate::{native_cache_directory, run_network, settings::configured_proxy_route};

static CACHE: OnceCell<NativeImages> = OnceCell::const_new();

struct NativeImages {
    disk: DiskCache,
    downloads: Semaphore,
    generation: Mutex<u64>,
    client: Mutex<Option<(ProxyRoute, Client)>>,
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
        let generation = *self.generation.lock().await;
        let _permit = self.downloads.acquire().await.ok()?;
        if let Some((bytes, content_type)) = self.disk.get(url.as_str()).await {
            return Some(image_source(&bytes, content_type));
        }
        if *self.generation.lock().await != generation {
            return None;
        }
        let client = self.client().await?;
        let response = image_request(&client, url.clone()).send().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        let bytes = limited_image_bytes(response).await.ok()?;
        let content_type = sniff_image_type(&bytes)?;
        {
            let current = self.generation.lock().await;
            if *current != generation {
                return None;
            }
            self.disk.put(url.as_str(), &bytes).await;
        }
        Some(image_source(&bytes, content_type))
    }

    async fn usage(&self) -> Result<ImageCacheUsage, String> {
        self.disk
            .ensure_root()
            .await
            .map_err(|error| format!("无法打开图片缓存目录：{error}"))?;
        Ok(self.disk.usage().await.into())
    }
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
    /// 把允许 CDN 下的头像下载到独立缓存，返回经文件头验真的 `data:` URI。
    ///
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

    /// 清空原生图片缓存，不影响旧版缓存目录。
    pub async fn clear() -> Result<ImageCacheUsage, String> {
        run_network(async {
            let cache = NativeImages::get().await?;
            let mut generation = cache.generation.lock().await;
            *generation += 1;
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
