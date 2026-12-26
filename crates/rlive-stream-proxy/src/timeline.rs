use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use chrono::DateTime;
use reqwest::Url;

const MAX_SEGMENT_ESTIMATES: usize = 256;
const MAX_SEGMENT_REQUESTS: usize = 128;

pub(crate) struct LiveTimeline {
    state: Mutex<TimelineState>,
}

impl Default for LiveTimeline {
    fn default() -> Self {
        Self {
            state: Mutex::new(TimelineState::default()),
        }
    }
}

#[derive(Default)]
struct TimelineState {
    estimates: HashMap<String, SegmentEstimate>,
    estimate_order: VecDeque<String>,
    requests: VecDeque<SegmentRequest>,
}

#[derive(Clone, Copy)]
struct SegmentEstimate {
    start_ms: i64,
    from_program_date_time: bool,
}

struct SegmentRequest {
    requested_at_ms: i64,
    start_ms: i64,
}

struct ObservedSegment {
    path: String,
    start_ms: i64,
    from_program_date_time: bool,
}

struct ManifestSegment {
    path: String,
    duration_seconds: f64,
    program_date_time_ms: Option<i64>,
}

pub(crate) fn unix_ms_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|duration| i64::try_from(duration.as_millis()).ok())
        .unwrap_or(0)
}

impl LiveTimeline {
    pub(crate) fn observe_manifest(
        &self,
        manifest: &str,
        manifest_url: &Url,
        session_prefix: &str,
        observed_at_ms: i64,
    ) {
        let observed = observed_segments(manifest, manifest_url, session_prefix, observed_at_ms);
        if observed.is_empty() {
            return;
        }

        let mut state = self.state();
        for segment in observed {
            if let Some(existing) = state.estimates.get_mut(&segment.path) {
                if !existing.from_program_date_time && segment.from_program_date_time {
                    existing.start_ms = segment.start_ms;
                    existing.from_program_date_time = true;
                }
                continue;
            }
            state.estimates.insert(
                segment.path.clone(),
                SegmentEstimate {
                    start_ms: segment.start_ms,
                    from_program_date_time: segment.from_program_date_time,
                },
            );
            state.estimate_order.push_back(segment.path);
        }
        while state.estimate_order.len() > MAX_SEGMENT_ESTIMATES {
            if let Some(expired) = state.estimate_order.pop_front() {
                state.estimates.remove(&expired);
            }
        }
    }

    pub(crate) fn record_request(&self, path: &str, requested_at_ms: i64) {
        let mut state = self.state();
        let Some(estimate) = state.estimates.get(path) else {
            return;
        };
        let start_ms = estimate.start_ms;
        if state.requests.len() == MAX_SEGMENT_REQUESTS {
            state.requests.pop_front();
        }
        state.requests.push_back(SegmentRequest {
            requested_at_ms,
            start_ms,
        });
    }

    pub(crate) fn segment_start_ms_since(&self, since_ms: i64) -> Option<i64> {
        self.state()
            .requests
            .iter()
            .find(|request| request.requested_at_ms >= since_ms)
            .map(|request| request.start_ms)
    }

    fn state(&self) -> std::sync::MutexGuard<'_, TimelineState> {
        self.state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }
}

