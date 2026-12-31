use std::path::{Path, PathBuf};
#[cfg(not(target_os = "android"))]
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant as StdInstant};

use reqwest::{Client, RequestBuilder, Response, Url, header};
use tempfile::TempDir;
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
#[cfg(not(target_os = "android"))]
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, watch};
use tokio::task::JoinSet;
#[cfg(target_os = "android")]
use tokio::task::{JoinHandle, spawn_blocking};
use tokio::time::{Instant, sleep, timeout, timeout_at};

use super::{MediaRelay, RelayEntry, ShareableSource};
use crate::RelaySessions;
use crate::diagnostic::{DiagnosticLog, ManifestWindow, number};
use crate::flv::FlvSplicer;
use crate::local_http;
use crate::timeline::{LiveTimeline, unix_ms_now};

const PLAYLIST: &str = "index.m3u8";
const STARTUP_TIMEOUT: Duration = Duration::from_secs(30);
const REFRESH_TIMEOUT: Duration = Duration::from_secs(8);
const UPSTREAM_TIMEOUT: Duration = Duration::from_secs(15);
const HEALTHY_FEED: Duration = Duration::from_secs(8);
const MAX_RETRIES: u32 = 3;
const DIAGNOSTIC_LOG_ENV: &str = "RLIVE_FLV_DIAGNOSTIC_LOG";
const DIAGNOSTIC_MAX_EVENTS: usize = 1024;
const DIAGNOSTIC_MAX_BYTES: u64 = 256 * 1024;
const INPUT_SAMPLE_INTERVAL: Duration = Duration::from_millis(500);
const MIN_START_BUFFER: Duration = Duration::from_secs(8);
const PLAYLIST_REFRESH_GRACE: Duration = Duration::from_millis(500);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FlvStartPolicy {
    Conservative,
    LowLatency,
    FragmentedMp4,
}

/// FLV 起播过程中可观测的脱敏阶段。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FlvStartupEvent {
    /// 上游已返回可取流响应，尚未交给改封装器。
    Headers {
        attempt: u32,
    },
    /// 第一段有效 FLV 数据已写入改封装器。
    FirstInputWrite,
    FirstVideoWrite,
    /// 改封装器当前清单中的完整分片窗口。
    StartWindow {
        segments: usize,
        available_ms: u64,
        target_seconds: u32,
        ready: bool,
    },
}

/// 在 FLV 中继任务内同步接收阶段事件，不包含上游地址或请求头。
pub type FlvStartupObserver = Arc<dyn Fn(FlvStartupEvent) + Send + Sync>;

/// 显式设置 `RLIVE_FLV_DIAGNOSTIC_LOG` 为尚不存在的文件时，按会话写入有界
/// JSONL；未设置时不创建文件，也不增加请求路径上的文件读取。
struct FlvDiagnostic {
    log: DiagnosticLog,
    last_observed_segment: Mutex<Option<u64>>,
}

#[derive(Default)]
struct FlvInputObserver<'a> {
    startup: Option<&'a FlvStartupObserver>,
    log: Option<&'a DiagnosticLog>,
    request_id: u64,
    bytes_written: u64,
    write_await: Duration,
    last_sample_ms: Option<u128>,
    video_reported: bool,
}

impl FlvInputObserver<'_> {
    async fn request_headers(
        &mut self,
        request: RequestBuilder,
        attempts: u32,
        wait: Duration,
    ) -> Option<Response> {
        let started = self
            .log
            .and_then(|log| self.headers_request_started(log, attempts, log.elapsed_ms()));
        let (response, outcome, status) = match timeout(wait, request.send()).await {
            Ok(Ok(response)) if response.status().is_success() => {
                let status = response.status().as_u16();
                (Some(response), "ok", Some(status))
            }
            Ok(Ok(response)) => {
                let status = response.status().as_u16();
                tracing::warn!(target: "rlive_flv", status, attempts, "FLV 上游未返回成功状态");
                (None, "http_error", Some(status))
            }
            Ok(Err(error)) => {
                let connect = error.is_connect();
                let timeout = error.is_timeout();
                tracing::warn!(target: "rlive_flv", connect, timeout, attempts, "FLV 上游请求失败");
                let outcome = if timeout {
                    "timeout"
                } else if connect {
                    "connect_error"
                } else {
                    "request_error"
                };
                (None, outcome, None)
            }
            Err(_) => {
                tracing::warn!(target: "rlive_flv", attempts, "等待 FLV 上游响应超时");
                (None, "timeout", None)
            }
        };
        if let Some((log, request_id)) = started {
            log.write_line(&format!(
                concat!(
                    "{{\"event\":\"upstream_headers_end\",\"atMs\":{},\"requestId\":{},",
                    "\"attempt\":{},\"outcome\":\"{}\",\"status\":{}}}\n",
                ),
                log.elapsed_ms(),
                request_id,
                attempts,
                outcome,
                number(status),
            ));
        }
        response
    }

    fn headers_request_started<'a>(
        &mut self,
        log: &'a DiagnosticLog,
        attempts: u32,
        elapsed: u128,
    ) -> Option<(&'a DiagnosticLog, u64)> {
        if elapsed >= STARTUP_TIMEOUT.as_millis() {
            return None;
        }
        self.request_id += 1;
        log.write_line(&format!(
            "{{\"event\":\"upstream_headers_start\",\"atMs\":{elapsed},\"requestId\":{},\"attempt\":{attempts}}}\n",
            self.request_id,
        ));
        Some((log, self.request_id))
    }

    fn written(
        &mut self,
        bytes: usize,
        video: Option<(i64, i64)>,
        timing: Option<(u128, Duration)>,
    ) {
        let first_input = self.bytes_written == 0;
        let first_video = !self.video_reported && video.is_some();
        self.video_reported |= first_video;
        self.bytes_written += bytes as u64;
        if let Some((elapsed, wait)) = timing {
            self.write_await += wait;
            self.sample(elapsed, video, first_video);
        }
        if let Some(observer) = self.startup {
            if first_input {
                observer(FlvStartupEvent::FirstInputWrite);
            }
            if first_video {
                observer(FlvStartupEvent::FirstVideoWrite);
            }
        }
    }

    fn sample(&mut self, elapsed: u128, video: Option<(i64, i64)>, first_video: bool) {
        let Some(log) = self.log else { return };
        if elapsed > STARTUP_TIMEOUT.as_millis() {
            self.log = None;
            return;
        }
        if !first_video
            && self.last_sample_ms.is_some_and(|last| {
                elapsed.saturating_sub(last) < INPUT_SAMPLE_INTERVAL.as_millis()
            })
        {
            return;
        }
        self.last_sample_ms = Some(elapsed);
        log.write_line(&format!(
            concat!(
                "{{\"event\":\"input_written\",\"atMs\":{},\"writtenUnixMs\":{},",
                "\"bytesWritten\":{},\"firstVideoDtsMs\":{},\"lastVideoDtsMs\":{},\"writeAwaitMs\":{}}}\n",
            ),
            elapsed,
            log.unix_ms(elapsed),
            self.bytes_written,
            number(video.map(|(first, _)| first)),
            number(video.map(|(_, last)| last)),
            self.write_await.as_millis(),
        ));
    }
}

enum FlvResponseKind {
    Playlist(Option<ManifestWindow>),
    Segment {
        sequence: u64,
        delivery_complete: bool,
    },
}

