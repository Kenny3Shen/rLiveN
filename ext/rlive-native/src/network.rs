use std::sync::{LazyLock, OnceLock};
use std::time::Duration;

use reqwest::{Client, Url, header::HeaderMap};
use rlive_live::http_client::DEFAULT_USER_AGENT;
use rlive_settings::proxy::ProxyRoute;
use rlive_stream_proxy::{MediaFormat, MediaRelay};
use tokio::runtime::{Builder, Runtime};
use tokio::task::JoinHandle;

static RUNTIME: OnceLock<Result<Runtime, String>> = OnceLock::new();
pub static RELAY: LazyLock<MediaRelay> = LazyLock::new(MediaRelay::default);

pub(crate) fn runtime() -> Result<&'static Runtime, String> {
    RUNTIME
        .get_or_init(|| {
            Builder::new_multi_thread()
                .worker_threads(4)
                .thread_name("rlive-network")
                .enable_all()
                .build()
                .map_err(|_| "无法启动网络运行时".into())
        })
        .as_ref()
        .map_err(Clone::clone)
}

pub async fn run_network<T: Send + 'static>(
    task: impl Future<Output = Result<T, String>> + Send + 'static,
) -> Result<T, String> {
    spawn_network(task)?
        .await
        .map_err(|_| "网络任务意外结束".to_owned())?
}

pub(crate) fn spawn_network<T: Send + 'static>(
    task: impl Future<Output = T> + Send + 'static,
) -> Result<JoinHandle<T>, String> {
    Ok(runtime()?.spawn(task))
}

pub async fn open_media(
    route: &ProxyRoute,
    upstream: Url,
    format: MediaFormat,
    headers: HeaderMap,
) -> Result<String, String> {
    RELAY
        .open_playback(media_client(route, headers)?, upstream, format, false)
        .await
}

pub fn close_media(local_url: &str) {
    RELAY.close(local_url);
}

pub fn media_client(route: &ProxyRoute, headers: HeaderMap) -> Result<Client, String> {
    route
        .apply_to_client(
            Client::builder()
                .use_native_tls()
                .no_gzip()
                .no_brotli()
                .referer(false)
                .connect_timeout(Duration::from_secs(10))
                .read_timeout(Duration::from_secs(15))
                .user_agent(DEFAULT_USER_AGENT)
                .default_headers(headers),
        )
        .map_err(|_| "代理地址无效")?
        .build()
        .map_err(|_| "媒体客户端初始化失败".into())
}
