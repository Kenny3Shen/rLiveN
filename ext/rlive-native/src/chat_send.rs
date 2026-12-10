use std::sync::LazyLock;
use std::time::{SystemTime, UNIX_EPOCH};

use nsh_core::prelude::*;
use rlive_danmaku::send_limiter::{
    DanmakuSendLimiter, validate_and_reserve_send, validate_huya_send_room,
};
use rlive_danmaku::{bilibili_send, douyin::web as douyin_send, douyu_send, huya, huya_account};
use rlive_live::error::{AppError, AppResult};
use rlive_live::http_client::build_no_redirect_client;
use rlive_live::models::live::SiteId;
use rlive_live::sites::{huya::HuyaSite, traits::LiveSite};
use rlive_settings::proxy::ProxyRoute;

use crate::account::configured_site_session;
use crate::chat::{DouyinSendGuard, apply_douyin_send_confirmation, douyin_send_guard};
use crate::{run, run_network, store};

struct Platform {
    limiter: DanmakuSendLimiter,
    has_credentials: fn(&str) -> bool,
    instructions: &'static str,
}

static BILIBILI: LazyLock<Platform> = LazyLock::new(|| Platform {
    limiter: DanmakuSendLimiter::new("bilibili", "B站", bilibili_send::normalize_outgoing_message),
    has_credentials: bilibili_send::has_send_credentials,
    instructions: "请先在设置中保存含 SESSDATA 和 bili_jct 的 B站 Cookie",
});

static DOUYU: LazyLock<Platform> = LazyLock::new(|| Platform {
    limiter: DanmakuSendLimiter::new("douyu", "斗鱼", douyu_send::normalize_outgoing_message),
    has_credentials: douyu_send::has_send_credentials,
    instructions: "请先在设置中扫码登录，或填写含账号、设备和弹幕会话字段的完整斗鱼 Cookie",
});

static DOUYIN: LazyLock<Platform> = LazyLock::new(|| Platform {
    limiter: DanmakuSendLimiter::new("douyin", "抖音", douyin_send::normalize_outgoing_message),
    has_credentials: douyin_send::has_send_credentials,
    instructions: "请先在设置中保存含 sessionid 或 sessionid_ss 的抖音 Cookie",
});

static HUYA: LazyLock<Platform> = LazyLock::new(|| Platform {
    limiter: DanmakuSendLimiter::new("huya", "虎牙", huya_account::normalize_outgoing_message),
    has_credentials: huya_account::has_send_credentials,
    instructions: "请先在设置中扫码登录或填写完整的虎牙 Cookie",
});

fn platform(site_id: &str) -> Result<(SiteId, &'static Platform), String> {
    match SiteId::from_str_loose(site_id) {
        Some(SiteId::Bilibili) => Ok((SiteId::Bilibili, &BILIBILI)),
        Some(SiteId::Douyu) => Ok((SiteId::Douyu, &DOUYU)),
        Some(SiteId::Douyin) => Ok((SiteId::Douyin, &DOUYIN)),
        Some(SiteId::Huya) => Ok((SiteId::Huya, &HUYA)),
        _ => Err("danmaku_send_unsupported: 当前平台暂不支持发送弹幕".into()),
    }
}

/// 本地发送预检结果，不代表平台已确认登录。
#[derive(JsObject)]
pub struct LiveDanmakuSendStatus {
    pub available: bool,
    pub message: String,
}

/// 用户主动发送单条普通文本弹幕。
#[module]
pub struct LiveDanmakuSend;

#[module]
impl LiveDanmakuSend {
    /// 仅检查本机保存的凭据字段，不调用站点写入接口。
    pub async fn status(site_id: String) -> Result<LiveDanmakuSendStatus, String> {
        let (site, platform) = platform(&site_id)?;
        let (_, cookie) = configured_site_session(Some(site)).await?;
        let available = cookie.as_deref().is_some_and(platform.has_credentials);
        Ok(LiveDanmakuSendStatus {
            available,
            message: if available {
                "发送弹幕"
            } else {
                platform.instructions
            }
            .into(),
        })
    }

