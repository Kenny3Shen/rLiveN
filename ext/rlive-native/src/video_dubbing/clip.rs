use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use rlive_video::dubbing::Cue;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

const SAMPLE_RATE: usize = 24_000;
const SAMPLE_BYTES: usize = std::mem::size_of::<f32>();
const MIN_SAMPLES: usize = 3 * SAMPLE_RATE;
const MAX_SAMPLES: usize = 9 * SAMPLE_RATE;
const MAX_BYTES: usize = MAX_SAMPLES * SAMPLE_BYTES;
const SILENCE_RMS: f64 = 0.002;
const LEAD_IN: f64 = 0.35;
const GAP: f64 = 0.65;
const NEARBY: f64 = 8.0;
const EXTRACT_TIMEOUT: Duration = Duration::from_secs(25);
const CANCEL_POLL: Duration = Duration::from_millis(75);
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, PartialEq)]
enum ClipError {
    Cancelled,
    Timeout,
    TooShort,
    Silent,
    TooLong,
    Decode,
}

impl ClipError {
    fn message(self) -> String {
        match self {
            Self::Cancelled => "已取消音色克隆",
            Self::Timeout => "读取视频原声超时，请稍后重试",
            Self::TooShort => "当前进度附近没有足够长的原声，请跳到有对话的位置后重试",
            Self::Silent => "当前进度附近没有清晰的人声，请跳到有对话的位置后重试",
            Self::TooLong => "读取到的视频原声长度异常，请稍后重试",
            Self::Decode => "无法读取当前视频的原声，请稍后重试",
        }
        .to_owned()
    }
}

pub(super) async fn extract(
    playback_url: &str,
    position: f64,
    cues: &[Cue],
    cancelled: impl Fn() -> bool,
) -> Result<Vec<f32>, String> {
    let ffmpeg = rlive_stream_proxy::ffmpeg_path()
        .map_err(|_| "音色克隆需要 FFmpeg，请安装 FFmpeg 后重试。".to_owned())?;
    let position = position
        .is_finite()
        .then_some(position.max(0.0))
        .unwrap_or(0.0);
    let (start, duration) = choose_window(position, cues);
    match decode(&ffmpeg, playback_url, start, duration, &cancelled).await {
        Err(ClipError::TooShort | ClipError::Silent) if start > 0.0 => {
            let earlier = (start - 3.0).max(0.0);
            decode(&ffmpeg, playback_url, earlier, 7.0, &cancelled).await
        }
        result => result,
    }
    .map_err(ClipError::message)
}

fn choose_window(position: f64, cues: &[Cue]) -> (f64, f64) {
    let mut groups: Vec<(f64, f64)> = Vec::new();
    for cue in cues {
        if let Some((_, end)) = groups.last_mut()
            && cue.start <= *end + GAP
        {
            *end = end.max(cue.end);
        } else {
            groups.push((cue.start, cue.end));
        }
    }
    let mut best = (0.0, 7.0, f64::INFINITY);
    for (group_start, group_end) in groups {
        if group_end - group_start < 3.0 {
            continue;
        }
        let start = (position - LEAD_IN).clamp(group_start, (group_end - 3.0).max(group_start));
        let end = (start + 7.0).min(group_end);
        let distance = (start - position).max(position - end).max(0.0);
        if distance < best.2 || (distance == best.2 && end - start > best.1) {
            best = (start, end - start, distance);
        }
    }
    if best.2 <= NEARBY {
        (best.0, best.1)
    } else {
        ((position - LEAD_IN).max(0.0), 7.0)
    }
}

async fn decode(
    ffmpeg: &Path,
    playback_url: &str,
    start: f64,
    duration: f64,
    cancelled: &impl Fn() -> bool,
) -> Result<Vec<f32>, ClipError> {
    if cancelled() {
        return Err(ClipError::Cancelled);
    }
    let mut command = Command::new(ffmpeg);
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    for name in ["http_proxy", "https_proxy", "all_proxy", "no_proxy"] {
        command
            .env_remove(name)
            .env_remove(name.to_ascii_uppercase());
    }
    let start = format!("{:.3}", start);
    let duration = format!("{:.3}", duration);
    command.args(["-nostdin", "-nostats", "-hide_banner", "-loglevel", "error"]);
    command.args(["-protocol_whitelist", "http,tcp,crypto"]);
    command.args(["-fflags", "+genpts", "-ss", &start]);
    command.args(["-i", playback_url, "-t", &duration, "-vn"]);
    command.args(["-ac", "1", "-ar", "24000"]);
    command.args(["-acodec", "pcm_f32le", "-f", "f32le", "pipe:1"]);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = command.spawn().map_err(|_| ClipError::Decode)?;
    let stdout = child.stdout.take().ok_or(ClipError::Decode)?;
    let read = async move {
        let mut bytes = Vec::with_capacity(MAX_BYTES + 1);
        let mut limited = stdout.take(MAX_BYTES as u64 + 1);
        limited
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| ClipError::Decode)?;
        if bytes.len() > MAX_BYTES {
            return Err(ClipError::TooLong);
        }
        if !child.wait().await.map_err(|_| ClipError::Decode)?.success() {
            return Err(ClipError::Decode);
        }
        Ok(bytes)
    };
    let bytes = tokio::select! {
        biased;
        _ = wait_cancelled(cancelled) => return Err(ClipError::Cancelled),
        result = tokio::time::timeout(EXTRACT_TIMEOUT, read) => result.map_err(|_| ClipError::Timeout)??,
    };
    parse_samples(&bytes)
}

