use std::fs::File;
use std::io::{Cursor, ErrorKind, Read, Write};
use std::path::Path;
use std::sync::LazyLock;

use nsh_core::element::{pick_paths, pick_save_path};
use nsh_core::file_dialog::{FileFilter, OpenDialog, SaveDialog};
use nsh_core::prelude::*;
use rlive_history::{HistoryError, Result as StoreResult};
use rlive_lan_sync::{LanSyncManager, LanSyncSessionInfo, LanSyncSessionState, receive_profile};
use rlive_profile::{MAX_PROFILE_BYTES, ProfileError, ProfileImportResult};
use rlive_settings::site::LIVE_SITE_IDS;

use crate::{follow, network::run_network, qr_transfer, store};

static LAN_SYNC: LazyLock<LanSyncManager> = LazyLock::new(LanSyncManager::new);

#[derive(Clone, JsObject)]
pub struct LanSyncSession {
    pub addresses: Vec<String>,
    pub code: String,
    pub expires_at: i64,
    pub status: String,
}

impl From<LanSyncSessionInfo> for LanSyncSession {
    fn from(info: LanSyncSessionInfo) -> Self {
        Self {
            addresses: info.addresses,
            code: info.code,
            expires_at: info.expires_at,
            status: match info.status {
                LanSyncSessionState::Waiting => "waiting",
                LanSyncSessionState::Completed => "completed",
                LanSyncSessionState::Expired => "expired",
                LanSyncSessionState::Locked => "locked",
                LanSyncSessionState::Stopped => "stopped",
            }
            .into(),
        }
    }
}

#[derive(Debug, Clone, JsObject)]
pub struct ImportedProfileSummary {
    pub follows: u32,
    pub video_follows: u32,
    pub video_follow_groups: u32,
    pub iptv_favorites: u32,
    pub iptv_favorite_groups: u32,
    pub tags: u32,
    pub history: u32,
}

impl From<ProfileImportResult> for ImportedProfileSummary {
    fn from(imported: ProfileImportResult) -> Self {
        Self {
            follows: imported.follows as u32,
            video_follows: imported.video_follows as u32,
            video_follow_groups: imported.video_follow_groups as u32,
            iptv_favorites: imported.iptv_favorites as u32,
            iptv_favorite_groups: imported.iptv_favorite_groups as u32,
            tags: imported.tags as u32,
            history: imported.history as u32,
        }
    }
}

/// 本机配置档案的文件与局域网入口。
#[module]
pub struct Profile;

#[module]
impl Profile {
    /// 用系统文件对话框保存 rLive 配置档案，返回是否保存。
    pub async fn export_archive() -> Result<bool, String> {
        let picker = SaveDialog::new()
            .title("导出 rLive 配置档案")
            .file_name("rlive-profile.json")
            .filter(profile_filter());
        let Some(path) = pick_save_path(picker)
            .await
            .map_err(|_| "无法打开系统保存对话框。".to_owned())?
        else {
            return Ok(false);
        };
        run_io(move || export_to_file(&path)).await?;
        Ok(true)
    }

    /// 选择并事务合并旧版可读的配置档案，取消时不写入数据库。
    pub async fn import_archive() -> Result<Option<ImportedProfileSummary>, String> {
        let picker = OpenDialog::files()
            .title("导入 rLive 配置档案")
            .filter(profile_filter());
        let Some(path) = pick_paths(picker)
            .await
            .map_err(|_| "无法打开系统文件对话框。".to_owned())?
            .and_then(|paths| paths.into_iter().next())
        else {
            return Ok(None);
        };
        run_io(move || {
            let file = File::open(path).map_err(|_| file_error("无法读取所选配置档案。"))?;
            import_profile(file)
        })
        .await
        .map(Some)
    }

    /// 包含网页登录时只允许加密配对，不回退到普通档案通道。
    pub async fn start_lan_sync(include_cookies: bool) -> Result<LanSyncSession, String> {
        if include_cookies {
            return run_io(|| {
                LAN_SYNC
                    .start_secure(qr_transfer::snapshot(true)?)
                    .map(LanSyncSession::from)
                    .map_err(|error| file_error(error.message()))
            })
            .await;
        }
        let data = run_io(snapshot_profile).await?;
        run_network(async move {
            LAN_SYNC
                .start(data)
                .await
                .map(LanSyncSession::from)
                .map_err(|error| error.message().to_owned())
        })
        .await
    }

    /// 读取当前发送会话；没有会话时返回空值。
    pub async fn lan_sync_status() -> Result<Option<LanSyncSession>, String> {
        LAN_SYNC
            .status()
            .map(|info| info.map(LanSyncSession::from))
            .map_err(|error| error.message().to_owned())
    }

    /// 关闭当前发送会话。
    pub async fn stop_lan_sync() {
        LAN_SYNC.stop();
    }

