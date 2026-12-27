use std::fs::{File, OpenOptions};
use std::io::{BufReader, BufWriter};
use std::path::Path;

use ffmpeg::{Packet, Rational, codec, encoder, format, media};
use ffmpeg_next as ffmpeg;
use tempfile::TempDir;
use tokio::sync::Semaphore;

use super::Window;
use super::continuity::{VIDEO_PID, write_padding};
use crate::local_http;
use crate::media::dash::{
    ByteRange, Client, DashSession, MAX_MEDIA_SEGMENT_BYTES, TcpStream, TrackPlan,
    UPSTREAM_TIMEOUT, fetch_range_bytes, timeout,
};

const MAX_AUDIO_BYTES: u64 = 8 * 1024 * 1024;
const FILE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
static REMUX_SLOTS: Semaphore = Semaphore::const_new(2);

pub(in crate::media::dash) fn segment_index(name: &str) -> Option<usize> {
    let number = name.strip_prefix("/segment-")?.strip_suffix(".ts")?;
    if number.len() != 6 || !number.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    number.parse().ok()
}

impl DashSession {
    pub(in crate::media::dash) async fn serve_ts(
        &self,
        index: usize,
        method: &str,
        head: &str,
        socket: &mut TcpStream,
    ) -> Result<(), String> {
        let Some(window) = Window::for_video(&self.video.sidx, index) else {
            return local_http::write_simple_response(socket, 404, "Not Found", "").await;
        };
        let (directory, _permit) = match timeout(UPSTREAM_TIMEOUT, self.make_ts(index, window))
            .await
        {
            Ok(Ok(result)) => result,
            Ok(Err(error)) => {
                tracing::warn!(index, %error, "Android DASH 分片改封装失败");
                return local_http::write_simple_response(socket, 502, "Bad Gateway", "").await;
            }
            Err(_) => {
                tracing::warn!(index, "Android DASH 分片生成超时");
                return local_http::write_simple_response(socket, 504, "Gateway Timeout", "").await;
            }
        };
        timeout(
            FILE_TIMEOUT,
            local_http::serve_file(
                socket,
                method == "HEAD",
                &directory.path().join("media.ts"),
                local_http::request_header(head, "range"),
            ),
        )
        .await
        .map_err(|_| "本机 DASH 分片发送超时")?
    }

    async fn make_ts(
        &self,
        index: usize,
        window: Window,
    ) -> Result<(TempDir, tokio::sync::SemaphorePermit<'static>), String> {
        let permit = REMUX_SLOTS
            .acquire()
            .await
            .map_err(|_| "无法取得 DASH 改封装资源")?;
        let audio_segments = window.audio_segments(&self.audio.sidx);
        let (video, audio) = tokio::try_join!(
            track_bytes(
                &self.client,
                &self.video,
                index..index + 1,
                MAX_MEDIA_SEGMENT_BYTES
            ),
            track_bytes(&self.client, &self.audio, audio_segments, MAX_AUDIO_BYTES),
        )?;
        let video_init = self.video.init.clone();
        let audio_init = self.audio.init.clone();
        tokio::task::spawn_blocking(move || {
            let directory = crate::storage::create_temp_directory("rlive-dash-")
                .map_err(|error| format!("无法创建 DASH 分片目录：{error}"))?;
            remux(
                directory.path(),
                video_init,
                video,
                audio_init,
                audio,
                window,
            )?;
            Ok((directory, permit))
        })
        .await
        .map_err(|_| "DASH 改封装线程异常退出")?
    }
}

async fn track_bytes(
    client: &Client,
    track: &TrackPlan,
    segments: std::ops::Range<usize>,
    limit: u64,
) -> Result<Vec<u8>, String> {
    let selected = &track.sidx.segments[segments];
    let Some(first) = selected.first() else {
        return Ok(Vec::new());
    };
    let range = ByteRange {
        start: first.start_byte,
        end: selected.last().unwrap_or(first).end_byte,
    };
    if range.len() > limit {
        return Err("DASH 改封装分片超出限额".into());
    }
    let mut last_error = "DASH 改封装上游不可用".into();
    for url in &track.candidates {
        match fetch_range_bytes(client, url, range, limit).await {
            Ok(bytes) => return Ok(bytes),
            Err(error) => last_error = error,
        }
    }
    Err(last_error)
}

fn open_track(init: Vec<u8>, fragment: Vec<u8>) -> Result<format::context::Input, ffmpeg::Error> {
    use std::io::{Cursor, Read};

    let input = Cursor::new(init).chain(Cursor::new(fragment));
    let stream = format::context::StreamIo::from_read(input)?;
    let mut options = ffmpeg::Dictionary::new();
    options.set("format_whitelist", "mov");
    options.set("protocol_whitelist", "file");
    format::input_from_stream(stream, Some("track.mp4"), Some(options))
}

