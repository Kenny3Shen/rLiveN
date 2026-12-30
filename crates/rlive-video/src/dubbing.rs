use std::sync::LazyLock;

use regex::Regex;
use rlive_settings::model::VIDEO_DUBBING_LANGUAGES;

pub fn select_track<'track>(
    target: &str,
    tracks: impl Iterator<Item = (&'track str, &'track str)>,
) -> Option<(&'static str, &'track str)> {
    if !VIDEO_DUBBING_LANGUAGES.contains(&target) {
        return None;
    }
    tracks
        .filter_map(|(code, url)| {
            let normalized = code.trim().to_ascii_lowercase().replace('_', "-");
            let base = normalized.strip_prefix("ai-").unwrap_or(&normalized);
            let code = base.split('-').next()?;
            let language = *VIDEO_DUBBING_LANGUAGES.iter().find(|&&id| id == code)?;
            let automatic = base != normalized || base.ends_with("-ai");
            (!url.trim().is_empty()).then_some((language, automatic, url))
        })
        .min_by_key(|(language, automatic, _)| (*language != target, *automatic))
        .map(|(language, _, url)| (language, url))
}

#[derive(Debug, PartialEq)]
pub struct Cue {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

fn spoken_text(input: &str) -> String {
    static MARKUP: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)<[^>]{1,128}>|[♪♫]|[\[【（(]\s*(?:音乐|掌声|笑声|音效|music|applause|laughter|silence)\s*[\]】）)]").unwrap()
    });
    MARKUP
        .replace_all(input, " ")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn timeline(mut input: Vec<Cue>) -> Vec<Cue> {
    input.retain(|cue| {
        cue.start.is_finite() && cue.start >= 0.0 && cue.end.is_finite() && cue.end > cue.start
    });
    input.sort_by(|left, right| left.start.total_cmp(&right.start));
    let mut cues: Vec<Cue> = Vec::new();
    for mut cue in input {
        cue.text = spoken_text(&cue.text);
        if !cue.text.chars().any(char::is_alphanumeric) {
            continue;
        }
        if let Some(previous) = cues.last_mut() {
            if cue.start < previous.end && cue.text.starts_with(&previous.text) {
                previous.end = previous.end.max(cue.end);
                previous.text = cue.text;
                continue;
            }
            if cue.start == previous.start
                || (cue.start <= previous.end + 0.18
                    && cue.end - previous.start <= 4.5
                    && previous.text.len() + cue.text.len() <= 120
                    && !previous.text.ends_with(['。', '？', '！', '.', '?', '!']))
            {
                previous.end = previous.end.max(cue.end);
                previous.text.push(' ');
                previous.text.push_str(&cue.text);
                continue;
            }
        }
        cues.push(cue);
    }
    for index in 0..cues.len() {
        let next = cues.get(index + 1).map_or(f64::INFINITY, |cue| cue.start);
        cues[index].end = (cues[index].end + 0.6).min(next);
    }
    cues
}

#[derive(Debug, PartialEq)]
pub struct Playback {
    pub offset: usize,
    pub rate: f64,
}

impl Cue {
    pub fn playback(&self, position: f64, rate: f64, samples: usize) -> Option<Playback> {
        if !(self.start..self.end).contains(&position) || samples == 0 {
            return None;
        }
        let duration = samples as f64 / 24_000.0;
        let compression = (duration / (self.end - self.start)).clamp(1.0, 1.45);
        let elapsed = position - self.start;
        let offset = if elapsed < 0.12 {
            0
        } else {
            (elapsed * compression * 24_000.0) as usize
        };
        (offset < samples).then_some(Playback {
            offset,
            rate: (rate * compression).min(4.0),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_including_auto_wins_before_translation() {
        let tracks = [("zh-Hans", "manual"), ("ai-en", "auto"), ("en", "")];
        assert_eq!(select_track("en", tracks.into_iter()), Some(("en", "auto")));
        assert_eq!(
            select_track("zh", tracks.into_iter()),
            Some(("zh", "manual"))
        );
        let tracks = [("AI_ZH", "auto"), ("zh-TW", "manual"), ("ja", "other")];
        assert_eq!(
            select_track("en", tracks.into_iter()),
            Some(("zh", "manual"))
        );
        assert_eq!(
            select_track("zh", [("ai-en-US", "en")].into_iter()),
            Some(("en", "en"))
        );
        for &code in VIDEO_DUBBING_LANGUAGES {
            let tag = format!("ai-{}_region", code.to_uppercase());
            assert_eq!(
                select_track(code, [(tag.as_str(), "track")].into_iter()),
                Some((code, "track"))
            );
        }
        assert_eq!(select_track("en", [("xx", "other")].into_iter()), None);
        assert_eq!(select_track("xx", tracks.into_iter()), None);
    }

    fn cue(start: f64, end: f64, text: &str) -> Cue {
        Cue {
            start,
            end,
            text: text.into(),
        }
    }

    #[test]
    fn rolling_and_fragmented_captions_share_one_slot() {
        let cues = timeline(vec![
            cue(1.0, 2.0, "Hello there"),
            cue(0.0, 1.5, "<i>Hello</i>"),
            cue(3.5, 5.0, "Bye."),
            cue(2.05, 3.4, "everyone!"),
            cue(7.0, 8.0, "♪ [music]"),
            cue(9.0, f64::INFINITY, "skip"),
        ]);
        assert_eq!(
            cues,
            [
                cue(0.0, 3.5, "Hello there everyone!"),
                cue(3.5, 5.6, "Bye.")
            ]
        );
    }

    #[test]
    fn playback_clips_to_window_and_resumes_at_media_offset() {
        let first = cue(1.0, 3.0, "Hello");
        assert_eq!(first.playback(0.9, 1.0, 24_000), None);
        assert_eq!(first.playback(3.0, 1.0, 96_000), None);
        assert_eq!(first.playback(2.0, 1.0, 12_000), None);
        assert_eq!(
            first.playback(1.5, 2.0, 60_000),
            Some(Playback {
                rate: 2.5,
                offset: 15_000
            })
        );
        assert_eq!(first.playback(1.0, 3.0, 120_000).unwrap().rate, 4.0);
    }
}
