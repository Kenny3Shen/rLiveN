//! DASH 双轨的进程内 MP4 重封装。
//!
//! 不启动子进程，也不把平台地址交给命令行。FFmpeg 只读取已经下载到本机临时
//! 文件的两条完整 fMP4 轨，按时间戳流复制为一个 MP4。

use std::path::Path;

use crate::{DownloadError, DownloadResult};

#[cfg(feature = "ffmpeg")]
pub(crate) fn merge_tracks(video: &Path, audio: &Path, output: &Path) -> DownloadResult<()> {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Mutex, OnceLock};

    use ffmpeg::{Packet, Rational, Rescale, format, media};
    use ffmpeg_next as ffmpeg;

    static INIT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    static READY: AtomicBool = AtomicBool::new(false);

    fn initialize() -> DownloadResult<()> {
        if READY.load(Ordering::Acquire) {
            return Ok(());
        }
        let lock = INIT_LOCK.get_or_init(|| Mutex::new(()));
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if READY.load(Ordering::Acquire) {
            return Ok(());
        }
        ffmpeg::init()
            .map_err(|_| DownloadError::new("download_ffmpeg_error", "初始化 FFmpeg 失败"))?;
        ffmpeg::log::set_level(ffmpeg::log::Level::Error);
        READY.store(true, Ordering::Release);
        Ok(())
    }

    fn ensure_mp4_muxer() -> DownloadResult<()> {
        let muxer = unsafe {
            ffmpeg::ffi::av_guess_format(c"mp4".as_ptr(), std::ptr::null(), std::ptr::null())
        };
        if muxer.is_null() {
            return Err(DownloadError::new(
                "download_ffmpeg_missing_muxer",
                "当前 FFmpeg 不支持 MP4 合并",
            ));
        }
        Ok(())
    }

    fn packet_time(packet: &Packet, time_base: Rational) -> i64 {
        packet
            .dts()
            .or_else(|| packet.pts())
            .map(|timestamp| timestamp.rescale(time_base, Rational(1, 1_000_000)))
            .unwrap_or(i64::MAX)
    }

    initialize()?;
    ensure_mp4_muxer()?;
    let _ = std::fs::remove_file(output);
    let mut video_input = format::input(video)
        .map_err(|_| DownloadError::new("download_merge_error", "打开视频轨失败"))?;
    let mut audio_input = format::input(audio)
        .map_err(|_| DownloadError::new("download_merge_error", "打开音频轨失败"))?;
    let video_index = video_input
        .streams()
        .best(media::Type::Video)
        .map(|stream| stream.index())
        .ok_or_else(|| DownloadError::new("download_merge_error", "视频轨中没有视频流"))?;
    let audio_index = audio_input
        .streams()
        .best(media::Type::Audio)
        .map(|stream| stream.index())
        .ok_or_else(|| DownloadError::new("download_merge_error", "音频轨中没有音频流"))?;
    let video_time_base = video_input
        .stream(video_index)
        .ok_or_else(|| DownloadError::new("download_merge_error", "视频轨索引失效"))?
        .time_base();
    let audio_time_base = audio_input
        .stream(audio_index)
        .ok_or_else(|| DownloadError::new("download_merge_error", "音频轨索引失效"))?
        .time_base();
    let video_parameters = video_input
        .stream(video_index)
        .ok_or_else(|| DownloadError::new("download_merge_error", "视频轨索引失效"))?
        .parameters();
    let audio_parameters = audio_input
        .stream(audio_index)
        .ok_or_else(|| DownloadError::new("download_merge_error", "音频轨索引失效"))?
        .parameters();

    let mut output_context = format::output_as(output, "mp4")
        .map_err(|_| DownloadError::new("download_merge_error", "创建输出文件失败"))?;
    for parameters in [video_parameters, audio_parameters] {
        let mut stream = output_context
            .add_stream(ffmpeg::encoder::find(ffmpeg::codec::Id::None))
            .map_err(|_| DownloadError::new("download_merge_error", "创建输出轨道失败"))?;
        stream.set_parameters(parameters);
        unsafe {
            (*stream.parameters().as_mut_ptr()).codec_tag = 0;
        }
    }
    output_context
        .write_header()
        .map_err(|_| DownloadError::new("download_merge_error", "写入 MP4 容器头失败"))?;
    let output_time_bases: Vec<Rational> = (0..2)
        .filter_map(|index| {
            output_context
                .stream(index)
                .map(|stream| stream.time_base())
        })
        .collect();

    let mut video_packets = video_input.packets().peekable();
    let mut audio_packets = audio_input.packets().peekable();
    loop {
        let take_video = match (video_packets.peek(), audio_packets.peek()) {
            (Some((_, video)), Some((_, audio))) => {
                packet_time(video, video_time_base) <= packet_time(audio, audio_time_base)
            }
            (Some(_), None) => true,
            (None, Some(_)) => false,
            (None, None) => break,
        };
        let (packet, input_time_base, output_index) = if take_video {
            let Some((_, packet)) = video_packets.next() else {
                continue;
            };
            (packet, video_time_base, 0usize)
        } else {
            let Some((_, packet)) = audio_packets.next() else {
                continue;
            };
            (packet, audio_time_base, 1usize)
        };
        let output_time_base = output_time_bases
            .get(output_index)
            .copied()
            .ok_or_else(|| DownloadError::new("download_merge_error", "输出轨道索引失效"))?;
        let mut packet = packet;
        packet.set_stream(output_index);
        packet.rescale_ts(input_time_base, output_time_base);
        packet.set_position(-1);
        packet
            .write_interleaved(&mut output_context)
            .map_err(|_| DownloadError::new("download_merge_error", "写入媒体包失败"))?;
    }
    output_context
        .write_trailer()
        .map_err(|_| DownloadError::new("download_merge_error", "写入 MP4 容器尾失败"))?;
    Ok(())
}

#[cfg(not(feature = "ffmpeg"))]
pub(crate) fn merge_tracks(_video: &Path, _audio: &Path, _output: &Path) -> DownloadResult<()> {
    Err(DownloadError::new(
        "download_ffmpeg_unavailable",
        "当前构建未启用 FFmpeg，无法合并 DASH 音视频",
    ))
}
