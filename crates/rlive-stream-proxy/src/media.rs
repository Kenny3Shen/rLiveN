use std::sync::{Arc, Mutex};
use std::time::Duration;

use reqwest::{Client, Response, Url, header};
use tokio::io::AsyncWriteExt;
use tokio::net::TcpStream;
use tokio::sync::oneshot;
use tokio::task::JoinSet;

use crate::hls::{
    self, HlsDiagnostic, HlsDiagnosticKind, HlsIoPhase, HlsManifestPrefix, HlsMethod,
    HlsRequestLog, HlsResources, ManifestPin,
};
use crate::timeline::{LiveTimeline, unix_ms_now};
use crate::{RelaySessions, local_http};

mod dash;

#[cfg(feature = "flv-remux")]
mod flv;

pub use self::dash::DashTrack;

#[cfg(feature = "flv-remux")]
pub use self::flv::{FlvStartPolicy, FlvStartupEvent, FlvStartupObserver, ffmpeg_path};

const CLOSE_WAIT: Duration = Duration::from_secs(4);
const MANIFEST_CLAIM_WINDOW: Duration = Duration::from_secs(1);
const HLS_MANIFEST_PROBE_BYTES: usize = 1_024;

enum RelayUse {
    OnDemand,
    Playback { share_source: bool },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MediaFormat {
    Mp4,
    Hls,
    BilibiliLiveHls,
    TwitchLiveHls,
    Raw,
}

/// 为原生播放器提供按会话隔离的回环地址。调用方负责构建已配置请求头和路由的客户端。
#[derive(Default)]
pub struct MediaRelay {
    sessions: RelaySessions<RelayEntry>,
}

#[derive(Clone)]
pub(super) struct RelayEntry {
    pub(super) local_url: String,
    pub(super) source: Option<ShareableSource>,
    pub(super) live_timeline: Option<Arc<LiveTimeline>>,
}

#[derive(Clone)]
pub(super) struct ShareableSource {
    upstream: Arc<Mutex<Option<Url>>>,
}

impl ShareableSource {
    fn new(upstream: &Url, enabled: bool) -> Option<Self> {
        enabled.then(|| Self {
            upstream: Arc::new(Mutex::new(Some(upstream.clone()))),
        })
    }

    #[cfg(feature = "flv-remux")]
    fn update(&self, upstream: &Url) {
        if let Ok(mut current) = self.upstream.lock() {
            *current = Some(upstream.clone());
        }
    }

    #[cfg(feature = "flv-remux")]
    fn invalidate(&self) {
        if let Ok(mut current) = self.upstream.lock() {
            *current = None;
        }
    }

    fn shareable_upstream(&self) -> Option<String> {
        let upstream = self.upstream.lock().ok()?;
        let upstream = upstream.as_ref()?;
        shareable_url(upstream).then(|| upstream.as_str().to_owned())
    }
}

fn shareable_url(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some_and(|host| {
            let host = host.trim_end_matches('.');
            !host.eq_ignore_ascii_case("localhost")
                && !host.to_ascii_lowercase().ends_with(".localhost")
                && !host
                    .trim_matches(['[', ']'])
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|address| address.is_loopback() || address.is_unspecified())
        })
        && url.username().is_empty()
        && url.password().is_none()
}

struct HlsState {
    live_start: Option<hls::LiveStart>,
    first_manifest: Mutex<Option<oneshot::Receiver<PrefetchedManifest>>>,
    first_segment: Mutex<Option<FirstSegment>>,
    resources: HlsResources,
    pin: ManifestPin,
    diagnostic: Option<Arc<HlsDiagnostic>>,
    manifest_url: Url,
    timeline: Arc<LiveTimeline>,
}

struct PrefetchedManifest {
    response: reqwest::Result<Response>,
    observed_at_ms: i64,
}

struct FirstSegment {
    path: String,
    response: oneshot::Receiver<Response>,
}

impl HlsState {
    async fn claim_segment(&self, path: &str, head: &str) -> Option<Response> {
        let segment = {
            let mut slot = self.first_segment.lock().unwrap();
            if slot.as_ref()?.path != path || !reusable_first_segment_request(head) {
                return None;
            }
            slot.take()?
        };
        segment.response.await.ok()
    }

    async fn prefetch_segment(
        &self,
        client: &Client,
        url: Url,
        mut sender: oneshot::Sender<Response>,
    ) {
        let fetch = async {
            let request = client
                .get(url)
                .header(header::ACCEPT_ENCODING, "identity")
                .header(header::RANGE, "bytes=0-");
            tokio::select! {
                _ = sender.closed() => {}
                result = request.send() => {
                    if let Ok(response) = result && response.status().is_success() {
                        let _ = sender.send(response);
                    }
                }
            }
        };
        let expire = async {
            tokio::time::sleep(MANIFEST_CLAIM_WINDOW).await;
            self.first_segment.lock().unwrap().take();
        };
        tokio::join!(fetch, expire);
    }
}

struct Preview {
    client: Client,
    upstream: Url,
    local_base: String,
    prefix: String,
    entry: &'static str,
    content_type: &'static str,
    hls: Option<HlsState>,
}

impl MediaRelay {
    pub async fn open(
        &self,
        client: Client,
        upstream: Url,
        format: MediaFormat,
    ) -> Result<String, String> {
        self.start(client, upstream, format, RelayUse::OnDemand)
            .await
    }

    pub async fn open_playback(
        &self,
        client: Client,
        upstream: Url,
        format: MediaFormat,
        share_source: bool,
    ) -> Result<String, String> {
        self.start(
            client,
            upstream,
            format,
            RelayUse::Playback { share_source },
        )
        .await
    }