    /// 每次发送重读凭据；只在成功回执后记录历史，不自动重试。
    pub async fn send(
        site_id: String,
        room_id: String,
        message: String,
        room_title: Option<String>,
        room_user_name: Option<String>,
    ) -> Result<(), String> {
        let (site, platform) = platform(&site_id)?;
        let (room_id, guard) = if site == SiteId::Douyin {
            let room_id =
                douyin_send::normalize_send_room(&room_id).map_err(|error| error.to_string())?;
            let guard = douyin_send_guard(&room_id);
            (room_id, guard)
        } else {
            (room_id, None)
        };
        let (settings, cookie) = configured_site_session(Some(site.clone())).await?;
        let cookie = cookie
            .filter(|cookie| (platform.has_credentials)(cookie))
            .ok_or_else(|| {
                format!(
                    "{}_send_cookie_missing: {}",
                    site.as_str(),
                    platform.instructions
                )
            })?;
        let route = settings.proxy_route();
        let site_id = site.as_str();
        let (room_id, message) = run_network(async move {
            send_chat(site, platform, &route, &cookie, &room_id, &message, guard)
                .await
                .map_err(|error| error.to_string())
        })
        .await?;
        let sent_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |duration| {
                duration.as_millis().min(i64::MAX as u128) as i64
            });
        let _ = run(move || {
            store::write(None, |connection| {
                let (title, user_name) =
                    rlive_history::live::metadata_for_room(connection, site_id, &room_id)
                        .unwrap_or_default()
                        .unwrap_or_default();
                let title = room_title
                    .as_deref()
                    .map(str::trim)
                    .filter(|text| !text.is_empty())
                    .unwrap_or(&title);
                let user_name = room_user_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|text| !text.is_empty())
                    .unwrap_or(&user_name);
                rlive_history::danmaku::record(
                    connection, site_id, &message, &room_id, title, user_name, sent_at,
                )
            })
        })
        .await;
        Ok(())
    }
}

async fn send_chat(
    site: SiteId,
    platform: &Platform,
    route: &ProxyRoute,
    cookie: &str,
    room_id: &str,
    message: &str,
    guard: Option<DouyinSendGuard>,
) -> AppResult<(String, String)> {
    match site {
        SiteId::Bilibili => {
            let (room_id, message) =
                validate_and_reserve_send(&platform.limiter, room_id, message)?;
            let client = build_no_redirect_client(route)?;
            bilibili_send::send_chat(&client, cookie, &room_id, &message).await?;
            Ok((room_id, message))
        }
        SiteId::Douyu => {
            let (room_id, message) =
                validate_and_reserve_send(&platform.limiter, room_id, message)?;
            douyu_send::send_chat(cookie, &room_id, &message, route).await?;
            Ok((room_id, message))
        }
        SiteId::Douyin => {
            let message = douyin_send::normalize_outgoing_message(message)?;
            platform.limiter.reserve(room_id)?;
            let site = douyin_send::DouyinSite::with_write_route(Some(cookie.to_owned()), route)?;
            let (_, confirmation) = site.send_room_chat(room_id, &message).await?;
            if let (Some(guard), Some(confirmation)) = (guard, confirmation) {
                let (message_id, event) = confirmation.into_parts();
                apply_douyin_send_confirmation(guard, &message_id, event);
            }
            Ok((room_id.to_owned(), message))
        }
        SiteId::Huya => {
            let room_id = validate_huya_send_room(room_id)?;
            let message = huya_account::normalize_outgoing_message(message)?;
            let client = build_no_redirect_client(route)?;
            let detail = HuyaSite::new(client, cookie.to_owned())
                .get_room_detail(&room_id)
                .await?;
            if !detail.status {
                return Err(
                    AppError::new("huya_send_offline", "虎牙直播间未开播").with_site("huya")
                );
            }
            let args = huya::args_from_raw(&detail.raw)?;
            platform.limiter.reserve(&room_id)?;
            huya_account::send_chat(cookie, args, &message, route).await?;
            Ok((room_id, message))
        }
        _ => unreachable!("platform already validated"),
    }
}
