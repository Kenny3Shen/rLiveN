use crate::layout::Placement;

/// 水平位置为时间的一次函数。共存区间两端保持相同先后顺序和间距，
/// 则区间内不会追尾，也不会发生反向穿越或与固定弹幕相交。
pub(crate) fn conflicts(first: &Placement, second: &Placement, at: u64, gap: f32) -> bool {
    let until = first.end_ms.min(second.end_ms);
    let before = |left: &Placement, right: &Placement| {
        let distance = left.size.width + gap;
        left.x(at) + distance <= right.x(at) && left.x(until) + distance <= right.x(until)
    };
    !before(first, second) && !before(second, first)
}

pub(crate) fn overlaps(top: f32, height: f32, other_top: f32, other_height: f32, gap: f32) -> bool {
    top < other_top + other_height + gap && other_top < top + height + gap
}