    async fn start(
        &self,
        client: Client,
        upstream: Url,
        format: MediaFormat,
        usage: RelayUse,
    ) -> Result<String, String> {
        if !matches!(upstream.scheme(), "https" | "http")
            || (format == MediaFormat::Mp4
                && !upstream.path().to_ascii_lowercase().ends_with(".mp4"))
        {
            return Err("仅支持 HTTP(S) HLS 或 MP4 地址".into());
        }
        let prefix = format!("/{}", uuid::Uuid::new_v4());
        let pending = self
            .sessions
            .bind(&prefix)
            .await
            .map_err(|_| "本机媒体端口无法打开")?;
        let is_hls = matches!(
            format,
            MediaFormat::Hls | MediaFormat::BilibiliLiveHls | MediaFormat::TwitchLiveHls
        );
        let (sender, receiver) = if is_hls && matches!(usage, RelayUse::Playback { .. }) {
            let (sender, receiver) = oneshot::channel();
            (Some(sender), Some(receiver))
        } else {
            (None, None)
        };
        let (entry, content_type) = match format {
            MediaFormat::Mp4 => ("/preview.mp4", "video/mp4"),
            MediaFormat::Raw => ("/recording-media", "application/octet-stream"),
            MediaFormat::Hls | MediaFormat::BilibiliLiveHls | MediaFormat::TwitchLiveHls => {
                ("/index.m3u8", "application/octet-stream")
            }
        };
        let local_base = format!("{}{prefix}", pending.origin());
        let local_url = format!("{local_base}{entry}");
        let (hls, live_timeline) = if is_hls {
            let timeline = Arc::new(LiveTimeline::default());
            (
                Some(HlsState {
                    live_start: match format {
                        MediaFormat::BilibiliLiveHls => {
                            Some(hls::LiveStart::Bilibili(Default::default()))
                        }
                        MediaFormat::TwitchLiveHls => {
                            Some(hls::LiveStart::Twitch(Default::default()))
                        }
                        _ => None,
                    },
                    first_manifest: Mutex::new(receiver),
                    first_segment: Mutex::new(None),
                    resources: HlsResources::default(),
                    pin: ManifestPin::default(),
                    diagnostic: HlsDiagnostic::open(),
                    manifest_url: Url::parse(&local_url)
                        .map_err(|_| "本机直播清单地址无效".to_string())?,
                    timeline: Arc::clone(&timeline),
                }),
                Some(timeline),
            )
        } else {
            (None, None)
        };
        let source = ShareableSource::new(
            &upstream,
            matches!(usage, RelayUse::Playback { share_source: true }),
        );
        let preview = Arc::new(Preview {
            client,
            upstream,
            local_base,
            prefix: prefix.clone(),
            entry,
            content_type,
            hls,
        });
        let metadata = RelayEntry {
            local_url: local_url.clone(),
            source,
            live_timeline,
        };
        pending
            .install(metadata, move |listener, mut shutdown| async move {
                let mut handlers = JoinSet::new();
                if let Some(sender) = sender {
                    handlers.spawn(preview.clone().prefetch_manifest(sender));
                }
                loop {
                    tokio::select! {
                        _ = shutdown.changed() => break,
                        result = listener.accept(), if handlers.len() < 16 => {
                            let Ok((socket, _)) = result else { break; };
                            handlers.spawn(preview.clone().serve(socket));
                        }
                        _ = handlers.join_next(), if !handlers.is_empty() => {}
                    }
                }
                drop(listener);
                handlers.shutdown().await;
            })
            .ok_or("预览已关闭")?;
        Ok(local_url)
    }

    pub fn shareable_source(&self, local_url: &str) -> Option<String> {
        let prefix = live_hls_prefix(local_url)?;
        let entry = self.sessions.active_metadata(&prefix)?;
        if entry.local_url != local_url {
            return None;
        }
        entry.source?.shareable_upstream()
    }

    /// 判断地址是否正是当前仍登记在会话表中的本机直播 HLS 入口。
    ///
    /// 只接受本进程为中继签发的回环 URL，并同时核对端口、会话路径和入口文件名。
    pub fn is_active_live_hls(&self, local_url: &str) -> bool {
        let Some(prefix) = live_hls_prefix(local_url) else {
            return false;
        };
        self.sessions
            .active_metadata(&prefix)
            .is_some_and(|entry| entry.local_url == local_url)
    }

    /// 返回 `since_ms` 起首个实际请求的直播媒体分片预计起始 Unix 毫秒。
    ///
    /// 只接受当前活动的本机直播 HLS 会话；未请求到可用分片时返回 `None`。
    pub fn live_segment_start_ms(&self, local_url: &str, since_ms: i64) -> Option<i64> {
        self.live_timeline(local_url)?
            .segment_start_ms_since(since_ms)
    }

    pub fn live_remux_time_ms(
        &self,
        local_url: &str,
        since_ms: i64,
        elapsed_ms: i64,
    ) -> Option<i64> {
        self.live_timeline(local_url)?
            .remux_time_ms(since_ms, elapsed_ms)
    }

    pub fn live_remux_ahead_ms(
        &self,
        local_url: &str,
        since_ms: i64,
        elapsed_ms: i64,
    ) -> Option<i64> {
        self.live_timeline(local_url)?
            .remux_ahead_ms(since_ms, elapsed_ms)
    }

    fn live_timeline(&self, local_url: &str) -> Option<Arc<LiveTimeline>> {
        let prefix = live_hls_prefix(local_url)?;
        let entry = self.sessions.active_metadata(&prefix)?;
        if entry.local_url != local_url {
            return None;
        }
        entry.live_timeline
    }

    /// 封口全部本机直播会话，并等待监听任务、FFmpeg 和临时目录释放。
    ///
    /// 封口后不再接受新的媒体会话。返回 `false` 表示关闭信号已全部发出，
    /// 但仍有任务未在等待预算内结束。
    pub async fn close_all_and_wait(&self) -> bool {
        let ends = self.sessions.close_all();
        let wait_all = async {
            let mut waits = JoinSet::new();
            for end in ends {
                waits.spawn(end.wait());
            }
            while waits.join_next().await.is_some() {}
        };
        tokio::time::timeout(CLOSE_WAIT, wait_all).await.is_ok()
    }

    #[cfg(feature = "flv-remux")]
    async fn stop_and_wait(&self, prefix: &str) -> bool {
        let end = self.sessions.end(prefix);
        self.sessions.stop(prefix);
        match end {
            Some(end) => tokio::time::timeout(CLOSE_WAIT, end.wait()).await.is_ok(),
            None => true,
        }
    }

    pub fn close(&self, local_url: &str) {
        if let Ok(url) = Url::parse(local_url)
            && let Some((prefix, entry)) = url.path().rsplit_once('/')
            && matches!(entry, "index.m3u8" | "preview.mp4" | "recording-media")
        {
            self.sessions.stop(prefix);
        }
    }

    /// 等待已登记的本机直播 HLS 会话的监听任务结束。
    ///
    /// 只接受由 `open` 或 FLV 改封装签发、且仍登记在会话表中的回环 HLS
    /// 地址。未知或已被显式停止并移出的地址返回 `false`。监听任务自然结束
    /// 后仍登记时会立即返回 `true`，注册后会话被关闭也返回 `true`。
    pub async fn wait_until_closed(&self, local_url: &str) -> bool {
        let Some(prefix) = live_hls_prefix(local_url) else {
            return false;
        };
        let Some(end) = self.sessions.end(&prefix) else {
            return false;
        };
        end.wait().await;
        true
    }
}

fn live_hls_prefix(local_url: &str) -> Option<String> {
    let url = Url::parse(local_url).ok()?;
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || url.port().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let id = url.path().strip_suffix("/index.m3u8")?.strip_prefix('/')?;
    let id = uuid::Uuid::parse_str(id).ok()?;
    Some(format!("/{id}"))
}

fn first_local_segment(
    manifest: &str,
    local_base: &str,
    resources: &HlsResources,
) -> Option<(String, Url)> {
    let uri = hls::first_static_segment(manifest)?;
    let path = uri.strip_prefix(local_base)?;
    let url = Url::parse(&resources.resolve_path(path).ok()?).ok()?;
    Some((path.to_owned(), url))
}

fn reusable_first_segment_request(head: &str) -> bool {
    let mut range_seen = false;
    for (name, value) in head
        .lines()
        .skip(1)
        .take_while(|line| !line.is_empty())
        .filter_map(|line| line.split_once(':'))
    {
        let name = name.trim();
        if name.eq_ignore_ascii_case("range") {
            if range_seen || !value.trim().eq_ignore_ascii_case("bytes=0-") {
                return false;
            }
            range_seen = true;
        } else if name.to_ascii_lowercase().starts_with("if-") {
            return false;
        }
    }
    range_seen
}

