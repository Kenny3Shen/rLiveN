use std::sync::Mutex;
use std::time::{Duration, Instant};

use nsh_core::prelude::*;
use rlive_history::HistoryError;
use rlive_lan_sync::qr;

use crate::profile::{ImportedProfileSummary, merge_profile, run_io};
use crate::{account, douyu_checkin, network, qr_package, qr_scanner, store};

const CONFIRM_TIMEOUT: Duration = Duration::from_secs(120);
static TRANSFER: Mutex<Slot> = Mutex::new(Slot { id: 0, state: None });

struct Slot {
    id: u32,
    state: Option<Transfer>,
}

enum Transfer {
    Sending(qr::Session),
    Received(Box<qr_package::Pending>, Instant),
}

fn current() -> std::sync::MutexGuard<'static, Slot> {
    TRANSFER.lock().unwrap_or_else(|error| error.into_inner())
}

fn begin() -> u32 {
    let mut slot = current();
    slot.id = slot.id.wrapping_add(1);
    slot.state = None;
    slot.id
}

fn register(id: u32, transfer: Transfer) -> Result<(), String> {
    let mut slot = current();
    if slot.id != id {
        return Err("迁移会话已被替换。".into());
    }
    slot.state = Some(transfer);
    Ok(())
}

fn discard(id: u32) {
    let mut slot = current();
    if slot.id == id {
        slot.state = None;
    }
}

fn migration_error(message: String) -> HistoryError {
    HistoryError::new("profile_migration_error", message)
}

pub(crate) fn snapshot(include_cookies: bool) -> rlive_history::Result<Vec<u8>> {
    store::read(None, |connection| {
        qr_package::snapshot(connection, include_cookies).map_err(migration_error)
    })
}

async fn preview(id: u32, bytes: Vec<u8>) -> Result<ProfileQrPreview, String> {
    let pending = run_io(move || qr_package::decode(&bytes).map_err(migration_error)).await?;
    let cookie_sites = pending.cookie_sites();
    let runtime = network::runtime()?;
    register(id, Transfer::Received(Box::new(pending), Instant::now()))?;
    runtime.spawn(async move {
        tokio::time::sleep(CONFIRM_TIMEOUT).await;
        discard(id);
    });
    Ok(ProfileQrPreview { id, cookie_sites })
}

#[derive(JsObject)]
pub struct ProfileQrImage {
    pub id: u32,
    pub image_src: String,
}

#[derive(JsObject)]
pub struct ProfileQrPreview {
    pub id: u32,
    pub cookie_sites: Vec<String>,
}

/// 管理扫码与手动配对的加密迁移，不向界面提供登录内容。
#[module]
pub struct ProfileQr;

#[module]
impl ProfileQr {
    /// 按本次选择建立加密传输，二维码最多有效两分钟。
    pub async fn start(include_cookies: bool) -> Result<ProfileQrImage, String> {
        let id = begin();
        let (session, image_src) = run_io(move || {
            let payload = snapshot(include_cookies)?;
            let session = qr::start(payload).map_err(migration_error)?;
            let image = account::qr_png(session.ticket()).map_err(migration_error)?;
            Ok((session, account::png_src(&image)))
        })
        .await?;
        register(id, Transfer::Sending(session))?;
        Ok(ProfileQrImage { id, image_src })
    }

    /// 查询发送进度；发送结束后释放配对信息。
    pub fn status(id: u32) -> String {
        let mut slot = current();
        let status = match slot.state.as_ref() {
            Some(Transfer::Sending(session)) if slot.id == id => session.status(),
            _ => return "expired".into(),
        };
        if !matches!(status, "waiting" | "sending") {
            slot.state = None;
        }
        status.into()
    }

    /// 打开相机，在内存中接收并校验配置。取消扫码返回空值。
    pub async fn scan() -> Result<Option<ProfileQrPreview>, String> {
        let id = begin();
        let Some(ticket) = qr_scanner::scan().await? else {
            return Ok(None);
        };
        let bytes = network::run_network(async move { qr::receive(&ticket).await }).await?;
        preview(id, bytes).await.map(Some)
    }

    /// 按加密配对码接收局域网配置，先预览，确认后才写入本机。
    pub async fn receive_lan(address: String, code: String) -> Result<ProfileQrPreview, String> {
        let id = begin();
        let bytes =
            network::run_network(async move { qr::receive_manual(&address, &code).await }).await?;
        preview(id, bytes).await
    }

    /// 仅在本机确认后合并已校验的配置，可选更新对应平台的 Web 登录。
    pub async fn confirm(id: u32, include_cookies: bool) -> Result<ImportedProfileSummary, String> {
        let pending = {
            let mut slot = current();
            let owner = slot.id;
            slot.state
                .take_if(|state| owner == id && matches!(state, Transfer::Received(..)))
        };
        let Some(Transfer::Received(package, received)) = pending else {
            return Err("配置已失效，请重新接收。".into());
        };
        if received.elapsed() >= CONFIRM_TIMEOUT {
            return Err("配置已失效，请重新接收。".into());
        }
        let wake = include_cookies && package.cookie_sites().iter().any(|site| site == "douyu");
        let summary = run_io(move || {
            merge_profile(move |connection| {
                package
                    .apply(connection, include_cookies)
                    .map_err(migration_error)
            })
        })
        .await?;
        if wake {
            douyu_checkin::wake();
        }
        Ok(summary)
    }

    /// 关闭对应的发送会话或丢弃尚未确认的配置。
    pub fn cancel(id: u32) {
        discard(id);
    }
}
