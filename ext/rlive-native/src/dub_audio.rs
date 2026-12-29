#[cfg(any(windows, test))]
use std::f64::consts::PI;

#[cfg(windows)]
use std::mem::{self, size_of};
#[cfg(windows)]
use std::ptr;
#[cfg(windows)]
use std::thread;
#[cfg(windows)]
use std::time::Duration;

#[cfg(windows)]
use windows_sys::Win32::Media::Audio::{
    HWAVEOUT, WAVE_FORMAT_PCM, WAVE_MAPPER, WAVEFORMATEX, WAVEHDR, WHDR_DONE, waveOutClose,
    waveOutOpen, waveOutPrepareHeader, waveOutReset, waveOutUnprepareHeader, waveOutWrite,
};

#[cfg(any(windows, test))]
const RATE: u32 = 24_000;
#[cfg(any(windows, test))]
const HOP_SAMPLES: usize = 360;
#[cfg(any(windows, test))]
const MATCH_SAMPLES: usize = 96;
#[cfg(any(windows, test))]
const SEARCH_SAMPLES: usize = 180;
#[cfg(any(windows, test))]
const SEARCH_STEP: usize = 2;

pub(super) struct DubAudio {
    #[cfg(windows)]
    handle: HWAVEOUT,
    #[cfg(windows)]
    queue: AudioQueue,
    volume: f64,
}

impl DubAudio {
    pub(super) fn open() -> Result<Self, String> {
        #[cfg(windows)]
        {
            return Ok(Self {
                handle: open_device()?,
                queue: AudioQueue::new(),
                volume: 1.0,
            });
        }
        #[cfg(not(windows))]
        {
            Ok(Self { volume: 1.0 })
        }
    }

    pub(super) fn play(&mut self, samples: &[f32], rate: f64, volume: f64) -> Result<(), String> {
        let rate = checked_rate(rate)?;
        self.volume = checked_volume(volume);
        #[cfg(windows)]
        {
            self.stop();
            self.queue.pcm = stretch_to_pcm(samples, rate);
            self.queue.cursor = 0;
            if let Err(error) = self.pump() {
                self.stop();
                return Err(error);
            }
        }
        #[cfg(not(windows))]
        let _ = (samples, rate);
        Ok(())
    }

    pub(super) fn stop(&mut self) {
        #[cfg(windows)]
        self.queue.stop(self.handle);
    }

    pub(super) fn pump(&mut self) -> Result<bool, String> {
        #[cfg(windows)]
        {
            return match self.queue.pump(self.handle, self.volume) {
                Ok(active) => Ok(active),
                Err(error) => {
                    self.stop();
                    Err(error)
                }
            };
        }
        #[cfg(not(windows))]
        {
            Ok(false)
        }
    }

    pub(super) fn set_volume(&mut self, volume: f64) {
        self.volume = checked_volume(volume);
    }
}

#[cfg(windows)]
impl Drop for DubAudio {
    fn drop(&mut self) {
        self.stop();
        unsafe {
            waveOutClose(self.handle);
        }
    }
}

fn checked_rate(rate: f64) -> Result<f64, String> {
    if !rate.is_finite() || rate <= 0.0 {
        return Err("TTS 播放倍率必须是正数".to_owned());
    }
    Ok(rate.clamp(0.25, 4.0))
}

