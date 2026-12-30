use rlive_stream_proxy::reference_audio::{self, ReadError, SAMPLE_RATE};
use rlive_video::dubbing::Cue;

const MIN_SAMPLES: usize = 3 * SAMPLE_RATE;
const SILENCE_RMS: f64 = 0.002;
const LEAD_IN: f64 = 0.35;
const GAP: f64 = 0.65;
const NEARBY: f64 = 8.0;

#[derive(Debug, PartialEq)]
enum ClipError {
    Cancelled,
    Timeout,
    TooShort,
    Silent,
    Decode,
}

impl ClipError {
    fn message(self) -> String {
        match self {
            Self::Cancelled => "已取消音色克隆",
            Self::Timeout => "读取视频原声超时，请稍后重试",
            Self::TooShort => "当前进度附近没有足够长的原声，请跳到有对话的位置后重试",
            Self::Silent => "当前进度附近没有清晰的人声，请跳到有对话的位置后重试",
            Self::Decode => "无法读取当前视频的原声，请稍后重试",
        }
        .to_owned()
    }
}

pub(super) fn extract(
    playback_url: &str,
    position: f64,
    cues: &[Cue],
    cancelled: impl Fn() -> bool + Clone + Send + 'static,
) -> Result<Vec<f32>, String> {
    let position = position
        .is_finite()
        .then_some(position.max(0.0))
        .unwrap_or(0.0);
    let (start, duration) = choose_window(position, cues);
    match decode(playback_url, start, duration, cancelled.clone()) {
        Err(ClipError::TooShort | ClipError::Silent) if start > 0.0 => {
            let earlier = (start - 3.0).max(0.0);
            decode(playback_url, earlier, 7.0, cancelled)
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

fn decode(
    playback_url: &str,
    start: f64,
    duration: f64,
    cancelled: impl Fn() -> bool + Clone + Send + 'static,
) -> Result<Vec<f32>, ClipError> {
    let pcm =
        reference_audio::read(playback_url, start, duration, cancelled).map_err(
            |error| match error {
                ReadError::Cancelled => ClipError::Cancelled,
                ReadError::Timeout => ClipError::Timeout,
                ReadError::Decode => ClipError::Decode,
            },
        )?;
    validate_samples(&pcm)?;
    Ok(pcm)
}

fn validate_samples(pcm: &[f32]) -> Result<(), ClipError> {
    if pcm.len() < MIN_SAMPLES {
        return Err(ClipError::TooShort);
    }
    if pcm.iter().any(|sample| !sample.is_finite()) {
        return Err(ClipError::Decode);
    }
    let energy: f64 = pcm.iter().map(|sample| f64::from(*sample).powi(2)).sum();
    let rms = (energy / pcm.len() as f64).sqrt();
    if !rms.is_finite() || rms < SILENCE_RMS {
        return Err(ClipError::Silent);
    }
    Ok(())
}

#[cfg(all(test, not(target_os = "android")))]
mod tests {
    use std::collections::HashMap;
    use std::path::Path;
    use std::process::Stdio;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;

    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::process::Command;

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
            validate_samples(&vec![0.0; MIN_SAMPLES]),
            Err(ClipError::Silent)
        );
        assert_eq!(
            validate_samples(&vec![0.0; MIN_SAMPLES - 1]),
            Err(ClipError::TooShort)
        );
        assert_eq!(
            validate_samples(&vec![f32::NAN; MIN_SAMPLES]),
            Err(ClipError::Decode)
        );
        assert_eq!(validate_samples(&vec![0.1; MIN_SAMPLES]), Ok(()));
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
                r"aevalsrc=if(lt(t\,5)\,0\,0.1*sin(2*PI*440*t)):sample_rate=44100:duration=20",
                "-ac",
                "2",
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
    async fn extracts_aac_without_external_decoder() {
        const AAC_750_HZ_48_KHZ: [u8; 59] = [
            255, 241, 76, 64, 7, 127, 252, 0, 238, 43, 10, 197, 239, 237, 235, 250, 127, 253, 201,
            255, 231, 254, 127, 95, 189, 39, 241, 63, 210, 79, 254, 7, 203, 229, 197, 41, 116, 231,
            49, 161, 16, 128, 243, 207, 60, 247, 59, 192, 230, 1, 231, 158, 121, 231, 158, 121,
            224, 2, 120,
        ];
        let directory = tempfile::tempdir().unwrap();
        tokio::fs::write(
            directory.path().join("tone.aac"),
            AAC_750_HZ_48_KHZ.repeat(200),
        )
        .await
        .unwrap();
        let (origin, server) = serve(directory.path()).await;
        let url = format!("{origin}/tone.aac");
        let pcm =
            tokio::task::spawn_blocking(move || extract(&url, 0.0, &[cue(0.0, 3.0)], || false))
                .await
                .unwrap()
                .unwrap();
        server.abort();
        assert_eq!(pcm.len(), MIN_SAMPLES);
        assert!(pcm.iter().any(|sample| sample.abs() > 0.01));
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
        let position = if cfg!(windows) { 12.0 } else { 6.0 };
        let pcm = tokio::task::spawn_blocking(move || {
            extract(
                &url,
                position,
                &[cue(position - 0.5, position + 4.0)],
                || false,
            )
        })
        .await
        .unwrap()
        .unwrap();
        server.abort();
        assert!(
            pcm.len()
                .abs_diff((4.35 * SAMPLE_RATE as f64).round() as usize)
                < 8
        );
        assert!(
            pcm[..SAMPLE_RATE / 4]
                .iter()
                .copied()
                .any(|sample| sample.abs() > 0.01)
        );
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
        let relay_url = url.clone();
        let pcm = tokio::task::spawn_blocking(move || {
            extract(&relay_url, 0.0, &[cue(0.0, 4.4)], || false)
        })
        .await
        .unwrap();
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
        let result = tokio::task::spawn_blocking(move || {
            extract(&url, 5.0, &[], move || cancelled.load(Ordering::Relaxed))
        })
        .await
        .unwrap();
        trigger.await.unwrap();
        server.abort();
        assert_eq!(result.unwrap_err(), ClipError::Cancelled.message());
        assert!(started.elapsed() < Duration::from_secs(3));
    }
}
