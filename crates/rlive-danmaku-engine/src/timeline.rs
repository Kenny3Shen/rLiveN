use crate::DanmakuItem;
use std::sync::Arc;

#[derive(Default)]
pub(crate) struct Timeline {
    items: Vec<Arc<DanmakuItem>>,
    cursor: usize,
}

impl Timeline {
    pub fn replace(
        &mut self,
        start: u64,
        end: u64,
        mut batch: Vec<DanmakuItem>,
        previous: Option<u64>,
        pending: &mut Vec<Arc<DanmakuItem>>,
    ) {
        let lo = self.items.partition_point(|item| item.time_ms < start);
        let hi = self.items.partition_point(|item| item.time_ms < end);
        batch.retain(|item| (start..end).contains(&item.time_ms));
        batch.sort_unstable_by_key(|item| (item.time_ms, item.id));
        batch.dedup_by_key(|item| (item.time_ms, item.id));
        pending.retain(|item| !(start..end).contains(&item.time_ms));
        let replacements = batch.into_iter().map(Arc::new).inspect(|item| {
            if previous.is_some_and(|position| item.time_ms <= position) {
                pending.push(item.clone());
            }
        });
        self.items.splice(lo..hi, replacements);
        self.cursor = previous.map_or(0, |position| {
            self.items.partition_point(|item| item.time_ms <= position)
        });
    }

    pub fn due(&mut self, position: u64, horizon: u64, rebuild: bool) -> &[Arc<DanmakuItem>] {
        let earliest = position.saturating_sub(horizon);
        if rebuild || self.next_time().is_some_and(|next| next < earliest) {
            self.cursor = self.items.partition_point(|item| item.time_ms < earliest);
        }
        let from = self.cursor;
        self.cursor += self.items[from..].partition_point(|item| item.time_ms <= position);
        &self.items[from..self.cursor]
    }

    pub fn next_time(&self) -> Option<u64> {
        self.items.get(self.cursor).map(|item| item.time_ms)
    }
}