impl Preview {
    async fn prefetch_manifest(
        self: Arc<Self>,
        mut sender: oneshot::Sender<PrefetchedManifest>,
    ) -> Result<(), String> {
        let fetch = async {
            let request = self
                .client
                .get(self.upstream.clone())
                .header(header::ACCEPT_ENCODING, "identity");
            let response = tokio::select! {
                _ = sender.closed() => return,
                response = request.send() => response,
            };
            let _ = sender.send(PrefetchedManifest {
                response,
                observed_at_ms: unix_ms_now(),
            });
        };
        let expire = async {
            tokio::time::sleep(MANIFEST_CLAIM_WINDOW).await;
            if let Some(hls) = &self.hls {
                hls.first_manifest.lock().unwrap().take();
            }
        };
        tokio::join!(fetch, expire);
        Ok(())
    }

    async fn serve(self: Arc<Self>, socket: TcpStream) -> Result<(), String> {
        let mut diagnostic = HlsRequestLog::new(
            self.hls.as_ref().and_then(|hls| hls.diagnostic.clone()),
            HlsDiagnosticKind::Entry,
            HlsMethod::Other,
        );
        let result = self.serve_response(socket, &mut diagnostic).await;
        diagnostic.finish(&result);
        result
    }

    async fn serve_response(
        &self,
        mut socket: TcpStream,
        diagnostic: &mut HlsRequestLog,
    ) -> Result<(), String> {
        let Some(bytes) = tokio::time::timeout(
            Duration::from_secs(5),
            local_http::read_request_head(&mut socket, local_http::MAX_REQUEST_HEAD_BYTES),
        )
        .await
        .map_err(|_| "读取超时")?
        .map_err(|_| "读取失败")?
        else {
            return Ok(());
        };
        let head = String::from_utf8_lossy(&bytes);
        let (method, target) = local_http::request_line(&head);
        diagnostic.set_method(HlsMethod::from_request(method));
        let target = target.split('?').next().unwrap_or_default();
        let path = target.strip_prefix(&self.prefix).unwrap_or_default();
        let primary = path == self.entry;
        if !primary {
            diagnostic.set_resource(path);
        }
        diagnostic.start();
        let url = if primary {
            self.upstream.clone()
        } else if let Some(url) = self
            .hls
            .as_ref()
            .and_then(|hls| hls.resources.resolve_path(path).ok())
            .and_then(|url| Url::parse(&url).ok())
        {
            url
        } else {
            let result = local_http::write_simple_response(&mut socket, 404, "Not Found", "").await;
            diagnostic.record_response(&result, 404, 0);
            return result;
        };
        match local_http::answer_method_preflight(&mut socket, method).await {
            Ok(true) => {
                diagnostic.local(if method == "OPTIONS" { 204 } else { 405 });
                diagnostic.written(0);
                return Ok(());
            }
            Ok(false) => {}
            Err(_) => {
                diagnostic.failed(0);
                return Err("响应失败".into());
            }
        }

        if method == "GET"
            && !primary
            && let Some(hls) = &self.hls
        {
            hls.timeline
                .record_request(path.strip_prefix('/').unwrap_or(path), unix_ms_now());
        }

        let known_manifest = self.hls.is_some() && (primary || hls::is_hls_manifest(&url, ""));
        let build = |url: String| {
            let mut request = if method == "HEAD" {
                self.client.head(url)
            } else {
                self.client.get(url)
            }
            .header(header::ACCEPT_ENCODING, "identity");
            if !known_manifest {
                for line in head.lines().skip(1).take_while(|line| !line.is_empty()) {
                    if let Some((name, value)) = line.split_once(':')
                        && (name.eq_ignore_ascii_case("range")
                            || name.eq_ignore_ascii_case("if-range"))
                    {
                        request = request.header(name, value.trim());
                    }
                }
            }
            request
        };
        let mut first_playback = false;
        let upstream = HlsRequestLog::wait(Some(diagnostic), HlsIoPhase::UpstreamHeaders, async {
            Ok::<_, &str>(match &self.hls {
                Some(hls) if primary => {
                    let first = if method == "GET" {
                        hls.first_manifest.lock().unwrap().take()
                    } else {
                        None
                    };
                    match first {
                        Some(receiver) => {
                            first_playback = true;
                            let manifest = receiver.await.map_err(|_| "清单请求已取消")?;
                            (manifest.response, manifest.observed_at_ms)
                        }
                        None => (hls.pin.send(url.into(), build).await, unix_ms_now()),
                    }
                }
                Some(hls) if cfg!(any(windows, test)) && method == "GET" && !known_manifest => {
                    let response = match hls.claim_segment(path, &head).await {
                        Some(response) => Ok(response),
                        None => build(url.into()).send().await,
                    };
                    (response, unix_ms_now())
                }
                _ => (build(url.into()).send().await, unix_ms_now()),
            })
        })
        .await;
        let (response, manifest_observed_ms) = upstream.map_err(|error| {
            diagnostic.upstream_error();
            error
        })?;
        let Ok(mut response) = response else {
            diagnostic.upstream_error();
            let result =
                local_http::write_simple_response(&mut socket, 502, "Bad Gateway", "").await;
            diagnostic.record_response(&result, 502, 0);
            return result;
        };
        diagnostic.upstream(response.status().as_u16());

        let mut prefix = Vec::new();
        if method == "GET"
            && response.status().is_success()
            && let Some(hls) = self.hls.as_ref()
        {
            let mut manifest = known_manifest
                || hls::is_hls_manifest(
                    response.url(),
                    response_header(&response, header::CONTENT_TYPE).unwrap_or_default(),
                );
            if !manifest {
                manifest = match probe_hls_manifest(&mut response, &mut prefix, diagnostic).await {
                    Ok(manifest) => manifest,
                    Err(_) => {
                        diagnostic.upstream_error();
                        let result = local_http::write_simple_response(
                            &mut socket,
                            502,
                            "Bad Gateway",
                            "无法读取上游媒体",
                        )
                        .await;
                        diagnostic.record_response(&result, 502, 0);
                        return result;
                    }
                };
            }
            if manifest {
                let body = hls::read_manifest_logged(&mut response, prefix, Some(diagnostic)).await;
                let body = match body {
                    Ok(body) => body,
                    Err(_) => {
                        diagnostic.upstream_error();
                        let result = local_http::write_simple_response(
                            &mut socket,
                            502,
                            "Bad Gateway",
                            "无法读取 HLS 清单",
                        )
                        .await;
                        diagnostic.record_response(&result, 502, 0);
                        return result;
                    }
                };
                if !hls::looks_like_hls_manifest(body.as_bytes()) {
                    diagnostic.upstream_error();
                    let result = local_http::write_simple_response(
                        &mut socket,
                        502,
                        "Bad Gateway",
                        "上游没有返回 HLS 清单",
                    )
                    .await;
                    diagnostic.record_response(&result, 502, 0);
                    return result;
                }
                if primary {
                    hls.pin.remember(&self.upstream, response.url());
                }
                let missing = format!("{}/unavailable", self.local_base);
                let body = if primary
                    && method == "GET"
                    && let Some(start) = &hls.live_start
                {
                    start.trim(&body).unwrap_or(body)
                } else {
                    body
                };
                let body = hls::rewrite_hls_manifest(
                    &body,
                    response.url(),
                    &self.local_base,
                    &hls.resources,
                    Some(&missing),
                );
                diagnostic.observe_manifest(&body, &self.local_base);
                hls.timeline.observe_manifest(
                    &body,
                    &hls.manifest_url,
                    &self.prefix,
                    manifest_observed_ms,
                );
                let segment = if cfg!(any(windows, test))
                    && first_playback
                    && let Some((path, url)) =
                        first_local_segment(&body, &self.local_base, &hls.resources)
                    && !hls::is_hls_manifest(&url, "")
                {
                    let (sender, response) = oneshot::channel();
                    *hls.first_segment.lock().unwrap() = Some(FirstSegment { path, response });
                    Some((url, sender))
                } else {
                    None
                };
                let result =
                    hls::write_manifest_response(&mut socket, 200, "OK", &body, Some(diagnostic))
                        .await;
                diagnostic.record_response(&result, 200, body.len() as u64);
                diagnostic.finish(&result);
                drop(socket);
                if result.is_ok()
                    && let Some((url, sender)) = segment
                {
                    hls.prefetch_segment(&self.client, url, sender).await;
                }
                return result;
            }
        }

        let default_content_type = if known_manifest {
            "application/vnd.apple.mpegurl"
        } else {
            self.content_type
        };
        let status = response.status();
        let status_code = status.as_u16();
        let content_length = response_header(&response, header::CONTENT_LENGTH);
        let content_range = response_header(&response, header::CONTENT_RANGE);
        let header_result = HlsRequestLog::wait(
            Some(diagnostic),
            HlsIoPhase::DownstreamWrite,
            local_http::write_media_headers(
                &mut socket,
                status_code,
                status.canonical_reason().unwrap_or(""),
                response_header(&response, header::CONTENT_TYPE).unwrap_or(default_content_type),
                content_length,
                content_range,
                "no-store",
            ),
        )
        .await;
        if let Err(error) = header_result {
            diagnostic.failed(0);
            return Err(error);
        }
        diagnostic.local(status_code);
        diagnostic.expect_resource_body(content_length, content_range);
        let mut written = 0_u64;
        if method == "GET" {
            if !prefix.is_empty() {
                if HlsRequestLog::wait(
                    Some(diagnostic),
                    HlsIoPhase::DownstreamWrite,
                    socket.write_all(&prefix),
                )
                .await
                .is_err()
                {
                    diagnostic.failed(written);
                    return Err("播放连接已关闭".into());
                }
                written += prefix.len() as u64;
                diagnostic.advance(written);
            }
            loop {
                let chunk = match HlsRequestLog::wait(
                    Some(diagnostic),
                    HlsIoPhase::UpstreamBody,
                    response.chunk(),
                )
                .await
                {
                    Ok(Some(chunk)) => chunk,
                    Ok(None) => break,
                    Err(_) => {
                        diagnostic.upstream_error();
                        diagnostic.failed(written);
                        return Err("媒体读取失败".into());
                    }
                };
                if HlsRequestLog::wait(
                    Some(diagnostic),
                    HlsIoPhase::DownstreamWrite,
                    socket.write_all(&chunk),
                )
                .await
                .is_err()
                {
                    diagnostic.failed(written);
                    return Err("播放连接已关闭".into());
                }
                written += chunk.len() as u64;
                diagnostic.advance(written);
            }
        }
        diagnostic.finish_resource(written);
        Ok(())
    }
}

