use std::collections::{HashSet, VecDeque};

const MAX_MESSAGE_IDS: usize = 512;

/// 每个聊天会话共用的有界去重缓存，不向界面返回平台消息 ID。
#[derive(Debug, Default)]
pub struct MessageIdCache {
    seen: HashSet<String>,
    order: VecDeque<String>,
}

impl MessageIdCache {
    pub fn contains(&self, id: &str) -> bool {
        self.seen.contains(id)
    }

    /// 仅在消息入队后记录有效 ID。
    pub fn remember(&mut self, id: &str) {
        if id.is_empty() || !self.seen.insert(id.to_owned()) {
            return;
        }
        self.order.push_back(id.to_owned());
        if self.order.len() > MAX_MESSAGE_IDS
            && let Some(oldest) = self.order.pop_front()
        {
            self.seen.remove(&oldest);
        }
    }
}
