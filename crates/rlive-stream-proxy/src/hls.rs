use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use reqwest::{RequestBuilder, Response, Url};
use tokio::io::AsyncWriteExt;
use tokio::net::TcpStream;

use crate::diagnostic::{DiagnosticLog, ManifestWindow, number};
use crate::local_http::{rewrite_hls_uris, write_media_headers};

const HLS_CONTENT_TYPE: &str = "application/vnd.apple.mpegurl; charset=utf-8";
pub const MAX_HLS_MANIFEST_BYTES: usize = 4 * 1024 * 1024;
const DIAGNOSTIC_LOG_ENV: &str = "RLIVE_HLS_DIAGNOSTIC_LOG";
const DIAGNOSTIC_MAX_EVENTS: usize = 2_048;
const DIAGNOSTIC_MAX_BYTES: u64 = 512 * 1024;
const MAX_HLS_RESOURCES: usize = 2_048;

/// 显式设置 `RLIVE_HLS_DIAGNOSTIC_LOG` 为尚不存在的文件时，每个 HLS 会话
/// 创建一份有界 JSONL。未设置时不创建文件，也不影响正常中继路径。
pub(crate) struct HlsDiagnostic {
    log: DiagnosticLog,
    next_request_id: AtomicU64,
    resources: Mutex<DiagnosticResources>,
}

