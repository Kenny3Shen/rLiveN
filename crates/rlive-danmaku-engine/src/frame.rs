use crate::DanmakuItem;
use std::{sync::Arc, time::Duration};

/// (x,y) 为图文外框的左上角，尺寸为逻辑像素。
#[derive(Clone, Debug, PartialEq)]
pub struct DrawItem {
    pub item: Arc<DanmakuItem>,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub font_size: f32,
    pub opacity: f32,
    pub count: u32,
}

/// 无唤醒时间时停止调度，等待外部数据、时钟或视口事件。
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Frame {
    pub items: Vec<DrawItem>,
    pub next_wake: Option<Duration>,
    pub position_ms: u64,
}
