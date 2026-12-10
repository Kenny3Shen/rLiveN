use std::collections::BTreeSet;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use reqwest::{Client, Url};
use rlive_stream_proxy::MediaRelay;
use tokio::net::TcpStream;
use tokio::time::{Instant, sleep, timeout};

const CLOSE_TIMEOUT: Duration = Duration::from_secs(90);
const LISTENER_TIMEOUT: Duration = Duration::from_secs(15);
const RESOURCE_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Clone)]
struct EventLog {
    file: Arc<Mutex<File>>,
}

impl EventLog {
    fn open(path: &Path) -> Result<Self, String> {
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|_| "无法打开 FLV 验收事件日志".to_string())?;
        Ok(Self {
            file: Arc::new(Mutex::new(file)),
        })
    }

    fn write(&self, event: &str, fields: &[(&str, String)]) {
        let mut line = format!(
            "{{\"event\":\"{}\",\"atMs\":{}",
            json_escape(event),
            now_ms()
        );
        for (name, value) in fields {
            line.push_str(&format!(
                ",\"{}\":\"{}\"",
                json_escape(name),
                json_escape(value)
            ));
        }
        line.push_str("}\n");
        let mut file = self
            .file
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let _ = file.write_all(line.as_bytes());
        let _ = file.flush();
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let event_path = match required_path("RLIVE_FLV_EVENT_LOG") {
        Ok(path) => path,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    let events = match EventLog::open(&event_path) {
        Ok(events) => events,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    if let Err(error) = run(events.clone()).await {
        events.write("driver_error", &[("message", error.clone())]);
        eprintln!("{error}");
        process::exit(1);
    }
}

async fn run(events: EventLog) -> Result<(), String> {
    let source_a = required_url("RLIVE_FLV_SOURCE_A")?;
    let source_b = required_url("RLIVE_FLV_SOURCE_B")?;
    let ready_file = required_path("RLIVE_FLV_READY_FILE")?;
    let close_file = required_path("RLIVE_FLV_CLOSE_FILE")?;
    let started = Instant::now();
    let temp_before = flv_temp_dirs();

    events.write("driver_started", &[("pid", process::id().to_string())]);

    let client = Client::builder()
        .no_proxy()
        .build()
        .map_err(|_| "无法创建本机 HTTP 客户端".to_string())?;
    let relay = MediaRelay::default();
    let refreshes = Arc::new(AtomicU64::new(0));
    let refresh_events = events.clone();
    let refresh_source = source_b;
    let refresh_counter = refreshes.clone();
    let refresh = move || {
        refresh_counter.fetch_add(1, Ordering::SeqCst);
        refresh_events.write("refresh_requested", &[]);
        let url = refresh_source.clone();
        async move { Ok::<Url, String>(url) }
    };

    let playback_url = match relay.open_flv(client, source_a, refresh).await {
        Ok(url) => url,
        Err(error) => {
            events.write(
                "relay_open_failed",
                &[
                    ("message", error.clone()),
                    ("elapsedMs", started.elapsed().as_millis().to_string()),
                ],
            );
            return Err(error);
        }
    };
    let playback = Url::parse(&playback_url).map_err(|_| "中继返回了无效地址".to_string())?;
    let opened_temp_dirs = new_temp_dirs(&temp_before);
    events.write(
        "relay_opened",
        &[
            ("elapsedMs", started.elapsed().as_millis().to_string()),
            ("tempDirs", opened_temp_dirs.len().to_string()),
        ],
    );

    if let Err(error) = write_ready(&ready_file, &playback_url) {
        relay.close(&playback_url);
        return Err(error);
    }
    events.write("ready_written", &[]);

    let close_requested = wait_for_close(&close_file).await;
    events.write(
        "close_requested",
        &[("manualSignal", close_requested.to_string())],
    );
    relay.close(&playback_url);

    let listener_attempts = wait_listener_closed(&playback).await?;
    events.write(
        "listener_closed",
        &[("attempts", listener_attempts.to_string())],
    );

    let remaining_temp_dirs = wait_temp_dirs_removed(&temp_before, &opened_temp_dirs).await;
    events.write(
        "resources_released",
        &[
            ("tempDirsBefore", temp_before.len().to_string()),
            ("tempDirsOpened", opened_temp_dirs.len().to_string()),
            ("tempDirsRemaining", remaining_temp_dirs.len().to_string()),
            (
                "released",
                (remaining_temp_dirs.is_empty() && listener_attempts > 0).to_string(),
            ),
        ],
    );
    events.write(
        "close_complete",
        &[
            ("refreshCount", refreshes.load(Ordering::SeqCst).to_string()),
            ("elapsedMs", started.elapsed().as_millis().to_string()),
        ],
    );

    if !remaining_temp_dirs.is_empty() {
        return Err("FLV 中继临时目录未释放".into());
    }
    Ok(())
}

fn required_path(name: &str) -> Result<PathBuf, String> {
    let value = std::env::var_os(name).ok_or_else(|| format!("缺少环境变量 {name}"))?;
    let path = PathBuf::from(value);
    if path.as_os_str().is_empty() {
        return Err(format!("环境变量 {name} 为空"));
    }
    Ok(path)
}

fn required_url(name: &str) -> Result<Url, String> {
    let value = std::env::var(name).map_err(|_| format!("缺少环境变量 {name}"))?;
    let url = Url::parse(&value).map_err(|_| format!("环境变量 {name} 不是有效地址"))?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(format!("环境变量 {name} 必须是 HTTP(S) 地址"));
    }
    Ok(url)
}

async fn wait_for_close(path: &Path) -> bool {
    let deadline = Instant::now() + CLOSE_TIMEOUT;
    while Instant::now() < deadline {
        if path.is_file() {
            return true;
        }
        sleep(Duration::from_millis(100)).await;
    }
    false
}

async fn wait_listener_closed(url: &Url) -> Result<u32, String> {
    let host = url.host_str().ok_or("中继地址缺少主机")?;
    let port = url.port_or_known_default().ok_or("中继地址缺少端口")?;
    let address = format!("{host}:{port}");
    let deadline = Instant::now() + LISTENER_TIMEOUT;
    let mut attempts = 0_u32;
    while Instant::now() < deadline {
        attempts = attempts.saturating_add(1);
        match timeout(Duration::from_millis(500), TcpStream::connect(&address)).await {
            Ok(Ok(_)) => sleep(Duration::from_millis(100)).await,
            _ => return Ok(attempts),
        }
    }
    Err("关闭后本机直播中继仍在监听".into())
}

async fn wait_temp_dirs_removed(
    before: &BTreeSet<PathBuf>,
    opened: &BTreeSet<PathBuf>,
) -> BTreeSet<PathBuf> {
    let deadline = Instant::now() + RESOURCE_TIMEOUT;
    loop {
        let remaining = new_temp_dirs(before)
            .intersection(opened)
            .cloned()
            .collect::<BTreeSet<_>>();
        if remaining.is_empty() || Instant::now() >= deadline {
            return remaining;
        }
        sleep(Duration::from_millis(100)).await;
    }
}

fn new_temp_dirs(before: &BTreeSet<PathBuf>) -> BTreeSet<PathBuf> {
    flv_temp_dirs()
        .difference(before)
        .cloned()
        .collect::<BTreeSet<_>>()
}

fn flv_temp_dirs() -> BTreeSet<PathBuf> {
    let Ok(entries) = fs::read_dir(std::env::temp_dir()) else {
        return BTreeSet::new();
    };
    entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            (name.starts_with("rlive-flv-") && entry.path().is_dir()).then(|| entry.path())
        })
        .collect()
}

fn write_ready(path: &Path, playback_url: &str) -> Result<(), String> {
    let mut temporary = path.as_os_str().to_os_string();
    temporary.push(".tmp");
    let temporary = PathBuf::from(temporary);
    let body = format!(
        "{{\"playbackUrl\":\"{}\",\"openedAtMs\":{}}}\n",
        json_escape(playback_url),
        now_ms()
    );
    fs::write(&temporary, body).map_err(|_| "无法写入 FLV 中继就绪文件".to_string())?;
    if path.exists() {
        fs::remove_file(path).map_err(|_| "无法替换 FLV 中继就绪文件".to_string())?;
    }
    fs::rename(&temporary, path).map_err(|_| "无法发布 FLV 中继就绪文件".to_string())
}

fn json_escape(value: &str) -> String {
    let mut output = String::with_capacity(value.len());
    for character in value.chars() {
        match character {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            character if character.is_control() => {
                output.push_str(&format!("\\u{:04x}", character as u32));
            }
            character => output.push(character),
        }
    }
    output
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}
