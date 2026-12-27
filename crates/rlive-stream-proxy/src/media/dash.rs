//! 把 Bilibili DASH 的分片表适配为原生播放器可消费的 HLS。
//!
//! 上游仍是一条带签名的媒体地址，播放器只看到本机回环会话路径。每个 HLS
//! 分片对应一个虚拟路径，由本机按 sidx 记录的字节区间向上游发 `Range`
//! 请求，因此播放器不需要理解 DASH 或 `EXT-X-BYTERANGE`。初始化段在准备
//! 会话时取回并缓存在内存中，避免起播时多一次 CDN 往返。

use std::sync::Arc;
use std::time::Duration;

use reqwest::{Client, Response, Url, header};
use tokio::io::AsyncWriteExt;
use tokio::net::TcpStream;
use tokio::task::JoinSet;
use tokio::time::timeout;

use super::{MediaRelay, RelayEntry};
use crate::local_http;

#[cfg(any(all(target_os = "android", feature = "flv-remux"), test))]
mod android_ts;

const MASTER_PLAYLIST: &str = "index.m3u8";
const VIDEO_PLAYLIST: &str = "video.m3u8";
const VIDEO_INIT: &str = "video-init.mp4";
const AUDIO_INIT: &str = "audio-init.mp4";

const MAX_INDEX_BYTES: u64 = 4 * 1024 * 1024;
const MAX_INIT_BYTES: u64 = 4 * 1024 * 1024;
const MAX_MEDIA_SEGMENT_BYTES: u64 = 64 * 1024 * 1024;
const MAX_CONNECTIONS: usize = 16;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const UPSTREAM_TIMEOUT: Duration = Duration::from_secs(20);

/// 一条 DASH representation 的播放参数。
///
/// `initialization` 与 `index_range` 沿用 Bilibili `segment_base` 的
/// `"起始-结束"` 形式，结束字节包含在内。`backup_urls` 按优先级排列，
/// 取流失败时依次尝试。
#[derive(Clone, Debug)]
pub struct DashTrack {
    pub url: Url,
    pub backup_urls: Vec<Url>,
    pub initialization: String,
    pub index_range: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TrackKind {
    Video,
    Audio,
}

impl TrackKind {
    fn label(self) -> &'static str {
        match self {
            Self::Video => "视频",
            Self::Audio => "音频",
        }
    }

