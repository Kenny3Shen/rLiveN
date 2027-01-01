use std::sync::OnceLock;

use nsh_core::element::reveal_path;
use nsh_core::prelude::*;
use rlive_diagnostics::{AppLog, AppLogSnapshot, LogFileContent};

use crate::native_data_directory;

static APP_LOG: OnceLock<Result<AppLog, String>> = OnceLock::new();

fn log_store() -> Result<&'static AppLog, String> {
    APP_LOG
        .get_or_init(|| native_data_directory("diagnostics", "nsh-logs").map(AppLog::new))
        .as_ref()
        .map_err(Clone::clone)
}

pub(crate) fn enqueue_live_start_stage(phase: &'static str, elapsed_ms: u64) {
    let _ = crate::network::spawn_network(async move {
        let _ = log_io(move |log| {
            log.live_start_stage(phase, elapsed_ms, None)
                .map_err(|error| error.to_string())
        })
        .await;
    });
}

async fn log_io<T: Send + 'static>(
    action: impl FnOnce(&AppLog) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    blocking(move || action(log_store()?))
        .await
        .map_err(|_| "日志操作未完成，请重试。".to_owned())?
}

/// 一个日志文件可显示的有界尾部。
#[derive(JsObject)]
pub struct LogTail {
    pub exists: bool,
    pub size_bytes: u64,
    pub truncated: bool,
    pub text: String,
}

impl From<LogFileContent> for LogTail {
    fn from(file: LogFileContent) -> Self {
        Self {
            exists: file.exists,
            size_bytes: file.size_bytes,
            truncated: file.truncated,
            text: file.text,
        }
    }
}

/// 本宿主的日志目录与当前、上一份记录。
#[derive(JsObject)]
pub struct LogSnapshot {
    pub directory: String,
    pub current: LogTail,
    pub previous: LogTail,
}

impl From<AppLogSnapshot> for LogSnapshot {
    fn from(snapshot: AppLogSnapshot) -> Self {
        Self {
            directory: snapshot.directory,
            current: snapshot.current.into(),
            previous: snapshot.previous.into(),
        }
    }
}

/// 原生宿主的 rLive 应用日志；不读取 SDK 或旧版日志。
#[module]
pub struct AppDiagnostics;

#[module]
impl AppDiagnostics {
    /// 记录直播起播阶段的固定分类和相对耗时，不接受房间标识或上游数据。
    pub async fn live_stage(phase: String, elapsed_ms: u64, load_started_at: Option<u64>) {
        let phase = match phase.as_str() {
            "prepare-start" => "房间资料请求开始",
            "room-ready" => "房间资料已返回",
            "relay-ready" => "直播中继已就绪",
            "direct-flv-ready" => "B 站 FLV 直连已就绪",
            "direct-live-flv-ready" => "直播 FLV 直连已就绪",
            "direct-hls-ready" => "直播 HLS 直连已就绪",
            "direct-relay-fallback" => "直播直连切换至同画质中继",
            "douyin-flv-fallback" => "抖音 FLV 直连切换至同画质 HLS",
            "direct-flv-fallback" => "B 站 FLV 直连切换至同画质 HLS",
            "direct-hls-fmp4-ready" => "B 站 fMP4 HLS 直连已就绪",
            "direct-hls-ts-ready" => "B 站 TS HLS 直连已就绪",
            "direct-hls-fallback" => "B 站 HLS 直连切换至同画质中继",
            "player-load-start" => "原生播放器开始加载媒体",
            "player-loaded" => "原生播放器已加载媒体",
            "clock-first" => "原生播放器已报告媒体时钟",
            "clock-advanced" => "原生播放器媒体时钟已推进",
            "clock-stalled" => "原生播放器加载后媒体时钟未推进",
            "hls-startup-timeout" => "HLS 等待媒体时钟推进超时",
            "hls-stall-timeout" => "HLS 播放中媒体时钟停滞超时",
            "hls-reconnect" => "HLS 按当前画质和线路重新取流",
            "request-failed" => "直播起播请求失败",
            "flv-headers" => "FLV 上游响应已返回",
            "flv-first-input" => "FLV 首批数据已送入 FFmpeg",
            "flv-window-ready" => "FLV 完整分片缓冲已就绪",
            _ => return,
        };
        let _ = log_io(move |log| {
            log.live_start_stage(phase, elapsed_ms, load_started_at)
                .map_err(|error| error.to_string())
        })
        .await;
    }

    /// 读取两个日志尾部，缺失文件视为空态。
    pub async fn snapshot() -> Result<LogSnapshot, String> {
        log_io(|log| {
            log.ensure_directory().map_err(|_| "无法打开日志目录。")?;
            Ok(log.snapshot().into())
        })
        .await
    }

    /// 清空本宿主日志并返回最新快照。
    pub async fn clear() -> Result<LogSnapshot, String> {
        log_io(|log| {
            log.clear().map_err(|_| "无法清空日志。")?;
            Ok(log.snapshot().into())
        })
        .await
    }

    /// 在资源管理器中显示日志目录。
    pub async fn reveal() -> Result<(), String> {
        let path = log_io(|log| {
            log.ensure_directory().map_err(|_| "无法打开日志目录。")?;
            Ok(log.directory().to_owned())
        })
        .await?;
        reveal_path(path)
            .await
            .map_err(|_| "无法显示日志目录。".into())
    }

    /// 只接受已知操作类别；绝不保存上游错误原文或用户输入。
    pub async fn report(kind: String) {
        let (target, message) = match kind.as_str() {
            "live-browse" => ("live", "直播列表读取失败"),
            "live-room" => ("live", "直播间信息读取失败"),
            "live-source" => ("live", "直播取流或切换线路失败"),
            "live-render" => ("live", "原生播放器报告直播播放失败"),
            "iptv-playlist" => ("iptv", "IPTV 播放列表读取失败"),
            "iptv-source" => ("iptv", "IPTV 播放连接建立失败"),
            "iptv-render" => ("iptv", "原生播放器报告 IPTV 播放失败"),
            _ => return,
        };
        let _ =
            log_io(move |log| log.warn(target, message).map_err(|error| error.to_string())).await;
    }
}
