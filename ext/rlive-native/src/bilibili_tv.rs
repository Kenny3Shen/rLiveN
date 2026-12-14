use nsh_core::prelude::*;
use rlive_account::{
    AccountStatus,
    bilibili_app::{self, AppAuth, AppCredential, AppQrPoll},
};
use rlive_history::Result as StoreResult;
use rlive_live::models::live::RoomListPage;
use rlive_settings::proxy::ProxyRoute;

use crate::account::{WebAccountQr, account_error, qr_png};
use crate::{run, run_network, settings, store};

const AUTH_REQUIRED: &str = "bilibili_app_auth_required";

#[derive(JsObject)]
pub struct BilibiliTvProfile {
    pub status: String,
    pub has_token: bool,
    pub mid: Option<String>,
    pub expires_at: Option<i64>,
}

impl BilibiliTvProfile {
    fn new(status: AccountStatus, credential: Option<&AppCredential>) -> Self {
        Self {
            status: status.as_str().into(),
            has_token: status != AccountStatus::None,
            mid: credential.map(|credential| credential.mid.clone()),
            expires_at: credential.map(|credential| credential.expires_at),
        }
    }
}

#[module]
/// 管理 B 站扫码登录和 App 推荐授权。
pub struct BilibiliTv;

#[module]
impl BilibiliTv {
    /// 检查授权并在需要时续期，只返回身份和期限摘要。
    pub async fn get_profile() -> Result<BilibiliTvProfile, String> {
        let (credential, route) = match run(read_saved).await? {
            SavedAuthorization::Absent => {
                return Ok(BilibiliTvProfile::new(AccountStatus::None, None));
            }
            SavedAuthorization::Invalid => {
                return Ok(BilibiliTvProfile::new(AccountStatus::Expired, None));
            }
            SavedAuthorization::Present(credential, route) => (credential, route),
        };
        let source = credential.clone();
        let authorization =
            run_network(async move { Ok(bilibili_app::authorize(source, &route).await) }).await?;
        let (status, reported) = match authorization {
            Ok(authorization) => {
                let mut resolved = authorization.credential;
                if let Some(expires_at) = authorization.expires_at {
                    resolved.expires_at = expires_at;
                }
                if authorization.renewed || resolved.expires_at != credential.expires_at {
                    let saved = save_replacement(credential.clone(), resolved.clone()).await;
                    if matches!(saved, Ok(false)) || authorization.renewed && saved.is_err() {
                        return Ok(BilibiliTvProfile::new(
                            AccountStatus::Unknown,
                            Some(&credential),
                        ));
                    }
                }
                (AccountStatus::Valid, resolved)
            }
            Err(error) if error.code == AUTH_REQUIRED => (AccountStatus::Expired, credential),
            Err(_) => (AccountStatus::Unknown, credential),
        };
        Ok(BilibiliTvProfile::new(status, Some(&reported)))
    }

    /// 创建扫码会话，返回二维码图片和本机句柄。
    pub async fn start_qr() -> Result<WebAccountQr, String> {
        let route = run(settings::configured_proxy_route).await?;
        run_network(async move {
            let session = bilibili_app::start(&route)
                .await
                .map_err(|error| error.to_string())?;
            match qr_png(&session.qr_code_url) {
                Ok(image) => Ok(WebAccountQr::from_png(session.qr_key, &image)),
                Err(error) => {
                    let _ = bilibili_app::cancel(&session.qr_key);
                    Err(error)
                }
            }
        })
        .await
    }

    /// 查看扫码状态；手机确认后先暂存授权，不写数据库。
    pub async fn poll_qr(handle: String) -> Result<String, String> {
        let route = run(settings::configured_proxy_route).await?;
        run_network(async move {
            let poll = bilibili_app::poll(&handle, &route)
                .await
                .map_err(|error| error.to_string())?;
            Ok(match poll {
                AppQrPoll::Pending => "pending",
                AppQrPoll::Scanned => "scanned",
                AppQrPoll::Expired => "expired",
                AppQrPoll::Success(_) => "confirmed",
            }
            .into())
        })
        .await
    }

    /// 保存本次扫码授权，返回是否同时保存了 Web 登录。
    pub async fn commit_qr(handle: String) -> Result<bool, String> {
        run(move || {
            store::write_or_create(|connection| {
                bilibili_app::commit_qr(connection, &handle).map_err(account_error)
            })
        })
        .await
    }

    /// 取消扫码，不改动已保存的账号。
    pub async fn cancel_qr(handle: String) -> Result<(), String> {
        run(move || bilibili_app::cancel(&handle).map_err(account_error)).await
    }

    /// 同时移除本机 App 和 Web 登录。
    pub async fn clear() -> Result<(), String> {
        run(|| {
            store::write(None, |connection| {
                bilibili_app::clear_account(connection).map_err(account_error)
            })
        })
        .await
    }
}

enum SavedAuthorization {
    Absent,
    Invalid,
    Present(AppCredential, ProxyRoute),
}

fn read_saved() -> StoreResult<SavedAuthorization> {
    match store::read(None, |connection| {
        let snapshot = connection.unchecked_transaction()?;
        if !snapshot.table_exists(Some("main"), "bilibili_app_auth")? {
            return Ok(SavedAuthorization::Absent);
        }
        match bilibili_app::load(&snapshot) {
            Ok(Some(credential)) => Ok(SavedAuthorization::Present(
                credential,
                settings::read_proxy_route(&snapshot)?,
            )),
            Ok(None) => Ok(SavedAuthorization::Absent),
            Err(error) if error.code == AUTH_REQUIRED => Ok(SavedAuthorization::Invalid),
            Err(error) => Err(account_error(error)),
        }
    }) {
        Err(error) if error.code() == "history_database_missing" => Ok(SavedAuthorization::Absent),
        result => result,
    }
}

async fn save_replacement(original: AppCredential, next: AppCredential) -> Result<bool, String> {
    run(move || {
        store::write(None, |connection| {
            bilibili_app::save_if_current(connection, &original, &next).map_err(account_error)
        })
    })
    .await
}

pub(crate) async fn video_authorization() -> Result<Option<AppAuth>, String> {
    let (credential, route) = match run(read_saved).await? {
        SavedAuthorization::Absent => return Ok(None),
        SavedAuthorization::Invalid => return Err("B 站 App 授权已失效，请重新扫码登录。".into()),
        SavedAuthorization::Present(credential, route) => (credential, route),
    };
    let source = credential.clone();
    let mut auth = run_network(async move {
        AppAuth::new(source, &route)
            .await
            .map_err(|error| error.to_string())
    })
    .await?;
    if let Some(renewed) = auth.take_renewed()
        && !save_replacement(credential, renewed).await?
    {
        return Err("B 站登录已变更，请刷新推荐。".into());
    }
    Ok(Some(auth))
}

pub(crate) async fn live_recommendations(page: u32) -> Option<RoomListPage> {
    let auth = video_authorization().await.ok()??;
    run_network(async move {
        auth.recommend_live_rooms(page)
            .await
            .map_err(|error| error.to_string())
    })
    .await
    .ok()
}
