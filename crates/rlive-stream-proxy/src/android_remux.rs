use std::io::{self, Read};
use std::sync::{Arc, Condvar, Mutex};

use tokio::sync::Semaphore;

const BUFFER_CAPACITY: usize = 8 * 1024 * 1024;
const WRITE_CHUNK: usize = 1024 * 1024;

struct Queue {
    bytes: Vec<u8>,
    offset: usize,
    closed: bool,
    aborted: bool,
}

pub(crate) struct InputBuffer {
    queue: Mutex<Queue>,
    readable: Condvar,
    capacity: Semaphore,
}

pub(crate) struct InputWriter {
    buffer: Arc<InputBuffer>,
}

pub(crate) struct InputReader {
    buffer: Arc<InputBuffer>,
}

impl InputBuffer {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            queue: Mutex::new(Queue {
                bytes: Vec::new(),
                offset: 0,
                closed: false,
                aborted: false,
            }),
            readable: Condvar::new(),
            capacity: Semaphore::new(BUFFER_CAPACITY),
        })
    }

    pub(crate) fn writer(self: &Arc<Self>) -> InputWriter {
        InputWriter {
            buffer: Arc::clone(self),
        }
    }

    pub(crate) fn reader(self: &Arc<Self>) -> InputReader {
        InputReader {
            buffer: Arc::clone(self),
        }
    }

    pub(crate) fn close(&self) {
        let mut queue = self.lock();
        queue.closed = true;
        drop(queue);
        self.readable.notify_all();
    }

    pub(crate) fn abort(&self) {
        let mut queue = self.lock();
        queue.aborted = true;
        queue.bytes.clear();
        queue.offset = 0;
        drop(queue);
        self.capacity.close();
        self.readable.notify_all();
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Queue> {
        self.queue
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl InputWriter {
    pub(crate) async fn write_all(&mut self, bytes: &[u8]) -> io::Result<()> {
        for chunk in bytes.chunks(WRITE_CHUNK) {
            let permit = self
                .buffer
                .capacity
                .acquire_many(chunk.len() as u32)
                .await
                .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "直播改封装已停止"))?;
            let mut queue = self.buffer.lock();
            if queue.aborted || queue.closed {
                return Err(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "直播改封装已停止",
                ));
            }
            queue.bytes.extend(chunk);
            drop(queue);
            self.buffer.readable.notify_one();
            permit.forget();
        }
        Ok(())
    }
}

impl Drop for InputWriter {
    fn drop(&mut self) {
        self.buffer.close();
    }
}

impl Read for InputReader {
    fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
        if output.is_empty() {
            return Ok(0);
        }
        let mut queue = self.buffer.lock();
        loop {
            if queue.aborted {
                return Ok(0);
            }
            let available = output.len().min(queue.bytes.len() - queue.offset);
            if available > 0 {
                output[..available]
                    .copy_from_slice(&queue.bytes[queue.offset..queue.offset + available]);
                queue.offset += available;
                if queue.offset == queue.bytes.len() {
                    queue.bytes.clear();
                    queue.offset = 0;
                } else if queue.offset >= WRITE_CHUNK && queue.offset * 2 >= queue.bytes.len() {
                    let consumed = queue.offset;
                    queue.bytes.drain(..consumed);
                    queue.offset = 0;
                }
                drop(queue);
                self.buffer.capacity.add_permits(available);
                return Ok(available);
            }
            if queue.closed {
                return Ok(0);
            }
            queue = self
                .buffer
                .readable
                .wait(queue)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
    }
}

