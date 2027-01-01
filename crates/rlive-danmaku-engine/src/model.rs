/// 标识符在一个会话中唯一，时间与媒体进度同源。
#[derive(Clone, Debug, PartialEq)]
pub struct DanmakuItem {
    pub id: u64,
    pub time_ms: u64,
    pub content: Vec<DanmakuContent>,
    pub color: u32,
    pub mode: DanmakuMode,
    pub own: bool,
    pub mergeable: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum DanmakuContent {
    Text(String),
    Image {
        source: String,
        width: f32,
        height: f32,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DanmakuMode {
    Left,
    Right,
    Top,
    Bottom,
}

impl DanmakuItem {
    pub(crate) fn priority(&self) -> u8 {
        if self.own {
            2
        } else {
            u8::from(matches!(self.mode, DanmakuMode::Top | DanmakuMode::Bottom))
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Size {
    pub width: f32,
    pub height: f32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

/// 尺寸和安全边距均为逻辑像素，像素密度变化使平台测量失效。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Viewport {
    pub width: f32,
    pub height: f32,
    pub density: f32,
    pub inset_top: f32,
    pub inset_bottom: f32,
    pub inset_left: f32,
    pub inset_right: f32,
}

impl Default for Viewport {
    fn default() -> Self {
        Self {
            width: 0.,
            height: 0.,
            density: 1.,
            inset_top: 0.,
            inset_bottom: 0.,
            inset_left: 0.,
            inset_right: 0.,
        }
    }
}
