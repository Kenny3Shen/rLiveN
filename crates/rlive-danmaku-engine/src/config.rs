use crate::{DanmakuItem, DanmakuMode};

/// 滚动按逻辑像素/秒计算；速度为 0 时按总时长计算。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DanmakuConfig {
    pub font_size: f32,
    pub opacity: f32,
    pub area: f32,
    pub speed: f32,
    pub duration_ms: u64,
    pub fixed_ms: u64,
    pub own_fixed_ms: u64,
    pub merge: bool,
    pub merge_window_ms: u64,
    pub reduced_motion: bool,
    pub max_fps: u32,
    /// 采样间允许的单调时钟外推上限；0 表示由宿主显式冻结。
    pub max_extrapolation_ms: u64,
    pub max_visible: usize,
    pub line_gap: f32,
    pub horizontal_gap: f32,
}

impl Default for DanmakuConfig {
    fn default() -> Self {
        Self {
            font_size: 20.,
            opacity: 0.8,
            area: 0.25,
            speed: 0.,
            duration_ms: 10_000,
            fixed_ms: 4000,
            own_fixed_ms: 15_000,
            merge: false,
            merge_window_ms: 10_000,
            reduced_motion: false,
            max_fps: 240,
            max_extrapolation_ms: 0,
            max_visible: 256,
            line_gap: 3.,
            horizontal_gap: 12.,
        }
    }
}

impl DanmakuConfig {
    pub(crate) fn moving(&self, item: &DanmakuItem) -> bool {
        !self.reduced_motion && matches!(item.mode, DanmakuMode::Left | DanmakuMode::Right)
    }

    pub(crate) fn lifetime_limit(&self, item: &DanmakuItem) -> u64 {
        if self.moving(item) {
            self.duration_ms
        } else if item.own {
            self.own_fixed_ms
        } else {
            self.fixed_ms
        }
    }

    pub(crate) fn horizon(&self) -> u64 {
        self.duration_ms.max(self.fixed_ms).max(self.own_fixed_ms)
    }

    pub(crate) fn normalized(mut self) -> Self {
        self.font_size = self.font_size.max(1.);
        self.line_gap = self.line_gap.max(0.);
        self.horizontal_gap = self.horizontal_gap.max(0.);
        self.opacity = self.opacity.clamp(0., 1.);
        self.area = self.area.clamp(0., 1.);
        self.max_fps = self.max_fps.clamp(1, 1000);
        self.merge &= self.merge_window_ms > 0;
        self
    }
}