#[derive(Default)]
struct DiagnosticResources {
    segments: HashMap<u64, Option<DiagnosticSegment>>,
    order: VecDeque<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct DiagnosticSegment {
    playlist_id: Option<u64>,
    sequence: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum HlsDiagnosticKind {
    Entry,
    Master,
    Media,
    Resource,
}

impl HlsDiagnosticKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Entry => "entry",
            Self::Master => "master",
            Self::Media => "media",
            Self::Resource => "resource",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum HlsMethod {
    Get,
    Head,
    Options,
    Other,
}

impl HlsMethod {
    pub(crate) fn from_request(method: &str) -> Self {
        match method {
            "GET" => Self::Get,
            "HEAD" => Self::Head,
            "OPTIONS" => Self::Options,
            _ => Self::Other,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Get => "GET",
            Self::Head => "HEAD",
            Self::Options => "OPTIONS",
            Self::Other => "OTHER",
        }
    }
}

impl HlsDiagnostic {
    pub(crate) fn open() -> Option<Arc<Self>> {
        let path = std::env::var_os(DIAGNOSTIC_LOG_ENV)?;
        if path.is_empty() {
            return None;
        }
        Self::open_path(PathBuf::from(path))
    }

    pub(crate) fn open_path(path: PathBuf) -> Option<Arc<Self>> {
        Some(Arc::new(Self {
            log: DiagnosticLog::open(
                &path,
                "rlive-hls",
                DIAGNOSTIC_MAX_EVENTS,
                DIAGNOSTIC_MAX_BYTES,
            )?,
            next_request_id: AtomicU64::new(1),
            resources: Mutex::default(),
        }))
    }

    fn request_id(&self) -> u64 {
        self.next_request_id.fetch_add(1, Ordering::Relaxed)
    }

    fn event(&self, event: &DiagnosticEvent) {
        self.log.write_line(&format_event(event));
    }

    fn observe_manifest(
        &self,
        manifest: &str,
        local_base: &str,
        playlist_id: Option<u64>,
    ) -> Option<ManifestWindow> {
        let mut resources = self
            .resources
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        ManifestWindow::scan(manifest, |uri, sequence| {
            let Some(id) = uri
                .strip_prefix(local_base)
                .and_then(|path| hls_resource_id(path).ok())
            else {
                return;
            };
            let observed = sequence.map(|sequence| DiagnosticSegment {
                playlist_id,
                sequence,
            });
            match resources.segments.entry(id) {
                std::collections::hash_map::Entry::Occupied(mut entry) => {
                    if *entry.get() != observed {
                        entry.insert(None);
                    }
                }
                std::collections::hash_map::Entry::Vacant(entry) => {
                    entry.insert(observed);
                    resources.order.push_back(id);
                }
            }
            if resources.order.len() > MAX_HLS_RESOURCES
                && let Some(expired) = resources.order.pop_front()
            {
                resources.segments.remove(&expired);
            }
        })
    }

    fn segment(&self, id: u64) -> Option<DiagnosticSegment> {
        self.resources
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .segments
            .get(&id)
            .copied()
            .flatten()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HlsDiagnosticPhase {
    Started,
    Finished,
}

impl HlsDiagnosticPhase {
    fn as_str(self) -> &'static str {
        match self {
            Self::Started => "started",
            Self::Finished => "finished",
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) enum HlsIoPhase {
    UpstreamHeaders,
    UpstreamBody,
    DownstreamWrite,
}

impl HlsIoPhase {
    fn as_str(self) -> &'static str {
        match self {
            Self::UpstreamHeaders => "upstream-headers",
            Self::UpstreamBody => "upstream-body",
            Self::DownstreamWrite => "downstream-write",
        }
    }
}

#[derive(Default)]
struct HlsIoTiming {
    elapsed: [Duration; 3],
    pending: Option<(HlsIoPhase, Instant)>,
}

impl HlsIoTiming {
    fn end_wait(&mut self) -> Option<HlsIoPhase> {
        let (phase, started) = self.pending.take()?;
        self.elapsed[phase as usize] += started.elapsed();
        Some(phase)
    }
}

#[derive(Clone, Copy)]
enum HlsRequestOutcome {
    Completed,
    UpstreamError,
    LocalError,
    Cancelled,
}

impl HlsRequestOutcome {
    fn as_str(self) -> &'static str {
        match self {
            Self::Completed => "completed",
            Self::UpstreamError => "upstream-error",
            Self::LocalError => "local-error",
            Self::Cancelled => "cancelled",
        }
    }
}

struct DiagnosticEvent {
    request_id: u64,
    phase: HlsDiagnosticPhase,
    started_at_ms: Option<u128>,
    upstream_at_ms: Option<u128>,
    first_body_at_ms: Option<u128>,
    finished_at_ms: Option<u128>,
    kind: HlsDiagnosticKind,
    method: HlsMethod,
    upstream_status: Option<u16>,
    local_status: Option<u16>,
    bytes: u64,
    written_or_completed: bool,
    request_unix_ms: Option<i64>,
    finished_unix_ms: Option<i64>,
    resource_id: Option<u64>,
    segment: Option<DiagnosticSegment>,
    manifest_window: Option<ManifestWindow>,
    delivery_complete: bool,
    io_wait: Option<[Duration; 3]>,
    outcome: Option<HlsRequestOutcome>,
    cancelled_during: Option<HlsIoPhase>,
}

/// 一次 HLS 请求的时序诊断。请求开始时记录 `started`，`Drop` 保证早退、取消
/// 和错误路径也会记录 `finished`。两个阶段以 `requestId` 配对；时间为相对该
/// 会话创建时刻的毫秒数，不记录 URL、请求头或正文。
///
/// `upstreamStatus` 在上游响应到达后设置；`localStatus` 只在本地响应头实际写出后
/// 设置，否则为 `null`。`bytes` 只累计已确认写入本地 socket 的媒体/清单正文字节，
/// 不统计本机生成的简短错误文本；取消或中途失败时保留最后确认值，没有中继上游
/// 正文的错误响应为 `0`。`firstBodyAtMs` 仅在首次确认转发正文字节后设置。
/// `writtenOrCompleted` 仅在本地响应完整写完时为 `true`。
pub(crate) struct HlsRequestLog {
    diagnostic: Option<Arc<HlsDiagnostic>>,
    request_id: Option<u64>,
    started_at_ms: Option<u128>,
    upstream_at_ms: Option<u128>,
    first_body_at_ms: Option<u128>,
    kind: HlsDiagnosticKind,
    method: HlsMethod,
    upstream_status: Option<u16>,
    local_status: Option<u16>,
    bytes: u64,
    written_or_completed: bool,
    resource_id: Option<u64>,
    segment: Option<DiagnosticSegment>,
    manifest_window: Option<ManifestWindow>,
    delivery_complete: bool,
    expected_resource_length: Option<Option<u64>>,
    io_timing: HlsIoTiming,
    upstream_error: bool,
}

impl HlsRequestLog {
    pub(crate) fn new(
        diagnostic: Option<Arc<HlsDiagnostic>>,
        kind: HlsDiagnosticKind,
        method: HlsMethod,
    ) -> Self {
        let request_id = diagnostic.as_ref().map(|value| value.request_id());
        let started_at_ms = diagnostic.as_ref().map(|value| value.log.elapsed_ms());
        Self {
            diagnostic,
            request_id,
            started_at_ms,
            upstream_at_ms: None,
            first_body_at_ms: None,
            kind,
            method,
            upstream_status: None,
            local_status: None,
            bytes: 0,
            written_or_completed: false,
            resource_id: None,
            segment: None,
            manifest_window: None,
            delivery_complete: false,
            expected_resource_length: None,
            io_timing: HlsIoTiming::default(),
            upstream_error: false,
        }
    }

    pub(crate) fn set_resource(&mut self, path: &str) {
        self.kind = HlsDiagnosticKind::Resource;
        if let Some(diagnostic) = &self.diagnostic {
            self.resource_id = hls_resource_id(path).ok();
            self.segment = self.resource_id.and_then(|id| diagnostic.segment(id));
        }
    }

    pub(crate) fn set_method(&mut self, method: HlsMethod) {
        self.method = method;
    }

    pub(crate) fn start(&self) {
        if let (Some(diagnostic), Some(request_id), Some(started_at_ms)) =
            (&self.diagnostic, self.request_id, self.started_at_ms)
        {
            diagnostic.event(&DiagnosticEvent {
                request_id,
                phase: HlsDiagnosticPhase::Started,
                started_at_ms: Some(started_at_ms),
                upstream_at_ms: None,
                first_body_at_ms: None,
                finished_at_ms: None,
                kind: self.kind,
                method: self.method,
                upstream_status: None,
                local_status: None,
                bytes: 0,
                written_or_completed: false,
                request_unix_ms: Some(diagnostic.log.unix_ms(started_at_ms)),
                finished_unix_ms: None,
                resource_id: self.resource_id,
                segment: self.segment,
                manifest_window: None,
                delivery_complete: false,
                io_wait: None,
                outcome: None,
                cancelled_during: None,
            });
        }
    }

    pub(crate) async fn wait<T>(
        log: Option<&mut Self>,
        phase: HlsIoPhase,
        action: impl Future<Output = T>,
    ) -> T {
        let Some(log) = log.filter(|log| log.diagnostic.is_some()) else {
            return action.await;
        };
        log.io_timing.pending = Some((phase, Instant::now()));
        let output = action.await;
        log.io_timing.end_wait();
        output
    }

    pub(crate) fn upstream_error(&mut self) {
        self.upstream_error = true;
    }

    pub(crate) fn finish(&mut self, result: &Result<(), String>) {
        let outcome = if self.upstream_error {
            HlsRequestOutcome::UpstreamError
        } else if result.is_err() {
            HlsRequestOutcome::LocalError
        } else {
            HlsRequestOutcome::Completed
        };
        self.emit_finish(outcome);
    }

    pub(crate) fn upstream(&mut self, status: u16) {
        self.upstream_status = Some(status);
        self.upstream_at_ms = self.diagnostic.as_ref().map(|value| value.log.elapsed_ms());
    }

    pub(crate) fn local(&mut self, status: u16) {
        self.local_status = Some(status);
    }

    /// 记录已完整写入本地 socket 的累计正文字节，不改变完成标记。
    pub(crate) fn advance(&mut self, bytes: u64) {
        if bytes > 0 && self.first_body_at_ms.is_none() {
            self.first_body_at_ms = self.diagnostic.as_ref().map(|value| value.log.elapsed_ms());
        }
        self.bytes = bytes;
    }

    /// 响应完整写出后才设置本地状态和完成标记；失败时保留已确认的状态与字节。
    pub(crate) fn record_response(
        &mut self,
        result: &Result<(), String>,
        local_status: u16,
        bytes: u64,
    ) {
        if result.is_ok() {
            self.local(local_status);
            self.written(bytes);
        }
    }

    pub(crate) fn written(&mut self, bytes: u64) {
        self.bytes = bytes;
        self.written_or_completed = true;
    }

    pub(crate) fn expect_resource_body(
        &mut self,
        content_length: Option<&str>,
        content_range: Option<&str>,
    ) {
        if self.segment.is_some() && self.method == HlsMethod::Get {
            self.expected_resource_length =
                whole_resource_length(self.local_status, content_length, content_range);
        }
    }

    pub(crate) fn finish_resource(&mut self, bytes: u64) {
        self.written(bytes);
        self.delivery_complete = bytes > 0
            && self
                .expected_resource_length
                .is_some_and(|length| length.is_none_or(|length| length == bytes));
    }

    pub(crate) fn failed(&mut self, bytes: u64) {
        self.bytes = bytes;
        self.written_or_completed = false;
    }

    /// 仅在诊断开启时按清单内容细化 kind，正常热路不做逐行扫描。
    pub(crate) fn observe_manifest(&mut self, manifest: &str, local_base: &str) {
        if let Some(diagnostic) = &self.diagnostic {
            self.segment = None;
            self.kind = manifest_kind(manifest).unwrap_or(self.kind);
            self.manifest_window =
                diagnostic.observe_manifest(manifest, local_base, self.resource_id);
            if self.kind != HlsDiagnosticKind::Media {
                self.manifest_window = None;
            }
        }
    }
    fn emit_finish(&mut self, outcome: HlsRequestOutcome) {
        if let Some(diagnostic) = self.diagnostic.take() {
            let cancelled_during = self.io_timing.end_wait();
            let elapsed_ms = diagnostic.log.elapsed_ms();
            diagnostic.event(&DiagnosticEvent {
                request_id: self.request_id.unwrap_or_default(),
                phase: HlsDiagnosticPhase::Finished,
                started_at_ms: self.started_at_ms,
                upstream_at_ms: self.upstream_at_ms,
                first_body_at_ms: self.first_body_at_ms,
                finished_at_ms: Some(elapsed_ms),
                kind: self.kind,
                method: self.method,
                upstream_status: self.upstream_status,
                local_status: self.local_status,
                bytes: self.bytes,
                written_or_completed: self.written_or_completed,
                request_unix_ms: self
                    .started_at_ms
                    .map(|elapsed| diagnostic.log.unix_ms(elapsed)),
                finished_unix_ms: Some(diagnostic.log.unix_ms(elapsed_ms)),
                resource_id: self.resource_id,
                segment: self.segment,
                manifest_window: self.manifest_window,
                delivery_complete: self.delivery_complete,
                io_wait: Some(self.io_timing.elapsed),
                outcome: Some(outcome),
                cancelled_during,
            });
        }
    }
}

impl Drop for HlsRequestLog {
    fn drop(&mut self) {
        self.emit_finish(HlsRequestOutcome::Cancelled);
    }
}

fn whole_resource_length(
    status: Option<u16>,
    content_length: Option<&str>,
    content_range: Option<&str>,
) -> Option<Option<u64>> {
    let length = match content_length {
        Some(value) => Some(value.parse::<u64>().ok()?),
        None => None,
    };
    match (status, content_range) {
        (Some(200), None) => Some(length),
        (Some(206), Some(range)) => {
            let (end, total) = range.trim().strip_prefix("bytes 0-")?.split_once('/')?;
            let end = end.parse::<u64>().ok()?;
            let total = total.parse::<u64>().ok()?;
            (end.checked_add(1) == Some(total) && length.is_none_or(|length| length == total))
                .then_some(Some(total))
        }
        _ => None,
    }
}

fn format_event(event: &DiagnosticEvent) -> String {
    format!(
        concat!(
            "{{\"requestId\":{},\"phase\":\"{}\",\"startedAtMs\":{},\"upstreamAtMs\":{},\"firstBodyAtMs\":{},\"finishedAtMs\":{},",
            "\"kind\":\"{}\",\"method\":\"{}\",\"upstreamStatus\":{},\"localStatus\":{},\"bytes\":{},\"writtenOrCompleted\":{},",
            "\"requestUnixMs\":{},\"finishedUnixMs\":{},\"resourceId\":{},\"mediaSegment\":{},\"segmentPlaylistId\":{},\"segmentSequence\":{},\"deliveryComplete\":{},",
            "\"manifestMediaSequence\":{},\"manifestLastSequence\":{},\"manifestDurationMs\":{},",
            "\"upstreamHeadersWaitMs\":{},\"upstreamBodyWaitMs\":{},\"downstreamWriteWaitMs\":{},\"outcome\":{},\"cancelledDuring\":{}}}\n",
        ),
        event.request_id,
        event.phase.as_str(),
        number(event.started_at_ms),
        number(event.upstream_at_ms),
        number(event.first_body_at_ms),
        number(event.finished_at_ms),
        event.kind.as_str(),
        event.method.as_str(),
        number(event.upstream_status),
        number(event.local_status),
        event.bytes,
        event.written_or_completed,
        number(event.request_unix_ms),
        number(event.finished_unix_ms),
        number(event.resource_id),
        event.segment.is_some(),
        number(event.segment.and_then(|segment| segment.playlist_id)),
        number(event.segment.map(|segment| segment.sequence)),
        event.delivery_complete,
        number(event.manifest_window.map(|window| window.media_sequence)),
        number(event.manifest_window.map(|window| window.last_sequence)),
        number(event.manifest_window.map(|window| window.duration_ms)),
        number(
            event
                .io_wait
                .map(|elapsed| elapsed[HlsIoPhase::UpstreamHeaders as usize].as_millis())
        ),
        number(
            event
                .io_wait
                .map(|elapsed| elapsed[HlsIoPhase::UpstreamBody as usize].as_millis())
        ),
        number(
            event
                .io_wait
                .map(|elapsed| elapsed[HlsIoPhase::DownstreamWrite as usize].as_millis())
        ),
        fixed_string(event.outcome.map(HlsRequestOutcome::as_str)),
        fixed_string(event.cancelled_during.map(HlsIoPhase::as_str)),
    )
}

fn fixed_string(value: Option<&'static str>) -> String {
    value.map_or_else(|| "null".into(), |value| format!("\"{value}\""))
}

/// 按实际清单内容区分 master/media；`None` 表示无法归类。
pub(crate) fn manifest_kind(manifest: &str) -> Option<HlsDiagnosticKind> {
    let manifest = manifest.strip_prefix('\u{feff}').unwrap_or(manifest);
    if !manifest.trim_ascii_start().starts_with("#EXTM3U") {
        return None;
    }
    let mut media = false;
    for line in manifest.lines() {
        let line = line.trim_start();
        if line.starts_with("#EXT-X-STREAM-INF:")
            || line.starts_with("#EXT-X-I-FRAME-STREAM-INF:")
            || line.starts_with("#EXT-X-MEDIA:")
        {
            return Some(HlsDiagnosticKind::Master);
        }
        if line.starts_with("#EXTINF:")
            || line.starts_with("#EXT-X-TARGETDURATION:")
            || line.starts_with("#EXT-X-MEDIA-SEQUENCE:")
            || line.starts_with("#EXT-X-PLAYLIST-TYPE:")
        {
            media = true;
        }
    }
    media.then_some(HlsDiagnosticKind::Media)
}

pub(crate) enum LiveStart {
    Bilibili(OnceLock<Option<u64>>),
    Twitch(OnceLock<Option<u64>>),
}

impl LiveStart {
    pub(crate) fn trim(&self, manifest: &str) -> Option<String> {
        let first_sequence = match self {
            Self::Bilibili(sequence) | Self::Twitch(sequence) => sequence,
        };
        if first_sequence.get() == Some(&None) {
            return None;
        }
        let parsed = match self {
            Self::Bilibili(_) => LiveWindow::bilibili(manifest),
            Self::Twitch(_) => LiveWindow::twitch(manifest),
        };
        let floor = (*first_sequence.get_or_init(|| parsed.as_ref()?.start()))?;
        let window = parsed?;
        if window.sequence >= floor {
            return None;
        }
        let skip = usize::try_from(floor - window.sequence).ok()?;
        let suffix = window.segments.get(skip..)?;
        if !suffix.first()?.key {
            return None;
        }
        Some(format!(
            "{}#EXT-X-MEDIA-SEQUENCE:{floor}\n{}{}",
            window.before, window.after, suffix[0].rest
        ))
    }
}

struct LiveWindow<'a> {
    minimum_seconds: f64,
    before: &'a str,
    after: &'a str,
    sequence: u64,
    segments: Vec<LiveSegment<'a>>,
}

struct LiveSegment<'a> {
    rest: &'a str,
    key: bool,
    seconds: f64,
}

impl<'a> LiveWindow<'a> {
    fn bilibili(manifest: &'a str) -> Option<Self> {
        let (header, _) = manifest.split_once("#EXT-BILI-AUX:")?;
        let (before, sequence) = header.split_once("#EXT-X-MEDIA-SEQUENCE:")?;
        let (number, after) = sequence.split_once('\n')?;
        let sequence = number.trim().parse::<u64>().ok()?;
        let mut lines = header.lines();
        if lines.next()? != "#EXTM3U"
            || lines.next()? != "#EXT-X-VERSION:7"
            || lines.next()? != "#EXT-X-START:TIME-OFFSET=0"
            || !lines.next()?.starts_with("#EXT-X-MEDIA-SEQUENCE:")
            || lines.next()? != "#EXT-X-TARGETDURATION:1"
            || !lines.next()?.starts_with("#EXT-X-MAP:URI=\"")
            || lines.next().is_some()
        {
            return None;
        }
        let mut rest = &manifest[header.len()..];
        let mut segments = Vec::new();
        while !rest.is_empty() {
            let (aux, following) = rest.split_once('\n')?;
            let key = match aux.strip_prefix("#EXT-BILI-AUX:")?.split('|').nth(1)? {
                "K" => true,
                "N" => false,
                _ => return None,
            };
            let (info, following) = following.split_once('\n')?;
            let duration = info.strip_prefix("#EXTINF:")?.split_once(',')?.0;
            let seconds = duration.parse::<f64>().ok()?;
            let (uri, next) = following.split_once('\n').unwrap_or((following, ""));
            if !(seconds > 0.0 && seconds < 1.5) || uri.trim().is_empty() || uri.starts_with('#') {
                return None;
            }
            segments.push(LiveSegment { rest, key, seconds });
            rest = next;
        }
        Some(Self {
            minimum_seconds: 1.5,
            before,
            after,
            sequence,
            segments,
        })
    }