    fn slug(self) -> &'static str {
        match self {
            Self::Video => "video",
            Self::Audio => "audio",
        }
    }

    fn init_name(self) -> &'static str {
        match self {
            Self::Video => VIDEO_INIT,
            Self::Audio => AUDIO_INIT,
        }
    }

    fn content_type(self) -> &'static str {
        match self {
            Self::Video => "video/mp4",
            Self::Audio => "audio/mp4",
        }
    }

    fn segment_name(self, index: usize) -> String {
        format!("{}-{index:06}.m4s", self.slug())
    }

    fn parse_segment_name(self, name: &str) -> Option<usize> {
        let number = name
            .strip_prefix('/')?
            .strip_prefix(self.slug())?
            .strip_prefix('-')?
            .strip_suffix(".m4s")?;
        if number.is_empty() || !number.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        number.parse().ok()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ByteRange {
    start: u64,
    end: u64,
}

impl ByteRange {
    fn parse(value: &str) -> Result<Self, String> {
        let (start, end) = value
            .split_once('-')
            .ok_or_else(|| "字节区间缺少分隔符".to_string())?;
        let start = start
            .trim()
            .parse::<u64>()
            .map_err(|_| "字节区间起点无效".to_string())?;
        let end = end
            .trim()
            .parse::<u64>()
            .map_err(|_| "字节区间终点无效".to_string())?;
        if start > end {
            return Err("字节区间起点大于终点".into());
        }
        Ok(Self { start, end })
    }

    fn len(self) -> u64 {
        self.end.saturating_sub(self.start).saturating_add(1)
    }

    fn header(self) -> String {
        format!("bytes={}-{}", self.start, self.end)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct SidxSegment {
    start_byte: u64,
    end_byte: u64,
    t_end: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Sidx {
    timescale: u32,
    earliest_time: u64,
    segments: Vec<SidxSegment>,
}

struct TrackPlan {
    candidates: Vec<Url>,
    init: Vec<u8>,
    sidx: Sidx,
    playlist: String,
    codecs: Option<String>,
    bandwidth: u64,
    content_type: &'static str,
}

struct DashSession {
    client: Client,
    prefix: String,
    video: TrackPlan,
    audio: TrackPlan,
    master: String,
    #[cfg(all(target_os = "android", feature = "flv-remux"))]
    transport_stream: String,
}

impl MediaRelay {
    /// 打开一条 DASH 会话并返回本机 HLS 主清单地址。
    ///
    /// 准备阶段会分别取回视频与音频的初始化段和 sidx；任一条轨没有可用
    /// 上游或分片表异常时直接失败。成功后播放器只访问本机地址，上游地址
    /// 与查询参数不会出现在清单中。关闭仍使用 [`MediaRelay::close`]。
    pub async fn open_dash(
        &self,
        client: Client,
        video: DashTrack,
        audio: DashTrack,
    ) -> Result<String, String> {
        let (video, audio) = tokio::join!(
            prepare_track(&client, &video, TrackKind::Video),
            prepare_track(&client, &audio, TrackKind::Audio)
        );
        let video = video?;
        let audio = audio?;
        let prefix = format!("/{}", uuid::Uuid::new_v4());
        let pending = self
            .sessions
            .bind(&prefix)
            .await
            .map_err(|_| "本机媒体端口无法打开")?;
        let local_url = format!("{}{prefix}/{MASTER_PLAYLIST}", pending.origin());
        #[cfg(all(target_os = "android", feature = "flv-remux"))]
        let transport_stream = android_ts::playlist(&video.sidx)?;
        let session = Arc::new(DashSession {
            client,
            prefix: prefix.clone(),
            master: build_master(&video, &audio),
            video,
            audio,
            #[cfg(all(target_os = "android", feature = "flv-remux"))]
            transport_stream,
        });
        let metadata = RelayEntry {
            local_url: local_url.clone(),
            source: None,
            live_timeline: None,
        };
        pending
            .install(metadata, move |listener, mut shutdown| async move {
                let mut handlers = JoinSet::new();
                loop {
                    tokio::select! {
                        _ = shutdown.changed() => break,
                        result = listener.accept(), if handlers.len() < MAX_CONNECTIONS => {
                            let Ok((socket, _)) = result else { break; };
                            handlers.spawn(session.clone().serve(socket));
                        }
                        _ = handlers.join_next(), if !handlers.is_empty() => {}
                    }
                }
                drop(listener);
                handlers.shutdown().await;
            })
            .ok_or("DASH 播放已关闭")?;
        Ok(local_url)
    }
}

impl DashSession {
    async fn serve(self: Arc<Self>, mut socket: TcpStream) -> Result<(), String> {
        let Some(bytes) = timeout(
            REQUEST_TIMEOUT,
            local_http::read_request_head(&mut socket, local_http::MAX_REQUEST_HEAD_BYTES),
        )
        .await
        .map_err(|_| "读取本机媒体请求超时")?
        .map_err(|_| "读取本机媒体请求失败")?
        else {
            return Ok(());
        };
        let head = String::from_utf8_lossy(&bytes);
        let (method, target) = local_http::request_line(&head);
        let path = target.split('?').next().unwrap_or_default();
        let Some(name) = path.strip_prefix(&self.prefix) else {
            return local_http::write_simple_response(&mut socket, 404, "Not Found", "").await;
        };
        if local_http::answer_method_preflight(&mut socket, method)
            .await
            .map_err(|_| "本机媒体响应失败")?
        {
            return Ok(());
        }
        #[cfg(all(target_os = "android", feature = "flv-remux"))]
        if name == "/index.m3u8" {
            return write_playlist(&mut socket, method, &self.transport_stream).await;
        } else if let Some(index) = android_ts::segment_index(name) {
            return self.serve_ts(index, method, &head, &mut socket).await;
        }
        match name {
            "/index.m3u8" => write_playlist(&mut socket, method, &self.master).await,
            "/video.m3u8" => write_playlist(&mut socket, method, &self.video.playlist).await,
            "/audio.m3u8" => write_playlist(&mut socket, method, &self.audio.playlist).await,
            "/video-init.mp4" => {
                serve_init(
                    &mut socket,
                    method,
                    &head,
                    &self.video.init,
                    self.video.content_type,
                )
                .await
            }
            "/audio-init.mp4" => {
                serve_init(
                    &mut socket,
                    method,
                    &head,
                    &self.audio.init,
                    self.audio.content_type,
                )
                .await
            }
            _ => {
                if let Some(index) = TrackKind::Video.parse_segment_name(name) {
                    self.serve_segment(&self.video, index, method, &head, &mut socket)
                        .await
                } else if let Some(index) = TrackKind::Audio.parse_segment_name(name) {
                    self.serve_segment(&self.audio, index, method, &head, &mut socket)
                        .await
                } else {
                    local_http::write_simple_response(&mut socket, 404, "Not Found", "").await
                }
            }
        }
    }

    async fn serve_segment(
        &self,
        track: &TrackPlan,
        index: usize,
        method: &str,
        head: &str,
        socket: &mut TcpStream,
    ) -> Result<(), String> {
        let Some(segment) = track.sidx.segments.get(index) else {
            return local_http::write_simple_response(socket, 404, "Not Found", "").await;
        };
        let segment_len = segment.end_byte.saturating_sub(segment.start_byte) + 1;
        let range_header = local_http::request_header(head, "range");
        let (status, start, end) = match local_http::parse_range(range_header, segment_len) {
            Ok(value) => value,
            Err(_) => return write_range_unsatisfiable(socket, segment_len).await,
        };
        let length = end.saturating_sub(start).saturating_add(1);
        if length > MAX_MEDIA_SEGMENT_BYTES {
            return write_range_unsatisfiable(socket, segment_len).await;
        }
        let content_range = (status == 206).then(|| format!("bytes {start}-{end}/{segment_len}"));
        if method == "HEAD" {
            return local_http::write_media_headers(
                socket,
                status,
                if status == 206 {
                    "Partial Content"
                } else {
                    "OK"
                },
                track.content_type,
                Some(&length.to_string()),
                content_range.as_deref(),
                "no-store",
            )
            .await;
        }
        let upstream_range = ByteRange {
            start: segment.start_byte.saturating_add(start),
            end: segment.start_byte.saturating_add(end),
        };
        let response =
            match open_upstream_response(&self.client, &track.candidates, upstream_range).await {
                Ok(response) => response,
                Err(_) => {
                    return local_http::write_simple_response(socket, 502, "Bad Gateway", "").await;
                }
            };
        local_http::write_media_headers(
            socket,
            status,
            if status == 206 {
                "Partial Content"
            } else {
                "OK"
            },
            track.content_type,
            Some(&length.to_string()),
            content_range.as_deref(),
            "no-store",
        )
        .await?;
        stream_upstream(socket, response, length).await
    }
}

async fn prepare_track(
    client: &Client,
    track: &DashTrack,
    kind: TrackKind,
) -> Result<TrackPlan, String> {
    let init_range = ByteRange::parse(&track.initialization)
        .map_err(|_| format!("{}初始化区间无效", kind.label()))?;
    let index_range = ByteRange::parse(&track.index_range)
        .map_err(|_| format!("{}索引区间无效", kind.label()))?;
    if init_range.len() > MAX_INIT_BYTES {
        return Err(format!("{}初始化段超出限额", kind.label()));
    }
    if index_range.len() > MAX_INDEX_BYTES {
        return Err(format!("{}索引段超出限额", kind.label()));
    }
    let candidates = candidate_urls(track);
    if candidates.is_empty() {
        return Err(format!("{}没有可用的 HTTP(S) 地址", kind.label()));
    }
    let mut last_error = format!("{}索引不可用", kind.label());
    for (index, url) in candidates.iter().enumerate() {
        match fetch_track_data(client, url, init_range, index_range).await {
            Ok((init, sidx)) => {
                let mut ordered = Vec::with_capacity(candidates.len());
                ordered.push(url.clone());
                ordered.extend(
                    candidates
                        .iter()
                        .enumerate()
                        .filter(|(other, _)| *other != index)
                        .map(|(_, url)| url.clone()),
                );
                return build_plan(kind, init, sidx, ordered);
            }
            Err(error) => last_error = error,
        }
    }
    Err(last_error)
}

fn candidate_urls(track: &DashTrack) -> Vec<Url> {
    let mut urls = Vec::new();
    for url in std::iter::once(&track.url).chain(track.backup_urls.iter()) {
        if !is_http_url(url) {
            continue;
        }
        if !urls.iter().any(|candidate| candidate == url) {
            urls.push(url.clone());
        }
    }
    urls
}

async fn fetch_track_data(
    client: &Client,
    url: &Url,
    init_range: ByteRange,
    index_range: ByteRange,
) -> Result<(Vec<u8>, Sidx), String> {
    if init_range.start == 0 && index_range.start == init_range.end.saturating_add(1) {
        let merged = fetch_range_bytes(
            client,
            url,
            ByteRange {
                start: 0,
                end: index_range.end,
            },
            MAX_INIT_BYTES.saturating_add(MAX_INDEX_BYTES),
        )
        .await?;
        let boundary =
            usize::try_from(init_range.len()).map_err(|_| "初始化段长度超出限额".to_string())?;
        if merged.len() < boundary {
            return Err("初始化段与索引的合并响应被截断".into());
        }
        let init = merged[..boundary].to_vec();
        let sidx = parse_sidx(&merged[boundary..], index_range.end)?;
        Ok((init, sidx))
    } else {
        let init = fetch_range_bytes(client, url, init_range, MAX_INIT_BYTES).await?;
        let index = fetch_range_bytes(client, url, index_range, MAX_INDEX_BYTES).await?;
        let sidx = parse_sidx(&index, index_range.end)?;
        Ok((init, sidx))
    }
}

async fn fetch_range_bytes(
    client: &Client,
    url: &Url,
    range: ByteRange,
    max_len: u64,
) -> Result<Vec<u8>, String> {
    if !is_http_url(url) {
        return Err("DASH 媒体地址不是 HTTP(S)".into());
    }
    if range.len() > max_len {
        return Err("DASH 媒体区间超出限额".into());
    }
    let response = timeout(
        UPSTREAM_TIMEOUT,
        client
            .get(url.clone())
            .header(header::RANGE, range.header())
            .header(header::ACCEPT_ENCODING, "identity")
            .send(),
    )
    .await
    .map_err(|_| "DASH 媒体请求超时".to_string())?
    .map_err(|_| "DASH 媒体请求失败".to_string())?;
    let status = response.status();
    let skip = match status.as_u16() {
        206 => {
            let Some((start, end)) = response
                .headers()
                .get(header::CONTENT_RANGE)
                .and_then(|value| value.to_str().ok())
                .and_then(parse_content_range)
            else {
                return Err("DASH 媒体响应缺少 Content-Range".into());
            };
            if start > range.start || end < range.end {
                return Err("DASH 媒体响应的 Content-Range 与请求不匹配".into());
            }
            let skip = range.start - start;
            if skip > max_len {
                return Err("DASH 媒体响应偏移超出限额".into());
            }
            skip
        }
        200 if range.start == 0 => 0,
        _ => return Err(format!("DASH 媒体请求返回 HTTP {}", status.as_u16())),
    };
    let target = skip
        .checked_add(range.len())
        .ok_or_else(|| "DASH 媒体读取长度溢出".to_string())?;
    let body = timeout(UPSTREAM_TIMEOUT, async move {
        let mut response = response;
        let mut skip = skip;
        let mut total = 0_u64;
        let mut collected = Vec::with_capacity(range.len() as usize);
        while total < target {
            let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| "DASH 媒体读取失败".to_string())?
            else {
                break;
            };
            total = total.saturating_add(chunk.len() as u64);
            if skip > 0 {
                let discard = skip.min(chunk.len() as u64) as usize;
                skip -= discard as u64;
                if discard == chunk.len() {
                    continue;
                }
                collected.extend_from_slice(&chunk[discard..]);
            } else {
                collected.extend_from_slice(&chunk);
            }
            if collected.len() as u64 > range.len() {
                collected.truncate(range.len() as usize);
                break;
            }
        }
        Ok::<_, String>(collected)
    })
    .await
    .map_err(|_| "DASH 媒体读取超时".to_string())??;
    if body.len() as u64 != range.len() {
        return Err("DASH 媒体响应长度不完整".into());
    }
    Ok(body)
}

fn parse_content_range(value: &str) -> Option<(u64, u64)> {
    let value = value.trim();
    if value.len() < 5 || !value[..5].eq_ignore_ascii_case("bytes") {
        return None;
    }
    let (range, _total) = value[5..].trim_start().split_once('/')?;
    let (start, end) = range.split_once('-')?;
    let start = start.trim().parse().ok()?;
    let end = end.trim().parse().ok()?;
    (start <= end).then_some((start, end))
}

fn build_plan(
    kind: TrackKind,
    init: Vec<u8>,
    sidx: Sidx,
    candidates: Vec<Url>,
) -> Result<TrackPlan, String> {
    if init.is_empty() {
        return Err(format!("{}初始化段为空", kind.label()));
    }
    let playlist = build_media_playlist(kind, &sidx)?;
    let codecs = infer_codecs(&init, kind);
    let total_bytes = sidx.segments.iter().fold(0_u64, |total, segment| {
        total.saturating_add(segment.end_byte.saturating_sub(segment.start_byte) + 1)
    });
    let duration = sidx.segments.last().map_or(0.0, |segment| {
        segment.t_end as f64 / f64::from(sidx.timescale)
    });
    let bandwidth = if duration > 0.0 {
        (total_bytes as f64 * 8.0 / duration).ceil() as u64
    } else {
        1
    };
    Ok(TrackPlan {
        candidates,
        init,
        sidx,
        playlist,
        codecs,
        bandwidth: bandwidth.max(1),
        content_type: kind.content_type(),
    })
}

fn build_master(video: &TrackPlan, audio: &TrackPlan) -> String {
    let bandwidth = video.bandwidth.saturating_add(audio.bandwidth).max(1);
    let codecs = [video.codecs.as_deref(), audio.codecs.as_deref()]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(",");
    let mut manifest = String::new();
    manifest.push_str("#EXTM3U\n#EXT-X-VERSION:7\n");
    manifest.push_str(
        "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio\",NAME=\"audio\",DEFAULT=YES,AUTOSELECT=YES,URI=\"audio.m3u8\"\n",
    );
    manifest.push_str(&format!("#EXT-X-STREAM-INF:BANDWIDTH={bandwidth}"));
    if !codecs.is_empty() {
        manifest.push_str(&format!(",CODECS=\"{codecs}\""));
    }
    manifest.push_str(",AUDIO=\"audio\"\n");
    manifest.push_str(VIDEO_PLAYLIST);
    manifest.push('\n');
    manifest
}

fn build_media_playlist(kind: TrackKind, sidx: &Sidx) -> Result<String, String> {
    build_playlist(kind, sidx, Some(kind.init_name()), |index| {
        kind.segment_name(index)
    })
}

fn build_playlist(
    kind: TrackKind,
    sidx: &Sidx,
    init_name: Option<&str>,
    segment_name: impl Fn(usize) -> String,
) -> Result<String, String> {
    if sidx.timescale == 0 || sidx.segments.is_empty() {
        return Err(format!("{}分片表为空", kind.label()));
    }
    let mut previous = 0_u64;
    let mut target_duration = 1_u64;
    let version = if init_name.is_some() { 7 } else { 3 };
    let mut manifest = format!("#EXTM3U\n#EXT-X-VERSION:{version}\n");
    let target_at = manifest.len();
    manifest.push_str("#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n");
    if let Some(init_name) = init_name {
        manifest.push_str(&format!("#EXT-X-MAP:URI=\"{init_name}\"\n"));
    }
    for (index, segment) in sidx.segments.iter().enumerate() {
        let duration = segment
            .t_end
            .checked_sub(previous)
            .ok_or_else(|| format!("{}分片时间轴倒退", kind.label()))?
            as f64
            / f64::from(sidx.timescale);
        if !duration.is_finite() || duration <= 0.0 {
            return Err(format!("{}分片时长无效", kind.label()));
        }
        target_duration = target_duration.max(duration.ceil() as u64);
        manifest.push_str(&format!(
            "#EXTINF:{duration:.3},\n{}\n",
            segment_name(index)
        ));
        previous = segment.t_end;
    }
    manifest.insert_str(
        target_at,
        &format!("#EXT-X-TARGETDURATION:{target_duration}\n"),
    );
    manifest.push_str("#EXT-X-ENDLIST\n");
    Ok(manifest)
}

fn infer_codecs(init: &[u8], kind: TrackKind) -> Option<String> {
    match kind {
        TrackKind::Video => {
            let avcc = find_box(init, b"avcC")?;
            let config = init.get(avcc + 4..avcc + 8)?;
            (config[0] == 1)
                .then(|| format!("avc1.{:02X}{:02X}{:02X}", config[1], config[2], config[3]))
        }
        TrackKind::Audio => find_box(init, b"mp4a").map(|_| "mp4a.40.2".to_string()),
    }
}

fn find_box(bytes: &[u8], name: &[u8; 4]) -> Option<usize> {
    bytes.windows(4).position(|window| window == name)
}

fn parse_sidx(bytes: &[u8], index_range_end: u64) -> Result<Sidx, String> {
    let box_type = bytes
        .get(4..8)
        .ok_or_else(|| "sidx 截断：缺少 box 头".to_string())?;
    if box_type != b"sidx" {
        return Err(format!(
            "index_range 不是 sidx box（实际 type={}）",
            String::from_utf8_lossy(box_type)
        ));
    }
    let version = *bytes
        .get(8)
        .ok_or_else(|| "sidx 截断：缺少 version".to_string())?;
    let mut offset = 12;
    let timescale = u32::from_be_bytes(read_be::<4>(bytes, offset + 4)?);
    if timescale == 0 {
        return Err("sidx timescale 为 0".into());
    }
    offset += 8;
    let (earliest_time, first_offset) = match version {
        0 => {
            let earliest = u64::from(u32::from_be_bytes(read_be::<4>(bytes, offset)?));
            let value = u64::from(u32::from_be_bytes(read_be::<4>(bytes, offset + 4)?));
            offset += 8;
            (earliest, value)
        }
        1 => {
            let earliest = u64::from_be_bytes(read_be::<8>(bytes, offset)?);
            let value = u64::from_be_bytes(read_be::<8>(bytes, offset + 8)?);
            offset += 16;
            (earliest, value)
        }
        other => return Err(format!("不支持的 sidx version={other}")),
    };
    let count = u16::from_be_bytes(read_be::<2>(bytes, offset + 2)?);
    offset += 4;
    let mut base = index_range_end
        .checked_add(1)
        .and_then(|value| value.checked_add(first_offset))
        .ok_or_else(|| "sidx 分片起始字节溢出".to_string())?;
    let mut time = 0_u64;
    let mut segments = Vec::with_capacity(usize::from(count));
    for index in 0..usize::from(count) {
        let entry = offset + index * 12;
        let size = u64::from(u32::from_be_bytes(read_be::<4>(bytes, entry)?) & 0x7fff_ffff);
        let duration = u64::from(u32::from_be_bytes(read_be::<4>(bytes, entry + 4)?));
        if size == 0 {
            return Err("sidx 分片长度为 0".into());
        }
        if duration == 0 {
            return Err("sidx 分片时长为 0".into());
        }
        let end = base
            .checked_add(size)
            .ok_or_else(|| "sidx 分片字节区间溢出".to_string())?;
        time = time
            .checked_add(duration)
            .ok_or_else(|| "sidx 分片时间轴溢出".to_string())?;
        segments.push(SidxSegment {
            start_byte: base,
            end_byte: end - 1,
            t_end: time,
        });
        base = end;
    }
    if segments.is_empty() {
        return Err("sidx 未包含任何分片".into());
    }
    earliest_time
        .checked_add(time)
        .ok_or_else(|| "sidx 分片时间轴溢出".to_string())?;
    Ok(Sidx {
        timescale,
        earliest_time,
        segments,
    })
}

fn read_be<const N: usize>(bytes: &[u8], offset: usize) -> Result<[u8; N], String> {
    bytes
        .get(offset..offset + N)
        .and_then(|slice| slice.try_into().ok())
        .ok_or_else(|| format!("sidx 截断：读取 u{} 越界", N * 8))
}

async fn open_upstream_response(
    client: &Client,
    candidates: &[Url],
    range: ByteRange,
) -> Result<Response, String> {
    let mut last_error = "DASH 媒体上游不可用".to_string();
    for url in candidates {
        let response = match timeout(
            UPSTREAM_TIMEOUT,
            client
                .get(url.clone())
                .header(header::RANGE, range.header())
                .header(header::ACCEPT_ENCODING, "identity")
                .send(),
        )
        .await
        {
            Ok(Ok(response)) => response,
            Ok(Err(_)) | Err(_) => {
                last_error = "DASH 媒体上游请求失败".into();
                continue;
            }
        };
        let status = response.status();
        if status.as_u16() == 206 {
            let Some((start, end)) = response
                .headers()
                .get(header::CONTENT_RANGE)
                .and_then(|value| value.to_str().ok())
                .and_then(parse_content_range)
            else {
                last_error = "DASH 媒体上游缺少 Content-Range".into();
                continue;
            };
            if start == range.start && end >= range.end {
                return Ok(response);
            }
            last_error = "DASH 媒体上游 Content-Range 不匹配".into();
            continue;
        }
        if status.as_u16() == 200 && range.start == 0 {
            return Ok(response);
        }
        last_error = format!("DASH 媒体上游返回 HTTP {}", status.as_u16());
    }
    Err(last_error)
}

async fn stream_upstream(
    socket: &mut TcpStream,
    mut response: Response,
    expected: u64,
) -> Result<(), String> {
    let mut written = 0_u64;
    while written < expected {
        let Some(chunk) = timeout(UPSTREAM_TIMEOUT, response.chunk())
            .await
            .map_err(|_| "DASH 媒体读取超时".to_string())?
            .map_err(|_| "DASH 媒体读取失败".to_string())?
        else {
            return Err("DASH 媒体响应长度不完整".into());
        };
        let remaining = (expected - written) as usize;
        if chunk.len() > remaining {
            socket
                .write_all(&chunk[..remaining])
                .await
                .map_err(|_| "播放连接已关闭".to_string())?;
            written += remaining as u64;
            break;
        }
        socket
            .write_all(&chunk)
            .await
            .map_err(|_| "播放连接已关闭".to_string())?;
        written += chunk.len() as u64;
    }
    if written == expected {
        Ok(())
    } else {
        Err("DASH 媒体响应长度不完整".into())
    }
}

async fn write_playlist(socket: &mut TcpStream, method: &str, body: &str) -> Result<(), String> {
    local_http::write_media_headers(
        socket,
        200,
        "OK",
        "application/vnd.apple.mpegurl; charset=utf-8",
        Some(&body.len().to_string()),
        None,
        "no-store",
    )
    .await?;
    if method == "GET" {
        socket
            .write_all(body.as_bytes())
            .await
            .map_err(|_| "播放连接已关闭".to_string())?;
    }
    Ok(())
}

async fn serve_init(
    socket: &mut TcpStream,
    method: &str,
    head: &str,
    bytes: &[u8],
    content_type: &str,
) -> Result<(), String> {
    let total = bytes.len() as u64;
    let range_header = local_http::request_header(head, "range");
    let (status, start, end) = match local_http::parse_range(range_header, total) {
        Ok(value) => value,
        Err(_) => return write_range_unsatisfiable(socket, total).await,
    };
    let length = end.saturating_sub(start).saturating_add(1);
    let content_range = (status == 206).then(|| format!("bytes {start}-{end}/{total}"));
    local_http::write_media_headers(
        socket,
        status,
        if status == 206 {
            "Partial Content"
        } else {
            "OK"
        },
        content_type,
        Some(&length.to_string()),
        content_range.as_deref(),
        "no-store",
    )
    .await?;
    if method == "GET" && length > 0 {
        socket
            .write_all(&bytes[start as usize..=end as usize])
            .await
            .map_err(|_| "播放连接已关闭".to_string())?;
    }
    Ok(())
}

async fn write_range_unsatisfiable(socket: &mut TcpStream, total: u64) -> Result<(), String> {
    let response = format!(
        "HTTP/1.1 416 Range Not Satisfiable\r\n\
         Content-Range: bytes */{total}\r\n\
         Content-Length: 0\r\n\
         Accept-Ranges: bytes\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Connection: close\r\n\r\n"
    );
    socket
        .write_all(response.as_bytes())
        .await
        .map_err(|_| "播放连接已关闭".to_string())
}

fn is_http_url(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https") && url.host_str().is_some()
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::net::Ipv4Addr;
    use std::sync::Mutex;

    use tokio::net::TcpListener;

    use super::*;

    fn build_sidx(
        version: u8,
        timescale: u32,
        first_offset: u64,
        entries: &[(u32, u32)],
    ) -> Vec<u8> {
        let mut body = Vec::new();
        body.extend_from_slice(&[0, 0, 0, 0]);
        body.extend_from_slice(b"sidx");
        body.push(version);
        body.extend_from_slice(&[0, 0, 0]);
        body.extend_from_slice(&1_u32.to_be_bytes());
        body.extend_from_slice(&timescale.to_be_bytes());
        if version == 0 {
            body.extend_from_slice(&0_u32.to_be_bytes());
            body.extend_from_slice(&(first_offset as u32).to_be_bytes());
        } else {
            body.extend_from_slice(&0_u64.to_be_bytes());
            body.extend_from_slice(&first_offset.to_be_bytes());
        }
        body.extend_from_slice(&0_u16.to_be_bytes());
        body.extend_from_slice(&(entries.len() as u16).to_be_bytes());
        for (size, duration) in entries {
            body.extend_from_slice(&size.to_be_bytes());
            body.extend_from_slice(&duration.to_be_bytes());
            body.extend_from_slice(&0x9000_0000_u32.to_be_bytes());
        }
        let len = body.len() as u32;
        body[..4].copy_from_slice(&len.to_be_bytes());
        body
    }

    fn media_blob(sample_entry: &[u8; 4], entries: &[(u32, u32)]) -> (Vec<u8>, usize, usize) {
        let sidx = build_sidx(1, 16_000, 0, entries);
        let init_len = 64;
        let index_start = init_len;
        let index_end = index_start + sidx.len() - 1;
        let media_len: usize = entries.iter().map(|(size, _)| *size as usize).sum();
        let mut blob = vec![0_u8; index_end + 1 + media_len];
        for (index, byte) in blob.iter_mut().enumerate() {
            *byte = (index % 251) as u8;
        }
        blob[8..12].copy_from_slice(sample_entry);
        if sample_entry == b"avc1" {
            blob[12..16].copy_from_slice(b"avcC");
            blob[16..20].copy_from_slice(&[1, 0x64, 0x00, 0x1f]);
        } else {
            blob[12..16].copy_from_slice(b"esds");
        }
        blob[index_start..index_start + sidx.len()].copy_from_slice(&sidx);
        (blob, index_start, index_end)
    }

    async fn fake_upstream(
        listener: TcpListener,
        blobs: Arc<HashMap<String, Arc<Vec<u8>>>>,
        observed: Arc<Mutex<Vec<(String, String)>>>,
    ) {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let blobs = blobs.clone();
            let observed = observed.clone();
            tokio::spawn(async move {
                let Ok(Some(bytes)) =
                    local_http::read_request_head(&mut socket, local_http::MAX_REQUEST_HEAD_BYTES)
                        .await
                else {
                    return;
                };
                let head = String::from_utf8_lossy(&bytes);
                let (method, target) = local_http::request_line(&head);
                let path = target.split('?').next().unwrap_or_default();
                let Some(blob) = blobs.get(path) else {
                    let _ =
                        local_http::write_simple_response(&mut socket, 404, "Not Found", "").await;
                    return;
                };
                let range = local_http::request_header(&head, "range");
                if let Some(range) = range {
                    observed
                        .lock()
                        .unwrap()
                        .push((path.to_owned(), range.to_owned()));
                }
                let (status, start, end) =
                    local_http::parse_range(range, blob.len() as u64).unwrap();
                let body = &blob[start as usize..=end as usize];
                let mut response = format!(
                    "HTTP/1.1 {status} {}\r\nContent-Type: video/mp4\r\nContent-Length: {}\r\nConnection: close\r\n",
                    if status == 206 {
                        "Partial Content"
                    } else {
                        "OK"
                    },
                    body.len()
                );
                if status == 206 {
                    response.push_str(&format!(
                        "Content-Range: bytes {start}-{end}/{}\r\n",
                        blob.len()
                    ));
                }
                response.push_str("Accept-Ranges: bytes\r\n\r\n");
                if socket.write_all(response.as_bytes()).await.is_err() {
                    return;
                }
                if method == "GET" {
                    let _ = socket.write_all(body).await;
                }
            });
        }
    }

    #[test]
    fn sidx_v1_keeps_byte_and_time_ranges() {
        let bytes = build_sidx(
            1,
            16_000,
            0,
            &[(435_496, 80_000), (434_880, 80_000), (200_000, 40_000)],
        );
        let sidx = parse_sidx(&bytes, 1601).unwrap();
        assert_eq!(sidx.timescale, 16_000);
        assert_eq!(sidx.segments[0].start_byte, 1602);
        assert_eq!(sidx.segments[0].end_byte, 1602 + 435_496 - 1);
        assert_eq!(sidx.segments[1].start_byte, sidx.segments[0].end_byte + 1);
        assert_eq!(sidx.segments[2].t_end, 200_000);
    }

    #[test]
    fn sidx_v0_honours_first_offset() {
        let bytes = build_sidx(0, 1_000, 16, &[(100, 500), (200, 500)]);
        let sidx = parse_sidx(&bytes, 999).unwrap();
        assert_eq!(sidx.segments[0].start_byte, 1016);
        assert_eq!(sidx.segments[0].end_byte, 1115);
        assert_eq!(sidx.segments[1].start_byte, 1116);
    }

    #[test]
    fn sidx_rejects_truncation_and_bad_ranges() {
        let full = build_sidx(1, 16_000, 0, &[(10, 10), (20, 10)]);
        assert!(parse_sidx(&full[..full.len() - 6], 0).is_err());
        assert!(parse_sidx(b"sid", 0).is_err());
        assert!(ByteRange::parse("9-8").is_err());
        assert!(ByteRange::parse("9").is_err());
    }

    #[test]
    fn playlists_use_only_relative_local_paths() {
        let sidx = Sidx {
            timescale: 16_000,
            earliest_time: 0,
            segments: vec![
                SidxSegment {
                    start_byte: 1602,
                    end_byte: 2000,
                    t_end: 80_000,
                },
                SidxSegment {
                    start_byte: 2001,
                    end_byte: 3000,
                    t_end: 160_000,
                },
            ],
        };
        let playlist = build_media_playlist(TrackKind::Video, &sidx).unwrap();
        assert!(playlist.contains("#EXT-X-TARGETDURATION:5\n"));
        assert!(playlist.contains("#EXT-X-MAP:URI=\"video-init.mp4\"\n"));
        assert!(playlist.contains("#EXTINF:5.000,\nvideo-000000.m4s\n"));
        assert!(playlist.contains("#EXTINF:5.000,\nvideo-000001.m4s\n"));
        assert!(playlist.contains("#EXT-X-ENDLIST\n"));
        assert!(!playlist.contains("http"));
    }

    #[tokio::test]
    #[cfg(not(all(target_os = "android", feature = "flv-remux")))]
    async fn dash_relay_serves_hls_and_maps_segments_to_upstream_ranges() {
        let (video_blob, video_index_start, video_index_end) =
            media_blob(b"avc1", &[(50, 8_000), (60, 8_000)]);
        let (audio_blob, audio_index_start, audio_index_end) =
            media_blob(b"mp4a", &[(40, 8_000), (40, 8_000)]);
        let video_segment_start = video_index_end + 1;

        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let blobs = Arc::new(HashMap::from([
            ("/video.m4s".to_string(), Arc::new(video_blob.clone())),
            ("/audio.m4s".to_string(), Arc::new(audio_blob.clone())),
        ]));
        let observed = Arc::new(Mutex::new(Vec::new()));
        let server = tokio::spawn(fake_upstream(listener, blobs, observed.clone()));

        let relay = MediaRelay::default();
        let client = Client::new();
        let track = |path: &str, index_start: usize, index_end: usize| DashTrack {
            url: Url::parse(&format!("http://127.0.0.1:{port}{path}?token=secret")).unwrap(),
            backup_urls: Vec::new(),
            initialization: "0-63".into(),
            index_range: format!("{index_start}-{index_end}"),
        };
        let master_url = relay
            .open_dash(
                client.clone(),
                track("/video.m4s", video_index_start, video_index_end),
                track("/audio.m4s", audio_index_start, audio_index_end),
            )
            .await
            .unwrap();
        assert!(master_url.starts_with("http://127.0.0.1:"));

        let master = client
            .get(&master_url)
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(master.contains("video.m3u8"));
        assert!(master.contains("audio.m3u8"));
        assert!(master.contains("CODECS=\"avc1.64001F,mp4a.40.2\""));
        assert!(!master.contains(&format!("127.0.0.1:{port}")));
        assert!(!master.contains("token=secret"));

        let video_url = master_url.replace(MASTER_PLAYLIST, VIDEO_PLAYLIST);
        let video = client
            .get(&video_url)
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(video.contains("#EXT-X-MAP:URI=\"video-init.mp4\""));
        assert!(video.contains("video-000000.m4s"));
        assert!(video.contains("video-000001.m4s"));
        assert!(!video.contains("http"));

        let init = client
            .get(master_url.replace(MASTER_PLAYLIST, VIDEO_INIT))
            .send()
            .await
            .unwrap()
            .bytes()
            .await
            .unwrap();
        assert_eq!(&init[..], &video_blob[..64]);

        let segment_url = master_url.replace(MASTER_PLAYLIST, "video-000000.m4s");
        let segment = client
            .get(&segment_url)
            .send()
            .await
            .unwrap()
            .bytes()
            .await
            .unwrap();
        assert_eq!(
            &segment[..],
            &video_blob[video_segment_start..video_segment_start + 50]
        );
        assert!(observed.lock().unwrap().iter().any(|(path, range)| {
            path == "/video.m4s"
                && range == &format!("bytes={video_segment_start}-{}", video_segment_start + 49)
        }));

        let response = client
            .get(&segment_url)
            .header(header::RANGE, "bytes=10-19")
            .send()
            .await
            .unwrap();
        assert_eq!(response.status().as_u16(), 206);
        let partial = response.bytes().await.unwrap();
        assert_eq!(
            &partial[..],
            &video_blob[video_segment_start + 10..video_segment_start + 20]
        );
        assert!(observed.lock().unwrap().iter().any(|(path, range)| {
            path == "/video.m4s"
                && range
                    == &format!(
                        "bytes={}-{}",
                        video_segment_start + 10,
                        video_segment_start + 19
                    )
        }));

        relay.close(&master_url);
        server.abort();
    }
}