async fn probe_hls_manifest(
    response: &mut Response,
    prefix: &mut Vec<u8>,
    diagnostic: &mut HlsRequestLog,
) -> reqwest::Result<bool> {
    while prefix.len() < HLS_MANIFEST_PROBE_BYTES {
        let Some(chunk) =
            HlsRequestLog::wait(Some(diagnostic), HlsIoPhase::UpstreamBody, response.chunk())
                .await?
        else {
            break;
        };
        prefix.extend_from_slice(&chunk);
        match hls::classify_manifest_prefix(prefix) {
            HlsManifestPrefix::Manifest => return Ok(true),
            HlsManifestPrefix::Other => return Ok(false),
            HlsManifestPrefix::NeedMore => {}
        }
    }
    Ok(false)
}

fn response_header(response: &Response, name: header::HeaderName) -> Option<&str> {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
}

#[cfg(test)]
mod tests {
    use super::{
        Client, HLS_MANIFEST_PROBE_BYTES, MediaFormat, MediaRelay, ShareableSource, Url, hls,
        live_hls_prefix, local_http, reusable_first_segment_request, shareable_url, unix_ms_now,
    };
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::sync::oneshot;
    use tokio::time::timeout;

    async fn playback() -> (MediaRelay, Client, TcpListener, String) {
        playback_with_format(MediaFormat::Hls).await
    }