    fn twitch(manifest: &'a str) -> Option<Self> {
        let manifest = manifest
            .strip_prefix('\u{feff}')
            .unwrap_or(manifest)
            .trim_ascii_start();
        let (header, _) = manifest.split_once("#EXT-X-PROGRAM-DATE-TIME:")?;
        let mut lines = header.lines();
        if lines.next()? != "#EXTM3U" || !lines.next()?.starts_with("#EXT-X-VERSION:") {
            return None;
        }
        let target = lines
            .next()?
            .strip_prefix("#EXT-X-TARGETDURATION:")?
            .parse::<u32>()
            .ok()?;
        if target == 0 {
            return None;
        }
        let sequence = lines
            .next()?
            .strip_prefix("#EXT-X-MEDIA-SEQUENCE:")?
            .parse::<u64>()
            .ok()?;
        if !lines.next()?.starts_with("#EXT-X-TWITCH-LIVE-SEQUENCE:")
            || !lines.next()?.starts_with("#EXT-X-TWITCH-ELAPSED-SECS:")
            || !lines.next()?.starts_with("#EXT-X-TWITCH-TOTAL-SECS:")
            || !lines.all(|line| line.starts_with("#EXT-X-DATERANGE:"))
        {
            return None;
        }
        let (before, tail) = header.split_once("#EXT-X-MEDIA-SEQUENCE:")?;
        let (_, after) = tail.split_once('\n')?;
        let mut rest = &manifest[header.len()..];
        let mut segments = Vec::new();
        while !rest.is_empty() {
            let (date, following) = rest.split_once('\n')?;
            let (info, following) = following.split_once('\n')?;
            let (uri, next) = following.split_once('\n').unwrap_or((following, ""));
            let seconds = info
                .strip_prefix("#EXTINF:")?
                .split_once(',')?
                .0
                .parse::<f64>()
                .ok()?;
            if date
                .strip_prefix("#EXT-X-PROGRAM-DATE-TIME:")?
                .trim()
                .is_empty()
                || !(seconds > 0.0 && seconds < 3.5)
                || uri.trim().is_empty()
                || uri.trim_start().starts_with('#')
            {
                return None;
            }
            segments.push(LiveSegment {
                rest,
                key: true,
                seconds,
            });
            rest = next;
        }
        sequence.checked_add(segments.len().checked_sub(1)? as u64)?;
        Some(Self {
            minimum_seconds: (3.0 * f64::from(target)).max(10.0),
            before,
            after,
            sequence,
            segments,
        })
    }

