use std::collections::HashSet;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use nsh_core::prelude::*;
use rlive_dlna::{DlnaCastStatus, DlnaManager};

use crate::{configured_proxy_route, live::resolve_cast_source, run_network};

const DISCOVERY_TTL: Duration = Duration::from_secs(5 * 60);

struct Discovery {
    at: Instant,
    locations: HashSet<String>,
}

static MANAGER: LazyLock<DlnaManager> = LazyLock::new(DlnaManager::new);
static DISCOVERY: Mutex<Option<Discovery>> = Mutex::new(None);
static CONTROL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(JsObject)]
pub struct LiveCastDevice {
    pub usn: String,
    pub name: String,
    pub location: String,
}

#[derive(JsObject)]
pub struct LiveCastStatus {
    pub device_name: String,
    pub title: String,
}

impl From<DlnaCastStatus> for LiveCastStatus {
    fn from(status: DlnaCastStatus) -> Self {
        Self {
            device_name: status.device_name,
            title: status.title,
        }
    }
}

/// 原生直播间的局域网投屏。
#[module]
pub struct LiveCast;

#[module]
impl LiveCast {
    /// 发现同一局域网内支持 AVTransport 的设备，不建立投屏。
    pub async fn search_devices() -> Result<Vec<LiveCastDevice>, String> {
        run_network(async {
            let devices = MANAGER
                .search_devices()
                .await
                .map_err(|error| error.message)?;
            *DISCOVERY.lock().map_err(|_| "无法读取发现记录")? = Some(Discovery {
                at: Instant::now(),
                locations: devices
                    .iter()
                    .map(|device| device.location.clone())
                    .collect(),
            });
            Ok(devices
                .into_iter()
                .map(|device| LiveCastDevice {
                    usn: device.usn,
                    name: device.name,
                    location: device.location,
                })
                .collect())
        })
        .await
    }

    /// 仅接受本次发现的设备；房间取流和请求头留在 Rust，不使用本机播放器中继。
    pub async fn cast(
        location: String,
        site_id: String,
        room_id: String,
        quality: String,
        source_id: String,
    ) -> Result<LiveCastStatus, String> {
        run_network(async move {
            let _control = CONTROL.lock().await;
            if !DISCOVERY
                .lock()
                .map_err(|_| "无法读取发现记录")?
                .as_ref()
                .is_some_and(|discovery| {
                    discovery.at.elapsed() <= DISCOVERY_TTL
                        && discovery.locations.contains(&location)
                })
            {
                return Err("投屏设备已过期，请重新搜索".into());
            }
            let route = configured_proxy_route().map_err(|error| error.message().to_owned())?;
            let (source, title) =
                resolve_cast_source(&route, &site_id, &room_id, &quality, &source_id).await?;
            MANAGER
                .cast(location, source.url, source.headers, title, &route)
                .await
                .map(LiveCastStatus::from)
                .map_err(|error| error.message)
        })
        .await
    }

    /// 读取当前投屏，不依赖本机房间是否仍在播放。
    pub async fn status() -> Result<Option<LiveCastStatus>, String> {
        run_network(async {
            let _control = CONTROL.lock().await;
            Ok(MANAGER.status().map(LiveCastStatus::from))
        })
        .await
    }

    /// 通知设备停止并释放本机投屏中继。
    pub async fn stop() -> Result<(), String> {
        run_network(async {
            let _control = CONTROL.lock().await;
            MANAGER.stop().await.map_err(|error| error.message)
        })
        .await
    }
}