#[cfg(target_os = "android")]
pub(crate) fn remux_flv_in_process(
    directory: &std::path::Path,
    reader: InputReader,
) -> Result<(), String> {
    use std::ptr;
    use std::sync::OnceLock;

    use ffmpeg::{Rational, codec, encoder, format, media};
    use ffmpeg_next as ffmpeg;

    static INITIALIZE: OnceLock<Result<(), String>> = OnceLock::new();

    fn initialize() -> Result<(), String> {
        INITIALIZE
            .get_or_init(|| {
                ffmpeg::init().map_err(|error| format!("无法初始化 Android FFmpeg：{error}"))?;
                ffmpeg::log::set_level(ffmpeg::log::Level::Error);
                let muxer = unsafe {
                    ffmpeg::ffi::av_guess_format(c"hls".as_ptr(), ptr::null(), ptr::null())
                };
                if muxer.is_null() {
                    return Err("当前 Android FFmpeg 未启用 HLS 改封装".into());
                }
                Ok(())
            })
            .clone()
    }

    initialize()?;
    let io = format::context::StreamIo::from_read(reader)
        .map_err(|error| format!("无法创建直播输入流：{error}"))?;
    let mut input = format::input_from_stream(io, Some("live.flv"), None)
        .map_err(|error| format!("无法解析直播 FLV：{error}"))?;
    let video_index = input
        .streams()
        .best(media::Type::Video)
        .map(|stream| stream.index())
        .ok_or_else(|| "直播流中没有可复制的视频轨".to_owned())?;
    let audio_index = input
        .streams()
        .best(media::Type::Audio)
        .map(|stream| stream.index());

    let playlist = directory.join("index.m3u8");
    let segments = directory.join("segment-%09d.ts");
    let segment_pattern = segments
        .to_str()
        .ok_or_else(|| "直播缓冲路径不是有效 UTF-8".to_owned())?;
    let mut output = format::output_as(&playlist, "hls")
        .map_err(|error| format!("无法创建 Android HLS 容器：{error}"))?;
    let mut mapping = vec![usize::MAX; input.nb_streams() as usize];
    let mut input_time_bases = vec![Rational(0, 1); input.nb_streams() as usize];
    for (output_index, input_index) in std::iter::once(video_index).chain(audio_index).enumerate() {
        let stream = input
            .stream(input_index)
            .ok_or_else(|| "直播轨道索引失效".to_owned())?;
        let parameters = stream.parameters();
        let time_base = stream.time_base();
        let mut output_stream = output
            .add_stream(encoder::find(codec::Id::None))
            .map_err(|error| format!("无法创建直播输出轨：{error}"))?;
        output_stream.set_parameters(parameters);
        unsafe {
            (*output_stream.parameters().as_mut_ptr()).codec_tag = 0;
        }
        mapping[input_index] = output_index;
        input_time_bases[input_index] = time_base;
    }

    let mut options = ffmpeg::Dictionary::new();
    options.set("hls_time", "2");
    options.set("hls_list_size", "8");
    options.set("hls_delete_threshold", "3");
    options.set("hls_flags", "delete_segments+omit_endlist+temp_file");
    options.set("hls_segment_type", "mpegts");
    options.set("hls_segment_filename", segment_pattern);
    output
        .write_header_with(options)
        .map_err(|error| format!("无法写入 HLS 播放列表：{error}"))?;

    for (stream, mut packet) in input.packets() {
        let input_index = stream.index();
        let output_index = mapping.get(input_index).copied().unwrap_or(usize::MAX);
        if output_index == usize::MAX {
            continue;
        }
        let output_time_base = output
            .stream(output_index)
            .ok_or_else(|| "直播输出轨索引失效".to_owned())?
            .time_base();
        packet.rescale_ts(input_time_bases[input_index], output_time_base);
        packet.set_position(-1);
        packet.set_stream(output_index);
        packet
            .write_interleaved(&mut output)
            .map_err(|error| format!("无法写入直播分片：{error}"))?;
    }
    output
        .write_trailer()
        .map_err(|error| format!("无法完成直播改封装：{error}"))
}

#[cfg(all(test, not(target_os = "android")))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn buffered_input_finishes_without_dropping_bytes() {
        let buffer = InputBuffer::new();
        let mut writer = buffer.writer();
        let mut reader = buffer.reader();
        let payload = vec![7_u8; WRITE_CHUNK + 31];
        writer.write_all(&payload).await.unwrap();
        drop(writer);
        let received = tokio::task::spawn_blocking(move || {
            let mut received = Vec::new();
            reader.read_to_end(&mut received).unwrap();
            received
        })
        .await
        .unwrap();
        assert_eq!(received, payload);
    }

    #[tokio::test]
    async fn abort_releases_a_blocked_reader() {
        let buffer = InputBuffer::new();
        let mut reader = buffer.reader();
        let waiting = tokio::task::spawn_blocking(move || {
            let mut byte = [0_u8; 1];
            reader.read(&mut byte).unwrap()
        });
        tokio::task::yield_now().await;
        buffer.abort();
        assert_eq!(waiting.await.unwrap(), 0);
    }
}
