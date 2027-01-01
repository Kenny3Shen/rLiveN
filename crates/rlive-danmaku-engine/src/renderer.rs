use crate::{DanmakuItem, Frame, Size};
use std::sync::Arc;

/// 同一字号下的图文外框，含描边、图像和计数槽。合并开启时以 10000 测量“ ×9999+”。
pub trait TextMeasurer {
    fn prepare(&mut self, _items: &[Arc<DanmakuItem>], _font_size: f32, _merge: bool) {}
    fn measure(&mut self, item: &DanmakuItem, font_size: f32, count: u32) -> Size;
}

/// 由平台驱动刷新，错误交回宿主决定重建设备或回退。
pub trait Renderer {
    type Error;
    fn render(&mut self, frame: &Frame) -> Result<(), Self::Error>;
}
