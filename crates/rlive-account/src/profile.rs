use reqwest::header::{COOKIE, REFERER, USER_AGENT};
use rlive_live::http_client::build_no_redirect_client;
use rlive_live::models::live::SiteId;
use rlive_live::sites::bilibili::api::{DEFAULT_REFERER, DEFAULT_USER_AGENT, web_login_state};
use rlive_settings::proxy::ProxyRoute;
use serde::Serialize;
use serde_json::Value;

use crate::cookie::{cookie_header_value, display_name_from_cookie};
use crate::{douyin_profile, douyu_profile, douyu_session};

#[derive(Debug, Default, Serialize)]
pub struct AccountProfile {
    pub username: Option<String>,
    pub has_cookie: bool,
    pub status: AccountStatus,
    pub level: Option<u32>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AccountStatus {
    #[default]
    None,
    Valid,
    Expired,
    Unknown,
}

impl AccountStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Valid => "valid",
            Self::Expired => "expired",
            Self::Unknown => "unknown",
        }
    }
}

impl From<Option<bool>> for AccountStatus {
    fn from(verdict: Option<bool>) -> Self {
        match verdict {
            Some(true) => Self::Valid,
            Some(false) => Self::Expired,
            None => Self::Unknown,
        }
    }
}

pub async fn lookup_profile(site: &SiteId, cookie: &str, route: &ProxyRoute) -> AccountProfile {
    if cookie.trim().is_empty() {
        return AccountProfile::default();
    }
    let mut profile = AccountProfile {
        username: display_name_from_cookie(site, cookie),
        has_cookie: true,
        status: AccountStatus::Unknown,
        level: None,
    };
    let Some(cookie) = cookie_header_value(cookie) else {
        return profile;
    };
    match site {
        SiteId::Bilibili => profile.apply_lookup(bilibili_lookup(cookie, route).await),
        SiteId::Douyin => profile.apply_lookup(douyin_profile::lookup(cookie, route).await),
        SiteId::Douyu => match douyu_profile::lookup(cookie, route).await {
            douyu_profile::AccountProfileLookup::Valid(level) => {
                profile.status = AccountStatus::Valid;
                profile.level = level;
            }
            douyu_profile::AccountProfileLookup::Unavailable => {
                profile.status = douyu_session::cookie_session_status(cookie, route)
                    .await
                    .into();
            }
        },
        SiteId::Huya => {
            profile.status = rlive_danmaku::huya_account::cookie_session_status(cookie, route)
                .await
                .into();
        }
        _ => {}
    }
    profile
}

use douyin_profile::ProfileLookup;

impl AccountProfile {
    fn apply_lookup(&mut self, lookup: ProfileLookup) {
        match lookup {
            ProfileLookup::Valid(username) => {
                self.status = AccountStatus::Valid;
                if username.is_some() {
                    self.username = username;
                }
            }
            ProfileLookup::Rejected => {
                self.status = AccountStatus::Expired;
                self.username = None;
            }
            ProfileLookup::Unavailable => {}
        }
    }
}

async fn bilibili_lookup(cookie: &str, route: &ProxyRoute) -> ProfileLookup {
    let Ok(client) = build_no_redirect_client(route) else {
        return ProfileLookup::Unavailable;
    };
    let Ok(response) = client
        .get("https://api.bilibili.com/x/web-interface/nav")
        .header(USER_AGENT, DEFAULT_USER_AGENT)
        .header(REFERER, DEFAULT_REFERER)
        .header(COOKIE, cookie)
        .send()
        .await
    else {
        return ProfileLookup::Unavailable;
    };
    if !response.status().is_success() {
        return ProfileLookup::Unavailable;
    }
    let Ok(body) = response.text().await else {
        return ProfileLookup::Unavailable;
    };
    parse_bilibili_profile(&body)
}

fn parse_bilibili_profile(body: &str) -> ProfileLookup {
    let Ok(response) = serde_json::from_str::<Value>(body) else {
        return ProfileLookup::Unavailable;
    };
    match web_login_state(&response) {
        Some(true) => {
            let name = response["data"]["uname"]
                .as_str()
                .map(str::trim)
                .filter(|name| {
                    !name.is_empty()
                        && name.chars().count() <= 128
                        && !name.chars().any(char::is_control)
                });
            ProfileLookup::Valid(name.map(str::to_owned))
        }
        Some(false) => ProfileLookup::Rejected,
        None => ProfileLookup::Unavailable,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logged_in_is_valid_even_without_a_display_name() {
        assert!(matches!(
            parse_bilibili_profile(r#"{"code":0,"data":{"isLogin":true,"uname":"小明"}}"#),
            ProfileLookup::Valid(Some(name)) if name == "小明"
        ));
        for body in [
            r#"{"code":0,"data":{"isLogin":true}}"#,
            r#"{"code":0,"data":{"isLogin":1,"uname":""}}"#,
            r#"{"code":0,"data":{"isLogin":true,"uname":"\u0000bad"}}"#,
        ] {
            assert!(matches!(
                parse_bilibili_profile(body),
                ProfileLookup::Valid(None)
            ));
        }
    }

    #[test]
    fn only_explicit_rejections_expire_a_bilibili_session() {
        for body in [r#"{"code":-101}"#, r#"{"code":0,"data":{"isLogin":false}}"#] {
            assert!(matches!(
                parse_bilibili_profile(body),
                ProfileLookup::Rejected
            ));
        }
        for body in [
            r#"{"code":-412}"#,
            r#"{"code":-509}"#,
            r#"{"code":-400}"#,
            r#"{"code":-403}"#,
            r#"{"code":-9999}"#,
            r#"{"message":"no code"}"#,
            r#"{"code":0}"#,
            r#"{"code":0,"data":{}}"#,
            r#"{"code":0,"data":{"isLogin":"yes"}}"#,
            "not json at all",
        ] {
            assert!(
                matches!(parse_bilibili_profile(body), ProfileLookup::Unavailable),
                "{body}"
            );
        }
    }
}
