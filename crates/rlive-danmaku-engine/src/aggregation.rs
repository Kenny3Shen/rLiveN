use crate::{DanmakuConfig, DanmakuItem, layout::Placement};

pub(crate) fn merge(active: &mut [Placement], item: &DanmakuItem, config: &DanmakuConfig) -> bool {
    if !config.merge || !item.mergeable {
        return false;
    }
    let Some(group) = active.iter_mut().rev().find(|group| {
        let first = &group.item;
        first.mergeable
            && first.mode == item.mode
            && first.own == item.own
            && group.last_ms.abs_diff(item.time_ms) <= config.merge_window_ms
            && first.content == item.content
    }) else {
        return false;
    };
    group.last_ms = group.last_ms.max(item.time_ms);
    group.count = group.count.saturating_add(1);
    true
}