impl FlvDiagnostic {
    fn open() -> Option<Arc<Self>> {
        let path = std::env::var_os(DIAGNOSTIC_LOG_ENV)?;
        if path.is_empty() {
            return None;
        }
        Some(Arc::new(Self {
            log: DiagnosticLog::open(
                &PathBuf::from(path),
                "rlive-flv",
                DIAGNOSTIC_MAX_EVENTS,
                DIAGNOSTIC_MAX_BYTES,
            )?,
            last_observed_segment: Mutex::default(),
        }))
    }

    fn playlist_url(&self, url: &str) {
        self.log.write_line(&format!(
            "{{\"event\":\"playlist_url\",\"atMs\":{},\"url\":\"{url}\"}}\n",
            self.log.elapsed_ms()
        ));
    }

    fn observe_playlist(&self, playlist: &str) -> Option<ManifestWindow> {
        let mut last = self.last_observed_segment.lock().unwrap();
        let elapsed = self.log.elapsed_ms();
        let observed_at = self.log.unix_ms(elapsed);
        ManifestWindow::scan(playlist, |name, sequence| {
            if sequence.is_some()
                && let Some(segment) = segment_sequence(name)
                && last.is_none_or(|last| segment > last)
            {
                *last = Some(segment);
                self.log.write_line(&format!(
                    concat!(
                        "{{\"event\":\"segment_observed\",\"atMs\":{},",
                        "\"observedUnixMs\":{},\"segmentSequence\":{}}}\n",
                    ),
                    elapsed, observed_at, segment,
                ));
            }
        })
    }

    fn response(
        &self,
        kind: FlvResponseKind,
        method: &str,
        status: u16,
        ok: bool,
        requested_at_ms: i64,
        bytes: Option<u64>,
    ) {
        let (kind, sequence, delivery_complete, manifest) = match kind {
            FlvResponseKind::Playlist(manifest) => ("playlist", None, false, manifest),
            FlvResponseKind::Segment {
                sequence,
                delivery_complete,
            } => ("segment", Some(sequence), delivery_complete, None),
        };
        let elapsed = self.log.elapsed_ms();
        let legacy_sequence = sequence.map_or_else(String::new, |sequence| {
            format!(",\"sequence\":\"{sequence}\"")
        });
        self.log.write_line(&format!(
            concat!(
                "{{\"event\":\"response\",\"atMs\":{},\"kind\":\"{}\",\"method\":\"{}\",\"status\":\"{}\",\"ok\":\"{}\"{},",
                "\"requestUnixMs\":{},\"finishedUnixMs\":{},\"bytes\":{},\"mediaSegment\":{},\"segmentSequence\":{},\"deliveryComplete\":{},",
                "\"manifestMediaSequence\":{},\"manifestLastSequence\":{},\"manifestDurationMs\":{}}}\n",
            ),
            elapsed,
            kind,
            method,
            status,
            ok,
            legacy_sequence,
            requested_at_ms,
            self.log.unix_ms(elapsed),
            number(bytes),
            sequence.is_some(),
            number(sequence),
            delivery_complete,
            number(manifest.map(|window| window.media_sequence)),
            number(manifest.map(|window| window.last_sequence)),
            number(manifest.map(|window| window.duration_ms)),
        ));
    }
}

impl MediaRelay {
    /// 从 HTTP FLV 取流，通过同一个 FFmpeg 改封装器输出滑动 HLS。上游断开时调用
    /// `refresh`。当前只复用编解码配置兼容的输入，不转码；调用 `close` 释放端口、
    /// 改封装器和分片。
    pub async fn open_flv<Refresh, Refreshed>(
        &self,
        client: Client,
        upstream: Url,
        refresh: Refresh,
    ) -> Result<String, String>
    where
        Refresh: Fn() -> Refreshed + Send + Sync + 'static,
        Refreshed: Future<Output = Result<Url, String>> + Send + 'static,
    {
        self.open_flv_with_shareable_source(client, upstream, false, refresh)
            .await
    }

    pub async fn open_flv_with_shareable_source<Refresh, Refreshed>(
        &self,
        client: Client,
        upstream: Url,
        share_source: bool,
        refresh: Refresh,
    ) -> Result<String, String>
    where
        Refresh: Fn() -> Refreshed + Send + Sync + 'static,
        Refreshed: Future<Output = Result<Url, String>> + Send + 'static,
    {
        self.open_flv_with_observer(
            client,
            upstream,
            share_source,
            FlvStartPolicy::Conservative,
            None,
            refresh,
        )
        .await
    }

    /// 与 `open_flv_with_shareable_source` 相同，并在起播阶段同步通知观察者。
    pub async fn open_flv_with_observer<Refresh, Refreshed>(
        &self,
        client: Client,
        upstream: Url,
        share_source: bool,
        policy: FlvStartPolicy,
        observer: Option<FlvStartupObserver>,
        refresh: Refresh,
    ) -> Result<String, String>
    where
        Refresh: Fn() -> Refreshed + Send + Sync + 'static,
        Refreshed: Future<Output = Result<Url, String>> + Send + 'static,
    {
        if !is_http(&upstream) {
            return Err("FLV 直播仅支持 HTTP(S) 地址".into());
        }
        #[cfg(not(target_os = "android"))]
        let ffmpeg = ffmpeg_path()?;
        let prefix = format!("/{}", uuid::Uuid::new_v4());
        let pending = self
            .sessions
            .bind(&prefix)
            .await
            .map_err(|_| "本机媒体端口无法打开")?;
        let local_url = format!("{}{prefix}/{PLAYLIST}", pending.origin());
        let manifest_url =
            Url::parse(&local_url).map_err(|_| "本机直播清单地址无效".to_string())?;
        let timeline = Arc::new(LiveTimeline::default());
        let source = ShareableSource::new(&upstream, share_source);
        let metadata = RelayEntry {
            local_url: local_url.clone(),
            source: source.clone(),
            live_timeline: Some(Arc::clone(&timeline)),
        };
        let session_prefix = prefix.clone();
        let diagnostic_url = local_url.clone();
        let (ready, started) = oneshot::channel();
        pending
            .install(metadata, move |listener, shutdown| async move {
                if *shutdown.borrow() {
                    let _ = ready.send(Err("直播播放已关闭".into()));
                    return;
                }
                let Ok(directory) = crate::storage::create_temp_directory("rlive-flv-") else {
                    let _ = ready.send(Err("无法创建直播缓冲目录".into()));
                    return;
                };
                let diagnostic = FlvDiagnostic::open();
                if let Some(diagnostic) = &diagnostic {
                    diagnostic.playlist_url(&diagnostic_url);
                }
                let input_observer = FlvInputObserver {
                    startup: observer.as_ref(),
                    log: diagnostic.as_ref().map(|diagnostic| &diagnostic.log),
                    ..Default::default()
                };
                #[cfg(not(target_os = "android"))]
                {
                    let mut child = match spawn_remux(&ffmpeg, directory.path(), policy) {
                        Ok(child) => child,
                        Err(error) => {
                            let _ = ready.send(Err(error));
                            return;
                        }
                    };
                    if let Some(diagnostic) = &diagnostic {
                        diagnostic.log.write_line(&format!(
                            "{{\"event\":\"ffmpeg_spawned\",\"atMs\":{}}}\n",
                            diagnostic.log.elapsed_ms(),
                        ));
                    }
                    let Some(input) = child.stdin.take() else {
                        let _ = child.kill().await;
                        let _ = ready.send(Err("无法打开 FFmpeg 输入".into()));
                        return;
                    };
                    RemuxSession {
                        prefix: session_prefix,
                        directory,
                        child,
                        policy,
                        diagnostic: diagnostic.clone(),
                        observer: observer.clone(),
                        manifest_url,
                        timeline,
                    }
                    .run(
                        listener,
                        shutdown,
                        ready,
                        feed_flv(
                            RemuxInput::Process(input),
                            policy,
                            client,
                            upstream,
                            source,
                            refresh,
                            input_observer,
                        ),
                    )
                    .await;
                }
                #[cfg(target_os = "android")]
                {
                    let buffer = crate::android_remux::InputBuffer::new();
                    let reader = buffer.reader();
                    let input = buffer.writer();
                    let task_directory = directory.path().to_path_buf();
                    let (finished, result) = oneshot::channel();
                    let task = spawn_blocking(move || {
                        let result =
                            crate::android_remux::remux_flv_in_process(&task_directory, reader);
                        let _ = finished.send(result);
                    });
                    InProcessRemuxSession {
                        prefix: session_prefix,
                        directory,
                        buffer,
                        task,
                        result,
                        diagnostic: diagnostic.clone(),
                        observer: observer.clone(),
                        manifest_url,
                        timeline,
                    }
                    .run(
                        listener,
                        shutdown,
                        ready,
                        feed_flv(
                            RemuxInput::InProcess(input),
                            FlvStartPolicy::Conservative,
                            client,
                            upstream,
                            source,
                            refresh,
                            input_observer,
                        ),
                    )
                    .await;
                }
            })
            .ok_or("直播播放已关闭")?;
        let mut stop_on_cancel = StopOnCancel {
            sessions: &self.sessions,
            prefix: &prefix,
            armed: true,
        };
        let result = match timeout(STARTUP_TIMEOUT, started).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("直播改封装已关闭".into()),
            Err(_) => Err("等待直播分片超时，请重试".into()),
        };
        match result {
            Ok(()) => {
                stop_on_cancel.armed = false;
                Ok(local_url)
            }
            Err(error) => {
                stop_on_cancel.armed = false;
                let _ = self.stop_and_wait(&prefix).await;
                Err(error)
            }
        }
    }
}

