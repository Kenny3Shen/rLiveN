use crate::{
    DanmakuConfig, DanmakuItem, EngineStats, Frame, PlaybackAnchor, Rect, Size, TextMeasurer,
    Viewport, aggregation,
    clock::Clock,
    layout::{Stage, TrackSearch},
    live::LiveQueue,
    timeline::Timeline,
};
use std::{
    collections::{HashMap, VecDeque},
    sync::Arc,
    time::{Duration, Instant},
};

/// 单媒体会话。外部异步结果须先通过会话代号检查；切换媒体用新实例或 clear。
#[derive(Default)]
pub struct DanmakuEngine {
    clock: Clock,
    stage: Stage,
    live: LiveQueue,
    timeline: Timeline,
    pending: Vec<Arc<DanmakuItem>>,
    cache: Measurements,
    previous_position: Option<u64>,
    previous_frame: Option<u64>,
    relayout: bool,
    stats: EngineStats,
}

impl DanmakuEngine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn configure(&mut self, config: DanmakuConfig) {
        let config = config.normalized();
        let old = self.stage.config;
        if config != old {
            if old.font_size != config.font_size || old.merge != config.merge {
                self.cache = Measurements::default();
            }
            self.stage.config = config;
            self.relayout = true;
        }
    }

    pub fn set_viewport(&mut self, viewport: Viewport) {
        if viewport != self.stage.viewport {
            if self.stage.viewport.density != viewport.density {
                self.cache = Measurements::default();
            }
            self.stage.viewport = viewport;
            self.relayout = true;
        }
    }

    pub fn set_reserved_regions(&mut self, regions: Vec<Rect>) {
        if self.stage.reserved != regions {
            self.stage.reserved = regions;
            self.relayout = true;
        }
    }

    /// 字体或绘制设备变化后，丢弃旧测量，保留媒体时间和在途消息。
    pub fn invalidate_layout(&mut self) {
        self.cache = Measurements::default();
        self.relayout = true;
    }

    pub fn append_batch(&mut self, batch: Vec<DanmakuItem>) {
        self.live.append(batch, &mut self.stats);
    }

    pub fn load_timeline(&mut self, batch: Vec<DanmakuItem>) {
        self.reset_cursor();
        self.timeline = Timeline::default();
        self.replace_segment(0, u64::MAX, batch);
    }

    /// 替换左闭右开媒体时间段。段外在途项保留其位置和身份。
    pub fn replace_segment(&mut self, start_ms: u64, end_ms: u64, batch: Vec<DanmakuItem>) {
        if start_ms >= end_ms {
            return;
        }
        self.stage
            .active
            .retain(|entry| !(start_ms..end_ms).contains(&entry.item.time_ms));
        self.timeline.replace(
            start_ms,
            end_ms,
            batch,
            self.previous_position,
            &mut self.pending,
        );
    }

    pub fn sync_clock(&mut self, sample: PlaybackAnchor) {
        let started = self.clock.started;
        if self
            .clock
            .update(sample, self.stage.config.max_extrapolation_ms, false)
            && started
        {
            self.reset_cursor();
        }
    }

    pub fn seek(&mut self, sample: PlaybackAnchor) {
        self.clock
            .update(sample, self.stage.config.max_extrapolation_ms, true);
        self.reset_cursor();
    }

    fn reset_cursor(&mut self) {
        self.previous_position = None;
        self.stage.active.clear();
        self.pending.clear();
        self.live = LiveQueue::default();
        self.stats.pending_live = 0;
    }

    /// 清空媒体、时钟、计数及缓存，保留当前视口和显示偏好。
    pub fn clear(&mut self) {
        let viewport = self.stage.viewport;
        let config = self.stage.config;
        *self = Self::default();
        self.stage.viewport = viewport;
        self.stage.config = config;
    }

    pub fn frame(&mut self, now_ms: u64, measurer: &mut impl TextMeasurer) -> Frame {
        let begin = Instant::now();
        let position = self
            .clock
            .position(now_ms, self.stage.config.max_extrapolation_ms);
        let mut frame = Frame {
            position_ms: position,
            ..Frame::default()
        };
        if self.clock.started && self.stage.visible() {
            self.layout(position, measurer);
            frame.items = self
                .stage
                .active
                .iter()
                .map(|entry| entry.draw(position, &self.stage.config))
                .collect();
            frame.next_wake = self.next_wake_delay(now_ms);
        }
        self.stats.layout_time_us = begin.elapsed().as_micros() as u64;
        self.stats.frame_interval_ms = self
            .previous_frame
            .replace(now_ms)
            .map_or(0, |last| now_ms.saturating_sub(last));
        self.stats.visible = frame.items.len();
        self.stats.frames += 1;
        frame
    }

    fn layout(&mut self, position: u64, measurer: &mut impl TextMeasurer) {
        self.stage.active.retain(|entry| entry.end_ms > position);
        let config = self.stage.config;
        let mut restored = HashMap::new();
        if self.relayout {
            self.relayout = false;
            for entry in self.stage.active.drain(..) {
                restored.insert(entry.item.id, (entry.count, entry.last_ms));
                self.pending.push(entry.item);
            }
        }
        let due = self
            .timeline
            .due(position, config.horizon(), self.previous_position.is_none());
        self.previous_position = Some(position);
        self.pending.extend_from_slice(due);
        self.live
            .drain(position, &mut self.pending, &mut self.stats);
        if self.pending.is_empty() {
            return;
        }
        self.pending.retain(|item| {
            let fresh = position.saturating_sub(item.time_ms) < config.lifetime_limit(item);
            if !fresh {
                self.stats.dropped_expired += 1;
            }
            fresh
        });
        self.pending.sort_unstable_by_key(|item| {
            (item.time_ms, std::cmp::Reverse(item.priority()), item.id)
        });
        let mut search = TrackSearch::default();
        for chunk in self.pending.chunks(128) {
            if self.stage.active.len() < config.max_visible
                || chunk.iter().any(|entry| entry.priority() > 0)
            {
                measurer.prepare(chunk, config.font_size, config.merge);
            }
            for item in chunk {
                if aggregation::merge(&mut self.stage.active, item, &config) {
                    self.stats.merged += 1;
                    continue;
                }
                if self.stage.active.len() >= config.max_visible
                    && !self
                        .stage
                        .active
                        .iter()
                        .any(|old| old.item.priority() < item.priority())
                {
                    self.stats.dropped_capacity += 1;
                    continue;
                }
                let size = self.cache.get(item, &config, measurer, &mut self.stats);
                let Some(entry) =
                    self.stage
                        .schedule(item.clone(), size, position, &mut self.stats, &mut search)
                else {
                    continue;
                };
                if let Some((count, last_ms)) = restored.get(&item.id) {
                    if config.merge {
                        entry.count = *count;
                        entry.last_ms = *last_ms;
                    }
                } else {
                    self.stats.admitted += 1;
                }
            }
        }
        self.pending.clear();
    }

    /// 根据上次排轨结果返回下一帧的单调时间间隔。外部事件应立即请求新帧。
    pub fn next_wake_delay(&self, now_ms: u64) -> Option<Duration> {
        if !self.stage.visible() {
            return None;
        }
        let config = self.stage.config;
        let rate = self
            .clock
            .running_rate(now_ms, config.max_extrapolation_ms)?;
        if self.stage.active.iter().any(|item| item.moving) {
            return Some(Duration::from_secs_f64(1. / f64::from(config.max_fps)));
        }
        let next = self
            .stage
            .active
            .iter()
            .map(|entry| entry.end_ms)
            .chain(self.live.next_time())
            .chain(self.timeline.next_time())
            .min()?;
        let position = self.clock.position(now_ms, config.max_extrapolation_ms);
        Some(Duration::from_millis(
            ((next.saturating_sub(position) as f64 / rate).ceil() as u64).max(1),
        ))
    }

    pub fn stats(&self) -> EngineStats {
        self.stats
    }
    pub fn record_render_error(&mut self) {
        self.stats.render_errors += 1;
    }
}

#[derive(Default)]
struct Measurements {
    entries: HashMap<u64, (Arc<DanmakuItem>, Size)>,
    order: VecDeque<u64>,
}

impl Measurements {
    fn get(
        &mut self,
        item: &Arc<DanmakuItem>,
        config: &DanmakuConfig,
        measurer: &mut impl TextMeasurer,
        stats: &mut EngineStats,
    ) -> Size {
        if let Some((previous, size)) = self.entries.get(&item.id)
            && previous == item
        {
            stats.cache_hits += 1;
            return *size;
        }
        stats.cache_misses += 1;
        let count = if config.merge && item.mergeable {
            10_000
        } else {
            1
        };
        let size = measurer.measure(item, config.font_size, count);
        if size.width > 0.
            && size.height > 0.
            && self.entries.insert(item.id, (item.clone(), size)).is_none()
        {
            self.order.push_back(item.id);
            if self.order.len() > 1024
                && let Some(old) = self.order.pop_front()
            {
                self.entries.remove(&old);
            }
        }
        size
    }
}
