use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::header::{CONTENT_RANGE, RANGE};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::watch;

use crate::DownloadError;
use crate::manager::DownloadManager;

const TRACK_ATTEMPTS: u32 = 3;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(500);
const RETRY_DELAY: Duration = Duration::from_millis(300);

pub(crate) enum TransferError {
    Paused,
    Failed(DownloadError),
}

pub(crate) struct TrackTransfer<'a> {
    pub manager: &'a Arc<DownloadManager>,
    pub item_id: &'a str,
    pub generation: u64,
    pub client: &'a reqwest::Client,
    pub headers: &'a reqwest::header::HeaderMap,
    pub urls: &'a [String],
    pub init: &'a [u8],
    pub total: Option<u64>,
    pub part: &'a Path,
    /// 已完成轨的累计字节，用于整体进度。
    pub progress_base: u64,
    /// DASH 的整体字节数；渐进式源未知时为 `None`。
    pub progress_total: Option<u64>,
    pub cancel: &'a watch::Receiver<bool>,
}

pub(crate) async fn download_track(task: &TrackTransfer<'_>) -> Result<u64, TransferError> {
    let mut last_error = None;
    for attempt in 0..TRACK_ATTEMPTS {
        if *task.cancel.borrow() {
            return Err(TransferError::Paused);
        }
        match download_track_once(task).await {
            Ok(bytes) => return Ok(bytes),
            Err(TransferError::Paused) => return Err(TransferError::Paused),
            Err(TransferError::Failed(error)) => {
                if *task.cancel.borrow() {
                    return Err(TransferError::Paused);
                }
                last_error = Some(error);
                if attempt + 1 < TRACK_ATTEMPTS && !wait_retry(task.cancel).await {
                    return Err(TransferError::Paused);
                }
            }
        }
    }
    Err(TransferError::Failed(last_error.unwrap_or_else(|| {
        DownloadError::new("download_failed", "下载失败")
    })))
}

async fn wait_retry(cancel: &watch::Receiver<bool>) -> bool {
    if *cancel.borrow() {
        return false;
    }
    let mut cancellation = cancel.clone();
    tokio::select! {
        biased;
        _ = cancellation.changed() => false,
        _ = tokio::time::sleep(RETRY_DELAY) => !*cancel.borrow(),
    }
}

async fn download_track_once(task: &TrackTransfer<'_>) -> Result<u64, TransferError> {
    if task.urls.is_empty() {
        return Err(failed("没有可用的媒体地址"));
    }
    if task.init.len() as u64 > task.total.unwrap_or(u64::MAX) {
        return Err(failed("媒体初始化段长度无效"));
    }
    let mut total = task.total;
    let mut current = file_len(task.part).await;
    if total.is_some_and(|total| current > total) {
        remove_file(task.part).await?;
        current = 0;
    }
    if current > 0 && !prefix_matches(task.part, task.init).await? {
        remove_file(task.part).await?;
        current = 0;
    }
    if current < task.init.len() as u64 {
        remove_file(task.part).await?;
        current = 0;
    }
    let mut file = if current == 0 {
        let mut file = tokio::fs::File::create(task.part)
            .await
            .map_err(|_| io_error("创建下载临时文件失败"))?;
        if !task.init.is_empty() {
            file.write_all(task.init)
                .await
                .map_err(|_| io_error("写入媒体初始化段失败"))?;
            current = task.init.len() as u64;
        }
        file
    } else {
        tokio::fs::OpenOptions::new()
            .append(true)
            .open(task.part)
            .await
            .map_err(|_| io_error("打开下载临时文件失败"))?
    };
    if total.is_some_and(|total| current >= total) {
        return Ok(current);
    }

    let mut last_error = DownloadError::new("download_failed", "下载失败");
    for url in task.urls {
        if *task.cancel.borrow() {
            let _ = file.flush().await;
            return Err(TransferError::Paused);
        }
        let range = match total {
            Some(total) if total > 0 => format!("bytes={current}-{}", total - 1),
            _ => format!("bytes={current}-"),
        };
        let mut request = task.client.get(url).header(RANGE, range);
        for (name, value) in task.headers {
            request = request.header(name, value);
        }
        let response = match request.send().await {
            Ok(response) => response,
            Err(error) => {
                last_error = network_error(&error);
                continue;
            }
        };
        let status = response.status().as_u16();
        if status == 416 {
            if let Some(server_total) = response_total_from_range(&response) {
                if current >= server_total {
                    return Ok(current);
                }
                total = Some(server_total);
            }
            last_error = DownloadError::new(
                "download_http_error",
                format!("媒体服务器返回 HTTP {status}"),
            )
            .retryable();
            continue;
        }
        if status != 200 && status != 206 {
            last_error = DownloadError::new(
                "download_http_error",
                format!("媒体服务器返回 HTTP {status}"),
            )
            .retryable();
            continue;
        }
        if status == 200 && current > 0 {
            // CDN 忽略了 Range：响应是完整文件，已写入的字节必须丢弃。
            drop(file);
            remove_file(task.part).await?;
            file = tokio::fs::File::create(task.part)
                .await
                .map_err(|_| io_error("重置下载临时文件失败"))?;
            current = 0;
        }
        if total.is_none() {
            total = response_total(&response, status, current);
        }
        let expected = response.content_length();
        let mut written = 0_u64;
        let mut last_emit = std::time::Instant::now() - PROGRESS_INTERVAL;
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            if *task.cancel.borrow() {
                let _ = file.flush().await;
                return Err(TransferError::Paused);
            }
            let chunk = chunk.map_err(|error| TransferError::Failed(network_error(&error)))?;
            file.write_all(&chunk)
                .await
                .map_err(|_| io_error("写入下载文件失败"))?;
            let length = chunk.len() as u64;
            current = current.saturating_add(length);
            written = written.saturating_add(length);
            if total.is_some_and(|total| current > total) {
                return Err(failed("下载字节超出分片表声明的长度"));
            }
            if last_emit.elapsed() >= PROGRESS_INTERVAL {
                report(task, current, total);
                last_emit = std::time::Instant::now();
            }
        }
        file.flush()
            .await
            .map_err(|_| io_error("刷新下载文件失败"))?;
        report(task, current, total);
        if total.is_none() {
            total = Some(current);
        }
        if total.is_some_and(|total| current >= total) {
            return Ok(current);
        }
        if expected.is_some_and(|expected| written < expected) {
            last_error = DownloadError::new("download_incomplete", "下载连接提前结束").retryable();
            continue;
        }
        last_error = DownloadError::new(
            "download_incomplete",
            format!("下载不完整：{current}/{} 字节", total.unwrap_or_default()),
        )
        .retryable();
    }
    Err(TransferError::Failed(last_error))
}