struct StopOnCancel<'a> {
    sessions: &'a RelaySessions<RelayEntry>,
    prefix: &'a str,
    armed: bool,
}

impl Drop for StopOnCancel<'_> {
    fn drop(&mut self) {
        if self.armed {
            self.sessions.stop(self.prefix);
        }
    }
}

enum RemuxInput {
    #[cfg(not(target_os = "android"))]
    Process(ChildStdin),
    #[cfg(target_os = "android")]
    InProcess(crate::android_remux::InputWriter),
}

impl RemuxInput {
    async fn write_all(&mut self, bytes: &[u8]) -> std::io::Result<()> {
        match self {
            #[cfg(not(target_os = "android"))]
            RemuxInput::Process(input) => input.write_all(bytes).await,
            #[cfg(target_os = "android")]
            RemuxInput::InProcess(input) => input.write_all(bytes).await,
        }
    }
}

#[cfg(not(target_os = "android"))]
struct RemuxSession {
    prefix: String,
    directory: TempDir,
    child: Child,
    policy: FlvStartPolicy,
    diagnostic: Option<Arc<FlvDiagnostic>>,
    observer: Option<FlvStartupObserver>,
    manifest_url: Url,
    timeline: Arc<LiveTimeline>,
}

#[cfg(not(target_os = "android"))]
impl RemuxSession {
    async fn run(
        mut self,
        listener: TcpListener,
        mut shutdown: watch::Receiver<bool>,
        ready: oneshot::Sender<Result<(), String>>,
        feed: impl Future<Output = String> + Send,
    ) {
        let mut ready = Some(ready);
        let mut handlers = JoinSet::new();
        let failure = {
            let serve = serve_hls(
                &listener,
                &mut handlers,
                &self.prefix,
                self.directory.path(),
                self.diagnostic.clone(),
                self.policy,
                &self.timeline,
                &self.manifest_url,
            );
            tokio::pin!(feed, serve);
            loop {
                tokio::select! {
                    _ = shutdown.changed() => break "直播播放已关闭".into(),
                    _ = self.child.wait() => break "FFmpeg 无法继续改封装该直播流".into(),
                    error = &mut feed => break error,
                    _ = &mut serve => break "本机直播中继已关闭".into(),
                    _ = wait_for_playlist(self.directory.path(), self.policy, self.observer.as_ref(), self.diagnostic.as_deref()), if ready.is_some() => {
                        if ready.take().is_some_and(|ready| ready.send(Ok(())).is_err()) {
                            break "直播播放已关闭".into();
                        }
                    }
                }
            }
        };
        drop(listener);
        if let Some(ready) = ready {
            let _ = ready.send(Err(failure));
        }
        let _ = self.child.kill().await;
        handlers.shutdown().await;
        drop(self);
    }
}

#[cfg(target_os = "android")]
struct InProcessRemuxSession {
    prefix: String,
    directory: TempDir,
    buffer: Arc<crate::android_remux::InputBuffer>,
    task: JoinHandle<()>,
    result: oneshot::Receiver<Result<(), String>>,
    diagnostic: Option<Arc<FlvDiagnostic>>,
    observer: Option<FlvStartupObserver>,
    manifest_url: Url,
    timeline: Arc<LiveTimeline>,
}

#[cfg(target_os = "android")]
impl InProcessRemuxSession {
    async fn run(
        mut self,
        listener: TcpListener,
        mut shutdown: watch::Receiver<bool>,
        ready: oneshot::Sender<Result<(), String>>,
        feed: impl Future<Output = String> + Send,
    ) {
        let mut ready = Some(ready);
        let mut handlers = JoinSet::new();
        let failure = {
            let serve = serve_hls(
                &listener,
                &mut handlers,
                &self.prefix,
                self.directory.path(),
                self.diagnostic.clone(),
                FlvStartPolicy::Conservative,
                &self.timeline,
                &self.manifest_url,
            );
            tokio::pin!(feed, serve);
            loop {
                tokio::select! {
                    _ = shutdown.changed() => break "直播播放已关闭".into(),
                    result = &mut self.result => break match result {
                        Ok(Ok(())) => "FFmpeg 已停止直播改封装".into(),
                        Ok(Err(error)) => error,
                        Err(_) => "FFmpeg 直播改封装线程已结束".into(),
                    },
                    error = &mut feed => break error,
                    _ = &mut serve => break "本机直播中继已关闭".into(),
                    _ = wait_for_playlist(self.directory.path(), FlvStartPolicy::Conservative, self.observer.as_ref(), self.diagnostic.as_deref()), if ready.is_some() => {
                        if ready.take().is_some_and(|ready| ready.send(Ok(())).is_err()) {
                            break "直播播放已关闭".into();
                        }
                    }
                }
            }
        };
        drop(listener);
        if let Some(ready) = ready {
            let _ = ready.send(Err(failure));
        }
        self.buffer.abort();
        let _ = self.task.await;
        handlers.shutdown().await;
    }
}