fn observed_segments(
    manifest: &str,
    manifest_url: &Url,
    session_prefix: &str,
    observed_at_ms: i64,
) -> Vec<ObservedSegment> {
    let manifest = manifest.strip_prefix('\u{feff}').unwrap_or(manifest);
    let mut manifest_segments = Vec::new();
    let mut duration_seconds = None;
    let mut program_date_time_ms = None;

    for line in manifest.lines().map(str::trim) {
        if line.is_empty() {
            continue;
        }
        if line.starts_with('#') {
            if line == "#EXT-X-ENDLIST"
                || line
                    .strip_prefix("#EXT-X-PLAYLIST-TYPE:")
                    .is_some_and(|value| value.trim().eq_ignore_ascii_case("VOD"))
            {
                return Vec::new();
            }
            if let Some(value) = line.strip_prefix("#EXT-X-PROGRAM-DATE-TIME:") {
                program_date_time_ms = DateTime::parse_from_rfc3339(value.trim())
                    .ok()
                    .map(|value| value.timestamp_millis());
            } else if let Some(value) = line.strip_prefix("#EXTINF:") {
                duration_seconds = value
                    .split(',')
                    .next()
                    .and_then(|value| value.trim().parse::<f64>().ok())
                    .filter(|value| value.is_finite() && *value > 0.0);
            }
            continue;
        }

        let Some(duration) = duration_seconds.take() else {
            program_date_time_ms = None;
            continue;
        };
        let program_date_time = program_date_time_ms.take();
        if let Some(path) = local_segment_path(line, manifest_url, session_prefix) {
            manifest_segments.push(ManifestSegment {
                path,
                duration_seconds: duration,
                program_date_time_ms: program_date_time,
            });
        }
    }

    if manifest_segments.is_empty() {
        return Vec::new();
    }

    let mut starts = Vec::with_capacity(manifest_segments.len());
    let mut elapsed = 0.0;
    for segment in &manifest_segments {
        starts.push(elapsed);
        elapsed += segment.duration_seconds;
    }

    let mut anchor = None;
    manifest_segments
        .iter()
        .zip(starts)
        .map(|(segment, elapsed_before)| {
            if let Some(program_date_time_ms) = segment.program_date_time_ms {
                anchor = Some((elapsed_before, program_date_time_ms));
            }
            let (start_ms, from_program_date_time) = match anchor {
                Some((anchor_elapsed, anchor_ms)) => (
                    anchor_ms.saturating_add(
                        ((elapsed_before - anchor_elapsed) * 1_000.0).round() as i64
                    ),
                    true,
                ),
                None => (
                    observed_at_ms
                        .saturating_sub(((elapsed - elapsed_before) * 1_000.0).round() as i64),
                    false,
                ),
            };
            ObservedSegment {
                path: segment.path.clone(),
                start_ms,
                from_program_date_time,
            }
        })
        .collect()
}

