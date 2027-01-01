use crate::{
    DanmakuConfig, DanmakuItem, DanmakuMode, DrawItem, EngineStats, Rect, Size, Viewport,
    collision::{conflicts, overlaps},
};
use std::sync::Arc;

pub(crate) struct Placement {
    pub item: Arc<DanmakuItem>,
    pub count: u32,
    pub last_ms: u64,
    pub size: Size,
    pub end_ms: u64,
    pub moving: bool,
    start_x: f32,
    travel: f32,
    top: f32,
}

impl Placement {
    pub fn x(&self, position: u64) -> f32 {
        let age = position.saturating_sub(self.item.time_ms);
        self.start_x + self.travel * (age as f32 / (self.end_ms - self.item.time_ms) as f32)
    }

    pub fn draw(&self, position: u64, config: &DanmakuConfig) -> DrawItem {
        DrawItem {
            item: self.item.clone(),
            x: self.x(position),
            y: self.top,
            width: self.size.width,
            height: self.size.height,
            font_size: config.font_size,
            opacity: config.opacity,
            count: self.count,
        }
    }
}

#[derive(Default)]
pub(crate) struct TrackSearch {
    previous: Option<(u64, DanmakuMode, Size)>,
    start: usize,
}

#[derive(Default)]
pub(crate) struct Stage {
    pub viewport: Viewport,
    pub config: DanmakuConfig,
    pub reserved: Vec<Rect>,
    pub active: Vec<Placement>,
}

impl Stage {
    fn bounds(&self) -> Rect {
        let viewport = self.viewport;
        let left = viewport.inset_left.max(0.);
        let top = viewport.inset_top.max(0.);
        Rect {
            x: left,
            y: top,
            width: viewport.width - left - viewport.inset_right.max(0.),
            height: viewport.height - top - viewport.inset_bottom.max(0.),
        }
    }

    pub fn visible(&self) -> bool {
        let bounds = self.bounds();
        self.config.area > 0.
            && self.config.opacity > 0.
            && bounds.width > 0.
            && bounds.height > 0.
            && bounds.width.is_finite()
            && bounds.height.is_finite()
    }

    pub fn schedule(
        &mut self,
        item: Arc<DanmakuItem>,
        size: Size,
        position: u64,
        stats: &mut EngineStats,
        search: &mut TrackSearch,
    ) -> Option<&mut Placement> {
        if !size.width.is_finite()
            || !size.height.is_finite()
            || size.width <= 0.
            || size.height <= 0.
        {
            stats.dropped_invalid += 1;
            return None;
        }
        let bounds = self.bounds();
        let config = self.config;
        let moving = config.moving(&item);
        let distance = bounds.width + size.width;
        let duration = if moving && config.speed > 0. {
            config
                .duration_ms
                .min((1000. * distance / config.speed).ceil() as u64)
        } else {
            config.lifetime_limit(&item)
        };
        let end_ms = item.time_ms.saturating_add(duration);
        if end_ms <= position {
            stats.dropped_expired += 1;
            return None;
        }
        let (start_x, travel) = if !moving {
            (bounds.x + (bounds.width - size.width) * 0.5, 0.)
        } else if item.mode == DanmakuMode::Left {
            (bounds.x + bounds.width, -distance)
        } else {
            (bounds.x - size.width, distance)
        };
        let mut candidate = Placement {
            last_ms: item.time_ms,
            item,
            count: 1,
            size,
            end_ms,
            moving,
            start_x,
            travel,
            top: 0.,
        };
        let geometry = (candidate.item.priority() == 0).then_some((
            candidate.item.time_ms,
            candidate.item.mode,
            size,
        ));
        if geometry.is_none() || geometry != search.previous {
            search.start = 0;
        }
        search.previous = geometry;
        let Some(top) = self.find_track(&candidate, bounds, position, search) else {
            stats.dropped_collision += 1;
            return None;
        };
        candidate.top = top;
        if candidate.item.priority() > 0 {
            let previous = self.active.len();
            self.active
                .retain(|old| !Self::collides(old, &candidate, top, position, &config));
            stats.dropped_collision += (previous - self.active.len()) as u64;
        }
        if self.active.len() >= config.max_visible {
            let victim = self
                .active
                .iter()
                .enumerate()
                .min_by_key(|(_, entry)| (entry.item.priority(), entry.end_ms));
            stats.dropped_capacity += 1;
            match victim {
                Some((index, entry)) if entry.item.priority() < candidate.item.priority() => {
                    self.active.remove(index);
                }
                _ => return None,
            }
        }
        self.active.push(candidate);
        self.active.last_mut()
    }

    fn collides(
        old: &Placement,
        candidate: &Placement,
        top: f32,
        position: u64,
        config: &DanmakuConfig,
    ) -> bool {
        overlaps(
            top,
            candidate.size.height,
            old.top,
            old.size.height,
            config.line_gap,
        ) && conflicts(old, candidate, position, config.horizontal_gap)
    }

    fn find_track(
        &self,
        candidate: &Placement,
        bounds: Rect,
        position: u64,
        search: &mut TrackSearch,
    ) -> Option<f32> {
        let height = candidate.size.height;
        let area = if candidate.item.own && candidate.item.mode == DanmakuMode::Top {
            bounds.height
        } else {
            (self.viewport.height * self.config.area).min(bounds.height)
        };
        let stride = self.config.font_size.max(height) + self.config.line_gap;
        let mut preferred = None;
        let mut min_evictions = usize::MAX;
        let count = (((area + self.config.line_gap) / stride).floor() as usize).min(4096);
        'track: for index in search.start..count {
            search.start = index + 1;
            let offset = index as f32 * stride;
            let top = if candidate.item.mode == DanmakuMode::Bottom {
                bounds.y + bounds.height - height - offset
            } else {
                bounds.y + offset
            };
            if self.reserved.iter().any(|rect| {
                rect.width > 0.
                    && rect.height > 0.
                    && overlaps(top, height, rect.y, rect.height, 0.)
                    && if candidate.moving {
                        overlaps(bounds.x, bounds.width, rect.x, rect.width, 0.)
                    } else {
                        overlaps(
                            candidate.start_x,
                            candidate.size.width,
                            rect.x,
                            rect.width,
                            0.,
                        )
                    }
            }) {
                continue;
            }
            let mut evictions = 0;
            for old in &self.active {
                if Self::collides(old, candidate, top, position, &self.config) {
                    if old.item.priority() >= candidate.item.priority() {
                        continue 'track;
                    }
                    evictions += 1;
                }
            }
            if evictions == 0 {
                return Some(top);
            }
            if evictions < min_evictions {
                preferred = Some(top);
                min_evictions = evictions;
            }
        }
        preferred
    }
}