fn report(task: &TrackTransfer<'_>, current: u64, total: Option<u64>) {
    let downloaded = task.progress_base.saturating_add(current);
    // 总字节未知时保留 0，让界面只显示已下载量，而不是伪造 100%。
    let total = task.progress_total.or(total).unwrap_or(0);
    task.manager
        .report_progress(task.item_id, task.generation, downloaded, total);
}

async fn prefix_matches(path: &Path, init: &[u8]) -> Result<bool, TransferError> {
    if init.is_empty() {
        return Ok(true);
    }
    let mut file = match tokio::fs::File::open(path).await {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(_) => return Err(io_error("读取下载临时文件失败")),
    };
    let mut prefix = vec![0_u8; init.len()];
    match file.read_exact(&mut prefix).await {
        Ok(_) => Ok(prefix == init),
        Err(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => Ok(false),
        Err(_) => Err(io_error("读取下载临时文件失败")),
    }
}

async fn file_len(path: &Path) -> u64 {
    tokio::fs::metadata(path)
        .await
        .map(|metadata| metadata.len())
        .unwrap_or(0)
}

async fn remove_file(path: &Path) -> Result<(), TransferError> {
    match tokio::fs::remove_file(path).await {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(io_error("清理下载临时文件失败")),
    }
}

fn response_total(response: &reqwest::Response, status: u16, current: u64) -> Option<u64> {
    if status == 206 {
        if let Some(total) = response_total_from_range(response) {
            return Some(total);
        }
    }
    response.content_length().map(|length| current + length)
}

fn response_total_from_range(response: &reqwest::Response) -> Option<u64> {
    response
        .headers()
        .get(CONTENT_RANGE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.rsplit_once('/'))
        .and_then(|(_, total)| total.trim().parse::<u64>().ok())
}

fn failed(message: impl Into<String>) -> TransferError {
    TransferError::Failed(DownloadError::new("download_failed", message))
}

fn io_error(message: &str) -> TransferError {
    TransferError::Failed(DownloadError::new("download_io_error", message))
}

fn network_error(error: &reqwest::Error) -> DownloadError {
    let message = if error.is_timeout() {
        "媒体请求超时"
    } else if error.is_connect() {
        "无法连接媒体服务器"
    } else {
        "媒体下载请求失败"
    };
    DownloadError::new("download_network_error", message).retryable()
}