async fn wait_cancelled(cancelled: &impl Fn() -> bool) {
    while !cancelled() {
        tokio::time::sleep(CANCEL_POLL).await;
    }
}

fn parse_samples(bytes: &[u8]) -> Result<Vec<f32>, ClipError> {
    if bytes.len() % SAMPLE_BYTES != 0 {
        return Err(ClipError::Decode);
    }
    let pcm: Vec<f32> = bytes
        .chunks_exact(SAMPLE_BYTES)
        .map(|sample| f32::from_le_bytes(sample.try_into().unwrap()))
        .collect();
    if pcm.len() < MIN_SAMPLES {
        return Err(ClipError::TooShort);
    }
    if pcm.len() > MAX_SAMPLES {
        return Err(ClipError::TooLong);
    }
    if pcm.iter().any(|sample| !sample.is_finite()) {
        return Err(ClipError::Decode);
    }
    let energy: f64 = pcm.iter().map(|sample| f64::from(*sample).powi(2)).sum();
    let rms = (energy / pcm.len() as f64).sqrt();
    if !rms.is_finite() || rms < SILENCE_RMS {
        return Err(ClipError::Silent);
    }
    Ok(pcm)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    use super::*;
    use tokio::io::AsyncWriteExt;
    use tokio::net::TcpListener;

    fn cue(start: f64, end: f64) -> Cue {
        Cue {
            start,
            end,
            text: "speech".into(),
        }
    }

    #[test]
    fn chooses_nearby_speech_and_falls_back_to_media_time() {
        let cues = [cue(10.0, 17.0), cue(100.0, 104.0)];
        let window = choose_window(100.4, &cues);
        assert!((window.0 - 100.05).abs() < 0.001);
        assert!((window.1 - 3.95).abs() < 0.001);
        let tail = choose_window(99.7, &[cue(90.0, 100.0)]);
        assert!((tail.0 - 97.0).abs() < 0.001);
        assert!((tail.1 - 3.0).abs() < 0.001);
        let long = choose_window(210.0, &[cue(200.0, 230.0)]);
        assert!((long.0 - 209.65).abs() < 0.001);
        assert!((long.1 - 7.0).abs() < 0.001);
        let fallback = choose_window(310.0, &[]);
        assert!((fallback.0 - 309.65).abs() < 0.001);
    }

    #[test]
    fn validates_sample_bounds_and_silence() {
        assert_eq!(
            parse_samples(&vec![0; MIN_SAMPLES * SAMPLE_BYTES]),
            Err(ClipError::Silent)
        );
        assert_eq!(
            parse_samples(&vec![0; (MIN_SAMPLES - 1) * SAMPLE_BYTES]),
            Err(ClipError::TooShort)
        );
        assert_eq!(
            parse_samples(&vec![0; MAX_BYTES + SAMPLE_BYTES]),
            Err(ClipError::TooLong)
        );
        let audible: Vec<_> = (0..MIN_SAMPLES)
            .flat_map(|index| if index % 2 == 0 { 0.1_f32 } else { -0.1_f32 }.to_le_bytes())
            .collect();
        assert_eq!(parse_samples(&audible).unwrap().len(), MIN_SAMPLES);
    }

    fn generate_audio_hls(ffmpeg: &Path, directory: &Path) -> bool {
        std::process::Command::new(ffmpeg)
            .current_dir(directory)
            .args([
                "-nostdin",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:sample_rate=24000:duration=12",
                "-c:a",
                "aac",
                "-b:a",
                "96k",
                "-f",
                "hls",
                "-hls_time",
                "2",
                "-hls_playlist_type",
                "vod",
                "-hls_segment_type",
                "fmp4",
                "-hls_fmp4_init_filename",
                "audio-init.mp4",
                "-hls_segment_filename",
                "audio-%03d.m4s",
                "audio.m3u8",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    }

    async fn serve(directory: &Path) -> (String, tokio::task::JoinHandle<()>) {
        let mut files = HashMap::new();
        let mut entries = tokio::fs::read_dir(directory).await.unwrap();
        while let Some(entry) = entries.next_entry().await.unwrap() {
            let name = entry.file_name().to_string_lossy().into_owned();
            files.insert(
                format!("/{name}"),
                Arc::<[u8]>::from(tokio::fs::read(entry.path()).await.unwrap()),
            );
        }
        let files = Arc::new(files);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let files = Arc::clone(&files);
                tokio::spawn(async move {
                    let mut request = [0_u8; 4096];
                    let Ok(count) = socket.read(&mut request).await else {
                        return;
                    };
                    let request = String::from_utf8_lossy(&request[..count]);
                    let path = request
                        .lines()
                        .next()
                        .and_then(|line| line.split_whitespace().nth(1))
                        .and_then(|target| target.split('?').next());
                    let Some(body) = path.and_then(|path| files.get(path)).cloned() else {
                        return;
                    };
                    let head = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    if socket.write_all(head.as_bytes()).await.is_ok() {
                        let _ = socket.write_all(&body).await;
                    }
                });
            }
        });
        (format!("http://{address}"), server)
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn decodes_local_hls_audio() {
        let Some(ffmpeg) = rlive_stream_proxy::ffmpeg_path().ok() else {
            return;
        };
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().to_owned();
        let generated = tokio::task::spawn_blocking(move || generate_audio_hls(&ffmpeg, &root))
            .await
            .unwrap();
        assert!(generated, "FFmpeg 未能生成 fMP4 HLS 测试音轨");
        let (origin, server) = serve(directory.path()).await;
        let url = format!("{origin}/audio.m3u8");
        let pcm = extract(&url, 5.0, &[cue(4.5, 9.0)], || false)
            .await
            .unwrap();
        server.abort();
        assert!((MIN_SAMPLES..=MAX_SAMPLES).contains(&pcm.len()));
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "需要 Windows、FFmpeg 和 RLIVE_TTS_TEST_DIR 下的语音模型"]
    async fn clones_speech_from_mp4_playback() {
        use rlive_asr::{TtsLanguage, TtsManager};
        use rlive_settings::proxy::ProxyRoute;
        use rlive_stream_proxy::MediaFormat;

        let data = std::env::var_os("RLIVE_TTS_TEST_DIR").unwrap();
        let provider = std::env::var("RLIVE_TTS_TEST_PROVIDER").unwrap_or_else(|_| "cpu".into());
        let directory = tempfile::tempdir().unwrap();
        let status = Command::new(rlive_stream_proxy::ffmpeg_path().unwrap())
            .args(["-nostdin", "-v", "error", "-f", "lavfi", "-i"])
            .args(["color=size=64x64:rate=10:duration=5", "-i"])
            .arg(
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../../crates/rlive-asr/voices/serena.wav"),
            )
            .args(["-c:v", "mpeg4", "-c:a", "aac", "-movflags", "+faststart"])
            .arg(directory.path().join("speech.mp4"))
            .status()
            .await
            .unwrap();
        assert!(status.success());
        let (origin, server) = serve(directory.path()).await;
        let url = crate::network::open_media(
            &ProxyRoute::Direct,
            format!("{origin}/speech.mp4").parse().unwrap(),
            MediaFormat::Mp4,
            Default::default(),
        )
        .await
        .unwrap();
        let pcm = extract(&url, 0.0, &[cue(0.0, 4.4)], || false).await;
        crate::network::close_media(&url);
        server.abort();
        let pcm = pcm.unwrap();
        let mut manager = TtsManager::new(Path::new(&data));
        manager
            .prepare(
                &ProxyRoute::Direct,
                "qwen3-tts-0.6b",
                &provider,
                |_| {},
                || false,
            )
            .await
            .unwrap();
        manager
            .set_video_voice(&ProxyRoute::Direct, pcm, |_| {}, || false)
            .await
            .unwrap();
        let speech = manager
            .synthesize(
                "This is a voice cloning test.",
                TtsLanguage::from_code("en").unwrap(),
                "custom",
            )
            .unwrap();
        assert!(speech.len() >= SAMPLE_RATE);
        assert!(speech.iter().all(|value| value.is_finite()));
        assert!(speech.iter().any(|value| value.abs() > 0.01));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn cancellation_stops_a_waiting_decode() {
        if rlive_stream_proxy::ffmpeg_path().is_err() {
            return;
        }
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            if let Ok((mut socket, _)) = listener.accept().await {
                let mut request = [0_u8; 4096];
                let _ = socket.read(&mut request).await;
                tokio::time::sleep(Duration::from_secs(20)).await;
            }
        });
        let cancelled = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&cancelled);
        let trigger = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(200)).await;
            flag.store(true, Ordering::Relaxed);
        });
        let started = tokio::time::Instant::now();
        let url = format!("http://{address}/audio.m3u8");
        let result = extract(&url, 5.0, &[], move || cancelled.load(Ordering::Relaxed)).await;
        trigger.await.unwrap();
        server.abort();
        assert_eq!(result.unwrap_err(), ClipError::Cancelled.message());
        assert!(started.elapsed() < Duration::from_secs(3));
    }
}
