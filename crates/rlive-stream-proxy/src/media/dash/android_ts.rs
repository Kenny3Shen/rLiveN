use std::ops::Range;

use super::{Sidx, TrackKind, build_playlist};

pub(super) fn playlist(sidx: &Sidx) -> Result<String, String> {
    build_playlist(TrackKind::Video, sidx, None, |index| {
        format!("segment-{index:06}.ts")
    })
}

struct Window {
    start: u64,
    end: u64,
    timescale: u32,
}

impl Window {
    fn for_video(sidx: &Sidx, index: usize) -> Option<Self> {
        let segment = sidx.segments.get(index)?;
        Some(Self {
            start: index.checked_sub(1).map_or(0, |previous| {
                sidx.earliest_time + sidx.segments[previous].t_end
            }),
            end: sidx.earliest_time + segment.t_end,
            timescale: sidx.timescale,
        })
    }

    fn audio_segments(&self, audio: &Sidx) -> Range<usize> {
        let scale = i128::from(self.timescale);
        let audio_scale = i128::from(audio.timescale);
        let audio_start = i128::from(audio.earliest_time) * scale;
        let start = i128::from(self.start) * audio_scale;
        let end = i128::from(self.end) * audio_scale;
        let margin = scale * audio_scale / 4;
        let first = audio.segments.partition_point(|segment| {
            audio_start + i128::from(segment.t_end) * scale <= start - margin
        });
        let stop = if audio_start < end + margin {
            (audio.segments.partition_point(|segment| {
                audio_start + i128::from(segment.t_end) * scale < end + margin
            }) + 1)
                .min(audio.segments.len())
        } else {
            0
        };
        first..stop.max(first)
    }

    fn contains(&self, timestamp: i64, numerator: i32, denominator: i32) -> bool {
        let position = i128::from(timestamp) * i128::from(numerator) * i128::from(self.timescale);
        let denominator = i128::from(denominator);
        i128::from(self.start) * denominator <= position
            && position < i128::from(self.end) * denominator
    }
}

#[cfg(all(target_os = "android", feature = "flv-remux"))]
mod remux;

mod continuity;

#[cfg(all(target_os = "android", feature = "flv-remux"))]
pub(super) use remux::segment_index;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media::dash::SidxSegment;

    fn index(timescale: u32, earliest_time: u64, ends: &[u64]) -> Sidx {
        Sidx {
            timescale,
            earliest_time,
            segments: ends
                .iter()
                .map(|&t_end| SidxSegment {
                    start_byte: 0,
                    end_byte: 0,
                    t_end,
                })
                .collect(),
        }
    }

    #[test]
    fn vod_playlist_has_no_fmp4_initialization_or_audio_rendition() {
        let video = index(1000, 40, &[2000, 4500]);
        let body = playlist(&video).unwrap();
        assert!(body.contains("#EXT-X-TARGETDURATION:3"));
        assert!(body.contains("#EXTINF:2.000,\nsegment-000000.ts\n"));
        assert!(body.contains("#EXTINF:2.500,\nsegment-000001.ts\n#EXT-X-ENDLIST"));
        assert!(!body.contains("#EXT-X-MAP"));
        assert!(!body.contains("#EXT-X-MEDIA:"));
    }

    #[test]
    fn mismatched_segments_share_input_but_not_audio_packets() {
        let video = index(1000, 100, &[1000, 2000, 4000, 5000]);
        let audio = index(48000, 0, &[32000, 64000, 96000, 128000]);
        let first = Window::for_video(&video, 0).unwrap();
        let second = Window::for_video(&video, 1).unwrap();
        assert_eq!(first.audio_segments(&audio), 0..3);
        assert_eq!(second.audio_segments(&audio), 1..4);
        assert!(first.contains(52799, 1, 48000));
        assert!(!first.contains(52800, 1, 48000));
        assert!(second.contains(52800, 1, 48000));
        assert!(
            Window::for_video(&video, 3)
                .unwrap()
                .audio_segments(&audio)
                .is_empty()
        );
        assert!(Window::for_video(&video, 4).is_none());
    }
}