    fn start(&self) -> Option<u64> {
        let mut retained_seconds = 0.0;
        for (skip, segment) in self.segments.iter().enumerate().skip(1).rev() {
            retained_seconds += segment.seconds;
            if segment.key && retained_seconds >= self.minimum_seconds {
                return self.sequence.checked_add(skip as u64);
            }
        }
        None
    }
}

pub(crate) fn first_static_segment(manifest: &str) -> Option<&str> {
    let mut complete = false;
    let mut have_duration = false;
    let mut first = None;
    for line in manifest.lines().map(str::trim) {
        match line.split_once(':').map_or(line, |(tag, _)| tag) {
            "#EXTM3U"
            | "#EXT-X-VERSION"
            | "#EXT-X-TARGETDURATION"
            | "#EXT-X-MEDIA-SEQUENCE"
            | "#EXT-X-INDEPENDENT-SEGMENTS"
            | "#EXT-X-BITRATE"
            | "#EXT-X-PROGRAM-DATE-TIME" => {}
            "#EXTINF" => have_duration = true,
            "#EXT-X-ENDLIST" => complete = true,
            "#EXT-X-PLAYLIST-TYPE" if line == "#EXT-X-PLAYLIST-TYPE:VOD" => complete = true,
            tag if tag.starts_with("#EXT") => return None,
            _ if line.is_empty() || line.starts_with('#') => {}
            _ if have_duration => {
                first.get_or_insert(line);
                have_duration = false;
            }
            _ => return None,
        }
    }
    first.filter(|_| complete)
}

/// 每个播放会话的有界资源表，只接受该会话清单中已登记的 HTTP(S) 地址。
pub struct HlsResources {
    next_id: AtomicU64,
    max_entries: usize,
    entries: Mutex<HlsResourceEntries>,
}

#[derive(Default)]
struct HlsResourceEntries {
    by_id: HashMap<u64, String>,
    by_url: HashMap<String, u64>,
    access_order: VecDeque<u64>,
}

impl Default for HlsResources {
    fn default() -> Self {
        Self::new()
    }
}

impl HlsResources {
    pub fn new() -> Self {
        Self::with_capacity(MAX_HLS_RESOURCES)
    }

