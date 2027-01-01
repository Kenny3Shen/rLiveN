use nsh_core::prelude::*;
use std::collections::HashMap;
use std::sync::{
    LazyLock, Mutex, MutexGuard,
    atomic::{AtomicU32, Ordering},
};
use std::time::Instant;

#[cfg(target_os = "android")]
pub(crate) mod android;
#[cfg(any(windows, target_os = "android", test))]
mod session;
#[cfg(windows)]
pub(crate) mod windows;
#[cfg(any(windows, target_os = "android"))]
use crate::images::overlay_image as image;
#[cfg(any(windows, target_os = "android"))]
use session::Session;

#[derive(Clone, Debug, JsObject)]
pub struct OverlayStyle {
    pub appearance: crate::settings::DanmakuAppearance,
    pub merge_window_ms: u64,
    pub reduced_motion: bool,
    pub video: bool,
    pub shadow: u32,
    pub outline: u32,
    pub max_fps: u32,
}

#[derive(Clone, Debug, JsObject)]
pub struct OverlayClock {
    pub position_ms: u64,
    pub playing: bool,
    pub rate: f64,
    pub seek: bool,
}

#[derive(Clone, Debug, JsObject)]
pub struct OverlaySpan {
    pub text: Option<String>,
    pub image: Option<String>,
}

#[derive(Clone, Debug, JsObject)]
pub struct OverlayMessage {
    pub id: u64,
    pub time_ms: u64,
    pub text: String,
    pub spans: Option<Vec<OverlaySpan>>,
    pub color: u32,
    pub mode: u32,
    pub own: bool,
    pub mergeable: bool,
}

#[derive(Clone, Debug, JsObject)]
pub struct OverlayBatch {
    pub live: bool,
    pub start_ms: Option<u64>,
    pub end_ms: Option<u64>,
    pub items: Vec<OverlayMessage>,
}

#[derive(Clone, Debug, JsObject)]
pub struct OverlayUpdate {
    pub style: Option<OverlayStyle>,
    pub clock: Option<OverlayClock>,
    pub batch: Option<OverlayBatch>,
    pub reserved_lanes: Option<Vec<u32>>,
}

type Pending = HashMap<u32, Vec<(u64, OverlayUpdate)>>;

fn pending() -> MutexGuard<'static, Pending> {
    static QUEUES: LazyLock<Mutex<Pending>> = LazyLock::new(Mutex::default);
    QUEUES.lock().unwrap_or_else(|error| error.into_inner())
}

fn now_ms() -> u64 {
    static START: LazyLock<Instant> = LazyLock::new(Instant::now);
    START.elapsed().as_millis() as u64
}

/// 飘屏组件的会话队列，仅传递配置变化、媒体采样和已过滤的消息。
#[module]
pub struct DanmakuDisplay;

#[module]
impl DanmakuDisplay {
    /// 当前宿主是否已通过本平台验收，或显式启用本平台 Debug 验收。
    pub fn enabled() -> bool {
        if !cfg!(debug_assertions) {
            return false;
        }
        let preview = std::env::var("RLIVE_DANMAKU_PREVIEW").ok();
        if cfg!(target_os = "android") {
            preview.as_deref().or(option_env!("RLIVE_DANMAKU_PREVIEW")) == Some("android")
        } else {
            cfg!(windows) && preview.as_deref() == Some("windows")
        }
    }

    /// Debug 压测入口使用的每秒投放条数，未指定时沿用历史基线。
    pub fn benchmark_rate() -> u32 {
        if cfg!(all(debug_assertions, target_os = "android"))
            && std::env::var("RLIVE_DANMAKU_PREVIEW").as_deref() == Ok("off")
        {
            return 0;
        }
        if cfg!(debug_assertions)
            && let Some(rate @ (10 | 50 | 100 | 300)) = std::env::var("RLIVE_DANMAKU_RATE")
                .ok()
                .and_then(|value| value.parse::<u32>().ok())
        {
            return rate;
        }
        200
    }

    /// 分配当前渲染器独占的代号。零表示不支持。
    pub fn open() -> u32 {
        static NEXT: AtomicU32 = AtomicU32::new(1);
        if !Self::enabled() {
            return 0;
        }
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        pending().insert(id, Vec::new());
        id
    }

    /// 将一次业务变化移交渲染线程。积压或过期时拒绝，调用方回退。
    pub fn submit(id: u32, update: OverlayUpdate) -> bool {
        let mut queues = pending();
        let Some(queue) = queues.get_mut(&id) else {
            return false;
        };
        if queue.len() >= 64 {
            return false;
        }
        queue.push((now_ms(), update));
        true
    }

    /// 关闭代号并释放所有尚未被渲染线程取走的批次。
    pub fn close(id: u32) {
        pending().remove(&id);
    }
}
