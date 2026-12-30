use std::sync::Once;
use std::time::{Duration, Instant};

use ffmpeg::format::{self, Sample};
use ffmpeg::{Dictionary, Error, Packet, codec, frame, media};
use ffmpeg_next as ffmpeg;
use reqwest::Url;

pub const SAMPLE_RATE: usize = 24_000;
const MAX_SAMPLES: usize = 9 * SAMPLE_RATE;
const READ_LIMIT: Duration = Duration::from_secs(25);
const SEQUENTIAL_SECONDS: f64 = 7.0;
const SEEK_PREROLL_US: i64 = 250_000;

#[derive(Debug, PartialEq, Eq)]
pub enum ReadError {
    Cancelled,
    Timeout,
    Decode,
}

/// 从当前播放会话的本机中继提取 24 kHz 单声道 PCM。在阻塞线程调用。
pub fn read(
    relay_url: &str,
    start: f64,
    duration: f64,
    cancelled: impl Fn() -> bool + Clone + Send + 'static,
) -> Result<Vec<f32>, ReadError> {
    if !start.is_finite() || start < 0.0 || !duration.is_finite() || duration <= 0.0 {
        return Err(ReadError::Decode);
    }
    let limit = ((duration * SAMPLE_RATE as f64).round() as usize).min(MAX_SAMPLES);
    let started = Instant::now();
    let url = Url::parse(relay_url).map_err(|_| ReadError::Decode)?;
    if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") {
        return Err(ReadError::Decode);
    }
    let check = || {
        if cancelled() {
            Err(ReadError::Cancelled)
        } else if started.elapsed() >= READ_LIMIT {
            Err(ReadError::Timeout)
        } else {
            Ok(())
        }
    };
    check()?;
    static NETWORK_INIT: Once = Once::new();
    NETWORK_INIT.call_once(|| {
        format::network::init();
        ffmpeg::log::set_level(ffmpeg::log::Level::Error);
    });
    let interrupt = cancelled.clone();
    let result = decode(url.as_str(), start, limit, move || {
        interrupt() || started.elapsed() >= READ_LIMIT
    });
    check()?;
    result.map_err(|_| ReadError::Decode)
}

fn decode(
    url: &str,
    start: f64,
    limit: usize,
    interrupt: impl Fn() -> bool + Clone + Send + 'static,
) -> Result<Vec<f32>, Error> {
    let mut options = Dictionary::new();
    options.set("protocol_whitelist", "http,tcp,crypto");
    options.set("http_proxy", "direct");
    options.set("fflags", "+genpts");
    options.set("analyzeduration", "500000");
    let mut input = format::input_with_interrupt_and_dictionary(url, interrupt.clone(), options)?;
    let stream = input
        .streams()
        .best(media::Type::Audio)
        .ok_or(Error::StreamNotFound)?;
    let index = stream.index();
    let time_base = stream.time_base();
    let mut decoder = codec::context::Context::from_parameters(stream.parameters())?.decoder();
    decoder.set_packet_time_base(time_base);
    let mut decoder = decoder.audio()?;
    let origin = unsafe { (*input.as_ptr()).start_time };
    let origin = if origin == ffmpeg::ffi::AV_NOPTS_VALUE {
        0
    } else {
        origin
    };
    let start_time = origin.saturating_add((start * f64::from(ffmpeg::ffi::AV_TIME_BASE)) as i64);
    if start > SEQUENTIAL_SECONDS {
        let seek = start_time.saturating_sub(SEEK_PREROLL_US);
        input.seek(seek, ..seek)?;
    }
    let start = start_time as f64 / f64::from(ffmpeg::ffi::AV_TIME_BASE);
    let end = start + limit as f64 / SAMPLE_RATE as f64;
    let mut pcm = Vec::with_capacity(limit);
    let mut resampler = Resampler::default();
    let mut decoded = frame::Audio::empty();
    while pcm.len() < limit {
        if interrupt() {
            return Err(Error::Exit);
        }
        let mut packet = Packet::empty();
        let eof = match packet.read(&mut input) {
            Ok(()) if packet.stream() != index => continue,
            Ok(()) => {
                decoder.send_packet(&packet)?;
                false
            }
            Err(Error::Eof) => {
                decoder.send_eof()?;
                true
            }
            Err(error) => return Err(error),
        };
        loop {
            match decoder.receive_frame(&mut decoded) {
                Ok(()) => {}
                Err(
                    Error::Other {
                        errno: ffmpeg::error::EAGAIN,
                    }
                    | Error::Eof,
                ) => break,
                Err(error) => return Err(error),
            }
            let timestamp = decoded
                .timestamp()
                .or_else(|| decoded.pts())
                .ok_or(Error::InvalidData)?;
            let frame_time = timestamp as f64 * f64::from(time_base);
            if frame_time >= end {
                return Ok(pcm);
            }
            let rate = f64::from(decoded.rate());
            let first = ((start - frame_time) * rate).round() as usize;
            let last = (((end - frame_time) * rate).round() as usize).min(decoded.samples());
            if first < last {
                resampler.append(&decoded, first..last, &mut pcm, limit)?;
            }
            if pcm.len() >= limit {
                return Ok(pcm);
            }
        }
        if eof {
            break;
        }
    }
    Ok(pcm)
}

#[derive(Default)]
struct Resampler {
    rate: usize,
    filled: usize,
    sum: f64,
}

impl Resampler {
    fn append(
        &mut self,
        frame: &frame::Audio,
        range: std::ops::Range<usize>,
        output: &mut Vec<f32>,
        limit: usize,
    ) -> Result<(), Error> {
        let rate = frame.rate() as usize;
        let channels = usize::from(frame.channels());
        if rate == 0 || channels == 0 || frame.planes() == 0 {
            return Err(Error::InvalidData);
        }
        if self.rate != rate {
            *self = Self {
                rate,
                ..Self::default()
            };
        }
        match frame.format() {
            Sample::F32(_) => self.mix::<f32>(frame, channels, range, output, limit, f64::from),
            Sample::I16(_) => self.mix(frame, channels, range, output, limit, |sample: i16| {
                f64::from(sample) / 32768.0
            }),
            _ => return Err(Error::InvalidData),
        }
        Ok(())
    }

    fn mix<T: frame::audio::Sample + Copy>(
        &mut self,
        frame: &frame::Audio,
        channels: usize,
        range: std::ops::Range<usize>,
        output: &mut Vec<f32>,
        limit: usize,
        float: impl Fn(T) -> f64,
    ) {
        let planes: Vec<_> = (0..frame.planes())
            .map(|index| frame.plane::<T>(index))
            .collect();
        for index in range {
            let sum = if frame.is_planar() {
                planes.iter().map(|plane| float(plane[index])).sum::<f64>()
            } else {
                planes[0][index * channels..][..channels]
                    .iter()
                    .copied()
                    .map(&float)
                    .sum()
            };
            let mono = sum / channels as f64;
            let mut remaining = SAMPLE_RATE;
            while remaining > 0 {
                let take = remaining.min(self.rate - self.filled);
                self.sum += mono * take as f64;
                self.filled += take;
                remaining -= take;
                if self.filled == self.rate {
                    output.push((self.sum / self.rate as f64) as f32);
                    self.sum = 0.0;
                    self.filled = 0;
                    if output.len() == limit {
                        return;
                    }
                }
            }
        }
    }
}