    pub fn with_capacity(max_entries: usize) -> Self {
        Self {
            next_id: AtomicU64::new(1),
            max_entries: max_entries.max(1),
            entries: Mutex::default(),
        }
    }

    pub fn register(&self, url: String) -> u64 {
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if let Some(&id) = entries.by_url.get(&url) {
            Self::touch(&mut entries, id);
            return id;
        }

        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        entries.by_id.insert(id, url.clone());
        entries.by_url.insert(url, id);
        Self::touch(&mut entries, id);

        while entries.access_order.len() > self.max_entries {
            if let Some(expired) = entries.access_order.pop_front()
                && let Some(expired_url) = entries.by_id.remove(&expired)
                && entries.by_url.get(&expired_url) == Some(&expired)
            {
                entries.by_url.remove(&expired_url);
            }
        }
        id
    }

    pub fn resolve(&self, id: u64) -> Option<String> {
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let url = entries.by_id.get(&id).cloned()?;
        Self::touch(&mut entries, id);
        Some(url)
    }

    pub fn resolve_path(&self, path: &str) -> Result<String, &'static str> {
        let id = hls_resource_id(path)?;
        self.resolve(id)
            .ok_or("HLS resource is no longer available")
    }

    fn touch(entries: &mut HlsResourceEntries, id: u64) {
        if let Some(index) = entries.access_order.iter().position(|entry| *entry == id) {
            entries.access_order.remove(index);
        }
        entries.access_order.push_back(id);
    }
}

fn hls_resource_id(path: &str) -> Result<u64, &'static str> {
    let id = path.strip_prefix("/hls/").ok_or("unknown proxy path")?;
    if id.is_empty() || id.contains('/') {
        return Err("invalid HLS resource path");
    }
    id.split_once('.')
        .map_or(id, |(id, _)| id)
        .parse::<u64>()
        .map_err(|_| "invalid HLS resource identifier")
}

/// 维持 HLS 入口轮询的时间轴：继续请求已确认的重定向目标，失效时回退入口。
#[derive(Default)]
pub struct ManifestPin(Mutex<Option<String>>);

impl ManifestPin {
    pub async fn send(
        &self,
        original: String,
        mut build: impl FnMut(String) -> RequestBuilder,
    ) -> reqwest::Result<Response> {
        let pinned = self
            .0
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .clone();
        if let Some(url) = pinned
            && let Ok(response) = build(url).send().await
            && response.status().is_success()
        {
            return Ok(response);
        }
        build(original).send().await
    }

    pub fn remember(&self, original: &Url, resolved: &Url) {
        *self.0.lock().unwrap_or_else(|poison| poison.into_inner()) =
            (resolved != original).then(|| resolved.to_string());
    }
}

pub fn is_hls_manifest(url: &Url, content_type: &str) -> bool {
    let content_type = content_type.to_ascii_lowercase();
    url.path().to_ascii_lowercase().ends_with(".m3u8")
        || content_type.contains("application/vnd.apple.mpegurl")
        || content_type.contains("application/x-mpegurl")
        || content_type.contains("audio/mpegurl")
        || content_type.contains("audio/x-mpegurl")
}

pub(crate) enum HlsManifestPrefix {
    Manifest,
    NeedMore,
    Other,
}

pub(crate) fn classify_manifest_prefix(bytes: &[u8]) -> HlsManifestPrefix {
    const BOM: &[u8] = b"\xef\xbb\xbf";
    const MARKER: &[u8] = b"#EXTM3U";
    if bytes.len() < BOM.len() && BOM.starts_with(bytes) {
        return HlsManifestPrefix::NeedMore;
    }
    let start = bytes.strip_prefix(BOM).unwrap_or(bytes).trim_ascii_start();
    if start.starts_with(MARKER) {
        HlsManifestPrefix::Manifest
    } else if MARKER.starts_with(start) {
        HlsManifestPrefix::NeedMore
    } else {
        HlsManifestPrefix::Other
    }
}

pub fn looks_like_hls_manifest(bytes: &[u8]) -> bool {
    matches!(classify_manifest_prefix(bytes), HlsManifestPrefix::Manifest)
}

pub async fn read_manifest(response: &mut Response, body: Vec<u8>) -> Result<String, &'static str> {
    read_manifest_logged(response, body, None).await
}

pub(crate) async fn read_manifest_logged(
    response: &mut Response,
    mut body: Vec<u8>,
    mut log: Option<&mut HlsRequestLog>,
) -> Result<String, &'static str> {
    if body.len() > MAX_HLS_MANIFEST_BYTES {
        return Err("HLS manifest exceeds size limit");
    }
    while let Some(chunk) = HlsRequestLog::wait(
        log.as_deref_mut(),
        HlsIoPhase::UpstreamBody,
        response.chunk(),
    )
    .await
    .map_err(|_| "read HLS manifest failed")?
    {
        if body.len().saturating_add(chunk.len()) > MAX_HLS_MANIFEST_BYTES {
            return Err("HLS manifest exceeds size limit");
        }
        body.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&body).into_owned())
}

pub async fn write_hls_manifest(
    socket: &mut TcpStream,
    status: u16,
    reason: &str,
    manifest: &str,
    upstream_url: &Url,
    local_origin: &str,
    resources: &HlsResources,
) -> Result<(), String> {
    let body = rewrite_hls_manifest(manifest, upstream_url, local_origin, resources, None);
    write_manifest_response(socket, status, reason, &body, None).await
}

pub(crate) async fn write_manifest_response(
    socket: &mut TcpStream,
    status: u16,
    reason: &str,
    manifest: &str,
    mut log: Option<&mut HlsRequestLog>,
) -> Result<(), String> {
    HlsRequestLog::wait(
        log.as_deref_mut(),
        HlsIoPhase::DownstreamWrite,
        write_media_headers(
            socket,
            status,
            reason,
            HLS_CONTENT_TYPE,
            Some(&manifest.len().to_string()),
            None,
            "no-store",
        ),
    )
    .await?;
    if let Some(log) = &mut log {
        log.local(status);
    }
    HlsRequestLog::wait(
        log,
        HlsIoPhase::DownstreamWrite,
        socket.write_all(manifest.as_bytes()),
    )
    .await
    .map_err(|error| format!("write hls manifest: {error}"))?;
    let _ = socket.flush().await;
    Ok(())
}

/// `unavailable` 指定本机占位地址，避免原生播放器直接访问无法中继的 URI。
pub fn rewrite_hls_manifest(
    manifest: &str,
    upstream_url: &Url,
    local_base: &str,
    resources: &HlsResources,
    unavailable: Option<&str>,
) -> String {
    rewrite_hls_uris(
        manifest.strip_prefix('\u{feff}').unwrap_or(manifest),
        |uri| {
            let resolved = upstream_url
                .join(uri)
                .ok()
                .filter(|url| matches!(url.scheme(), "http" | "https"));
            let Some(resolved) = resolved else {
                return unavailable.map(str::to_owned);
            };
            let extension = hls_path_extension(&resolved);
            let id = resources.register(resolved.into());
            Some(match extension {
                Some(extension) => format!("{local_base}/hls/{id}.{extension}"),
                None => format!("{local_base}/hls/{id}"),
            })
        },
    )
}

