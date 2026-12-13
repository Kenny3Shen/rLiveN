pub mod bilibili_app;
mod bilibili_qr;
mod cookie;
pub mod douyin_profile;
mod douyu_profile;
mod douyu_qr;
mod douyu_session;
mod huya_qr;
mod profile;
pub mod qr;

use rlive_live::http_client;
use rlive_live::{error, models::live::SiteId};
use rlive_settings::proxy;
use rlive_settings::proxy::ProxyRoute;

use error::{AppError, AppResult};
use qr::{QrLoginPoll, QrLoginStart};

pub use cookie::{
    DanmakuIdentity, clear_cookie, cookie_header_value, get_cookie, percent_decode_cookie_value,
    set_cookie, validate_manual_cookie,
};
pub use huya_qr::image as huya_qr_image;
pub use profile::{AccountProfile, AccountStatus, lookup_profile};

pub async fn start_web_qr(site: &SiteId, route: &ProxyRoute) -> AppResult<QrLoginStart> {
    match site {
        SiteId::Bilibili => bilibili_qr::start(route).await,
        SiteId::Douyu => douyu_qr::start(route).await,
        SiteId::Huya => huya_qr::start(route).await,
        _ => Err(qr_unsupported(site)),
    }
}

pub async fn poll_web_qr(site: &SiteId, key: &str) -> AppResult<QrLoginPoll> {
    let result = match site {
        SiteId::Bilibili => bilibili_qr::poll(key).await,
        SiteId::Douyu => douyu_qr::poll(key).await,
        SiteId::Huya => huya_qr::poll(key).await,
        _ => return Err(qr_unsupported(site)),
    };
    match result {
        Err(error) if error.code.ends_with("_qr_expired") => Ok(QrLoginPoll::Expired),
        other => other,
    }
}

pub fn commit_web_qr<T>(
    site: &SiteId,
    key: &str,
    save: impl FnOnce(&str) -> AppResult<T>,
) -> AppResult<T> {
    match site {
        SiteId::Bilibili => bilibili_qr::SESSIONS.commit_cookie(key, save),
        SiteId::Douyu => douyu_qr::SESSIONS.commit_cookie(key, save),
        SiteId::Huya => huya_qr::SESSIONS.commit_cookie(key, save),
        _ => Err(qr_unsupported(site)),
    }
}

pub fn cancel_web_qr(site: &SiteId, key: &str) -> AppResult<()> {
    match site {
        SiteId::Bilibili => bilibili_qr::SESSIONS.remove(key),
        SiteId::Douyu => douyu_qr::SESSIONS.remove(key),
        SiteId::Huya => huya_qr::SESSIONS.remove(key),
        _ => Ok(()),
    }
}

pub fn cancel_all_web_qr(site: &SiteId) -> AppResult<()> {
    match site {
        SiteId::Bilibili => bilibili_qr::SESSIONS.clear(),
        SiteId::Douyu => douyu_qr::SESSIONS.clear(),
        SiteId::Huya => huya_qr::SESSIONS.clear(),
        _ => Ok(()),
    }
}

fn qr_unsupported(site: &SiteId) -> AppError {
    AppError::new(
        "account_qr_login_unsupported",
        "当前平台暂不支持二维码登录，请使用手动 Cookie 输入",
    )
    .with_site(site.as_str())
}
