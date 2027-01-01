//! 单个媒体会话的弹幕排轨。时间由调用方注入，测量与绘制由各平台实现。
#![forbid(unsafe_code)]

mod aggregation;
mod clock;
mod collision;
mod config;
mod engine;
mod frame;
mod layout;
mod live;
mod model;
mod renderer;
mod stats;
mod timeline;

pub use clock::PlaybackAnchor;
pub use config::DanmakuConfig;
pub use engine::DanmakuEngine;
pub use frame::{DrawItem, Frame};
pub use model::{DanmakuContent, DanmakuItem, DanmakuMode, Rect, Size, Viewport};
pub use renderer::{Renderer, TextMeasurer};
pub use stats::EngineStats;