    async fn playback_with_format(
        format: MediaFormat,
    ) -> (MediaRelay, Client, TcpListener, String) {
        let origin = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!(
            "http://{}/index.m3u8",
            origin.local_addr().unwrap()
        ))
        .unwrap();
        let client = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(4))
            .build()
            .unwrap();
        let relay = MediaRelay::default();
        let local = relay
            .open_playback(client.clone(), url, format, false)
            .await
            .unwrap();
        (relay, client, origin, local)
    }

    async fn accept_manifest(origin: &TcpListener) -> TcpStream {
        accept_request(origin, "get /index.m3u8 ").await.0
    }

    async fn fetch_live_manifest(
        origin: &TcpListener,
        client: &Client,
        local: &str,
        manifest: &str,
    ) -> Vec<String> {
        let request = client.get(local).send();
        let upstream = async {
            let mut upstream = accept_manifest(origin).await;
            write_media_response(
                &mut upstream,
                "200 OK",
                "application/vnd.apple.mpegurl",
                manifest.as_bytes(),
            )
            .await;
        };
        let (response, ()) = tokio::join!(request, upstream);
        let body = response.unwrap().text().await.unwrap();
        body.lines()
            .filter(|line| line.starts_with("http://127.0.0.1:"))
            .map(str::to_owned)
            .collect()
    }

    async fn accept_request(origin: &TcpListener, expected: &str) -> (TcpStream, String) {
        timeout(Duration::from_secs(3), async {
            let (mut socket, _) = origin.accept().await.unwrap();
            let request = local_http::read_request_head(&mut socket, 8192)
                .await
                .unwrap()
                .unwrap();
            let request = String::from_utf8(request).unwrap().to_ascii_lowercase();
            assert!(request.starts_with(expected), "{request}");
            assert!(request.contains("accept-encoding: identity"));
            (socket, request)
        })
        .await
        .unwrap()
    }

    async fn write_media_response(
        socket: &mut TcpStream,
        status: &str,
        content_type: &str,
        body: &[u8],
    ) {
        socket
            .write_all(
                format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        socket.write_all(body).await.unwrap();
        socket.flush().await.unwrap();
    }

    const STATIC_MANIFEST: &str = concat!(
        "#EXTM3U\n",
        "#EXT-X-VERSION:3\n",
        "#EXT-X-TARGETDURATION:4\n",
        "#EXTINF:4,\n",
        "first.ts\n",
        "#EXT-X-ENDLIST\n",
    );

    fn diagnostic_preview(
        origin: &TcpListener,
    ) -> (std::sync::Arc<super::Preview>, std::path::PathBuf) {
        let path =
            std::env::temp_dir().join(format!("rlive-hls-io-{}.jsonl", uuid::Uuid::new_v4()));
        let upstream = Url::parse(&format!(
            "http://{}/segment.ts",
            origin.local_addr().unwrap()
        ))
        .unwrap();
        let resources = hls::HlsResources::default();
        assert_eq!(resources.register(upstream.to_string()), 1);
        let local_base = "http://127.0.0.1/session".to_owned();
        let preview = super::Preview {
            client: Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(8))
                .build()
                .unwrap(),
            upstream,
            prefix: "/session".to_owned(),
            entry: "/index.m3u8",
            content_type: "application/octet-stream",
            hls: Some(super::HlsState {
                live_start: None,
                first_manifest: Default::default(),
                first_segment: Default::default(),
                resources,
                pin: Default::default(),
                diagnostic: hls::HlsDiagnostic::open_path(path.clone()),
                manifest_url: Url::parse(&format!("{local_base}/index.m3u8")).unwrap(),
                timeline: Default::default(),
            }),
            local_base,
        };
        (std::sync::Arc::new(preview), path)
    }

    async fn diagnostic_client() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap())
            .await
            .unwrap();
        let (server, _) = listener.accept().await.unwrap();
        client
            .write_all(b"GET /session/hls/1.ts HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .await
            .unwrap();
        (client, server)
    }

    fn take_finished_diagnostic(path: std::path::PathBuf) -> String {
        let contents = std::fs::read_to_string(&path).unwrap();
        std::fs::remove_file(path).unwrap();
        let records = contents.lines().collect::<Vec<_>>();
        assert_eq!(records.len(), 2, "{contents}");
        assert!(records[0].contains("\"phase\":\"started\""));
        assert!(records[1].contains("\"phase\":\"finished\""));
        records[1].to_owned()
    }

    fn diagnostic_ms(line: &str, field: &str) -> u64 {
        let (_, value) = line.split_once(&format!("\"{field}\":")).unwrap();
        value.split([',', '}']).next().unwrap().parse().unwrap()
    }

    #[tokio::test]
    async fn hls_diagnostics_separate_upstream_body_wait_and_failures() {
        let origin = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (preview, path) = diagnostic_preview(&origin);
        let (mut client, server) = diagnostic_client().await;
        let delay = Duration::from_millis(75);
        let upstream = async {
            let (mut socket, _) = accept_request(&origin, "get /segment.ts ").await;
            tokio::time::sleep(delay).await;
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\n")
                .await
                .unwrap();
            tokio::time::sleep(delay).await;
            socket.write_all(b"media").await.unwrap();
        };
        let downstream = async {
            let mut contents = Vec::new();
            client.read_to_end(&mut contents).await.unwrap();
        };
        let (result, _, _) = tokio::join!(preview.serve(server), upstream, downstream);
        assert!(result.is_err());
        let line = take_finished_diagnostic(path);
        assert!(line.contains("\"outcome\":\"upstream-error\""), "{line}");
        assert!(line.contains("\"cancelledDuring\":null"), "{line}");
        assert!(
            diagnostic_ms(&line, "upstreamHeadersWaitMs") >= 70,
            "{line}"
        );
        assert!(diagnostic_ms(&line, "upstreamBodyWaitMs") >= 70, "{line}");
        assert!(
            diagnostic_ms(&line, "downstreamWriteWaitMs")
                < diagnostic_ms(&line, "upstreamBodyWaitMs"),
            "{line}"
        );
    }

    #[tokio::test]
    async fn hls_diagnostics_attribute_cancelled_socket_backpressure() {
        let origin = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (preview, path) = diagnostic_preview(&origin);
        let (mut client, server) = diagnostic_client().await;
        let relay = tokio::spawn(preview.serve(server));
        let upstream = tokio::spawn(async move {
            let (mut socket, _) = accept_request(&origin, "get /segment.ts ").await;
            socket
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 67108864\r\nConnection: close\r\n\r\n",
                )
                .await
                .unwrap();
            let block = vec![0x47; 64 * 1024];
            for _ in 0..1024 {
                socket.write_all(&block).await?;
            }
            Ok::<_, std::io::Error>(())
        });
        timeout(
            Duration::from_secs(2),
            local_http::read_request_head(&mut client, 8192),
        )
        .await
        .unwrap()
        .unwrap()
        .unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        relay.abort();
        assert!(relay.await.unwrap_err().is_cancelled());
        drop(client);
        upstream.abort();
        let _ = upstream.await;
        let line = take_finished_diagnostic(path);
        assert!(line.contains("\"outcome\":\"cancelled\""), "{line}");
        assert!(
            line.contains("\"cancelledDuring\":\"downstream-write\""),
            "{line}"
        );
        assert!(
            diagnostic_ms(&line, "downstreamWriteWaitMs") >= 150,
            "{line}"
        );
        assert!(
            diagnostic_ms(&line, "downstreamWriteWaitMs")
                > diagnostic_ms(&line, "upstreamBodyWaitMs"),
            "{line}"
        );
    }

    const EXTENSIONLESS_VARIANT: &str = concat!(
        "#EXTM3U\n",
        "#EXT-X-STREAM-INF:BANDWIDTH=1000000\n",
        "variant\n",
    );

    #[tokio::test]
    async fn hls_probe_streams_binary_prefix_before_the_rest_of_the_range() {
        let (relay, client, origin, local) = playback().await;
        let resources = fetch_live_manifest(&origin, &client, &local, EXTENSIONLESS_VARIANT).await;
        let first = b"\x00\x01\x02\x03binary";
        let tail = [0x47; 2048];
        let length = first.len() + tail.len();
        let range = format!("bytes=10-{}", 9 + length);
        let content_range = format!("bytes 10-{}/{}", 9 + length, 10 + length);
        let (received, waiting) = oneshot::channel();
        let downstream = async {
            let mut response = client
                .get(&resources[0])
                .header("Range", &range)
                .send()
                .await
                .unwrap();
            assert_eq!(response.status().as_u16(), 206);
            assert_eq!(response.content_length(), Some(length as u64));
            assert_eq!(response.headers()["content-range"], content_range);
            let mut prefix = Vec::new();
            while prefix.len() < first.len() {
                prefix.extend(response.chunk().await.unwrap().unwrap());
            }
            assert_eq!(prefix, first);
            received.send(()).unwrap();
            assert_eq!(response.bytes().await.unwrap().as_ref(), tail);
        };
        let upstream = async {
            let (mut socket, request) = accept_request(&origin, "get /variant ").await;
            assert!(request.contains(&format!("range: {range}\r\n")));
            socket
                .write_all(
                    format!("HTTP/1.1 206 Partial Content\r\nContent-Type: application/octet-stream\r\nContent-Length: {length}\r\nContent-Range: {content_range}\r\nConnection: close\r\n\r\n").as_bytes(),
                )
                .await
                .unwrap();
            socket.write_all(first).await.unwrap();
            waiting.await.unwrap();
            socket.write_all(&tail).await.unwrap();
        };
        timeout(Duration::from_secs(2), async {
            tokio::join!(downstream, upstream);
        })
        .await
        .expect("首块二进制数据应在上游发送剩余正文前送达");
        assert!(relay.close_all_and_wait().await);
    }

    #[tokio::test]
    async fn hls_probe_rewrites_extensionless_manifest_with_split_marker() {
        let (relay, client, origin, local) = playback().await;
        let resources = fetch_live_manifest(&origin, &client, &local, EXTENSIONLESS_VARIANT).await;
        let leading_spaces = [b' '; HLS_MANIFEST_PROBE_BYTES - b"\xef\xbb\xbf \t#EXTM3U".len()];
        let upstream = async {
            let (mut socket, _) = accept_request(&origin, "get /variant ").await;
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n")
                .await
                .unwrap();
            for chunk in [
                b"\xef".as_slice(),
                b"\xbb\xbf",
                &leading_spaces,
                b" \t#E",
                b"XTM3U\n#EXTINF:4,\nsegment.ts?origin-only=1\n",
            ] {
                socket
                    .write_all(format!("{:x}\r\n", chunk.len()).as_bytes())
                    .await
                    .unwrap();
                socket.write_all(chunk).await.unwrap();
                socket.write_all(b"\r\n").await.unwrap();
            }
            socket.write_all(b"0\r\n\r\n").await.unwrap();
        };
        let (response, ()) = tokio::join!(client.get(&resources[0]).send(), upstream);
        let response = response.unwrap();
        assert_eq!(response.status().as_u16(), 200);
        assert_eq!(
            response.headers()["content-type"],
            "application/vnd.apple.mpegurl; charset=utf-8"
        );
        let body = response.text().await.unwrap();
        assert!(body.trim_start().starts_with("#EXTM3U"));
        assert!(
            body.lines()
                .any(|line| { line.starts_with("http://127.0.0.1:") && line.ends_with(".ts") })
        );
        assert!(!body.contains("origin-only"));
        assert!(relay.close_all_and_wait().await);
    }

    #[tokio::test]
    async fn hls_probe_forwards_the_probe_window_before_a_late_upstream_error() {
        let (relay, client, origin, local) = playback().await;
        let resources = fetch_live_manifest(&origin, &client, &local, EXTENSIONLESS_VARIANT).await;
        let mut first = [b' '; HLS_MANIFEST_PROBE_BYTES];
        first[HLS_MANIFEST_PROBE_BYTES - 1] = b'#';
        let (received, waiting) = oneshot::channel();
        let downstream = async {
            let mut response = client.get(&resources[0]).send().await.unwrap();
            assert_eq!(response.status().as_u16(), 200);
            let mut prefix = Vec::new();
            while prefix.len() < first.len() {
                prefix.extend(response.chunk().await.unwrap().unwrap());
            }
            assert_eq!(prefix, first);
            received.send(()).unwrap();
            assert!(response.chunk().await.is_err());
        };
        let upstream = async {
            let (mut socket, _) = accept_request(&origin, "get /variant ").await;
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2048\r\nConnection: close\r\n\r\n")
                .await
                .unwrap();
            socket.write_all(&first).await.unwrap();
            waiting.await.unwrap();
        };
        timeout(Duration::from_secs(2), async {
            tokio::join!(downstream, upstream);
        })
        .await
        .expect("达到探测窗口后应开始透传，不能等待分类");
        assert!(relay.close_all_and_wait().await);
    }

    #[tokio::test]
    async fn hls_probe_returns_bad_gateway_when_body_fails_before_classification() {
        let (relay, client, origin, local) = playback().await;
        let resources = fetch_live_manifest(&origin, &client, &local, EXTENSIONLESS_VARIANT).await;
        let upstream = async {
            let (mut socket, _) = accept_request(&origin, "get /variant ").await;
            socket
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 2048\r\nConnection: close\r\n\r\n#EXT",
                )
                .await
                .unwrap();
        };
        let (response, ()) = tokio::join!(client.get(&resources[0]).send(), upstream);
        assert_eq!(response.unwrap().status().as_u16(), 502);
        assert!(relay.close_all_and_wait().await);
    }

    #[tokio::test]
    async fn playback_consumes_first_manifest_once_then_refreshes() {
        let (relay, client, origin, local) = playback().await;
        let mut first = accept_manifest(&origin).await;
        let body = "#EXTM3U\n#EXTINF:4,\nsecret.ts\n";
        hls::write_manifest_response(&mut first, 200, "OK", body, None)
            .await
            .unwrap();
        drop(first);
        let result = client
            .get(&local)
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(result.starts_with("#EXTM3U"));
        assert!(!result.contains("secret.ts"));
        let refresh = async {
            let mut next = accept_manifest(&origin).await;
            hls::write_manifest_response(&mut next, 200, "OK", "#EXTM3U\n#EXT-X-ENDLIST\n", None)
                .await
                .unwrap();
        };
        let (response, ()) = tokio::join!(client.get(&local).send(), refresh);
        assert!(
            response
                .unwrap()
                .text()
                .await
                .unwrap()
                .contains("#EXT-X-ENDLIST")
        );
        assert!(relay.close_all_and_wait().await);
    }

    #[tokio::test]
    async fn hls_refresh_does_not_retry_the_same_entry_on_http_error() {
        let (relay, client, origin, local) = playback().await;
        fetch_live_manifest(&origin, &client, &local, "#EXTM3U\n").await;

        let upstream = async move {
            let mut entry = accept_manifest(&origin).await;
            write_media_response(&mut entry, "503 Service Unavailable", "text/plain", b"busy")
                .await;
            drop(origin);
        };
        let (result, ()) = tokio::join!(client.get(&local).send(), upstream);
        let response = result.unwrap();
        assert_eq!(response.status(), 503);
        assert_eq!(response.text().await.unwrap(), "busy");
        assert!(relay.close_all_and_wait().await);
    }

    #[tokio::test]
    async fn hls_refresh_falls_back_from_redirect_then_stops_using_old_target() {
        let (relay, client, origin, local) = playback().await;
        let mut entry = accept_manifest(&origin).await;
        entry
            .write_all(b"HTTP/1.1 302 Found\r\nLocation: /redirect.m3u8\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        drop(entry);
        let manifest = "#EXTM3U\n";
        let mut redirected = accept_request(&origin, "get /redirect.m3u8 ").await.0;
        hls::write_manifest_response(&mut redirected, 200, "OK", manifest, None)
            .await
            .unwrap();
        drop(redirected);
        assert_eq!(client.get(&local).send().await.unwrap().status(), 200);

        let upstream = async {
            let mut redirected = accept_request(&origin, "get /redirect.m3u8 ").await.0;
            write_media_response(&mut redirected, "404 Not Found", "text/plain", b"").await;
            let mut entry = accept_manifest(&origin).await;
            hls::write_manifest_response(&mut entry, 200, "OK", manifest, None)
                .await
                .unwrap();
        };
        let (result, ()) = tokio::join!(client.get(&local).send(), upstream);
        assert_eq!(result.unwrap().status(), 200);
        fetch_live_manifest(&origin, &client, &local, manifest).await;
        assert!(relay.close_all_and_wait().await);
    }

    #[tokio::test]
    async fn twitch_start_keeps_the_next_segment_available_across_refreshes() {
        let window = |first: u64| {
            let mut body = format!(
                "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:{first}\n\
                 #EXT-X-TWITCH-LIVE-SEQUENCE:100\n#EXT-X-TWITCH-ELAPSED-SECS:30\n#EXT-X-TWITCH-TOTAL-SECS:60\n"
            );
            for sequence in first..first + 15 {
                let second = (sequence - 100) * 2;
                body.push_str(&format!(
                    "#EXT-X-PROGRAM-DATE-TIME:2027-01-01T00:00:{second:02}Z\n#EXTINF:2,live\n{sequence}.ts\n"
                ));
            }
            body
        };
        let (relay, client, origin, local) = playback_with_format(MediaFormat::TwitchLiveHls).await;
        let since = unix_ms_now();
        let segments = fetch_live_manifest(&origin, &client, &local, &window(100)).await;
        assert_eq!(segments.len(), 9);
        let upstream = async {
            let (mut socket, _) = accept_request(&origin, "get /106.ts ").await;
            let refreshed = fetch_live_manifest(&origin, &client, &local, &window(104)).await;
            assert_eq!(refreshed.len(), 13);
            assert!(refreshed.starts_with(&segments));
            write_media_response(&mut socket, "200 OK", "video/mp2t", b"first").await;
        };
        let (response, ()) = tokio::join!(client.get(&segments[0]).send(), upstream);
        assert_eq!(response.unwrap().text().await.unwrap(), "first");
        let expected = chrono::DateTime::parse_from_rfc3339("2027-01-01T00:00:12Z")
            .unwrap()
            .timestamp_millis();
        assert_eq!(relay.live_segment_start_ms(&local, since), Some(expected));
        assert!(relay.close_all_and_wait().await);

        let (relay, client, origin, local) = playback().await;
        let segments = fetch_live_manifest(&origin, &client, &local, &window(100)).await;
        assert_eq!(segments.len(), 15);
        assert!(relay.close_all_and_wait().await);
    }

    #[tokio::test]
    async fn bilibili_playback_starts_timeline_at_the_retained_keyframe() {
        let manifest = concat!(
            "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-START:TIME-OFFSET=0\n",
            "#EXT-X-MEDIA-SEQUENCE:41\n#EXT-X-TARGETDURATION:1\n#EXT-X-MAP:URI=\"init.mp4\"\n",
            "#EXT-BILI-AUX:0|K|1|2\n#EXTINF:1.00,\n41.m4s\n",
            "#EXT-BILI-AUX:1|N|1|2\n#EXTINF:1.00,\n42.m4s\n",
            "#EXT-BILI-AUX:2|K|1|2\n#EXTINF:1.00,\n43.m4s\n",
            "#EXT-BILI-AUX:3|N|1|2\n#EXTINF:1.00,\n44.m4s\n",
        );
        let since = unix_ms_now();
        let (relay, client, origin, local) =
            playback_with_format(MediaFormat::BilibiliLiveHls).await;
        let segments = fetch_live_manifest(&origin, &client, &local, manifest).await;
        let received = unix_ms_now();
        assert_eq!(segments.len(), 2);
        assert_eq!(relay.live_segment_start_ms(&local, since), None);
        let upstream = async {
            let (mut socket, _) = accept_request(&origin, "get /43.m4s ").await;
            write_media_response(&mut socket, "200 OK", "video/mp4", b"key").await;
        };
        let (response, ()) = tokio::join!(client.get(&segments[0]).send(), upstream);
        assert_eq!(response.unwrap().text().await.unwrap(), "key");
        let anchor = relay.live_segment_start_ms(&local, since).unwrap();
        assert!((since..=received).contains(&(anchor + 2_000)));
        let refreshed = format!("{manifest}#EXT-BILI-AUX:4|K|1|2\n#EXTINF:1.00,\n45.m4s\n");
        let next = fetch_live_manifest(&origin, &client, &local, &refreshed).await;
        assert_eq!(next.len(), 3);
        assert!(next.starts_with(&segments));
        assert_eq!(relay.live_segment_start_ms(&local, since), Some(anchor));
        assert!(relay.close_all_and_wait().await);

        let (relay, client, origin, local) = playback().await;
        let original = fetch_live_manifest(&origin, &client, &local, manifest).await;
        assert_eq!(original.len(), 4);
        assert!(relay.close_all_and_wait().await);
    }

    #[tokio::test]
    async fn live_segment_start_uses_first_actual_get_and_keeps_first_observation() {
        let (relay, client, origin, local) = playback().await;
        let since = unix_ms_now();
        assert_eq!(relay.live_segment_start_ms(&local, since), None);
        assert_eq!(
            relay.live_segment_start_ms(&local.replace("index.m3u8", "other.m3u8"), since),
            None
        );

        let manifest = concat!(
            "#EXTM3U\n",
            "#EXT-X-VERSION:3\n",
            "#EXT-X-TARGETDURATION:4\n",
            "#EXTINF:4,\n",
            "first.ts\n",
            "#EXTINF:4,\n",
            "second.ts\n",
        );
        let segments = fetch_live_manifest(&origin, &client, &local, manifest).await;
        assert_eq!(segments.len(), 2);

        let head = client.head(&segments[1]).send();
        let upstream = async {
            let (mut socket, _) = accept_request(&origin, "head /second.ts ").await;
            write_media_response(&mut socket, "200 OK", "video/mp2t", b"").await;
        };
        let (response, ()) = tokio::join!(head, upstream);
        assert!(response.unwrap().status().is_success());
        assert_eq!(relay.live_segment_start_ms(&local, since), None);

        let request = client.get(&segments[1]).send();
        let upstream = async {
            let (mut socket, _) = accept_request(&origin, "get /second.ts ").await;
            write_media_response(&mut socket, "200 OK", "video/mp2t", b"second").await;
        };
        let (response, ()) = tokio::join!(request, upstream);
        assert_eq!(response.unwrap().text().await.unwrap(), "second");
        let second_start = relay.live_segment_start_ms(&local, since).unwrap();
        assert_eq!(relay.live_remux_ahead_ms(&local, since, 0), None);

        let since_first_segment = unix_ms_now().saturating_add(1);
        tokio::time::sleep(Duration::from_millis(2)).await;
        let refreshed = fetch_live_manifest(&origin, &client, &local, manifest).await;
        assert_eq!(refreshed, segments);
        let request = client.get(&refreshed[0]).send();
        let upstream = async {
            let (mut socket, _) = accept_request(&origin, "get /first.ts ").await;
            write_media_response(&mut socket, "200 OK", "video/mp2t", b"first").await;
        };
        let (response, ()) = tokio::join!(request, upstream);
        assert_eq!(response.unwrap().text().await.unwrap(), "first");

        assert_eq!(
            relay.live_segment_start_ms(&local, since_first_segment),
            Some(second_start - 4_000)
        );
        assert!(relay.close_all_and_wait().await);
        assert_eq!(relay.live_segment_start_ms(&local, 0), None);
    }

    #[tokio::test]
    async fn remux_ahead_requires_the_active_playback_url() {
        let (relay, _client, _origin, local) = playback().await;
        let timeline = relay.live_timeline(&local).unwrap();
        timeline.observe_manifest(
            "#EXTM3U\n#EXTINF:4,\nsegment-000000001.ts\n",
            &Url::parse(&local).unwrap(),
            &live_hls_prefix(&local).unwrap(),
            100_000,
        );
        timeline.record_segment("segment-000000001.ts", 100_010, Some(100_000));
        assert_eq!(relay.live_remux_ahead_ms(&local, 0, 500), Some(3_500));
        let other = local.replace("index.m3u8", "other.m3u8");
        assert_eq!(relay.live_remux_ahead_ms(&other, 0, 500), None);
        relay.close(&local);
        assert_eq!(relay.live_remux_ahead_ms(&local, 0, 500), None);
    }

    #[tokio::test]
    async fn closing_playback_or_missing_claim_cancels_pending_manifest() {
        for close in [true, false] {
            let (relay, _client, origin, local) = playback().await;
            let mut request = accept_manifest(&origin).await;
            if close {
                relay.close(&local);
            }
            let mut byte = [0];
            let read = timeout(Duration::from_secs(3), request.read(&mut byte))
                .await
                .unwrap();
            assert!(matches!(read, Ok(0) | Err(_)));
            assert!(relay.close_all_and_wait().await);
        }
    }

    async fn static_playback() -> (MediaRelay, Client, TcpListener, String, TcpStream) {
        let (relay, client, origin, local) = playback().await;
        let mut entry = accept_manifest(&origin).await;
        hls::write_manifest_response(&mut entry, 200, "OK", STATIC_MANIFEST, None)
            .await
            .unwrap();
        drop(entry);
        let body = client
            .get(local)
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        let segment = hls::first_static_segment(&body).unwrap().to_owned();
        let (socket, request) = accept_request(&origin, "get /first.ts ").await;
        assert!(request.contains("range: bytes=0-\r\n"));
        (relay, client, origin, segment, socket)
    }

    #[tokio::test]
    async fn static_playback_prefetches_and_reuses_first_segment() {
        let (relay, client, _origin, segment, mut socket) = static_playback().await;
        let request = client.get(segment).header("Range", "bytes=0-").send();
        let upstream = write_media_response(&mut socket, "200 OK", "video/mp2t", b"prefetched");
        let (response, ()) = tokio::join!(request, upstream);
        assert_eq!(response.unwrap().text().await.unwrap(), "prefetched");
        assert!(relay.close_all_and_wait().await);
    }

    #[tokio::test]
    async fn prefetch_failure_and_other_range_fall_back_to_upstream() {
        let (relay, client, origin, segment, mut socket) = static_playback().await;
        write_media_response(&mut socket, "503 Service Unavailable", "text/plain", b"").await;
        drop(socket);
        for (range, status) in [("bytes=0-3", "206 Partial Content"), ("bytes=0-", "200 OK")] {
            let request = client.get(&segment).header("Range", range).send();
            let upstream = async {
                let (mut socket, request) = accept_request(&origin, "get /first.ts ").await;
                assert!(request.contains(&format!("range: {range}\r\n")));
                write_media_response(&mut socket, status, "video/mp2t", b"data").await;
            };
            let (response, ()) = tokio::join!(request, upstream);
            assert_eq!(response.unwrap().text().await.unwrap(), "data");
        }
        assert!(relay.close_all_and_wait().await);
    }

    #[tokio::test]
    async fn closing_playback_or_missing_claim_releases_segment() {
        for close in [true, false] {
            let (relay, _client, _origin, _segment, mut socket) = static_playback().await;
            if close {
                assert!(relay.close_all_and_wait().await);
            } else {
                socket
                    .write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Length: 4096\r\nConnection: close\r\n\r\n",
                    )
                    .await
                    .unwrap();
            }
            let mut byte = [0];
            let read = timeout(Duration::from_secs(3), socket.read(&mut byte))
                .await
                .unwrap();
            assert!(matches!(read, Ok(0) | Err(_)));
            assert!(relay.close_all_and_wait().await);
        }
    }

    #[test]
    fn live_hls_prefix_accepts_only_loopback_session_urls() {
        let id = "00000000-0000-4000-8000-000000000000";
        let local = format!("http://127.0.0.1:4123/{id}/index.m3u8");
        assert_eq!(live_hls_prefix(&local), Some(format!("/{id}")));
        assert_eq!(
            live_hls_prefix(&format!(
                "http://127.0.0.1:4123/{}/index.m3u8",
                id.to_ascii_uppercase()
            )),
            Some(format!("/{id}"))
        );
        assert!(
            live_hls_prefix(
                "https://127.0.0.1:4123/00000000-0000-4000-8000-000000000000/index.m3u8"
            )
            .is_none()
        );
        assert!(
            live_hls_prefix(
                "http://localhost:4123/00000000-0000-4000-8000-000000000000/index.m3u8"
            )
            .is_none()
        );
        assert!(
            live_hls_prefix(
                "http://127.0.0.1:4123/00000000-0000-4000-8000-000000000000/preview.mp4"
            )
            .is_none()
        );
        assert!(live_hls_prefix("http://127.0.0.1:4123/not-a-uuid/index.m3u8").is_none());
    }

    #[test]
    fn prefetched_segment_requires_exact_range_and_no_conditions() {
        assert!(reusable_first_segment_request(
            "GET /segment.ts HTTP/1.1\r\nRange: bytes=0-\r\n\r\n"
        ));
        assert!(!reusable_first_segment_request(
            "GET /segment.ts HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"
        ));
        for header in [
            "Range: bytes=0-3",
            "Range: bytes=0-\r\nRange: bytes=0-",
            "Range: bytes=0-, bytes=2-",
            "If-Range: etag",
            "If-None-Match: etag",
        ] {
            let head = format!("GET /segment.ts HTTP/1.1\r\nRange: bytes=0-\r\n{header}\r\n\r\n");
            assert!(!reusable_first_segment_request(&head), "{header}");
        }
    }

    #[test]
    fn shareable_url_rejects_local_and_credentialed_sources() {
        let public = Url::parse("https://cdn.example.com/live/index.m3u8?token=public").unwrap();
        assert!(shareable_url(&public));
        for rejected in [
            "http://127.0.0.1:4123/live/index.m3u8",
            "http://[::1]:4123/live/index.m3u8",
            "http://localhost/live/index.m3u8",
            "https://user@cdn.example.com/live/index.m3u8",
            "https://user:secret@cdn.example.com/live/index.m3u8",
            "rtmp://cdn.example.com/live",
        ] {
            assert!(!shareable_url(&Url::parse(rejected).unwrap()), "{rejected}");
        }
    }

    #[cfg(feature = "flv-remux")]
    #[test]
    fn flv_shareable_source_is_unreadable_until_refreshed() {
        let first = Url::parse("https://cdn.example.com/live.flv?token=first").unwrap();
        let source = ShareableSource::new(&first, true).unwrap();
        assert_eq!(source.shareable_upstream().as_deref(), Some(first.as_str()));

        source.invalidate();
        assert!(source.shareable_upstream().is_none());

        let second = Url::parse("https://cdn.example.com/live.flv?token=second").unwrap();
        source.update(&second);
        assert_eq!(
            source.shareable_upstream().as_deref(),
            Some(second.as_str())
        );
    }
}
