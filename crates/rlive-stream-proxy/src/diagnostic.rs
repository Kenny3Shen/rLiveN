use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;
use std::time::Instant;

use crate::timeline::unix_ms_now;

pub(crate) struct DiagnosticLog {
    state: Mutex<LogState>,
    started: Instant,
    started_unix_ms: i64,
    max_events: usize,
    max_bytes: u64,
}

struct LogState {
    file: File,
    events: usize,
    bytes: u64,
}

impl DiagnosticLog {
    pub(crate) fn open(
        path: &Path,
        prefix: &str,
        max_events: usize,
        max_bytes: u64,
    ) -> Option<Self> {
        let session_path;
        let path = if path.is_dir() {
            session_path = path.join(format!("{prefix}-{}.jsonl", uuid::Uuid::new_v4()));
            &session_path
        } else {
            path
        };
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
            .ok()?;
        Some(Self {
            state: Mutex::new(LogState {
                file,
                events: 0,
                bytes: 0,
            }),
            started: Instant::now(),
            started_unix_ms: unix_ms_now(),
            max_events,
            max_bytes,
        })
    }

    pub(crate) fn elapsed_ms(&self) -> u128 {
        self.started.elapsed().as_millis()
    }

    pub(crate) fn unix_ms(&self, elapsed_ms: u128) -> i64 {
        self.started_unix_ms
            .saturating_add(i64::try_from(elapsed_ms).unwrap_or(i64::MAX))
    }

    pub(crate) fn write_line(&self, line: &str) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let line_bytes = line.len() as u64;
        if state.events >= self.max_events
            || state.bytes.saturating_add(line_bytes) > self.max_bytes
        {
            return;
        }
        if state.file.write_all(line.as_bytes()).is_ok() {
            state.events += 1;
            state.bytes += line_bytes;
            let _ = state.file.flush();
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ManifestWindow {
    pub(crate) media_sequence: u64,
    pub(crate) last_sequence: u64,
    pub(crate) duration_ms: u64,
}

impl ManifestWindow {
    pub(crate) fn scan(
        manifest: &str,
        mut resource: impl FnMut(&str, Option<u64>),
    ) -> Option<Self> {
        let manifest = manifest.strip_prefix('\u{feff}').unwrap_or(manifest);
        if manifest.lines().next().map(str::trim) != Some("#EXTM3U") {
            return None;
        }
        let mut sequence = Some(0_u64);
        let mut media_sequence = 0;
        let mut last_sequence = None;
        let mut duration_seconds = 0.0;
        let mut segment_duration = None;
        let mut special_segment = false;
        let mut i_frames = false;
        for line in manifest
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
        {
            if line.starts_with('#') {
                if let Some(value) = line.strip_prefix("#EXT-X-MEDIA-SEQUENCE:") {
                    sequence = value.trim().parse().ok();
                    media_sequence = sequence.unwrap_or_default();
                } else if let Some(value) = line.strip_prefix("#EXTINF:") {
                    segment_duration = Some(
                        value
                            .split(',')
                            .next()
                            .and_then(|value| value.trim().parse::<f64>().ok())
                            .filter(|duration| duration.is_finite() && *duration > 0.0),
                    );
                } else if line.starts_with("#EXT-X-BYTERANGE:") || line == "#EXT-X-GAP" {
                    special_segment = true;
                } else if line == "#EXT-X-I-FRAMES-ONLY" {
                    i_frames = true;
                } else if let Some(value) = line.strip_prefix("#EXT-X-SKIP:") {
                    sequence = value
                        .split(',')
                        .find_map(|attribute| {
                            attribute
                                .trim()
                                .strip_prefix("SKIPPED-SEGMENTS=")?
                                .parse::<u64>()
                                .ok()
                        })
                        .and_then(|skipped| sequence?.checked_add(skipped));
                }
                let mut rest = line;
                while let Some((_, value)) = rest.split_once("URI=\"") {
                    let Some((uri, next)) = value.split_once('"') else {
                        break;
                    };
                    resource(uri, None);
                    rest = next;
                }
                continue;
            }

            if let Some(duration) = segment_duration.take() {
                duration_seconds += duration.unwrap_or(f64::NAN);
                last_sequence = sequence;
                resource(
                    line,
                    if special_segment || i_frames || duration.is_none() {
                        None
                    } else {
                        sequence
                    },
                );
                sequence = sequence.and_then(|value| value.checked_add(1));
            } else {
                resource(line, None);
            }
            special_segment = false;
        }
        let duration_ms = (duration_seconds * 1_000.0).round();
        (duration_ms.is_finite() && duration_ms < u64::MAX as f64).then_some(Self {
            media_sequence,
            last_sequence: last_sequence?,
            duration_ms: duration_ms as u64,
        })
    }
}

pub(crate) fn number(value: Option<impl std::fmt::Display>) -> String {
    value.map_or_else(|| "null".to_owned(), |value| value.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostics_create_separate_bounded_files_for_multiple_sessions() {
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&path).unwrap();
        let first = DiagnosticLog::open(&path, "rlive-test", 1, 50).unwrap();
        let second = DiagnosticLog::open(&path, "rlive-test", 2, 4).unwrap();
        first.write_line("one\n");
        first.write_line("extra\n");
        second.write_line("two\n");
        second.write_line("a\n");
        drop((first, second));
        let mut contents = std::fs::read_dir(&path)
            .unwrap()
            .map(|entry| std::fs::read_to_string(entry.unwrap().path()).unwrap())
            .collect::<Vec<_>>();
        contents.sort_unstable();
        assert_eq!(contents, ["one\n", "two\n"]);
        std::fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn delta_windows_keep_playlist_sequence_and_skip_omitted_segments() {
        let manifest = concat!(
            "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:200\n#EXT-X-SKIP:SKIPPED-SEGMENTS=3\n",
            "#EXTINF:1.25,\na.ts\n#EXTINF:1.75,\nb.ts\n",
            "#EXT-X-PART:DURATION=0.25,URI=\"pending.ts\"\n",
        );
        let mut segments = Vec::new();
        let window = ManifestWindow::scan(manifest, |uri, sequence| {
            segments.push((uri.to_owned(), sequence))
        });
        assert_eq!(
            window,
            Some(ManifestWindow {
                media_sequence: 200,
                last_sequence: 204,
                duration_ms: 3_000
            })
        );
        assert_eq!(
            segments,
            [
                ("a.ts".to_owned(), Some(203)),
                ("b.ts".to_owned(), Some(204)),
                ("pending.ts".to_owned(), None)
            ]
        );
    }
}