    /// 先接收完整档案，再用文件导入的同一边界提交。
    pub async fn receive_lan_sync(
        address: String,
        code: String,
    ) -> Result<ImportedProfileSummary, String> {
        let bytes = run_network(async move {
            receive_profile(&address, &code)
                .await
                .map_err(|error| error.message().to_owned())
        })
        .await?;
        run_io(move || import_profile(Cursor::new(bytes))).await
    }
}

fn profile_filter() -> FileFilter {
    FileFilter::new("rLive 配置档案", ["json"])
}

pub(crate) async fn run_io<T: Send + 'static>(
    operation: impl FnOnce() -> StoreResult<T> + Send + 'static,
) -> Result<T, String> {
    blocking(operation)
        .await
        .map_err(|_| "配置档案任务未完成，请重试。".to_owned())?
        .map_err(|error| error.message().to_owned())
}

fn snapshot_profile() -> StoreResult<String> {
    store::read(None, |connection| {
        let snapshot = connection
            .unchecked_transaction()
            .map_err(|_| file_error("无法读取本机配置档案数据。"))?;
        let package =
            rlive_profile::export_package(&snapshot, &LIVE_SITE_IDS).map_err(profile_error)?;
        snapshot
            .commit()
            .map_err(|_| file_error("无法读取本机配置档案数据。"))?;
        rlive_profile::encode_package(&package).map_err(profile_error)
    })
}

fn export_to_file(path: &Path) -> StoreResult<()> {
    if !profile_filter().matches(path) {
        return Err(file_error("请选择以 .json 结尾的配置档案。"));
    }
    let data = snapshot_profile()?;
    if data.len() as u64 > MAX_PROFILE_BYTES {
        return Err(file_error("配置档案超过 16 MiB，无法导出为可导入的档案。"));
    }

    let replacing = destination_exists(path)?;
    let directory = path.parent().ok_or_else(|| file_error("保存位置无效。"))?;
    let mut temporary = tempfile::NamedTempFile::new_in(directory)
        .map_err(|_| file_error("无法在所选位置创建档案，请检查写入权限。"))?;
    temporary
        .write_all(data.as_bytes())
        .and_then(|()| temporary.as_file().sync_all())
        .map_err(|_| file_error("无法写入配置档案，请检查磁盘空间和权限。"))?;
    let saved = if replacing {
        temporary.persist(path)
    } else {
        temporary.persist_noclobber(path)
    };
    saved.map_err(|_| file_error("无法保存配置档案，请重试或选择其他位置。"))?;
    Ok(())
}

fn destination_exists(path: &Path) -> StoreResult<bool> {
    const SQLITE_HEADER: &[u8; 16] = b"SQLite format 3\0";
    let mut existing = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(false),
        Err(_) => return Err(file_error("无法检查所选文件，请选择其他位置。")),
    };
    let mut header = [0; SQLITE_HEADER.len()];
    match existing.read_exact(&mut header) {
        Ok(()) if &header == SQLITE_HEADER => Err(file_error("不能用配置档案覆盖 SQLite 数据库。")),
        Ok(()) => Ok(true),
        Err(error) if error.kind() == ErrorKind::UnexpectedEof => Ok(true),
        Err(_) => Err(file_error("无法检查所选文件，请选择其他位置。")),
    }
}

fn import_profile(reader: impl Read) -> StoreResult<ImportedProfileSummary> {
    let package = rlive_profile::decode_package_reader(reader).map_err(profile_error)?;
    merge_profile(move |connection| {
        rlive_profile::merge_into_db(connection, &package, &LIVE_SITE_IDS).map_err(profile_error)
    })
}

pub(crate) fn merge_profile(
    merge: impl FnOnce(&mut rusqlite::Connection) -> StoreResult<ProfileImportResult>,
) -> StoreResult<ImportedProfileSummary> {
    store::write_or_create(|connection| {
        let _tracker = follow::lock_tracker_sync();
        follow::follow_notifications()
            .reset_all()
            .map_err(|error| HistoryError::new(error.code(), error.message()))?;
        merge(connection).map(ImportedProfileSummary::from)
    })
}

fn file_error(message: &str) -> HistoryError {
    HistoryError::new("profile_io_error", message)
}

fn profile_error(error: ProfileError) -> HistoryError {
    let message = match error.code() {
        "profile_too_large" => "配置档案超过 16 MiB。",
        "profile_version_unsupported" => "此版本不支持该配置档案版本。",
        "profile_decode_error" | "profile_schema_invalid" => "内容不是有效的 rLive 配置档案。",
        "profile_io_error" => "无法读取配置档案。",
        "profile_encode_error" | "profile_security" => "无法生成可移植的 rLive 配置档案。",
        "settings_schema_unsupported" => "本机设置格式不受支持，未改动数据库。",
        _ => "无法处理档案数据，请检查本机数据库与档案内容。",
    };
    HistoryError::new(error.code(), message)
}