async fn serve_hls(
    listener: &TcpListener,
    handlers: &mut JoinSet<()>,
    prefix: &str,
    directory: &Path,
    diagnostic: Option<Arc<FlvDiagnostic>>,
    policy: FlvStartPolicy,
    timeline: &Arc<LiveTimeline>,
    manifest_url: &Url,
) {
    let refresh = (policy != FlvStartPolicy::Conservative).then(|| {
        Arc::new(PlaylistRefresh {
            fragmented: policy == FlvStartPolicy::FragmentedMp4,
            ..Default::default()
        })
    });
    loop {
        tokio::select! {
            result = listener.accept(), if handlers.len() < 16 => {
                let Ok((socket, _)) = result else { break; };
                let prefix = prefix.to_owned();
                let directory = directory.to_owned();
                let diagnostic = diagnostic.clone();
                let refresh = refresh.clone();
                let timeline = Arc::clone(timeline);
                let manifest_url = manifest_url.clone();
                handlers.spawn(async move {
                    let _ = timeout(
                        Duration::from_secs(20),
                        serve_file(
                            socket,
                            &prefix,
                            &directory,
                            diagnostic.as_deref(),
                            refresh.as_deref(),
                            &timeline,
                            &manifest_url,
                        ),
                    )
                    .await;
                });
            }
            _ = handlers.join_next(), if !handlers.is_empty() => {}
        }
    }
}

pub fn ffmpeg_path() -> Result<PathBuf, String> {
    #[cfg(target_os = "android")]
    {
        return Err("Android 使用进程内 FFmpeg，不提供可执行文件".into());
    }
    #[cfg(not(target_os = "android"))]
    {
        if let Some(configured) = std::env::var_os("RLIVE_FFMPEG_PATH") {
            let configured = PathBuf::from(configured);
            return if configured.is_absolute() && configured.is_file() {
                Ok(configured)
            } else {
                Err("请将 RLIVE_FFMPEG_PATH 设为 FFmpeg 可执行文件的绝对路径".into())
            };
        }
        let name = format!("ffmpeg{}", std::env::consts::EXE_SUFFIX);
        std::env::var_os("PATH")
            .and_then(|paths| {
                std::env::split_paths(&paths)
                    .filter(|path| path.is_absolute())
                    .map(|path| path.join(&name))
                    .find(|path| path.is_file())
            })
            .ok_or_else(|| "播放 FLV 需要 FFmpeg，请加入 PATH 或设置 RLIVE_FFMPEG_PATH".into())
    }
}

