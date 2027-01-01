use crate::{DanmakuItem, EngineStats};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

const LIVE_CAPACITY: usize = 3000;

#[derive(Default)]
pub(crate) struct LiveQueue {
    pending: BTreeMap<(u64, u64), Arc<DanmakuItem>>,
    eviction: BTreeSet<(u8, u64, u64)>,
}

impl LiveQueue {
    pub fn append(&mut self, batch: Vec<DanmakuItem>, stats: &mut EngineStats) {
        for item in batch {
            let id = (item.time_ms, item.id);
            let priority = item.priority();
            if let Some(previous) = self.pending.insert(id, Arc::new(item)) {
                self.eviction.remove(&(previous.priority(), id.0, id.1));
            }
            self.eviction.insert((priority, id.0, id.1));
            if self.pending.len() > LIVE_CAPACITY {
                if let Some((_, time, id)) = self.eviction.pop_first() {
                    self.pending.remove(&(time, id));
                }
                stats.dropped_overflow += 1;
            }
        }
        stats.pending_live = self.pending.len();
    }

    pub fn drain(
        &mut self,
        position: u64,
        items: &mut Vec<Arc<DanmakuItem>>,
        stats: &mut EngineStats,
    ) {
        while self.next_time().is_some_and(|time| time <= position) {
            if let Some((_, item)) = self.pending.pop_first() {
                self.eviction
                    .remove(&(item.priority(), item.time_ms, item.id));
                items.push(item);
            }
        }
        stats.pending_live = self.pending.len();
    }

    pub fn next_time(&self) -> Option<u64> {
        self.pending.first_key_value().map(|(key, _)| key.0)
    }
}