/// 保留 FFmpeg 和原生播放器识别资源所需的扩展名，不复制上游签名参数。
pub fn hls_path_extension(url: &Url) -> Option<String> {
    let last = url.path_segments()?.next_back()?;
    let extension = last.rsplit_once('.')?.1;
    (!extension.is_empty()
        && extension.len() <= 5
        && extension.chars().all(|value| value.is_ascii_alphanumeric()))
    .then(|| extension.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bili_window(sequence: u64, flags: &str) -> String {
        let mut manifest = format!(
            "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-START:TIME-OFFSET=0\n#EXT-X-MEDIA-SEQUENCE:{sequence}\n#EXT-X-TARGETDURATION:1\n#EXT-X-MAP:URI=\"init.mp4\"\n"
        );
        for (index, flag) in flags.chars().enumerate() {
            let id = sequence + index as u64;
            manifest.push_str(&format!(
                "#EXT-BILI-AUX:0|{flag}|1|2\n#EXTINF:1.00,1|2\n{id}.m4s\n"
            ));
        }
        manifest
    }

    #[test]
    fn twitch_start_fixes_the_first_sequence_while_the_playlist_slides() {
        let start = LiveStart::Twitch(Default::default());
        let first = twitch_window(100, 115);
        assert_eq!(start.trim(&first), Some(twitch_window(110, 115)));
        assert_eq!(
            start.trim(&twitch_window(103, 118)),
            Some(twitch_window(110, 118))
        );
        assert_eq!(start.trim(&twitch_window(110, 125)), None);
        assert_eq!(start.trim(&twitch_window(111, 126)), None);

        let shorter = first.replace("#EXTINF:2.0,", "#EXTINF:1.9,");
        let longer_target = first.replace("TARGETDURATION:2", "TARGETDURATION:5");
        assert_eq!(
            LiveStart::Twitch(Default::default()).trim(&longer_target),
            Some(twitch_window(107, 115).replace("TARGETDURATION:2", "TARGETDURATION:5"))
        );
        assert_eq!(
            LiveStart::Twitch(Default::default()).trim(&shorter),
            Some(twitch_window(109, 115).replace("#EXTINF:2.0,", "#EXTINF:1.9,"))
        );
    }

    fn twitch_window(first: u64, end: u64) -> String {
        let mut playlist = format!(
            "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:{first}\n\
             #EXT-X-TWITCH-LIVE-SEQUENCE:90\n#EXT-X-TWITCH-ELAPSED-SECS:120\n#EXT-X-TWITCH-TOTAL-SECS:150\n\
             #EXT-X-DATERANGE:ID=\"test\",START-DATE=\"2027-01-01T00:00:00Z\"\n"
        );
        for sequence in first..end {
            let second = 2 * (sequence % 100);
            playlist.push_str(&format!(
                "#EXT-X-PROGRAM-DATE-TIME:2027-01-01T00:00:{second:02}Z\n#EXTINF:2.0,live\n{sequence}.ts\n"
            ));
        }
        playlist
    }

    #[test]
    fn twitch_start_does_not_reconsider_short_or_special_first_manifests() {
        let valid = twitch_window(100, 115);
        for manifest in [
            twitch_window(100, 105),
            valid.replace("#EXTINF:2.0,", "#EXTINF:NaN,"),
            valid.replace("#EXT-X-TARGETDURATION:2", "#EXT-X-TARGETDURATION:10"),
            valid.replace("#EXT-X-TWITCH-LIVE-SEQUENCE:", "#EXT-X-UNKNOWN:"),
            valid.replace(
                "MEDIA-SEQUENCE:100",
                &format!("MEDIA-SEQUENCE:{}", u64::MAX),
            ),
            valid.replacen("#EXTINF:", "#EXT-X-DISCONTINUITY\n#EXTINF:", 1),
            valid.replacen("#EXTINF:", "#EXT-X-KEY:METHOD=NONE\n#EXTINF:", 1),
            valid.replacen("100.ts", "#EXT-X-BYTERANGE:100@0\n100.ts", 1),
            format!("{valid}#EXT-X-ENDLIST\n"),
        ] {
            let start = LiveStart::Twitch(Default::default());
            assert_eq!(start.trim(&manifest), None);
            assert_eq!(start.trim(&valid), None);
        }
    }

    #[test]
    fn bilibili_start_uses_one_fixed_keyframe_without_skipping_refreshes() {
        let start = LiveStart::Bilibili(Default::default());
        assert_eq!(
            start.trim(&bili_window(20, "KNNKNNK")),
            Some(bili_window(23, "KNNK"))
        );
        assert_eq!(
            start.trim(&bili_window(20, "KNNKNNKN")),
            Some(bili_window(23, "KNNKN"))
        );
        assert_eq!(start.trim(&bili_window(23, "KNNKNN")), None);
        assert_eq!(start.trim(&bili_window(26, "KNNKNN")), None);
    }

    #[test]
    fn bilibili_start_counts_actual_duration_for_short_segments() {
        let manifest = bili_window(20, "KNKNKN")
            .replacen("#EXTINF:1.00", "#EXTINF:0.99", 2)
            .replace("1.00,1|2\n25.m4s", "0.56,1|2\n25.m4s");
        assert_eq!(
            LiveStart::Bilibili(Default::default()).trim(&manifest),
            Some(bili_window(24, "KN").replace("1.00,1|2\n25.m4s", "0.56,1|2\n25.m4s"))
        );
        let shorter = manifest.replace("0.56", "0.20");
        assert_eq!(
            LiveStart::Bilibili(Default::default()).trim(&shorter),
            Some(bili_window(22, "KNKN").replace("1.00,1|2\n25.m4s", "0.20,1|2\n25.m4s"))
        );
    }

    #[test]
    fn bilibili_start_leaves_short_or_unrecognized_first_playlist_alone() {
        let valid = bili_window(20, "KNNKN");
        for playlist in [
            bili_window(20, "KNNK"),
            bili_window(20, "KNNXN"),
            valid.replace("#EXTINF:1.00", "#EXTINF:2.00"),
            valid.replace("#EXTINF:1.00", "#EXTINF:NaN"),
            valid.replace("#EXTINF:1.00", "#EXTINF:0"),
            valid.replace("#EXT-X-MAP:", "#EXT-X-KEY:"),
            valid.replace("#EXTINF:", "#EXT-X-DISCONTINUITY\n#EXTINF:"),
            format!("{valid}#EXT-X-ENDLIST\n"),
        ] {
            let start = LiveStart::Bilibili(Default::default());
            assert_eq!(start.trim(&playlist), None);
            assert_eq!(start.trim(&valid), None);
        }
    }

    #[test]
    fn native_manifest_uses_only_local_urls_and_hides_upstream_query() {
        let resources = HlsResources::new();
        let manifest = concat!(
            "\u{feff}#EXTM3U\r\n",
            "#EXT-X-KEY:METHOD=AES-128,URI=\"file:///unavailable.key\"\r\n",
            "segment.ts?token=upstream\r\n",
        );
        let upstream = Url::parse("https://example.test/live/index.m3u8").unwrap();
        let base = "http://127.0.0.1:31900/session";
        let output = rewrite_hls_manifest(
            manifest,
            &upstream,
            base,
            &resources,
            Some(&format!("{base}/unavailable")),
        );
        assert_eq!(
            output,
            format!(
                "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"{base}/unavailable\"\n{base}/hls/1.ts\n"
            )
        );
        assert_eq!(
            resources.resolve_path("/hls/1.ts").as_deref(),
            Ok("https://example.test/live/segment.ts?token=upstream")
        );
        assert!(resources.resolve_path("/hls/2.ts").is_err());
    }

    #[test]
    fn manifest_kind_uses_playlist_content() {
        let master = concat!(
            "\u{feff}#EXTM3U\n",
            "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio\",URI=\"audio.m3u8\"\n",
            "#EXT-X-STREAM-INF:BANDWIDTH=1280000,AUDIO=\"audio\"\n",
            "video.m3u8\n",
        );
        assert_eq!(manifest_kind(master), Some(HlsDiagnosticKind::Master));

        let media = concat!(
            "#EXTM3U\n",
            "#EXT-X-TARGETDURATION:4\n",
            "#EXT-X-MEDIA-SEQUENCE:12\n",
            "#EXTINF:4.0,\n",
            "segment.ts\n",
        );
        assert_eq!(manifest_kind(media), Some(HlsDiagnosticKind::Media));

        assert_eq!(manifest_kind("#EXTM3U\n"), None);
        assert_eq!(manifest_kind("not a playlist"), None);
    }

    #[test]
    fn first_segment_prefetch_skips_live_master_and_special_media() {
        let ready = concat!(
            "#EXTM3U\n",
            "#EXT-X-TARGETDURATION:4\n",
            "#EXTINF:4,\n",
            "first.ts\n",
            "#EXT-X-ENDLIST\n",
        );
        assert_eq!(first_static_segment(ready), Some("first.ts"));
        assert_eq!(
            first_static_segment("#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:4,\na.ts\n"),
            Some("a.ts")
        );
        for skipped in [
            "#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\na.ts\n",
            "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nchild.m3u8\n",
            "#EXTM3U\n#EXT-X-BYTERANGE:10@0\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST\n",
            "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key\"\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST\n",
            "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:4,\na.m4s\n#EXT-X-ENDLIST\n",
            "#EXTM3U\n#EXT-X-GAP\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST\n",
            "#EXTM3U\n#EXT-X-PART:DURATION=1,URI=\"a.ts\"\n#EXT-X-ENDLIST\n",
            "#EXTM3U\n#EXT-X-I-FRAMES-ONLY\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST\n",
            "#EXTM3U\n#EXT-X-START:TIME-OFFSET=4\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST\n",
        ] {
            assert!(first_static_segment(skipped).is_none(), "{skipped}");
        }
    }

    #[test]
    fn diagnostic_line_has_only_fixed_fields() {
        assert_eq!(
            format_event(&test_event(
                HlsDiagnosticPhase::Finished,
                Some(0),
                Some(4),
                Some(6),
                Some(7),
            )),
            concat!(
                "{\"requestId\":1,\"phase\":\"finished\",\"startedAtMs\":0,\"upstreamAtMs\":4,\"firstBodyAtMs\":6,\"finishedAtMs\":7,",
                "\"kind\":\"master\",\"method\":\"GET\",\"upstreamStatus\":200,\"localStatus\":200,\"bytes\":42,\"writtenOrCompleted\":true,",
                "\"requestUnixMs\":1000,\"finishedUnixMs\":1007,\"resourceId\":null,\"mediaSegment\":false,\"segmentPlaylistId\":null,\"segmentSequence\":null,\"deliveryComplete\":false,",
                "\"manifestMediaSequence\":null,\"manifestLastSequence\":null,\"manifestDurationMs\":null,",
                "\"upstreamHeadersWaitMs\":4,\"upstreamBodyWaitMs\":2,\"downstreamWriteWaitMs\":1,\"outcome\":\"completed\",\"cancelledDuring\":null}\n",
            )
        );
        let mut failed = test_event(HlsDiagnosticPhase::Started, Some(8), None, None, None);
        failed.kind = HlsDiagnosticKind::Entry;
        failed.method = HlsMethod::Other;
        failed.upstream_status = None;
        failed.local_status = Some(502);
        failed.bytes = 0;
        failed.written_or_completed = false;
        failed.io_wait = None;
        failed.outcome = None;
        assert_eq!(
            format_event(&failed),
            concat!(
                "{\"requestId\":1,\"phase\":\"started\",\"startedAtMs\":8,\"upstreamAtMs\":null,\"firstBodyAtMs\":null,\"finishedAtMs\":null,",
                "\"kind\":\"entry\",\"method\":\"OTHER\",\"upstreamStatus\":null,\"localStatus\":502,\"bytes\":0,\"writtenOrCompleted\":false,",
                "\"requestUnixMs\":1008,\"finishedUnixMs\":null,\"resourceId\":null,\"mediaSegment\":false,\"segmentPlaylistId\":null,\"segmentSequence\":null,\"deliveryComplete\":false,",
                "\"manifestMediaSequence\":null,\"manifestLastSequence\":null,\"manifestDurationMs\":null,",
                "\"upstreamHeadersWaitMs\":null,\"upstreamBodyWaitMs\":null,\"downstreamWriteWaitMs\":null,\"outcome\":null,\"cancelledDuring\":null}\n",
            )
        );
    }

    fn test_event(
        phase: HlsDiagnosticPhase,
        started_at_ms: Option<u128>,
        upstream_at_ms: Option<u128>,
        first_body_at_ms: Option<u128>,
        finished_at_ms: Option<u128>,
    ) -> DiagnosticEvent {
        DiagnosticEvent {
            request_id: 1,
            phase,
            started_at_ms,
            upstream_at_ms,
            first_body_at_ms,
            finished_at_ms,
            kind: HlsDiagnosticKind::Master,
            method: HlsMethod::Get,
            upstream_status: Some(200),
            local_status: Some(200),
            bytes: 42,
            written_or_completed: true,
            request_unix_ms: started_at_ms.map(|offset| 1_000 + offset as i64),
            finished_unix_ms: finished_at_ms.map(|offset| 1_000 + offset as i64),
            resource_id: None,
            segment: None,
            manifest_window: None,
            delivery_complete: false,
            io_wait: Some([4, 2, 1].map(Duration::from_millis)),
            outcome: Some(HlsRequestOutcome::Completed),
            cancelled_during: None,
        }
    }

    #[test]
    fn request_log_keeps_confirmed_bytes_and_error_status_unset() {
        let mut log = HlsRequestLog::new(None, HlsDiagnosticKind::Resource, HlsMethod::Get);
        log.advance(12);
        assert_eq!(log.bytes, 12);
        assert_eq!(log.local_status, None);
        assert!(!log.written_or_completed);

        log.record_response(&Err("cancelled".into()), 200, 0);
        assert_eq!(log.bytes, 12);
        assert_eq!(log.local_status, None);
        assert!(!log.written_or_completed);

        log.local(200);
        log.record_response(&Ok(()), 200, 20);
        assert_eq!(log.bytes, 20);
        assert_eq!(log.local_status, Some(200));
        assert!(log.written_or_completed);
    }

    #[test]
    fn request_log_records_start_upstream_and_first_body_before_finish() {
        let path = diagnostic_path();
        let diagnostic = HlsDiagnostic::open_path(path.clone()).expect("session");
        let mut log = HlsRequestLog::new(
            Some(diagnostic.clone()),
            HlsDiagnosticKind::Resource,
            HlsMethod::Get,
        );
        log.start();
        assert!(path.exists());
        log.upstream(200);
        log.local(200);
        log.advance(12);
        drop(log);
        drop(diagnostic);

        let lines = std::fs::read_to_string(&path).expect("diagnostic file");
        let records = lines.lines().collect::<Vec<_>>();
        assert_eq!(records.len(), 2);
        assert!(records[0].contains("\"requestId\":1,\"phase\":\"started\""));
        assert!(records[0].contains("\"finishedAtMs\":null"));
        assert!(records[1].contains("\"requestId\":1,\"phase\":\"finished\""));
        assert!(!records[1].contains("\"upstreamAtMs\":null"));
        assert!(!records[1].contains("\"firstBodyAtMs\":null"));
        assert!(!records[1].contains("\"finishedAtMs\":null"));
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn diagnostic_file_is_create_new_and_bounded() {
        let path = diagnostic_path();
        let diagnostic = HlsDiagnostic::open_path(path.clone()).expect("first session");
        assert!(HlsDiagnostic::open_path(path.clone()).is_none());

        for _ in 0..DIAGNOSTIC_MAX_EVENTS + 8 {
            diagnostic.event(&test_event(
                HlsDiagnosticPhase::Finished,
                Some(0),
                Some(1),
                Some(2),
                Some(3),
            ));
        }
        drop(diagnostic);

        let bytes = std::fs::read(&path).expect("diagnostic file");
        assert!(bytes.len() as u64 <= DIAGNOSTIC_MAX_BYTES);
        assert!(bytes.iter().filter(|byte| **byte == b'\n').count() <= DIAGNOSTIC_MAX_EVENTS);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn repeated_manifests_keep_only_unambiguous_segment_identifiers() {
        let path = diagnostic_path();
        let diagnostic = HlsDiagnostic::open_path(path.clone()).expect("session");
        let local_base = "http://127.0.0.1:4567/session";
        let manifest = format!(
            concat!(
                "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:12\n",
                "#EXT-X-MAP:URI=\"{0}/hls/1.mp4\"\n",
                "#EXT-X-KEY:METHOD=AES-128,URI=\"{0}/hls/2.key\"\n",
                "#EXTINF:0.5,\n{0}/hls/3.m4s\n",
                "#EXTINF:1.75,\n#EXT-X-BYTERANGE:10@0\n{0}/hls/4.m4s\n",
                "#EXT-X-PART:DURATION=0.1,URI=\"{0}/hls/5.m4s\"\n",
            ),
            local_base
        );
        let expected = Some(ManifestWindow {
            media_sequence: 12,
            last_sequence: 13,
            duration_ms: 2_250,
        });
        assert_eq!(
            diagnostic.observe_manifest(&manifest, local_base, Some(17)),
            expected
        );
        assert_eq!(
            diagnostic.observe_manifest(&manifest, local_base, Some(17)),
            expected
        );
        for id in [1, 2, 4, 5] {
            assert_eq!(diagnostic.segment(id), None);
        }
        assert_eq!(
            diagnostic.segment(3),
            Some(DiagnosticSegment {
                playlist_id: Some(17),
                sequence: 12
            })
        );
        diagnostic.observe_manifest(&manifest, local_base, Some(18));
        assert_eq!(diagnostic.segment(3), None);
        drop(diagnostic);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn only_whole_nonempty_successful_gets_deliver_media_segments() {
        for (method, segment, status, written, length, range, finished, expected) in [
            (HlsMethod::Get, true, 200, 4, Some("4"), None, true, true),
            (HlsMethod::Get, true, 200, 4, None, None, true, true),
            (
                HlsMethod::Get,
                true,
                206,
                4,
                Some("4"),
                Some("bytes 0-3/4"),
                true,
                true,
            ),
            (
                HlsMethod::Get,
                true,
                206,
                3,
                Some("3"),
                Some("bytes 1-3/4"),
                true,
                false,
            ),
            (
                HlsMethod::Get,
                true,
                206,
                3,
                Some("3"),
                Some("bytes 0-2/4"),
                true,
                false,
            ),
            (
                HlsMethod::Get,
                true,
                206,
                4,
                Some("4"),
                Some("bytes 0-3/*"),
                true,
                false,
            ),
            (HlsMethod::Get, true, 206, 4, Some("4"), None, true, false),
            (HlsMethod::Get, true, 200, 3, Some("4"), None, true, false),
            (HlsMethod::Get, true, 200, 0, Some("0"), None, true, false),
            (HlsMethod::Get, true, 200, 4, Some("4"), None, false, false),
            (HlsMethod::Get, true, 404, 4, Some("4"), None, true, false),
            (HlsMethod::Get, false, 200, 4, Some("4"), None, true, false),
            (HlsMethod::Head, true, 200, 4, Some("4"), None, true, false),
        ] {
            let mut log = HlsRequestLog::new(None, HlsDiagnosticKind::Resource, method);
            log.local(status);
            log.segment = segment.then_some(DiagnosticSegment {
                playlist_id: None,
                sequence: 1,
            });
            log.expect_resource_body(length, range);
            if finished {
                log.finish_resource(written);
            } else {
                log.failed(written);
            }
            assert_eq!(
                log.delivery_complete, expected,
                "{method:?} {segment} {status} {written} {range:?} {finished}"
            );
            assert_eq!(log.written_or_completed, finished);
        }
    }

    fn diagnostic_path() -> PathBuf {
        std::env::temp_dir().join(format!(
            "rlive-hls-diagnostic-{}.jsonl",
            uuid::Uuid::new_v4()
        ))
    }
}