#[cfg(not(target_os = "android"))]
fn spawn_remux(ffmpeg: &Path, directory: &Path, policy: FlvStartPolicy) -> Result<Child, String> {
    let mut command = Command::new(ffmpeg);
    let fragmented = policy == FlvStartPolicy::FragmentedMp4;
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
        .current_dir(directory)
        .args([
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-protocol_whitelist",
            "pipe",
            "-f",
            "live_flv",
            "-i",
            "pipe:0",
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-c",
            "copy",
            "-f",
            "hls",
            "-hls_segment_type",
            if fragmented { "fmp4" } else { "mpegts" },
            "-hls_time",
            if fragmented { "1" } else { "2" },
            "-hls_list_size",
            if fragmented { "16" } else { "8" },
            "-hls_delete_threshold",
            "3",
            "-hls_flags",
            if fragmented {
                "delete_segments+omit_endlist+temp_file+split_by_time"
            } else {
                "delete_segments+omit_endlist+temp_file"
            },
            "-hls_segment_filename",
            if fragmented {
                "segment-%09d.m4s"
            } else {
                "segment-%09d.ts"
            },
            PLAYLIST,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "无法启动 FFmpeg 直播改封装".into())
}

async fn feed_flv<Refresh, Refreshed>(
    mut input: RemuxInput,
    policy: FlvStartPolicy,
    client: Client,
    upstream: Url,
    shareable_source: Option<ShareableSource>,
    refresh: Refresh,
    mut observer: FlvInputObserver<'_>,
) -> String
where
    Refresh: Fn() -> Refreshed,
    Refreshed: Future<Output = Result<Url, String>>,
{
    let mut initial_url = Some(upstream);
    let mut splicer = FlvSplicer::default();
    let mut started = false;
    let mut attempts = 0;
    loop {
        let reconnecting = initial_url.is_none();
        if reconnecting {
            tracing::info!(target: "rlive_flv", attempts, "正在重新获取 FLV 地址");
        }
        let url = match initial_url.take() {
            Some(url) => Some(url),
            None => timeout(REFRESH_TIMEOUT, refresh())
                .await
                .ok()
                .and_then(Result::ok),
        };
        if let Some(url) = url.filter(is_http) {
            let request = client
                .get(url.clone())
                .header(header::ACCEPT_ENCODING, "identity");
            if let Some(mut response) = observer
                .request_headers(request, attempts, UPSTREAM_TIMEOUT)
                .await
            {
                if let Some(observer) = observer.startup {
                    observer(FlvStartupEvent::Headers { attempt: attempts });
                }
                if !started {
                    splicer = FlvSplicer::default();
                }
                if started || policy == FlvStartPolicy::FragmentedMp4 {
                    splicer.begin_rebased_connection();
                }
                let first = !started;
                let mut first_write = None;
                let mut next_write = Instant::now() + UPSTREAM_TIMEOUT;
                while let Ok(Ok(Some(chunk))) = timeout_at(next_write, response.chunk()).await {
                    let output = match splicer.push(&chunk, first) {
                        Ok(output) => output,
                        Err(error) => {
                            if let Some(source) = shareable_source.as_ref() {
                                source.invalidate();
                            }
                            return error;
                        }
                    };
                    if !output.is_empty() {
                        let write_started = observer.log.map(|log| (log, StdInstant::now()));
                        if !timeout(UPSTREAM_TIMEOUT, input.write_all(&output))
                            .await
                            .is_ok_and(|result| result.is_ok())
                        {
                            if let Some(source) = shareable_source.as_ref() {
                                source.invalidate();
                            }
                            return "FFmpeg 无法读取直播流".into();
                        }
                        started = true;
                        if write_started.is_some() || !observer.video_reported {
                            observer.written(
                                output.len(),
                                splicer.video_dts(),
                                write_started
                                    .map(|(log, start)| (log.elapsed_ms(), start.elapsed())),
                            );
                        }
                        if reconnecting && first_write.is_none() {
                            if let Some(source) = shareable_source.as_ref() {
                                source.update(&url);
                            }
                            tracing::info!(target: "rlive_flv", "新输入已写入改封装进程");
                        }
                        let now = Instant::now();
                        next_write = now + UPSTREAM_TIMEOUT;
                        if now.duration_since(*first_write.get_or_insert(now)) >= HEALTHY_FEED {
                            attempts = 0;
                        }
                    }
                }
            }
        }
        if let Some(source) = shareable_source.as_ref() {
            source.invalidate();
        }
        if attempts >= MAX_RETRIES {
            return "直播流多次重连失败，请重新打开直播间".into();
        }
        if attempts > 0 {
            sleep(Duration::from_millis(500 * u64::from(attempts))).await;
        }
        attempts += 1;
    }
}

fn is_http(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https") && url.host_str().is_some()
}

async fn wait_for_playlist(
    directory: &Path,
    policy: FlvStartPolicy,
    observer: Option<&FlvStartupObserver>,
    diagnostic: Option<&FlvDiagnostic>,
) {
    let path = directory.join(PLAYLIST);
    let mut reported = None;
    let mut diagnostic_snapshot = None;
    loop {
        if let Ok(playlist) = tokio::fs::read_to_string(&path).await
            && let Some(window) = start_window(&playlist)
        {
            if let Some(diagnostic) = diagnostic
                && diagnostic_snapshot.as_ref() != Some(&playlist)
            {
                diagnostic.observe_playlist(&playlist);
                diagnostic_snapshot = Some(playlist);
            }
            let ready = window_ready(window, policy);
            let current = (window.segments, window.available_ms, window.target_seconds);
            if reported != Some(current) {
                reported = Some(current);
                if let Some(observer) = observer {
                    observer(FlvStartupEvent::StartWindow {
                        segments: window.segments,
                        available_ms: window.available_ms,
                        target_seconds: window.target_seconds,
                        ready,
                    });
                }
            }
            if ready {
                return;
            }
        }
        sleep(Duration::from_millis(
            if policy == FlvStartPolicy::FragmentedMp4 {
                35
            } else {
                125
            },
        ))
        .await;
    }
}

#[derive(Clone, Copy)]
struct StartWindow {
    segments: usize,
    available_ms: u64,
    target_seconds: u32,
}

#[cfg(test)]
fn has_start_window(playlist: &str) -> bool {
    start_window(playlist).is_some_and(|window| window_ready(window, FlvStartPolicy::Conservative))
}

fn window_ready(window: StartWindow, policy: FlvStartPolicy) -> bool {
    if policy == FlvStartPolicy::FragmentedMp4 {
        return window.segments >= 3 && window.available_ms >= 2_500;
    }
    (policy == FlvStartPolicy::LowLatency
        && window.target_seconds <= 4
        && window.available_ms >= 4_000)
        || window.available_ms >= MIN_START_BUFFER.as_millis() as u64
        || window.segments >= 8
        || (window.segments >= 3
            && window.available_ms >= 3 * u64::from(window.target_seconds) * 1_000)
}

fn start_window(playlist: &str) -> Option<StartWindow> {
    let target = playlist.lines().find_map(|line| {
        line.strip_prefix("#EXT-X-TARGETDURATION:")?
            .parse::<u32>()
            .ok()
    });
    let target = target.filter(|target| *target > 0)?;
    let durations = playlist.lines().filter_map(|line| {
        line.strip_prefix("#EXTINF:")?
            .split_once(',')?
            .0
            .parse::<f64>()
            .ok()
    });
    let mut count = 0;
    let mut available = 0.0;
    for duration in durations {
        if !duration.is_finite() || duration <= 0.0 {
            return None;
        }
        available += duration;
        count += 1;
    }
    Some(StartWindow {
        segments: count,
        available_ms: (available * 1_000.0).round() as u64,
        target_seconds: target,
    })
}

#[derive(Default)]
struct PlaylistRefresh {
    fragmented: bool,
    latest: Mutex<Option<(u64, Vec<u8>)>>,
}

impl PlaylistRefresh {
    fn observe(&self, sequence: u64, body: Vec<u8>) -> Option<Vec<u8>> {
        let mut latest = self.latest.lock().unwrap();
        if let Some((known, snapshot)) = latest.as_ref() {
            if sequence < *known {
                return Some(snapshot.clone());
            }
            if sequence == *known {
                return None;
            }
        }
        *latest = Some((sequence, body.clone()));
        Some(body)
    }
}

async fn read_playlist(path: &Path, refresh: Option<&PlaylistRefresh>) -> std::io::Result<Vec<u8>> {
    let body = tokio::fs::read(path).await?;
    let Some(refresh) = refresh else {
        return Ok(body);
    };
    let sequence = |bytes: &[u8]| {
        std::str::from_utf8(bytes)
            .ok()?
            .lines()
            .rev()
            .find_map(segment_sequence)
    };
    let Some(current) = sequence(&body) else {
        return Ok(body);
    };
    if let Some(snapshot) = refresh.observe(current, body) {
        return Ok(snapshot);
    }
    let _ = timeout(PLAYLIST_REFRESH_GRACE, async {
        loop {
            sleep(Duration::from_millis(25)).await;
            if let Ok(next) = tokio::fs::read(path).await
                && let Some(latest) = sequence(&next)
                && latest > current
            {
                refresh.observe(latest, next);
                return;
            }
        }
    })
    .await;
    Ok(refresh.latest.lock().unwrap().as_ref().unwrap().1.clone())
}

async fn serve_file(
    mut socket: TcpStream,
    prefix: &str,
    directory: &Path,
    diagnostic: Option<&FlvDiagnostic>,
    refresh: Option<&PlaylistRefresh>,
    timeline: &LiveTimeline,
    manifest_url: &Url,
) -> Result<(), String> {
    let Some(bytes) =
        local_http::read_request_head(&mut socket, local_http::MAX_REQUEST_HEAD_BYTES)
            .await
            .map_err(|_| "读取本机媒体请求失败")?
    else {
        return Ok(());
    };
    let head = String::from_utf8_lossy(&bytes);
    let (method, target) = local_http::request_line(&head);
    let name = target
        .strip_prefix(prefix)
        .and_then(|path| path.strip_prefix('/'))
        .unwrap_or_default();
    let fragmented = refresh.is_some_and(|state| state.fragmented);
    if name != PLAYLIST && !allowed_media(name, fragmented) {
        return local_http::write_simple_response(&mut socket, 404, "Not Found", "").await;
    }
    if local_http::answer_method_preflight(&mut socket, method)
        .await
        .map_err(|_| "本机媒体响应失败")?
    {
        return Ok(());
    }
    let path = directory.join(name);
    if name == PLAYLIST {
        let requested_at =
            diagnostic.map(|diagnostic| diagnostic.log.unix_ms(diagnostic.log.elapsed_ms()));
        let Ok(body) = read_playlist(&path, refresh.filter(|_| method == "GET")).await else {
            let result =
                local_http::write_simple_response(&mut socket, 503, "Service Unavailable", "")
                    .await;
            if let (Some(diagnostic), Some(requested_at)) = (diagnostic, requested_at) {
                diagnostic.response(
                    FlvResponseKind::Playlist(None),
                    method,
                    503,
                    result.is_ok(),
                    requested_at,
                    Some(0),
                );
            }
            return result;
        };
        let window = if method == "GET" {
            let playlist = String::from_utf8_lossy(&body);
            timeline.observe_manifest(&playlist, manifest_url, prefix, unix_ms_now());
            diagnostic.and_then(|diagnostic| diagnostic.observe_playlist(&playlist))
        } else {
            None
        };
        let result = async {
            local_http::write_media_headers(
                &mut socket,
                200,
                "OK",
                "application/vnd.apple.mpegurl",
                Some(&body.len().to_string()),
                None,
                "no-store",
            )
            .await?;
            if method == "GET" {
                socket
                    .write_all(&body)
                    .await
                    .map_err(|_| "播放连接已关闭")?;
            }
            Ok(())
        }
        .await;
        if let (Some(diagnostic), Some(requested_at)) = (diagnostic, requested_at) {
            diagnostic.response(
                FlvResponseKind::Playlist(window),
                method,
                200,
                result.is_ok(),
                requested_at,
                result.as_ref().ok().map(|()| {
                    if method == "GET" {
                        body.len() as u64
                    } else {
                        0
                    }
                }),
            );
        }
        return result;
    }

    let range = head
        .lines()
        .skip(1)
        .take_while(|line| !line.is_empty())
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.eq_ignore_ascii_case("range").then(|| value.trim())
        });
    let requested_at = unix_ms_now();
    let diagnostic_requested_at =
        diagnostic.map(|diagnostic| diagnostic.log.unix_ms(diagnostic.log.elapsed_ms()));
    let Ok(metadata) = tokio::fs::metadata(&path).await else {
        let result = local_http::write_simple_response(&mut socket, 404, "Not Found", "").await;
        if let (Some(diagnostic), Some(requested_at)) = (diagnostic, diagnostic_requested_at)
            && let Some(sequence) = segment_sequence(name)
        {
            diagnostic.response(
                FlvResponseKind::Segment {
                    sequence,
                    delivery_complete: false,
                },
                method,
                404,
                false,
                requested_at,
                Some(0),
            );
        }
        return result;
    };
    let span = local_http::parse_range(range, metadata.len()).ok();
    let status = if metadata.is_file() {
        span.map_or(416, |(status, _, _)| status)
    } else {
        404
    };
    if method == "GET" && status < 400 && metadata.is_file() && name != "init.mp4" {
        let completed = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .and_then(|duration| i64::try_from(duration.as_millis()).ok());
        timeline.record_segment(name, requested_at, completed);
    }
    let result = local_http::serve_file_with_metadata(
        &mut socket,
        method == "HEAD",
        &path,
        range,
        &metadata,
    )
    .await;
    if let (Some(diagnostic), Some(requested_at)) = (diagnostic, diagnostic_requested_at)
        && let Some(sequence) = segment_sequence(name)
    {
        let bytes = result.as_ref().ok().copied();
        let total = metadata.len();
        let delivery_complete = method == "GET"
            && status < 400
            && total > 0
            && bytes == Some(total)
            && span.is_some_and(|(_, start, end)| start == 0 && end == total - 1);
        diagnostic.response(
            FlvResponseKind::Segment {
                sequence,
                delivery_complete,
            },
            method,
            status,
            result.is_ok() && status < 400,
            requested_at,
            bytes,
        );
    }
    match result {
        Ok(_) => Ok(()),
        Err(_) => local_http::write_simple_response(&mut socket, 404, "Not Found", "").await,
    }
}

