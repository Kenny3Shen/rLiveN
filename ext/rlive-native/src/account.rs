use base64::{Engine as _, engine::general_purpose::STANDARD};
use nsh_core::prelude::*;
use qrcode::{Color, QrCode};
use rlive_account::{AccountProfile, qr::QrLoginPoll};
use rlive_history::HistoryError;
use rlive_live::{error::AppError, models::live::SiteId};
use rlive_settings::model::AppSettings;
use rusqlite::Connection;

use crate::{douyu_checkin, run, run_network, settings, store};

#[derive(JsObject)]
pub struct WebAccountProfile {
    pub username: Option<String>,
    pub has_cookie: bool,
    pub status: String,
    pub level: Option<u32>,
}

impl From<AccountProfile> for WebAccountProfile {
    fn from(profile: AccountProfile) -> Self {
        Self {
            username: profile.username,
            has_cookie: profile.has_cookie,
            status: profile.status.as_str().into(),
            level: profile.level,
        }
    }
}

#[derive(JsObject)]
pub struct WebAccountQr {
    pub handle: String,
    pub image_src: String,
}

impl WebAccountQr {
    pub(crate) fn from_png(handle: String, image: &[u8]) -> Self {
        Self {
            handle,
            image_src: png_src(image),
        }
    }
}

#[module]
/// 管理与旧版共用的本机 Web 账号，不向界面返回凭据。
pub struct Accounts;

#[module]
impl Accounts {
    /// 读取本机账号摘要并检查平台会话，不更改数据库。
    pub async fn get_profile(site_id: String) -> Result<WebAccountProfile, String> {
        let site = account_site(&site_id)?;
        let snapshot = run({
            let site = site.clone();
            move || match store::read(None, |connection| {
                let cookie = rlive_account::get_cookie(connection, &site).map_err(account_error)?;
                let Some(cookie) = cookie.filter(|value| !value.trim().is_empty()) else {
                    return Ok(None);
                };
                Ok(Some((cookie, settings::read_proxy_route(connection)?)))
            }) {
                Err(error) if error.code() == "history_database_missing" => Ok(None),
                result => result,
            }
        })
        .await?;
        let Some((cookie, route)) = snapshot else {
            return Ok(AccountProfile::default().into());
        };
        run_network(async move {
            Ok(rlive_account::lookup_profile(&site, &cookie, &route)
                .await
                .into())
        })
        .await
    }

    /// 保存明确提交的新 Cookie，不回读原值。
    pub async fn save_cookie(site_id: String, cookie: String) -> Result<(), String> {
        let site = account_site(&site_id)?;
        let is_douyu = site == SiteId::Douyu;
        run(move || {
            let cookie = rlive_account::validate_manual_cookie(&cookie).map_err(account_error)?;
            store::write(None, |connection| {
                rlive_account::cancel_all_web_qr(&site).map_err(account_error)?;
                rlive_account::set_cookie(connection, &site, cookie).map_err(account_error)?;
                if is_douyu {
                    douyu_checkin::account_signed_in(connection);
                }
                Ok(())
            })
        })
        .await?;
        if is_douyu {
            douyu_checkin::wake();
        }
        Ok(())
    }

    /// 移除指定站点的本机 Web Cookie。
    pub async fn clear_cookie(site_id: String) -> Result<(), String> {
        let site = account_site(&site_id)?;
        let is_douyu = site == SiteId::Douyu;
        run(move || {
            store::write(None, |connection| {
                rlive_account::cancel_all_web_qr(&site).map_err(account_error)?;
                rlive_account::clear_cookie(connection, &site).map_err(account_error)
            })
        })
        .await?;
        if is_douyu {
            douyu_checkin::wake();
        }
        Ok(())
    }

    /// 获取扫码图片与本机会话句柄。
    pub async fn start_qr(site_id: String) -> Result<WebAccountQr, String> {
        let site = account_site(&site_id)?;
        let route = run(|| store::read(None, settings::read_proxy_route)).await?;
        run_network(async move {
            let session = rlive_account::start_web_qr(&site, &route)
                .await
                .map_err(|error| error.to_string())?;
            let image = if site == SiteId::Huya {
                rlive_account::huya_qr_image(&session.qr_key)
                    .await
                    .map_err(|error| error.to_string())
            } else {
                qr_png(&session.qr_code_url)
            };
            match image {
                Ok(image) => Ok(WebAccountQr::from_png(session.qr_key, &image)),
                Err(error) => {
                    let _ = rlive_account::cancel_web_qr(&site, &session.qr_key);
                    Err(error)
                }
            }
        })
        .await
    }