fn local_segment_path(uri: &str, manifest_url: &Url, session_prefix: &str) -> Option<String> {
    let resolved = manifest_url.join(uri).ok()?;
    if resolved.scheme() != manifest_url.scheme()
        || resolved.host_str() != manifest_url.host_str()
        || resolved.port_or_known_default() != manifest_url.port_or_known_default()
    {
        return None;
    }
    let path = resolved
        .path()
        .strip_prefix(session_prefix)?
        .strip_prefix('/')?;
    if path.is_empty() {
        return None;
    }
    let path_lower = path.to_ascii_lowercase();
    if path_lower.ends_with(".m3u8") || path_lower.ends_with(".m3u") {
        return None;
    }
    Some(path.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PREFIX: &str = "/00000000-0000-4000-8000-000000000000";

    fn manifest_url() -> Url {
        Url::parse(&format!("http://127.0.0.1:4123{PREFIX}/index.m3u8")).unwrap()
    }

    fn live_manifest(uris: &[&str], duration: f64) -> String {
        let mut manifest = "#EXTM3U\n#EXT-X-TARGETDURATION:4\n".to_owned();
        for uri in uris {
            manifest.push_str(&format!("#EXTINF:{duration},\n{uri}\n"));
        }
        manifest
    }

    #[test]
    fn observation_fallback_uses_actual_requested_segment() {
        let timeline = LiveTimeline::default();
        let manifest = live_manifest(
            &[
                "http://127.0.0.1:4123/00000000-0000-4000-8000-000000000000/hls/1.ts",
                "http://127.0.0.1:4123/00000000-0000-4000-8000-000000000000/hls/2.ts",
                "http://127.0.0.1:4123/00000000-0000-4000-8000-000000000000/hls/3.ts",
            ],
            4.0,
        );
        timeline.observe_manifest(&manifest, &manifest_url(), PREFIX, 100_000);

        assert_eq!(timeline.segment_start_ms_since(0), None);
        timeline.record_request("hls/2.ts", 100_010);
        assert_eq!(timeline.segment_start_ms_since(100_000), Some(92_000));
        timeline.record_request("key.bin", 100_020);
        timeline.record_request("index.m3u8", 100_030);
        assert_eq!(timeline.segment_start_ms_since(100_000), Some(92_000));
    }

    #[test]
    fn program_date_time_takes_precedence_and_invalid_value_falls_back() {
        let timeline = LiveTimeline::default();
        let manifest = concat!(
            "#EXTM3U\n",
            "#EXT-X-PROGRAM-DATE-TIME:1970-01-01T00:01:40.000Z\n",
            "#EXTINF:4,\n",
            "http://127.0.0.1:4123/00000000-0000-4000-8000-000000000000/hls/1.ts\n",
            "#EXTINF:4,\n",
            "http://127.0.0.1:4123/00000000-0000-4000-8000-000000000000/hls/2.ts\n",
        );
        timeline.observe_manifest(manifest, &manifest_url(), PREFIX, 900_000);
        timeline.record_request("hls/2.ts", 900_010);
        assert_eq!(timeline.segment_start_ms_since(900_000), Some(104_000));

        let fallback = LiveTimeline::default();
        let invalid = manifest.replace(
            "1970-01-01T00:01:40.000Z",
            "1970-01-01T00:01:40.000Z-invalid",
        );
        fallback.observe_manifest(&invalid, &manifest_url(), PREFIX, 900_000);
        fallback.record_request("hls/2.ts", 900_010);
        assert_eq!(fallback.segment_start_ms_since(900_000), Some(896_000));
    }

    #[test]
    fn repeated_manifest_observations_do_not_move_an_existing_estimate() {
        let timeline = LiveTimeline::default();
        let manifest = live_manifest(
            &[
                "http://127.0.0.1:4123/00000000-0000-4000-8000-000000000000/hls/1.ts",
                "http://127.0.0.1:4123/00000000-0000-4000-8000-000000000000/hls/2.ts",
            ],
            4.0,
        );
        timeline.observe_manifest(&manifest, &manifest_url(), PREFIX, 100_000);
        timeline.observe_manifest(&manifest, &manifest_url(), PREFIX, 110_000);
        timeline.record_request("hls/1.ts", 110_010);
        assert_eq!(timeline.segment_start_ms_since(110_000), Some(92_000));
    }

    #[test]
    fn flv_relative_segments_use_local_session_paths() {
        let timeline = LiveTimeline::default();
        let manifest = live_manifest(&["segment-000000001.ts", "segment-000000002.ts"], 2.0);
        timeline.observe_manifest(&manifest, &manifest_url(), PREFIX, 50_000);
        timeline.record_request("segment-000000002.ts", 50_010);
        assert_eq!(timeline.segment_start_ms_since(50_000), Some(48_000));
    }

    #[test]
    fn vod_master_and_non_segment_resources_are_ignored() {
        let base = manifest_url();
        for manifest in [
            format!("{}\n#EXT-X-ENDLIST\n", live_manifest(&["hls/1.ts"], 4.0)),
            live_manifest(&["hls/1.ts"], 4.0).replacen(
                "#EXTM3U\n",
                "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n",
                1,
            ),
            live_manifest(&["index.m3u8"], 4.0),
            concat!(
                "#EXTM3U\n",
                "#EXT-X-STREAM-INF:BANDWIDTH=1000\n",
                "index.m3u8\n",
                "#EXT-X-MEDIA:TYPE=AUDIO,URI=\"audio.m3u8\"\n",
            )
            .to_owned(),
        ] {
            let timeline = LiveTimeline::default();
            timeline.observe_manifest(&manifest, &base, PREFIX, 100_000);
            timeline.record_request("hls/1.ts", 100_010);
            assert_eq!(timeline.segment_start_ms_since(0), None);
        }

        let timeline = LiveTimeline::default();
        let encrypted = concat!(
            "#EXTM3U\n",
            "#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n",
            "#EXT-X-MAP:URI=\"init.mp4\"\n",
            "#EXTINF:4,\n",
            "hls/1.m4s\n",
        );
        timeline.observe_manifest(encrypted, &base, PREFIX, 100_000);
        timeline.record_request("key.bin", 100_010);
        timeline.record_request("init.mp4", 100_020);
        assert_eq!(timeline.segment_start_ms_since(0), None);
        timeline.record_request("hls/1.m4s", 100_030);
        assert_eq!(timeline.segment_start_ms_since(0), Some(96_000));
    }
}