fn remux(
    directory: &Path,
    video_init: Vec<u8>,
    video_fragment: Vec<u8>,
    audio_init: Vec<u8>,
    audio_fragment: Vec<u8>,
    window: Window,
) -> Result<(), String> {
    let path = directory.join("media.ts");
    mux_tracks(
        &path,
        video_init,
        video_fragment,
        audio_init,
        audio_fragment,
        window,
    )
    .map_err(|error| {
        format!(
            "FFmpeg 无法将 DASH 分片写入 MPEG-TS（{}）",
            i32::from(error)
        )
    })?;
    let finish = || -> std::io::Result<()> {
        let reader = BufReader::new(File::open(&path)?);
        let writer = BufWriter::new(OpenOptions::new().append(true).open(&path)?);
        write_padding(reader, writer)
    };
    finish().map_err(|error| format!("无法完成 MPEG-TS 连续计数：{error}"))
}

fn mux_tracks(
    path: &Path,
    video_init: Vec<u8>,
    video_fragment: Vec<u8>,
    audio_init: Vec<u8>,
    audio_fragment: Vec<u8>,
    window: Window,
) -> Result<(), ffmpeg::Error> {
    let mut video = open_track(video_init, video_fragment)?;
    let mut audio = open_track(audio_init, audio_fragment)?;
    let mut output = format::output_as(path, "mpegts")?;
    let video_source = add_stream(&video, &mut output, media::Type::Video)?;
    let audio_source = add_stream(&audio, &mut output, media::Type::Audio)?;
    let mut options = ffmpeg::Dictionary::new();
    options.set("mpegts_copyts", "1");
    options.set("avoid_negative_ts", "disabled");
    options.set("mpegts_start_pid", &VIDEO_PID.to_string());
    options.set("mpegts_pmt_start_pid", "4096");
    output.write_header_with(options)?;
    let video_base = output
        .stream(0)
        .ok_or(ffmpeg::Error::StreamNotFound)?
        .time_base();
    let audio_base = output
        .stream(1)
        .ok_or(ffmpeg::Error::StreamNotFound)?
        .time_base();

    let mut video_packet = next_packet(&mut video, video_source, None)?;
    if !video_packet.as_ref().is_some_and(Packet::is_key) {
        return Err(ffmpeg::Error::InvalidData);
    }
    let mut audio_packet = next_packet(&mut audio, audio_source, Some(&window))?;
    while video_packet.is_some() || audio_packet.is_some() {
        let take_video = match (&video_packet, &audio_packet) {
            (Some(video), Some(audio)) => {
                let (video_index, video_time) = (packet_dts(video)?, video_source.1);
                let (audio_index, audio_time) = (packet_dts(audio)?, audio_source.1);
                i128::from(video_index) * i128::from(video_time.0) * i128::from(audio_time.1)
                    <= i128::from(audio_index) * i128::from(audio_time.0) * i128::from(video_time.1)
            }
            (Some(_), None) => true,
            _ => false,
        };
        if take_video {
            if let Some(packet) = video_packet.take() {
                write_packet(&mut output, packet, 0, video_source.1, video_base)?;
            }
            video_packet = next_packet(&mut video, video_source, None)?;
        } else {
            if let Some(packet) = audio_packet.take() {
                write_packet(&mut output, packet, 1, audio_source.1, audio_base)?;
            }
            audio_packet = next_packet(&mut audio, audio_source, Some(&window))?;
        }
    }
    output.write_trailer()
}

fn add_stream(
    input: &format::context::Input,
    output: &mut format::context::Output,
    kind: media::Type,
) -> Result<(usize, Rational), ffmpeg::Error> {
    let source = input
        .streams()
        .best(kind)
        .ok_or(ffmpeg::Error::StreamNotFound)?;
    let parameters = source.parameters();
    if !matches!(
        (kind, parameters.id()),
        (media::Type::Video, codec::Id::H264) | (media::Type::Audio, codec::Id::AAC)
    ) {
        return Err(ffmpeg::Error::InvalidData);
    }
    let mut stream = output.add_stream(encoder::find(codec::Id::None))?;
    stream.set_parameters(parameters);
    unsafe { (*stream.parameters().as_mut_ptr()).codec_tag = 0 };
    Ok((source.index(), source.time_base()))
}

fn next_packet(
    input: &mut format::context::Input,
    source: (usize, Rational),
    window: Option<&Window>,
) -> Result<Option<Packet>, ffmpeg::Error> {
    loop {
        let mut packet = Packet::empty();
        match packet.read(input) {
            Ok(()) => {}
            Err(ffmpeg::Error::Eof) => return Ok(None),
            Err(error) => return Err(error),
        }
        if packet.stream() != source.0 {
            continue;
        }
        if let Some(window) = window {
            let timestamp = packet
                .pts()
                .or_else(|| packet.dts())
                .ok_or(ffmpeg::Error::InvalidData)?;
            if !window.contains(timestamp, source.1.0, source.1.1) {
                continue;
            }
        }
        return Ok(Some(packet));
    }
}

fn packet_dts(packet: &Packet) -> Result<i64, ffmpeg::Error> {
    packet
        .dts()
        .or_else(|| packet.pts())
        .ok_or(ffmpeg::Error::InvalidData)
}

fn write_packet(
    output: &mut format::context::Output,
    mut packet: Packet,
    stream: usize,
    input_base: Rational,
    output_base: Rational,
) -> Result<(), ffmpeg::Error> {
    packet.rescale_ts(input_base, output_base);
    packet.set_position(-1);
    packet.set_stream(stream);
    packet.write_interleaved(output)
}