    /// 读取扫码进度。上游确认只暂存凭据，不写库。
    pub async fn poll_qr(site_id: String, handle: String) -> Result<String, String> {
        let site = account_site(&site_id)?;
        run_network(async move {
            let result = rlive_account::poll_web_qr(&site, &handle)
                .await
                .map_err(|error| error.to_string())?;
            let status = match result {
                QrLoginPoll::Pending => "pending",
                QrLoginPoll::Scanned => "scanned",
                QrLoginPoll::Expired => "expired",
                QrLoginPoll::Confirmed => "confirmed",
                QrLoginPoll::Success { .. } => return Err("该扫码方式暂不可用".into()),
            };
            Ok(status.into())
        })
        .await
    }

    /// 仅提交仍有效且已确认的会话。
    pub async fn commit_qr(site_id: String, handle: String) -> Result<(), String> {
        let site = account_site(&site_id)?;
        let is_douyu = site == SiteId::Douyu;
        run(move || {
            store::write(None, |connection| {
                rlive_account::commit_web_qr(&site, &handle, |cookie| {
                    rlive_account::set_cookie(connection, &site, cookie)
                })
                .map_err(account_error)?;
                if is_douyu {
                    douyu_checkin::account_signed_in(connection);
                }
                Ok(())
            })
        })
        .await?;
        if is_douyu {
            douyu_checkin::wake();
        }
        Ok(())
    }

    /// 作废句柄并丢弃已暂存的凭据。
    pub async fn cancel_qr(site_id: String, handle: String) -> Result<(), String> {
        let site = account_site(&site_id)?;
        run(move || rlive_account::cancel_web_qr(&site, &handle).map_err(account_error)).await
    }
}

fn account_site(site_id: &str) -> Result<SiteId, String> {
    match SiteId::from_str_loose(site_id) {
        Some(site @ (SiteId::Bilibili | SiteId::Douyu | SiteId::Huya | SiteId::Douyin)) => Ok(site),
        _ => Err("当前平台不支持账号管理".into()),
    }
}

pub(crate) fn account_error(error: AppError) -> HistoryError {
    HistoryError::new(error.code, error.message)
}

pub(crate) async fn configured_site_session(
    account_site: Option<SiteId>,
) -> Result<(AppSettings, Option<String>), String> {
    run(move || {
        match store::read(None, |connection| {
            read_site_session(connection, account_site.as_ref())
        }) {
            Err(error) if error.code() == "history_database_missing" => {
                Ok((AppSettings::default(), None))
            }
            result => result,
        }
    })
    .await
}

pub(crate) fn read_site_session(
    connection: &Connection,
    account_site: Option<&SiteId>,
) -> rlive_history::Result<(AppSettings, Option<String>)> {
    let snapshot = connection.unchecked_transaction()?;
    let settings = settings::read_settings(&snapshot)?;
    let cookie = match account_site {
        Some(site) if snapshot.table_exists(Some("main"), "cookies")? => {
            rlive_account::get_cookie(&snapshot, site)
                .map_err(account_error)?
                .as_deref()
                .and_then(|cookie| rlive_account::validate_manual_cookie(cookie).ok())
                .map(str::to_owned)
        }
        _ => None,
    };
    Ok((settings, cookie))
}

pub(crate) fn png_src(image: &[u8]) -> String {
    format!("data:image/png;base64,{}", STANDARD.encode(image))
}

pub(crate) fn qr_png(payload: &str) -> Result<Vec<u8>, String> {
    const SCALE: usize = 4;
    const QUIET: usize = 4;
    let invalid = || "无法生成二维码，请刷新后重试".to_owned();
    let code = QrCode::new(payload.as_bytes()).map_err(|_| invalid())?;
    let modules = code.width();
    let edge = (modules + QUIET * 2) * SCALE;
    let mut pixels = vec![255; edge * edge];
    for (index, color) in code.to_colors().into_iter().enumerate() {
        if color == Color::Dark {
            let left = (QUIET + index % modules) * SCALE;
            let top = (QUIET + index / modules) * SCALE;
            for row in top..top + SCALE {
                let offset = row * edge + left;
                pixels[offset..offset + SCALE].fill(0);
            }
        }
    }
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, edge as u32, edge as u32);
    encoder.set_color(png::ColorType::Grayscale);
    encoder
        .write_header()
        .and_then(|mut writer| writer.write_image_data(&pixels))
        .map_err(|_| invalid())?;
    Ok(bytes)
}