fn checked_volume(volume: f64) -> f64 {
    if volume.is_finite() {
        volume.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

#[cfg(any(windows, test))]
fn stretch_to_pcm(samples: &[f32], rate: f64) -> Vec<i16> {
    if samples.is_empty() {
        return Vec::new();
    }
    if (rate - 1.0).abs() < 1e-6 {
        return samples.iter().copied().map(sample_to_i16).collect();
    }

    let output_len = ((samples.len() as f64 / rate).round() as usize).max(1);
    let mut padded = Vec::with_capacity(samples.len() + 2 * HOP_SAMPLES);
    padded.extend_from_slice(samples);
    padded.resize(samples.len() + 2 * HOP_SAMPLES, 0.0);
    let fade: [f32; HOP_SAMPLES] = std::array::from_fn(|index| {
        (0.5 - 0.5 * (PI * (index as f64 + 0.5) / HOP_SAMPLES as f64).cos()) as f32
    });

    let mut output = Vec::with_capacity(output_len);
    let first_count = HOP_SAMPLES.min(output_len);
    output.extend(padded[..first_count].iter().copied().map(sample_to_i16));

    let mut previous = 0usize;
    let mut frame = 1usize;
    while output.len() < output_len {
        let target = ((frame * HOP_SAMPLES) as f64 * rate).round() as usize;
        let target = target.min(samples.len());
        let chosen = find_best_start(
            &padded,
            &padded[previous + HOP_SAMPLES..previous + 2 * HOP_SAMPLES],
            target,
            samples.len(),
        );
        let count = HOP_SAMPLES.min(output_len - output.len());
        for index in 0..count {
            output.push(sample_to_i16(
                padded[previous + HOP_SAMPLES + index] * (1.0 - fade[index])
                    + padded[chosen + index] * fade[index],
            ));
        }
        previous = chosen;
        frame += 1;
    }
    output
}

#[cfg(any(windows, test))]
fn sample_to_i16(sample: f32) -> i16 {
    (sample.clamp(-1.0, 1.0) * f32::from(i16::MAX)) as i16
}

#[cfg(any(windows, test))]
fn find_best_start(samples: &[f32], overlap: &[f32], target: usize, last_start: usize) -> usize {
    let low = target.saturating_sub(SEARCH_SAMPLES);
    let high = (target + SEARCH_SAMPLES).min(last_start);
    let mut best = target.clamp(low, high);
    let mut best_score = similarity(&samples[best..best + MATCH_SAMPLES], overlap);
    let mut best_distance = best.abs_diff(target);

    let mut candidate = low;
    while candidate < high {
        let score = similarity(&samples[candidate..candidate + MATCH_SAMPLES], overlap);
        let distance = candidate.abs_diff(target);
        if score > best_score || (score == best_score && distance < best_distance) {
            best = candidate;
            best_score = score;
            best_distance = distance;
        }
        candidate = (candidate + SEARCH_STEP).min(high);
    }

    let refine_low = best.saturating_sub(SEARCH_STEP - 1).max(low);
    let refine_high = (best + SEARCH_STEP - 1).min(high);
    for candidate in refine_low..=refine_high {
        let score = similarity(&samples[candidate..candidate + MATCH_SAMPLES], overlap);
        let distance = candidate.abs_diff(target);
        if score > best_score || (score == best_score && distance < best_distance) {
            best = candidate;
            best_score = score;
            best_distance = distance;
        }
    }
    best
}

#[cfg(any(windows, test))]
fn similarity(candidate: &[f32], overlap: &[f32]) -> f32 {
    let mut score = 0.0f32;
    for (&left, &right) in candidate.iter().zip(overlap) {
        score += left * right;
    }
    score
}

#[cfg(windows)]
fn open_device() -> Result<HWAVEOUT, String> {
    let format = WAVEFORMATEX {
        wFormatTag: WAVE_FORMAT_PCM as u16,
        nChannels: 1,
        nSamplesPerSec: RATE,
        nAvgBytesPerSec: RATE * size_of::<i16>() as u32,
        nBlockAlign: size_of::<i16>() as u16,
        wBitsPerSample: 16,
        cbSize: 0,
    };
    let mut handle = mem::MaybeUninit::uninit();
    let code = unsafe { waveOutOpen(handle.as_mut_ptr(), WAVE_MAPPER, &format, 0, 0, 0) };
    if code != 0 {
        return Err(format!("打开 Windows 音频输出失败（waveOut {code}）"));
    }
    Ok(unsafe { handle.assume_init() })
}

#[cfg(windows)]
const CHUNK_SAMPLES: usize = 480;
#[cfg(windows)]
const MAX_QUEUED_CHUNKS: usize = 3;

#[cfg(windows)]
struct AudioQueue {
    pcm: Vec<i16>,
    cursor: usize,
    buffers: Vec<AudioBuffer>,
}

#[cfg(windows)]
impl AudioQueue {
    fn new() -> Self {
        Self {
            pcm: Vec::new(),
            cursor: 0,
            buffers: Vec::new(),
        }
    }

    fn pump(&mut self, handle: HWAVEOUT, volume: f64) -> Result<bool, String> {
        while self.buffers.first().is_some_and(AudioBuffer::done) {
            let buffer = self.buffers.remove(0);
            buffer.finish(handle);
        }
        while self.cursor < self.pcm.len() && self.buffers.len() < MAX_QUEUED_CHUNKS {
            let end = (self.cursor + CHUNK_SAMPLES).min(self.pcm.len());
            let chunk = self.pcm[self.cursor..end]
                .iter()
                .map(|&sample| (f64::from(sample) * volume).round() as i16)
                .collect();
            self.cursor = end;
            self.buffers.push(AudioBuffer::enqueue(handle, chunk)?);
        }
        let active = self.cursor < self.pcm.len() || !self.buffers.is_empty();
        if !active {
            self.pcm = Vec::new();
        }
        Ok(active)
    }

    fn stop(&mut self, handle: HWAVEOUT) {
        if !self.buffers.is_empty() {
            unsafe {
                waveOutReset(handle);
            }
        }
        for buffer in self.buffers.drain(..) {
            for _ in 0..20 {
                if buffer.done() {
                    break;
                }
                thread::sleep(Duration::from_millis(1));
            }
            buffer.finish(handle);
        }
        self.pcm = Vec::new();
        self.cursor = 0;
    }
}

#[cfg(windows)]
struct AudioBuffer {
    header: Box<WAVEHDR>,
    _data: Vec<i16>,
}

#[cfg(windows)]
impl AudioBuffer {
    fn enqueue(handle: HWAVEOUT, mut data: Vec<i16>) -> Result<Self, String> {
        let mut header = Box::new(WAVEHDR {
            lpData: data.as_mut_ptr().cast(),
            dwBufferLength: (data.len() * size_of::<i16>()) as u32,
            ..WAVEHDR::default()
        });
        let code =
            unsafe { waveOutPrepareHeader(handle, header.as_mut(), size_of::<WAVEHDR>() as u32) };
        if code != 0 {
            return Err(format!("准备 Windows 音频缓冲失败（waveOut {code}）"));
        }
        let code = unsafe { waveOutWrite(handle, header.as_mut(), size_of::<WAVEHDR>() as u32) };
        if code != 0 {
            unsafe {
                waveOutUnprepareHeader(handle, header.as_mut(), size_of::<WAVEHDR>() as u32);
            }
            return Err(format!("写入 Windows 音频缓冲失败（waveOut {code}）"));
        }
        Ok(Self {
            header,
            _data: data,
        })
    }

    fn done(&self) -> bool {
        unsafe {
            let flags = ptr::addr_of!((*self.header).dwFlags);
            flags.read_volatile() & WHDR_DONE != 0
        }
    }

    fn finish(mut self, handle: HWAVEOUT) {
        let code = unsafe {
            waveOutUnprepareHeader(handle, self.header.as_mut(), size_of::<WAVEHDR>() as u32)
        };
        if code != 0 {
            mem::forget(self);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(frequency: f64, seconds: f64) -> Vec<f32> {
        let count = (RATE as f64 * seconds) as usize;
        (0..count)
            .map(|index| (2.0 * PI * frequency * index as f64 / RATE as f64).sin() as f32 * 0.8)
            .collect()
    }

    fn tone_strength(samples: &[i16], frequency: f64) -> f64 {
        let start = HOP_SAMPLES;
        let end = (samples.len() - HOP_SAMPLES).max(start);
        let mut real = 0.0;
        let mut imaginary = 0.0;
        for (offset, &sample) in samples[start..end].iter().enumerate() {
            let angle = 2.0 * PI * frequency * offset as f64 / RATE as f64;
            real += f64::from(sample) * angle.cos();
            imaginary += f64::from(sample) * angle.sin();
        }
        real.hypot(imaginary) / (end - start) as f64
    }

    #[test]
    fn unity_rate_keeps_samples_unchanged() {
        let input = sine(440.0, 0.25);
        assert_eq!(
            stretch_to_pcm(&input, 1.0),
            input.iter().copied().map(sample_to_i16).collect::<Vec<_>>()
        );
    }

    #[test]
    fn rate_changes_duration_without_changing_pitch() {
        let input = stretch_to_pcm(&sine(440.0, 1.0), 1.0);
        for rate in [0.5, 0.75, 1.5, 2.0] {
            let output = stretch_to_pcm(&sine(440.0, 1.0), rate);
            let expected = (input.len() as f64 / rate).round() as usize;
            assert_eq!(output.len(), expected);
            let original = tone_strength(&input, 440.0);
            let shifted = tone_strength(&output, 440.0);
            let lower = tone_strength(&output, 330.0);
            let higher = tone_strength(&output, 587.0);
            assert!(shifted > original * 0.85, "rate {rate}");
            assert!(shifted > lower * 4.0, "rate {rate}");
            assert!(shifted > higher * 4.0, "rate {rate}");
        }
    }

    #[test]
    fn accepts_short_input_without_panicking() {
        for rate in [0.25, 0.5, 1.0, 2.0, 4.0] {
            let output = stretch_to_pcm(&[0.5, -0.5, 0.25], rate);
            assert!(!output.is_empty());
        }
    }

    #[test]
    fn validates_rate_and_clamps_volume() {
        assert!(checked_rate(0.0).is_err());
        assert!(checked_rate(f64::NAN).is_err());
        assert_eq!(checked_rate(8.0).unwrap(), 4.0);
        assert_eq!(checked_volume(-1.0), 0.0);
        assert_eq!(checked_volume(2.0), 1.0);
        assert_eq!(checked_volume(f64::INFINITY), 0.0);
    }

    #[cfg(not(windows))]
    #[test]
    fn non_windows_playback_is_a_safe_noop() {
        let mut audio = DubAudio::open().unwrap();
        audio.play(&[0.25], 1.25, 0.5).unwrap();
        audio.set_volume(0.25);
        assert!(!audio.pump().unwrap());
        audio.stop();
    }
}
