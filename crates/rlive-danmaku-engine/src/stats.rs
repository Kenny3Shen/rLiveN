/// 仅含帧调度信息和累计计数，不包含正文、用户或资源标识。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EngineStats {
    pub frames: u64,
    pub frame_interval_ms: u64,
    pub layout_time_us: u64,
    pub visible: usize,
    pub admitted: u64,
    pub pending_live: usize,
    pub cache_hits: u64,
    pub cache_misses: u64,
    pub merged: u64,
    pub dropped_capacity: u64,
    pub dropped_collision: u64,
    pub dropped_expired: u64,
    pub dropped_overflow: u64,
    pub dropped_invalid: u64,
    pub render_errors: u64,
}
