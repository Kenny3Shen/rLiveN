/// 调用方必须在媒体时钟真实推进后才第一次置 playing 为真。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PlaybackAnchor {
    pub position_ms: u64,
    pub now_ms: u64,
    pub playing: bool,
    pub rate: f64,
}

#[derive(Default)]
pub(crate) struct Clock {
    sample: Option<PlaybackAnchor>,
    origin: u64,
    correction: f64,
    pub started: bool,
}

impl Clock {
    pub fn update(&mut self, mut sample: PlaybackAnchor, limit: u64, seek: bool) -> bool {
        if !sample.rate.is_finite() || sample.rate <= 0. {
            sample.playing = false;
            sample.rate = 1.;
        }
        let mut reset = seek || !self.started;
        if let Some(previous) = self.sample
            && !reset
        {
            if sample.now_ms < previous.now_ms
                || (sample.playing
                    && previous.playing
                    && (limit > 0 || sample.rate == previous.rate)
                    && sample.position_ms == previous.position_ms)
            {
                return false;
            }
            let predicted = self.position(sample.now_ms, limit);
            reset = predicted.abs_diff(sample.position_ms) > 1_500;
            if !reset {
                self.origin = predicted;
                let drift = sample.position_ms as f64 - predicted as f64;
                self.correction = drift.clamp(-100. * sample.rate, 100. * sample.rate);
            }
        }
        if reset {
            self.origin = sample.position_ms;
            self.correction = 0.;
        }
        self.started |= sample.playing;
        self.sample = Some(sample);
        reset
    }

    pub fn position(&self, now: u64, limit: u64) -> u64 {
        let Some(sample) = self.sample else { return 0 };
        if !sample.playing {
            return self.origin;
        }
        let elapsed = now.saturating_sub(sample.now_ms);
        let elapsed = if limit > 0 {
            elapsed.min(limit)
        } else {
            elapsed
        } as f64;
        let adjusted = elapsed * sample.rate + self.correction * (elapsed / 500.).min(1.);
        self.origin.saturating_add(adjusted.round() as u64)
    }

    pub fn running_rate(&self, now: u64, limit: u64) -> Option<f64> {
        let sample = self.sample?;
        (sample.playing && (limit == 0 || now.saturating_sub(sample.now_ms) < limit))
            .then_some(sample.rate)
    }
}