fn segment_sequence(name: &str) -> Option<u64> {
    let digits = name.strip_prefix("segment-")?;
    let digits = digits
        .strip_suffix(".ts")
        .or_else(|| digits.strip_suffix(".m4s"))?;
    if digits.len() != 9 || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}

fn allowed_media(name: &str, fragmented: bool) -> bool {
    if fragmented {
        name == "init.mp4" || (name.ends_with(".m4s") && segment_sequence(name).is_some())
    } else {
        name.ends_with(".ts") && segment_sequence(name).is_some()
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::{
        FlvStartPolicy, FlvStartupEvent, PlaylistRefresh, has_start_window, read_playlist,
        start_window, wait_for_playlist, window_ready,
    };
    use tokio::io::AsyncWriteExt;

    #[tokio::test]
    async fn upstream_diagnostics_classify_headers_without_request_secrets() {
        let directory = tempfile::tempdir().unwrap();
        let log_path = directory.path().join("diagnostic.jsonl");
        let log = super::DiagnosticLog::open(&log_path, "rlive-test", 20, 10_000).unwrap();
        let mut observer = super::FlvInputObserver {
            log: Some(&log),
            ..Default::default()
        };
        let listener = super::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let client = super::Client::builder().no_proxy().build().unwrap();
        let request = client
            .get(format!(
                "http://{}/private-media?token=fixture-secret",
                listener.local_addr().unwrap()
            ))
            .header("Cookie", "account=fixture-secret")
            .header("Authorization", "Bearer fixture-secret");
        for response in [
            "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 403 fixture-secret\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "fixture-secret invalid response\r\n\r\n",
        ] {
            let serve = async {
                let (mut socket, _) = listener.accept().await.unwrap();
                assert!(
                    super::local_http::read_request_head(&mut socket, 1024)
                        .await
                        .unwrap()
                        .is_some()
                );
                socket.write_all(response.as_bytes()).await.unwrap();
            };
            let (headers, ()) = tokio::join!(
                observer.request_headers(request.try_clone().unwrap(), 0, super::UPSTREAM_TIMEOUT),
                serve,
            );
            assert_eq!(headers.is_some(), response.starts_with("HTTP/1.1 200"));
        }

        let unused = tokio::net::TcpSocket::new_v4().unwrap();
        unused.bind("127.0.0.1:0".parse().unwrap()).unwrap();
        let refused = client.get(format!("http://{}/", unused.local_addr().unwrap()));
        assert!(
            observer
                .request_headers(refused, 1, super::UPSTREAM_TIMEOUT)
                .await
                .is_none()
        );
        assert!(
            observer
                .request_headers(request, 2, super::Duration::ZERO)
                .await
                .is_none()
        );

        let contents = std::fs::read_to_string(log_path).unwrap();
        assert!(!contents.contains("fixture-secret"));
        assert!(!contents.contains("private-media"));
        assert!(!contents.contains("127.0.0.1"));
        let lines = contents.lines().collect::<Vec<_>>();
        assert_eq!(lines.len(), 10);
        for (index, (attempt, outcome, status)) in [
            (0, "ok", "200"),
            (0, "http_error", "403"),
            (0, "request_error", "null"),
            (1, "connect_error", "null"),
            (2, "timeout", "null"),
        ]
        .into_iter()
        .enumerate()
        {
            let request_id = index + 1;
            let start = lines[index * 2];
            let end = lines[index * 2 + 1];
            assert!(start.starts_with("{\"event\":\"upstream_headers_start\",\"atMs\":"));
            assert!(start.ends_with(&format!(
                ",\"requestId\":{request_id},\"attempt\":{attempt}}}"
            )));
            assert!(end.starts_with("{\"event\":\"upstream_headers_end\",\"atMs\":"));
            assert!(end.ends_with(&format!(
                ",\"requestId\":{request_id},\"attempt\":{attempt},\"outcome\":\"{outcome}\",\"status\":{status}}}"
            )));
        }
    }

    #[tokio::test]
    async fn upstream_diagnostics_do_not_invent_an_end_or_start_after_the_window() {
        let directory = tempfile::tempdir().unwrap();
        let log_path = directory.path().join("diagnostic.jsonl");
        let log = super::DiagnosticLog::open(&log_path, "rlive-test", 20, 10_000).unwrap();
        let mut observer = super::FlvInputObserver {
            log: Some(&log),
            ..Default::default()
        };
        let listener = super::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let client = super::Client::builder().no_proxy().build().unwrap();
        let request = client.get(format!("http://{}/", listener.local_addr().unwrap()));
        tokio::select! {
            _ = observer.request_headers(request, 0, super::UPSTREAM_TIMEOUT) => {
                panic!("上游尚未发送响应头");
            }
            accepted = listener.accept() => {
                accepted.unwrap();
            }
        }
        let end_of_window = super::STARTUP_TIMEOUT.as_millis();
        assert!(
            observer
                .headers_request_started(&log, 1, end_of_window)
                .is_none()
        );
        assert!(
            observer
                .headers_request_started(&log, 1, end_of_window + 1)
                .is_none()
        );
        let contents = std::fs::read_to_string(log_path).unwrap();
        assert_eq!(contents.lines().count(), 1);
        assert!(contents.contains("\"event\":\"upstream_headers_start\""));
    }

    #[test]
    fn fragmented_start_requires_three_segments_and_sufficient_media() {
        for (durations, ready) in [
            (vec![2.0], false),
            (vec![1.3, 1.2], false),
            (vec![0.9, 0.9, 0.699], false),
            (vec![0.9, 0.9, 0.7], true),
        ] {
            let mut body = String::from("#EXT-X-TARGETDURATION:2\n#EXT-X-MAP:URI=\"init.mp4\"\n");
            for (index, duration) in durations.iter().enumerate() {
                body.push_str(&format!("#EXTINF:{duration},\nsegment-{index:09}.m4s\n"));
            }
            let window = start_window(&body).unwrap();
            assert_eq!(window_ready(window, FlvStartPolicy::FragmentedMp4), ready);
            assert!(!window_ready(window, FlvStartPolicy::LowLatency));
        }
    }

    #[tokio::test]
    async fn fragmented_requests_use_range_and_only_media_anchors_the_clock() {
        let directory = tempfile::tempdir().unwrap();
        let body = "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:1,\nsegment-000000000.m4s\n";
        let listener = super::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/test/", listener.local_addr().unwrap());
        let manifest = super::Url::parse(&format!("{base}index.m3u8")).unwrap();
        let timeline = super::LiveTimeline::default();
        timeline.observe_manifest(body, &manifest, "/test", 10_000);
        let fragmented = PlaylistRefresh {
            fragmented: true,
            ..Default::default()
        };
        let client = super::Client::builder().no_proxy().build().unwrap();
        for (name, enabled, status) in [
            ("init.mp4", false, 404),
            ("segment-000000000.m4s", false, 404),
            ("segment-000000000.ts", true, 404),
            ("segment-1.m4s", true, 404),
            ("init.mp4", true, 206),
            ("segment-000000000.m4s", true, 206),
        ] {
            std::fs::write(directory.path().join(name), b"abcd").unwrap();
            let request = client
                .get(format!("{base}{name}"))
                .header("Range", "bytes=1-2");
            let serve = async {
                let (socket, _) = listener.accept().await.unwrap();
                super::serve_file(
                    socket,
                    "/test",
                    directory.path(),
                    None,
                    enabled.then_some(&fragmented),
                    &timeline,
                    &manifest,
                )
                .await
                .unwrap();
            };
            let (response, ()) = tokio::join!(request.send(), serve);
            let response = response.unwrap();
            assert_eq!(response.status().as_u16(), status);
            if status == 206 {
                assert_eq!(response.text().await.unwrap(), "bc");
            }
            let expected = (status == 206 && name.ends_with(".m4s")).then_some(1_000);
            assert_eq!(timeline.remux_ahead_ms(0, 0), expected);
        }
    }

    #[tokio::test]
    async fn remux_diagnostics_only_confirm_complete_segment_bodies() {
        let directory = tempfile::tempdir().unwrap();
        let log_path = directory.path().join("diagnostic.jsonl");
        let diagnostic = super::FlvDiagnostic {
            log: super::DiagnosticLog::open(&log_path, "rlive-test", 20, 10_000).unwrap(),
            last_observed_segment: Mutex::default(),
        };
        let listener = super::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/test/", listener.local_addr().unwrap());
        let manifest = super::Url::parse(&format!("{base}index.m3u8")).unwrap();
        let timeline = super::LiveTimeline::default();
        let segment = "segment-000000012.ts";
        std::fs::write(directory.path().join(segment), b"abcd").unwrap();
        std::fs::write(
            directory.path().join(super::PLAYLIST),
            format!("#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:12\n#EXTINF:1.5,\n{segment}\n"),
        )
        .unwrap();
        let client = super::Client::builder().no_proxy().build().unwrap();
        for (name, head, range, expected_status) in [
            (super::PLAYLIST, false, None, 200),
            (segment, false, None, 200),
            (segment, false, Some("bytes=0-"), 206),
            (segment, false, Some("bytes=1-"), 206),
            (segment, true, None, 200),
            (segment, false, Some("bytes=5-"), 416),
            ("segment-000000013.ts", false, None, 404),
        ] {
            let url = format!("{base}{name}");
            let mut request = if head {
                client.head(&url)
            } else {
                client.get(&url)
            };
            if let Some(range) = range {
                request = request.header("Range", range);
            }
            let serve = async {
                let (socket, _) = listener.accept().await.unwrap();
                super::serve_file(
                    socket,
                    "/test",
                    directory.path(),
                    Some(&diagnostic),
                    None,
                    &timeline,
                    &manifest,
                )
                .await
                .unwrap();
            };
            let (response, ()) = tokio::join!(request.send(), serve);
            assert_eq!(response.unwrap().status().as_u16(), expected_status);
        }
        drop(diagnostic);
        let contents = std::fs::read_to_string(log_path).unwrap();
        let mut lines = contents.lines();
        let observed = lines.next().unwrap();
        assert!(observed.contains("\"segment_observed\""));
        assert!(observed.ends_with(",\"segmentSequence\":12}"));
        let lines = lines.collect::<Vec<_>>();
        assert_eq!(lines.len(), 7);
        assert!(lines[0].contains(
            "\"manifestMediaSequence\":12,\"manifestLastSequence\":12,\"manifestDurationMs\":1500"
        ));
        for (line, complete) in lines
            .into_iter()
            .zip([false, true, true, false, false, false, false])
        {
            assert!(
                line.contains(&format!("\"deliveryComplete\":{complete}")),
                "{line}"
            );
            assert!(line.contains("\"requestUnixMs\":"));
            assert!(!line.contains(&base));
        }
    }

    #[tokio::test]
    async fn only_duplicate_low_latency_playlists_wait_for_a_new_complete_segment() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(super::PLAYLIST);
        let first = b"#EXTINF:4.133,\nsegment-000000000.ts\n";
        let second = b"#EXTINF:4.167,\nsegment-000000001.ts\n";
        std::fs::write(&path, first).unwrap();
        let last = PlaylistRefresh::default();
        assert_eq!(read_playlist(&path, Some(&last)).await.unwrap(), first);
        assert_eq!(read_playlist(&path, None).await.unwrap(), first);
        let publish = async {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            std::fs::write(&path, second).unwrap();
        };
        let (response, ()) = tokio::join!(read_playlist(&path, Some(&last)), publish);
        assert_eq!(response.unwrap(), second);
        std::fs::write(&path, first).unwrap();
        assert_eq!(read_playlist(&path, Some(&last)).await.unwrap(), second);
        std::fs::write(&path, second).unwrap();
        assert_eq!(read_playlist(&path, Some(&last)).await.unwrap(), second);
    }

    #[test]
    fn low_latency_only_shortens_short_gop_windows() {
        for (target, durations, expected) in [
            (2, vec![2.0, 1.999], false),
            (2, vec![2.0, 2.0], true),
            (3, vec![2.778], false),
            (3, vec![2.778, 2.933], true),
            (4, vec![4.167], true),
            (5, vec![5.0], false),
            (9, vec![8.334], true),
        ] {
            let mut playlist = format!("#EXT-X-TARGETDURATION:{target}\n");
            for duration in durations {
                playlist.push_str(&format!("#EXTINF:{duration},\n"));
            }
            let window = start_window(&playlist).unwrap();
            assert_eq!(window_ready(window, FlvStartPolicy::LowLatency), expected);
            assert_eq!(has_start_window(&playlist), window.available_ms >= 8_000);
        }
    }

    #[test]
    fn variable_segments_need_eight_seconds_of_media() {
        let short = "#EXT-X-TARGETDURATION:4\n#EXTINF:4.1,\n#EXTINF:1.5,\n#EXTINF:2.0,\n";
        assert!(!has_start_window(short));
        assert!(has_start_window(&format!("{short}#EXTINF:4.0,\n")));
        let full = format!(
            "#EXT-X-TARGETDURATION:8\n#EXTINF:8,\n{}",
            "#EXTINF:1,\n".repeat(7)
        );
        assert!(has_start_window(&full));
    }

    #[test]
    fn starts_when_three_full_segments_are_available() {
        let playlist = "#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\n#EXTINF:2.0,\n";
        assert!(!has_start_window(playlist));
        assert!(has_start_window(&format!("{playlist}#EXTINF:2.0,\n")));
        assert!(!has_start_window(&format!("{playlist}#EXTINF:NaN,\n")));
    }

    #[test]
    fn one_long_complete_segment_is_enough_and_reports_the_whole_window() {
        let playlist = "#EXT-X-TARGETDURATION:9\n#EXTINF:8.334,\n";
        let window = start_window(playlist).unwrap();
        assert_eq!(window.segments, 1);
        assert_eq!(window.available_ms, 8_334);
        assert_eq!(window.target_seconds, 9);
        assert!(has_start_window(playlist));
        assert!(!has_start_window(
            "#EXT-X-TARGETDURATION:9\n#EXTINF:7.999,\n"
        ));
        assert!(start_window("#EXT-X-TARGETDURATION:0\n#EXTINF:8.0,\n").is_none());
        assert!(matches!(
            FlvStartupEvent::StartWindow {
                segments: 1,
                available_ms: 8_334,
                target_seconds: 9,
                ready: true,
            },
            FlvStartupEvent::StartWindow { .. }
        ));
    }

    #[tokio::test]
    async fn start_window_reports_complete_segments_without_upstream_details() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(
            directory.path().join(super::PLAYLIST),
            "#EXT-X-TARGETDURATION:9\n#EXTINF:8.334,\n",
        )
        .unwrap();
        let events = Arc::new(Mutex::new(Vec::new()));
        let report = events.clone();
        let observer: super::FlvStartupObserver = Arc::new(move |event| {
            report.lock().unwrap().push(event);
        });
        wait_for_playlist(
            directory.path(),
            FlvStartPolicy::Conservative,
            Some(&observer),
            None,
        )
        .await;
        assert_eq!(
            *events.lock().unwrap(),
            [FlvStartupEvent::StartWindow {
                segments: 1,
                available_ms: 8_334,
                target_seconds: 9,
                ready: true,
            }]
        );
    }

    #[tokio::test]
    async fn startup_diagnostics_observe_only_published_segments() {
        let directory = tempfile::tempdir().unwrap();
        let log_path = directory.path().join("diagnostic.jsonl");
        let diagnostic = super::FlvDiagnostic {
            log: super::DiagnosticLog::open(&log_path, "rlive-test", 20, 10_000).unwrap(),
            last_observed_segment: Mutex::default(),
        };
        let path = directory.path().join(super::PLAYLIST);
        let first = concat!(
            "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MAP:URI=\"init.mp4\"\n",
            "#EXTINF:1,\nsegment-000000000.m4s\n",
        );
        let ready = concat!(
            "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:8\n",
            "#EXTINF:1,\nsegment-000000008.m4s\n",
            "#EXTINF:1,\nsegment-000000009.m4s\n",
            "#EXTINF:1,\nsegment-000000010.m4s\n",
        );
        std::fs::write(&path, first).unwrap();
        let observer: super::FlvStartupObserver = Arc::new(move |event| {
            if matches!(event, FlvStartupEvent::StartWindow { ready: false, .. }) {
                std::fs::write(&path, ready).unwrap();
            }
        });
        wait_for_playlist(
            directory.path(),
            FlvStartPolicy::FragmentedMp4,
            Some(&observer),
            Some(&diagnostic),
        )
        .await;
        diagnostic.observe_playlist(ready);
        diagnostic.observe_playlist(first);
        drop(diagnostic);
        let contents = std::fs::read_to_string(log_path).unwrap();
        let lines = contents.lines().collect::<Vec<_>>();
        assert_eq!(lines.len(), 4);
        for (line, segment) in lines.into_iter().zip([0, 8, 9, 10]) {
            assert!(line.starts_with("{\"event\":\"segment_observed\",\"atMs\":"));
            assert!(line.contains(",\"observedUnixMs\":"));
            assert!(line.ends_with(&format!(",\"segmentSequence\":{segment}}}")));
            assert!(!line.contains(".mp4"));
            assert!(!line.contains(".m4s"));
        }
    }

    #[test]
    fn input_diagnostics_report_first_video_and_bounded_cumulative_progress() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("diagnostic.jsonl");
        let log = super::DiagnosticLog::open(&path, "rlive-test", 20, 10_000).unwrap();
        let mut input = super::FlvInputObserver {
            log: Some(&log),
            ..Default::default()
        };
        let timing = |elapsed| Some((elapsed, super::Duration::from_micros(1_500)));
        input.written(13, None, timing(1));
        input.written(30, None, timing(50));
        input.written(60, Some((900, 930)), timing(100));
        input.written(20, Some((900, 950)), timing(599));
        input.written(70, Some((900, 990)), timing(600));
        input.written(40, Some((900, 1_000)), timing(30_001));
        assert!(input.log.is_none());
        let contents = std::fs::read_to_string(path).unwrap();
        let records = contents.lines().collect::<Vec<_>>();
        assert_eq!(records.len(), 3);
        for (line, elapsed, bytes, first, last, wait) in [
            (records[0], 1, 13, "null", "null", 1),
            (records[1], 100, 103, "900", "930", 4),
            (records[2], 600, 193, "900", "990", 7),
        ] {
            assert_eq!(
                line,
                format!(
                    "{{\"event\":\"input_written\",\"atMs\":{elapsed},\"writtenUnixMs\":{},\"bytesWritten\":{bytes},\"firstVideoDtsMs\":{first},\"lastVideoDtsMs\":{last},\"writeAwaitMs\":{wait}}}",
                    log.unix_ms(elapsed)
                )
            );
        }
    }

    #[test]
    fn first_video_in_first_write_reports_both_events_once_without_diagnostics() {
        let events = Arc::new(Mutex::new(Vec::new()));
        let captured = events.clone();
        let startup: super::FlvStartupObserver = Arc::new(move |event| {
            captured.lock().unwrap().push(event);
        });
        let mut input = super::FlvInputObserver {
            startup: Some(&startup),
            ..Default::default()
        };
        input.written(100, Some((1_000, 1_100)), None);
        input.written(120, Some((1_000, 1_200)), None);
        assert_eq!(
            *events.lock().unwrap(),
            [
                FlvStartupEvent::FirstInputWrite,
                FlvStartupEvent::FirstVideoWrite
            ]
        );
    }
}
