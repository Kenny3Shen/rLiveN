//! 抖音直播弹幕传输。
//!
//! 抖音的 Web IM 接口要求一个短时效的带签名 WSS URL。rLive 在本地构造该 URL：
//! 内部正式房号 + 匿名用户 id，经 X-Bogus 算法（纯 Rust）生成签名，然后建立
//! 采用 gzip / protobuf 分帧、带心跳与 ACK 的直连 WebSocket。拨号会在多个
//! webcast 边缘主机之间轮换，读循环则按状态感知的指数退避重连。
//!
//! 游客与 Web 账号分开初始化，再共用接收和重连流程。发送仍由旧宿主负责。

pub mod web;

use std::collections::HashMap;
use std::fmt;
use std::io::Read;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use flate2::read::GzDecoder;
use futures_util::{SinkExt, StreamExt};
use reqwest::header::{
    ACCEPT, ACCEPT_LANGUAGE, COOKIE, HeaderMap, REFERER, SET_COOKIE, USER_AGENT,
};
use reqwest::{StatusCode, Url};
use tokio::time;
use tokio_tungstenite::{
    client_async_tls_with_config,
    tungstenite::{
        Error as WsError, Message,
        client::IntoClientRequest,
        http::{HeaderName, HeaderValue},
    },
};

use rlive_live::error::{AppError, AppResult};
use rlive_live::http_client::{build_no_redirect_client, describe_request_error};
use rlive_live::models::live::{DanmakuEvent, DanmakuKind};
use rlive_live::sites::cookie::{cookie_pairs, merge_cookie_values};
use rlive_live::sites::douyin::LIVE_ROOT;
use rlive_live::sites::douyin::parse::{
    MAX_WEB_RID_LENGTH, parse_render_data_web_id, search_exact_web_rid,
};
use rlive_settings::proxy::ProxyRoute;

use crate::douyin_sign;
use crate::proto::{ProtoReader, ProtoValue};
use crate::proxy::{ConnectProxy, open_websocket_transport};
use crate::reconnect::{Decision, DisconnectReason, ReconnectPolicy, StopCause};
use crate::{ChatUpdate, emit_event_with_id, emit_system};

pub use rlive_live::sites::douyin::DEFAULT_USER_AGENT;

const DEFAULT_HEARTBEAT_MS: u64 = 10_000;
const MAX_DECOMPRESSED_FRAME_BYTES: u64 = 8 * 1024 * 1024;
const MAX_PUBLIC_HOME_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_EVENT_TEXT_CHARS: usize = 500;
const MAX_USER_NAME_CHARS: usize = 128;
/// 这是一个包含 protobuf 字段 7 = "hb" 的合法 `PushFrame`。
const HEARTBEAT: &[u8] = &[0x3a, 0x02, b'h', b'b'];
/// 单个边缘主机 WSS 握手在轮换前的最长等待时间。
const CONNECT_TIMEOUT_SECS: u64 = 12;

/// 抖音 webcast 推送边缘节点，按优先级排列。第一个主机对应 Web 客户端的
/// 主用节点；其余作为主用节点不可达或被限流时的轮换候选。
const DOUYIN_WS_HOSTS: &[&str] = &[
    "webcast3-ws-web-lq.douyin.com",
    "webcast5-ws-web-lf.douyin.com",
    "webcast5-ws-web-hl.douyin.com",
    "webcast3-ws-web-hl.douyin.com",
    "webcast3-ws-web-lf.douyin.com",
];

/// 交给共享策略的分类重连上限。握手被以 429/403 拒绝意味着该边缘节点正在限流
/// 本客户端，因此要显著加大退避，而不是反复冲击同一个出口 IP；
/// 504 则提示网关的偶发问题，通常恢复更快。
const RECONNECT_BACKOFF_GATEWAY_FLOOR_SECS: u64 = 10;
const RECONNECT_BACKOFF_GATEWAY_MAX_SECS: u64 = 120;
const RECONNECT_BACKOFF_BLOCKED_FLOOR_SECS: u64 = 60;
const RECONNECT_BACKOFF_BLOCKED_MAX_SECS: u64 = 300;

const PUBLIC_REJECTED_CODE: &str = "douyin_danmaku_rejected";
const PUBLIC_REJECTED_MESSAGE: &str = "抖音拒绝了游客弹幕连接，请稍后重试";
const PUBLIC_UNAVAILABLE_CODE: &str = "douyin_danmaku_unavailable";
const PUBLIC_UNAVAILABLE_MESSAGE: &str = "无法连接抖音公开弹幕，请检查网络或代理后重试";
const PUBLIC_GUEST_COOKIE_NAMES: &[&str] = &["ttwid", "UIFID_TEMP"];

#[derive(Clone)]
pub struct DouyinDanmakuArgs {
    /// WSS query string 使用的内部（数字）房间 id。
    pub room_id: String,
    /// 绑定到签名 URL 的 Web uid，缺少会话标识时使用游客 id。
    pub user_unique_id: String,
    /// 短时效的 X-Bogus WSS 签名。
    pub signature: String,
    /// 浏览器风格的 `internal_ext` query 取值（参见 [`build_internal_ext`]）。
    pub internal_ext: String,
    pub headers: HashMap<String, String>,
    pub heartbeat_interval: Duration,
}

impl fmt::Debug for DouyinDanmakuArgs {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("DouyinDanmakuArgs")
            .field("room_id", &self.room_id)
            .finish_non_exhaustive()
    }
}

fn douyin_ws_hosts() -> Vec<String> {
    DOUYIN_WS_HOSTS
        .iter()
        .map(|host| (*host).to_string())
        .collect()
}

/// 把旧宿主房间详情解析为一次短时效的带签名 WSS 连接。
///
/// `room_id` 是旧站点层收到的公开房号；房间详情中的 `room_id` 是 WSS 必须使用的
/// 内部正式房号。只有在详情缺失时才回退到调用方传入值，以保持旧宿主行为。
pub fn build_connection(
    room_id: &str,
    raw: &serde_json::Value,
    cookie: &str,
) -> AppResult<DouyinDanmakuArgs> {
    let actual_room_id = numeric_field(raw.get("room_id")).unwrap_or_else(|| room_id.to_string());
    validate_numeric_id(&actual_room_id, "房间号")?;
    // 优先使用从 SSR 房间页捕获的会话 web id；
    // 本地生成的匿名 id 只是兜底。
    let user_unique_id =
        web_id_field(raw.get("user_unique_id")).unwrap_or_else(generate_user_unique_id);
    build_args(actual_room_id, user_unique_id, cookie)
}

/// 判断一个值是否具备抖音内部正式房号的形态。
///
/// 公开短 `web_rid` 不能作为 WSS `room_id`，共享站点层用
/// [`MAX_WEB_RID_LENGTH`] 区分两者。
pub fn is_internal_room_id(value: &str) -> bool {
    value.len() > MAX_WEB_RID_LENGTH
        && value.len() <= 32
        && value.bytes().all(|byte| byte.is_ascii_digit())
}

/// 抖音公开直播间的游客只读弹幕入口。
///
/// 只接受共享站点层由房间详情解析出的内部正式房号；每次会话使用一次公开直播
/// 首页的匿名引导 Cookie，不读取账号 Cookie，不发送聊天消息，也不尝试绕过
/// 平台访问验证。
pub fn build_public_connection(room_id: &str) -> AppResult<DouyinDanmakuArgs> {
    let room_id = room_id.trim();
    if !is_internal_room_id(room_id) {
        return Err(invalid_internal_room());
    }
    build_args(room_id.to_string(), generate_user_unique_id(), "")
}

fn invalid_internal_room() -> AppError {
    AppError::new(
        "douyin_invalid_room",
        "抖音弹幕需要内部正式房号，请重新打开直播间",
    )
    .with_site("douyin")
}

fn build_args(
    room_id: String,
    user_unique_id: String,
    cookie: &str,
) -> AppResult<DouyinDanmakuArgs> {
    validate_numeric_id(&room_id, "房间号")?;
    let signature = douyin_sign::get_signature(&room_id, &user_unique_id)?;
    let ts_ms = now_ms();
    let internal_ext = build_internal_ext(&room_id, &user_unique_id, ts_ms);

    let mut headers = HashMap::new();
    headers.insert("User-Agent".into(), DEFAULT_USER_AGENT.into());
    headers.insert("Origin".into(), "https://live.douyin.com".into());
    let cookie = cookie.trim();
    if !cookie.is_empty() {
        headers.insert("Cookie".into(), cookie.to_string());
    }

    Ok(DouyinDanmakuArgs {
        room_id,
        user_unique_id,
        signature,
        internal_ext,
        headers,
        heartbeat_interval: Duration::from_millis(DEFAULT_HEARTBEAT_MS),
    })
}

fn build_wss_url(host: &str, args: &DouyinDanmakuArgs) -> AppResult<String> {
    let ts_ms = now_ms();
    let browser_version = DEFAULT_USER_AGENT
        .strip_prefix("Mozilla/")
        .unwrap_or(DEFAULT_USER_AGENT);

    let mut url = Url::parse(&format!("wss://{host}/webcast/im/push/v2/")).map_err(|_| {
        AppError::new("douyin_wss_build_failed", "抖音弹幕连接地址构建失败").with_site("douyin")
    })?;
    {
        let mut query = url.query_pairs_mut();
        query.clear();
        query.append_pair("app_name", "douyin_web");
        query.append_pair("version_code", "180800");
        query.append_pair("webcast_sdk_version", "1.3.0");
        query.append_pair("update_version_code", "1.3.0");
        query.append_pair("compress", "gzip");
        query.append_pair("cursor", &format!("h-1_t-{ts_ms}_r-1_d-1_u-1"));
        query.append_pair("host", "https://live.douyin.com");
        query.append_pair("aid", "6383");
        query.append_pair("live_id", "1");
        query.append_pair("did_rule", "3");
        query.append_pair("debug", "false");
        query.append_pair("maxCacheMessageNumber", "20");
        query.append_pair("endpoint", "live_pc");
        query.append_pair("support_wrds", "1");
        query.append_pair("im_path", "/webcast/im/fetch/");
        query.append_pair("user_unique_id", &args.user_unique_id);
        query.append_pair("device_platform", "web");
        query.append_pair("cookie_enabled", "true");
        query.append_pair("screen_width", "1920");
        query.append_pair("screen_height", "1080");
        query.append_pair("browser_language", "zh-CN");
        query.append_pair("browser_platform", "Win32");
        query.append_pair("browser_name", "Mozilla");
        query.append_pair("browser_version", browser_version);
        query.append_pair("browser_online", "true");
        query.append_pair("tz_name", "Asia/Shanghai");
        query.append_pair("identity", "audience");
        query.append_pair("room_id", &args.room_id);
        query.append_pair("heartbeatDuration", "0");
        query.append_pair("internal_ext", &args.internal_ext);
        query.append_pair("signature", &args.signature);
    }
    Ok(url.to_string())
}

/// 从 Web 客户端捕获的浏览器风格 `internal_ext`。该值把 WSS 请求绑定到
/// 房间／web id 这一对上，且*不*属于签名的输入，
/// 因此可以在不重新签名的情况下添加。
fn build_internal_ext(room_id: &str, user_unique_id: &str, ts_ms: u64) -> String {
    let first_req_ms = ts_ms.saturating_sub(100);
    format!(
        "internal_src:dim|wss_push_room_id:{room_id}|wss_push_did:{user_unique_id}|first_req_ms:{first_req_ms}|fetch_time:{ts_ms}|seq:1|wss_info:0-{ts_ms}-0-0|wrds_v:7392094459690748497"
    )
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SessionMode {
    Legacy,
    Public,
    WebAccount,
}

#[derive(Clone, Copy)]
enum ChatFailure {
    Rejected,
    Unavailable,
}

impl ChatFailure {
    fn from_reason(reason: &DisconnectReason) -> Self {
        match reason {
            DisconnectReason::Fatal { .. } | DisconnectReason::Throttled { .. } => Self::Rejected,
            DisconnectReason::Transient { .. } | DisconnectReason::Dropped { .. } => {
                Self::Unavailable
            }
        }
    }

    fn error(self, mode: SessionMode) -> AppError {
        let (code, message) = match (self, mode) {
            (Self::Rejected, SessionMode::WebAccount) => (
                "douyin_danmaku_account_rejected",
                "抖音拒绝了账号弹幕连接，请检查登录状态或稍后重试。",
            ),
            (Self::Unavailable, SessionMode::WebAccount) => (
                "douyin_danmaku_account_unavailable",
                "无法连接抖音账号弹幕，请检查网络或代理后重试。",
            ),
            (Self::Rejected, _) => (PUBLIC_REJECTED_CODE, PUBLIC_REJECTED_MESSAGE),
            (Self::Unavailable, _) => (PUBLIC_UNAVAILABLE_CODE, PUBLIC_UNAVAILABLE_MESSAGE),
        };
        AppError::new(code, message).with_site("douyin")
    }
}

/// 把一次失败的握手映射为重连原因。
///
/// 403/429 表示这个出口 IP 被拒绝或被限流，504 是网关的偶发故障；两者都仍可
/// 重试，但节奏要慢得多。401 表示凭据被拒，重试无法解决。
///
/// 游客入口没有可刷新的账号凭据，复用同一个短时效签名重试 4xx 没有意义，
/// 因此明确停止并把拒绝交给宿主侧栏展示；只有网关 504 仍按普通瞬时失败退避。
fn connect_failure_reason(failure: ConnectFailure, mode: SessionMode) -> DisconnectReason {
    match failure.http_status {
        Some(401) if mode == SessionMode::Legacy => DisconnectReason::fatal(format!(
            "{}（登录状态已失效，请重新保存 Cookie）",
            failure.message
        )),
        Some(status @ 400..=499) if mode == SessionMode::Public => {
            DisconnectReason::fatal(format!("抖音拒绝了游客弹幕连接（HTTP {status}）"))
        }
        Some(403 | 429) => DisconnectReason::Throttled {
            message: failure.message,
            floor: Duration::from_secs(RECONNECT_BACKOFF_BLOCKED_FLOOR_SECS),
            max: Duration::from_secs(RECONNECT_BACKOFF_BLOCKED_MAX_SECS),
        },
        Some(504) if mode == SessionMode::Public => DisconnectReason::transient(failure.message),
        Some(504) => DisconnectReason::Throttled {
            message: failure.message,
            floor: Duration::from_secs(RECONNECT_BACKOFF_GATEWAY_FLOOR_SECS),
            max: Duration::from_secs(RECONNECT_BACKOFF_GATEWAY_MAX_SECS),
        },
        _ => DisconnectReason::Transient {
            message: failure.message,
        },
    }
}

/// 匿名的 12 位 Web uid。
fn generate_user_unique_id() -> String {
    let bytes = uuid::Uuid::new_v4().into_bytes();
    let mut value = 0u128;
    for byte in bytes {
        value = (value << 8) | u128::from(byte);
    }
    // 生成 12 位十进制数字，且不会因前导零而缩短。
    format!("{:012}", value % 1_000_000_000_000)
}

fn numeric_field(value: Option<&serde_json::Value>) -> Option<String> {
    let value = value?;
    let number = match value {
        serde_json::Value::String(value) => value.trim().to_string(),
        serde_json::Value::Number(value) => value.to_string(),
        _ => return None,
    };
    (!number.is_empty()).then_some(number)
}

/// SSR 房间页会暴露会话自己的 web id（数字字符串或数字）。
/// 与 [`numeric_field`] 不同，它不要求全是数字，
/// 因为字母数字混合的 id 同样可以参与签名。
///
/// 无法用于签名的 id —— 例如 `s_v_web_id` cookie 值，它过长且带有 `_`/`-`/`%`
/// —— 会在这里被丢弃，使调用方回退到 [`generate_user_unique_id`]。
/// 用它们签名是不可能的（会在带分隔符的签名 stub 中伪造出额外字段），
/// 而让握手失败又会导致该房间完全没有弹幕。
fn web_id_field(value: Option<&serde_json::Value>) -> Option<String> {
    let value = value?;
    let id = match value {
        serde_json::Value::String(value) => value.trim().to_string(),
        serde_json::Value::Number(value) => value.to_string(),
        _ => return None,
    };
    if !douyin_sign::is_valid_web_id(&id) {
        tracing::debug!(
            length = id.len(),
            "抖音会话 web id 无法用于弹幕签名，改用本地匿名标识"
        );
        return None;
    }
    Some(id)
}

pub fn session_web_id(cookie: &str) -> Option<String> {
    cookie
        .split(';')
        .map(str::trim)
        .find_map(|pair| pair.strip_prefix("s_v_web_id="))
        .filter(|id| douyin_sign::is_valid_web_id(id))
        .map(str::to_string)
}

fn validate_numeric_id(value: &str, label: &str) -> AppResult<()> {
    if value.is_empty() || value.len() > 32 || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(
            AppError::new("douyin_invalid_room", format!("无效的抖音{label}")).with_site("douyin"),
        );
    }
    Ok(())
}

/// 支持登录态 Cookie、代理、签名与重连的接收入口。
///
/// 宿主写入确认仍通过 [`ChatUpdate::EventWithId`] 获取平台消息 ID，
/// 以复用原有的 `send_with_id` 去重。
pub async fn run_loop(
    events: impl Fn(ChatUpdate) + Send + Sync,
    args: DouyinDanmakuArgs,
    route: ProxyRoute,
) -> AppResult<()> {
    run_session(events, args, route, SessionMode::Legacy).await
}

/// 抖音公开直播间的游客只读接收入口。
///
/// 只读取内部正式房号；用当前代理路由请求一次官方首页，取得匿名 WSS 会话后
/// 连接。连接终止时返回稳定错误码，供 NSH 原生侧栏展示。
pub async fn run_public_room(
    events: impl Fn(ChatUpdate) + Send + Sync,
    room_id: String,
    route: ProxyRoute,
) -> AppResult<()> {
    let mut args = build_public_connection(&room_id)?;
    let mode = SessionMode::Public;
    let (_, guest_cookie) = bootstrap_live_page(&route, page_url(None), None, mode).await?;
    let guest_cookie =
        guest_cookie.ok_or_else(|| public_rejected_error("抖音未返回游客弹幕会话，请稍后重试"))?;
    args.headers.insert("Cookie".into(), guest_cookie);
    args.headers.insert("Referer".into(), LIVE_ROOT.into());
    run_session(events, args, route, mode).await
}

pub async fn run_room(
    events: impl Fn(ChatUpdate) + Send + Sync,
    room_id: String,
    public_room_id: Option<String>,
    route: ProxyRoute,
    cookie: Option<String>,
) -> AppResult<()> {
    let Some(cookie) = cookie
        .as_deref()
        .filter(|cookie| has_account_cookie(cookie))
    else {
        return run_public_room(events, room_id, route).await;
    };
    if !is_internal_room_id(&room_id) {
        return Err(invalid_internal_room());
    }
    let mode = SessionMode::WebAccount;
    let (page, device_cookie) = bootstrap_live_page(
        &route,
        page_url(public_room_id.as_deref()),
        Some(cookie),
        mode,
    )
    .await?;
    let cookie = match device_cookie {
        Some(device_cookie) => merge_cookie_values(&device_cookie, cookie),
        None => cookie.to_owned(),
    };
    let mut args = build_account_connection(room_id, &page, &cookie)?;
    args.headers.insert("Referer".into(), LIVE_ROOT.into());
    run_session(events, args, route, mode).await
}

fn has_account_cookie(cookie: &str) -> bool {
    cookie_pairs(cookie).iter().any(|(name, value)| {
        matches!(name.as_str(), "sessionid" | "sessionid_ss") && !value.is_empty()
    })
}

fn build_account_connection(
    room_id: String,
    page: &str,
    cookie: &str,
) -> AppResult<DouyinDanmakuArgs> {
    let user_unique_id = parse_render_data_web_id(page)
        .filter(|id| douyin_sign::is_valid_web_id(id))
        .or_else(|| session_web_id(cookie))
        .unwrap_or_else(generate_user_unique_id);
    build_args(room_id, user_unique_id, cookie)
}

fn page_url(public_room_id: Option<&str>) -> Url {
    let mut url = Url::parse(LIVE_ROOT).expect("抖音直播首页地址有效");
    if let Some(room_id) = public_room_id.and_then(|value| search_exact_web_rid(value, 1)) {
        url.set_path(&room_id);
    }
    url
}

async fn bootstrap_live_page(
    route: &ProxyRoute,
    url: Url,
    cookie: Option<&str>,
    mode: SessionMode,
) -> AppResult<(String, Option<String>)> {
    let unavailable = || ChatFailure::Unavailable.error(mode);
    let rejected = |guest_message| {
        if mode == SessionMode::WebAccount {
            ChatFailure::Rejected.error(mode)
        } else {
            public_rejected_error(guest_message)
        }
    };
    let client = build_no_redirect_client(route).map_err(|_| unavailable())?;
    let mut request = client
        .get(url.clone())
        .header(USER_AGENT, DEFAULT_USER_AGENT)
        .header(REFERER, LIVE_ROOT)
        .header(ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9,en;q=0.8")
        .header(
            ACCEPT,
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        );
    if let Some(cookie) = cookie {
        let mut header = HeaderValue::from_str(cookie).map_err(|_| unavailable())?;
        header.set_sensitive(true);
        request = request.header(COOKIE, header);
    }
    let mut response = request.send().await.map_err(|error| {
        tracing::warn!(error = %describe_request_error(&error), "douyin chat bootstrap request failed");
        unavailable()
    })?;

    let status = response.status();
    if status == StatusCode::UNAUTHORIZED && mode == SessionMode::WebAccount {
        return Err(account_login_required());
    }
    if status == StatusCode::TOO_MANY_REQUESTS {
        return Err(rejected("抖音限制了游客弹幕引导，请稍后重试"));
    }
    if status == StatusCode::FORBIDDEN {
        return Err(rejected("抖音要求网页访问验证，请稍后重试"));
    }
    if status != StatusCode::OK
        || response.url() != &url
        || (mode == SessionMode::Public && !is_trusted_public_home_url(response.url()))
    {
        tracing::warn!(
            http_status = status.as_u16(),
            "douyin chat bootstrap returned an unexpected response"
        );
        return Err(unavailable());
    }

    let device_cookie = public_guest_cookie(response.headers());
    if mode == SessionMode::Public && device_cookie.is_none() {
        return Err(public_rejected_error("抖音未返回游客弹幕会话，请稍后重试"));
    }
    let mut body = Vec::new();
    while body.len() < MAX_PUBLIC_HOME_BODY_BYTES {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                let remaining = MAX_PUBLIC_HOME_BODY_BYTES - body.len();
                body.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
            }
            Ok(None) => break,
            Err(error) => {
                tracing::warn!(
                    error = %describe_request_error(&error),
                    "douyin chat bootstrap body read failed"
                );
                return Err(unavailable());
            }
        }
    }
    let body = String::from_utf8_lossy(&body);
    if body.trim() == "blocked" || body.contains("ArgusSecurityPlugin") || body.contains("访问验证")
    {
        return Err(rejected("抖音要求网页访问验证，请稍后重试"));
    }
    Ok((body.into_owned(), device_cookie))
}

fn public_rejected_error(message: impl Into<String>) -> AppError {
    AppError::new(PUBLIC_REJECTED_CODE, message).with_site("douyin")
}

fn account_login_required() -> AppError {
    AppError::new(
        "douyin_danmaku_account_login_required",
        "抖音弹幕服务要求有效登录，请在账号设置中更新 Cookie。",
    )
    .with_site("douyin")
}

fn is_trusted_public_home_url(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("live.douyin.com")
        && url.port_or_known_default() == Some(443)
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none()
        && url.username().is_empty()
        && url.password().is_none()
}

fn public_guest_cookie(headers: &HeaderMap) -> Option<String> {
    let mut pairs: Vec<(String, String)> = Vec::new();
    for header in headers.get_all(SET_COOKIE) {
        let Ok(header) = header.to_str() else {
            continue;
        };
        let Some((name, value)) = header
            .split(';')
            .next()
            .and_then(|pair| pair.split_once('='))
        else {
            continue;
        };
        let name = name.trim();
        let value = value.trim();
        if !PUBLIC_GUEST_COOKIE_NAMES.contains(&name)
            || value.is_empty()
            || value.len() > 4_096
            || value.bytes().any(|byte| {
                byte == b';'
                    || byte == b','
                    || byte.is_ascii_control()
                    || byte.is_ascii_whitespace()
            })
        {
            continue;
        }
        if let Some((_, previous)) = pairs
            .iter_mut()
            .find(|(previous_name, _)| previous_name == name)
        {
            *previous = value.to_owned();
        } else {
            pairs.push((name.to_owned(), value.to_owned()));
        }
    }
    if !pairs.iter().any(|(name, _)| name == "ttwid") {
        return None;
    }
    Some(
        pairs
            .into_iter()
            .map(|(name, value)| format!("{name}={value}"))
            .collect::<Vec<_>>()
            .join("; "),
    )
}

async fn run_session<F>(
    events: F,
    args: DouyinDanmakuArgs,
    route: ProxyRoute,
    mode: SessionMode,
) -> AppResult<()>
where
    F: Fn(ChatUpdate) + Send + Sync,
{
    let mut policy = ReconnectPolicy::with_defaults("douyin");
    loop {
        emit_system(&events, "正在连接抖音弹幕服务器…");
        let reason = run_connection_once(&events, &args, &route, mode).await?;
        let failure = ChatFailure::from_reason(&reason);
        match policy.on_disconnect(reason) {
            Decision::Retry { delay, notice } => {
                emit_system(&events, notice);
                events(ChatUpdate::Reconnecting);
                time::sleep(delay).await;
            }
            Decision::Stop { notice, cause } => {
                emit_system(&events, notice);
                if mode != SessionMode::Legacy {
                    let failure = if cause == StopCause::Refused {
                        ChatFailure::Rejected
                    } else {
                        failure
                    };
                    return Err(failure.error(mode));
                }
                return Ok(());
            }
        }
    }
}

#[derive(Debug)]
struct ConnectFailure {
    /// 边缘节点有应答时，失败 WSS 握手的 HTTP 状态码。
    http_status: Option<u16>,
    message: String,
}

async fn run_connection_once<F>(
    events: &F,
    args: &DouyinDanmakuArgs,
    route: &ProxyRoute,
    mode: SessionMode,
) -> AppResult<DisconnectReason>
where
    F: Fn(ChatUpdate) + ?Sized,
{
    let hosts = douyin_ws_hosts();
    let mut last_failure: Option<ConnectFailure> = None;
    let mut connected = None;
    for host in hosts {
        let url = match build_wss_url(&host, args) {
            Ok(url) => url,
            Err(_) => continue,
        };
        let mut request = match url.clone().into_client_request() {
            Ok(request) => request,
            Err(_) => continue,
        };
        for (name, value) in &args.headers {
            let Ok(name) = HeaderName::from_bytes(name.trim().as_bytes()) else {
                continue;
            };
            let Ok(mut value) = HeaderValue::from_str(value.trim()) else {
                continue;
            };
            if name == COOKIE {
                value.set_sensitive(true);
            }
            request.headers_mut().insert(name, value);
        }

        // 边缘节点会轮换，逐个按实际 authority 判定绕过与上游代理。
        let proxy = match ConnectProxy::from_route(route, &format!("{host}:443"), "douyin", "抖音")
        {
            Ok(proxy) => proxy,
            Err(error) => return Ok(DisconnectReason::fatal(error.message)),
        };
        let outcome = tokio::time::timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS), async {
            let stream = open_websocket_transport(proxy.as_ref(), &host, 443, None)
                .await
                .map_err(|message| WsError::Io(std::io::Error::other(message)))?;
            client_async_tls_with_config(request, stream, None, None)
                .await
                .map(|(ws, _)| ws)
        })
        .await;
        match outcome {
            Ok(Ok(ws)) => {
                connected = Some(ws);
                break;
            }
            Ok(Err(error)) => {
                let failure = connect_failure(&error);
                tracing::warn!(
                    host,
                    http_status = failure.http_status,
                    "douyin danmaku handshake failed"
                );
                if mode == SessionMode::WebAccount
                    && let Some(error) = account_handshake_error(failure.http_status)
                {
                    return Err(error);
                }
                last_failure = Some(failure);
            }
            Err(_) => {
                tracing::warn!(host, "douyin danmaku handshake timed out");
                last_failure = Some(ConnectFailure {
                    http_status: None,
                    message: format!("连接超时（{host}）"),
                });
            }
        }
    }

    let Some(ws) = connected else {
        let failure = last_failure.unwrap_or_else(|| ConnectFailure {
            http_status: None,
            message: "所有弹幕服务器均连接失败".into(),
        });
        return Ok(connect_failure_reason(failure, mode));
    };
    tracing::info!(site = "douyin", "danmaku websocket connected");

    let connected_at = Instant::now();
    let (mut write, mut read) = ws.split();
    if write
        .send(Message::Binary(HEARTBEAT.to_vec().into()))
        .await
        .is_err()
    {
        return Ok(DisconnectReason::transient("心跳发送失败"));
    }

    emit_system(events, "抖音弹幕服务器连接成功");
    events(ChatUpdate::Connected);
    let mut heartbeat = time::interval(args.heartbeat_interval);
    // `interval` 会立即触发一次；把那一次 tick 消费掉，
    // 因为上面开场的心跳已经发送过了。
    heartbeat.tick().await;

    let mut msg_count: u64 = 0;
    loop {
        tokio::select! {
            _ = heartbeat.tick() => {
                if write.send(Message::Binary(HEARTBEAT.to_vec().into())).await.is_err() {
                    break;
                }
            }
            incoming = read.next() => match incoming {
                Some(Ok(Message::Binary(bytes))) => {
                    match decode_push_frame(&bytes)
                        .and_then(|decoded| {
                            let payload = maybe_gunzip(decoded.payload)?;
                            let ack = decode_response(&payload, &mut |message_id, event| {
                                msg_count += 1;
                                emit_event_with_id(events, message_id, event);
                            })?;
                            Ok((decoded, ack))
                        }) {
                        Ok((decoded, ack)) => {
                            if ack.need_ack {
                                let frame = encode_ack(decoded.log_id, ack.internal_ext.as_bytes());
                                if write.send(Message::Binary(frame.into())).await.is_err() {
                                    break;
                                }
                            }
                        }
                        Err(error) => {
                            tracing::warn!(site = "douyin", "danmaku frame dropped: {error}");
                        }
                    }
                }
                Some(Ok(Message::Ping(payload))) => {
                    let _ = write.send(Message::Pong(payload)).await;
                }
                Some(Ok(Message::Close(_))) | None => break,
                Some(Ok(_)) => {}
                Some(Err(_)) => break,
            }
        }
    }
    Ok(DisconnectReason::Dropped {
        messages: msg_count,
        connected_for: connected_at.elapsed(),
        // 这个循环退出时不保留传输层原因；策略会退回到其稳定的概要描述。
        detail: None,
    })
}

fn account_handshake_error(status: Option<u16>) -> Option<AppError> {
    match status {
        Some(401) => Some(account_login_required()),
        Some(400..=499) => Some(ChatFailure::Rejected.error(SessionMode::WebAccount)),
        _ => None,
    }
}

fn connect_failure(error: &WsError) -> ConnectFailure {
    let http_status = match error {
        WsError::Http(response) => Some(response.status().as_u16()),
        _ => None,
    };
    ConnectFailure {
        http_status,
        message: error.to_string(),
    }
}

#[derive(Debug)]
struct PushFrame<'a> {
    log_id: u64,
    payload: &'a [u8],
}

#[derive(Default)]
struct ResponseAck {
    need_ack: bool,
    internal_ext: String,
}

fn decode_push_frame(bytes: &[u8]) -> AppResult<PushFrame<'_>> {
    let mut reader = ProtoReader::new(bytes);
    let mut log_id = 0;
    let mut payload = None;
    while let Some((field, value)) = reader.next_field().map_err(proto_error)? {
        match (field, value) {
            (2, ProtoValue::Varint(value)) => log_id = value,
            (8, ProtoValue::Bytes(value)) => payload = Some(value),
            _ => {}
        }
    }
    let payload = payload.ok_or_else(|| {
        AppError::new("douyin_frame_invalid", "抖音弹幕帧缺少内容").with_site("douyin")
    })?;
    Ok(PushFrame { log_id, payload })
}

fn maybe_gunzip(payload: &[u8]) -> AppResult<Vec<u8>> {
    if !payload.starts_with(&[0x1f, 0x8b]) {
        return Ok(payload.to_vec());
    }
    let decoder = GzDecoder::new(payload);
    let mut limited = decoder.take(MAX_DECOMPRESSED_FRAME_BYTES + 1);
    let mut out = Vec::new();
    limited.read_to_end(&mut out).map_err(|error| {
        AppError::new(
            "douyin_payload_decompress_failed",
            format!("抖音弹幕内容解压失败：{error}"),
        )
        .with_site("douyin")
    })?;
    if out.len() as u64 > MAX_DECOMPRESSED_FRAME_BYTES {
        return Err(
            AppError::new("douyin_payload_too_large", "抖音弹幕帧过大，已拒绝处理")
                .with_site("douyin"),
        );
    }
    Ok(out)
}

/// 解析一帧 Response，并把每条消息及其平台消息 ID 交给共享去重入口。
/// 外层 Message 的 `msg_id` 是权威值；旧节点只在 Common 中携带该字段时，
/// 才用 Common 兜底。ID 为 0 或缺失时不去重，但消息仍按原样投递。
fn decode_response(
    payload: &[u8],
    emit: &mut impl FnMut(Option<String>, DanmakuEvent),
) -> AppResult<ResponseAck> {
    let mut reader = ProtoReader::new(payload);
    let mut ack = ResponseAck::default();
    while let Some((field, value)) = reader.next_field().map_err(proto_error)? {
        match (field, value) {
            (1, ProtoValue::Bytes(message)) => {
                let (message_id, event) = decode_message(message)?;
                if let Some(event) = event {
                    emit(message_id, event);
                }
            }
            (5, ProtoValue::Bytes(value)) => ack.internal_ext = bounded_text(value, 4_096),
            (9, ProtoValue::Varint(value)) => ack.need_ack = value != 0,
            _ => {}
        }
    }
    Ok(ack)
}

fn decode_message(bytes: &[u8]) -> AppResult<(Option<String>, Option<DanmakuEvent>)> {
    let mut reader = ProtoReader::new(bytes);
    let mut method = String::new();
    let mut payload = None;
    let mut message_id = 0u64;
    while let Some((field, value)) = reader.next_field().map_err(proto_error)? {
        match (field, value) {
            (1, ProtoValue::Bytes(value)) => method = bounded_text(value, 96),
            (2, ProtoValue::Bytes(value)) => payload = Some(value),
            (3, ProtoValue::Varint(value)) => message_id = value,
            _ => {}
        }
    }
    let Some(payload) = payload else {
        return Ok((None, None));
    };
    let event = match method.as_str() {
        "WebcastChatMessage" => decode_chat(payload),
        "WebcastEmojiChatMessage" => decode_emoji_chat(payload),
        "WebcastGiftMessage" => decode_gift(payload),
        "WebcastLikeMessage" => decode_like(payload),
        "WebcastMemberMessage" => decode_member(payload),
        "WebcastSocialMessage" => decode_social(payload),
        _ => Ok(None),
    }?;
    if message_id == 0 && event.is_some() {
        message_id = common_message_id(payload);
    }
    let message_id = (message_id != 0).then(|| message_id.to_string());
    Ok((message_id, event))
}

/// 旧版推送可能把消息 ID 放在各类消息共有的 Common field 2 中。
fn common_message_id(payload: &[u8]) -> u64 {
    let mut reader = ProtoReader::new(payload);
    // 消息 ID 只是去重辅助信息；Common 或主体字段的未知编码不应让整帧内容
    // 被丢弃。读不动时按「没有 ID」处理，内容仍由原有解码器负责。
    while let Some((field, value)) = reader.next_field().ok().flatten() {
        if let (1, ProtoValue::Bytes(common)) = (field, value) {
            let mut common = ProtoReader::new(common);
            while let Some((field, value)) = common.next_field().ok().flatten() {
                if let (2, ProtoValue::Varint(value)) = (field, value)
                    && value != 0
                {
                    return value;
                }
            }
        }
    }
    0
}

fn decode_chat(bytes: &[u8]) -> AppResult<Option<DanmakuEvent>> {
    let mut reader = ProtoReader::new(bytes);
    let mut user = String::new();
    let mut content = String::new();
    while let Some((field, value)) = reader.next_field().map_err(proto_error)? {
        match (field, value) {
            (2, ProtoValue::Bytes(value)) => user = decode_user_name(value)?,
            (3, ProtoValue::Bytes(value)) => content = bounded_text(value, MAX_EVENT_TEXT_CHARS),
            _ => {}
        }
    }
    event_if_content(DanmakuKind::Chat, user, content, None)
}

fn decode_emoji_chat(bytes: &[u8]) -> AppResult<Option<DanmakuEvent>> {
    let mut reader = ProtoReader::new(bytes);
    let mut user = String::new();
    let mut content = String::new();
    while let Some((field, value)) = reader.next_field().map_err(proto_error)? {
        match (field, value) {
            (2, ProtoValue::Bytes(value)) => user = decode_user_name(value)?,
            (5, ProtoValue::Bytes(value)) => content = bounded_text(value, MAX_EVENT_TEXT_CHARS),
            _ => {}
        }
    }
    event_if_content(DanmakuKind::Chat, user, content, None)
}

fn decode_gift(bytes: &[u8]) -> AppResult<Option<DanmakuEvent>> {
    let mut reader = ProtoReader::new(bytes);
    let mut user = String::new();
    let mut gift = String::new();
    let mut count = 0u64;
    while let Some((field, value)) = reader.next_field().map_err(proto_error)? {
        match (field, value) {
            (6 | 29, ProtoValue::Varint(value)) => count = count.max(value),
            (7, ProtoValue::Bytes(value)) => user = decode_user_name(value)?,
            (15, ProtoValue::Bytes(value)) => gift = decode_gift_name(value)?,
            _ => {}
        }
    }
    if gift.is_empty() {
        return Ok(None);
    }
    let count = count.max(1);
    event_if_content(
        DanmakuKind::Gift,
        user,
        format!("赠送 {gift} × {count}"),
        None,
    )
}

fn decode_like(bytes: &[u8]) -> AppResult<Option<DanmakuEvent>> {
    let mut reader = ProtoReader::new(bytes);
    let mut user = String::new();
    let mut count = 0u64;
    while let Some((field, value)) = reader.next_field().map_err(proto_error)? {
        match (field, value) {
            (2, ProtoValue::Varint(value)) => count = value,
            (5, ProtoValue::Bytes(value)) => user = decode_user_name(value)?,
            _ => {}
        }
    }
    if count == 0 {
        return Ok(None);
    }
    event_if_content(
        // 点赞属于平台互动通知而非用户撰写的聊天内容。把它与礼物归为一类，
        // 可让共享的礼物信息设置一致地隐藏这两类高频事件。
        DanmakuKind::Gift,
        user,
        format!("点赞 × {count}"),
        Some("#ff8bab".into()),
    )
}

fn decode_member(bytes: &[u8]) -> AppResult<Option<DanmakuEvent>> {
    let mut reader = ProtoReader::new(bytes);
    let mut user = String::new();
    while let Some((field, value)) = reader.next_field().map_err(proto_error)? {
        if let (2, ProtoValue::Bytes(value)) = (field, value) {
            user = decode_user_name(value)?;
        }
    }
    event_if_content(
        DanmakuKind::Enter,
        user.clone(),
        if !user.is_empty() {
            format!("{user} 进入直播间")
        } else {
            Default::default()
        },
        None,
    )
}

fn decode_social(bytes: &[u8]) -> AppResult<Option<DanmakuEvent>> {
    let mut reader = ProtoReader::new(bytes);
    let mut user = String::new();
    let mut action = 0u64;
    while let Some((field, value)) = reader.next_field().map_err(proto_error)? {
        match (field, value) {
            (2, ProtoValue::Bytes(value)) => user = decode_user_name(value)?,
            (4, ProtoValue::Varint(value)) => action = value,
            _ => {}
        }
    }
    let content = match action {
        1 => format!("{user} 关注了主播"),
        3 => format!("{user} 分享了直播间"),
        _ => String::new(),
    };
    event_if_content(DanmakuKind::Social, user, content, None)
}

fn decode_user_name(bytes: &[u8]) -> AppResult<String> {
    let mut reader = ProtoReader::new(bytes);
    let mut nickname = String::new();
    while let Some((field, value)) = reader.next_field().map_err(proto_error)? {
        if let (3, ProtoValue::Bytes(value)) = (field, value) {
            nickname = bounded_text(value, MAX_USER_NAME_CHARS);
        }
    }
    Ok(nickname)
}

fn decode_gift_name(bytes: &[u8]) -> AppResult<String> {
    let mut reader = ProtoReader::new(bytes);
    let mut name = String::new();
    while let Some((field, value)) = reader.next_field().map_err(proto_error)? {
        if let (16, ProtoValue::Bytes(value)) = (field, value) {
            name = bounded_text(value, MAX_EVENT_TEXT_CHARS);
        }
    }
    Ok(name)
}

fn event_if_content(
    kind: DanmakuKind,
    user: String,
    content: String,
    color: Option<String>,
) -> AppResult<Option<DanmakuEvent>> {
    let content = content.trim().to_string();
    if content.is_empty() {
        return Ok(None);
    }
    Ok(Some(DanmakuEvent {
        kind,
        user: if user.trim().is_empty() {
            "用户".into()
        } else {
            user
        },
        is_self: false,
        user_id: None,
        content,
        color,
        spans: None,
        super_chat: None,
        ts: chrono::Utc::now().timestamp_millis(),
    }))
}

fn bounded_text(bytes: &[u8], max_chars: usize) -> String {
    String::from_utf8_lossy(bytes)
        .trim()
        .chars()
        .take(max_chars)
        .collect()
}

fn proto_error(reason: &'static str) -> AppError {
    AppError::new(
        "douyin_protocol_invalid",
        format!("抖音弹幕协议数据无效：{reason}"),
    )
    .with_site("douyin")
}

fn put_varint(value: u64, out: &mut Vec<u8>) {
    let mut value = value;
    while value >= 0x80 {
        out.push((value as u8 & 0x7f) | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

fn put_bytes(field: u32, value: &[u8], out: &mut Vec<u8>) {
    put_varint(u64::from(field << 3 | 2), out);
    put_varint(value.len() as u64, out);
    out.extend_from_slice(value);
}

fn put_uint(field: u32, value: u64, out: &mut Vec<u8>) {
    put_varint(u64::from(field << 3), out);
    put_varint(value, out);
}

fn encode_ack(log_id: u64, internal_ext: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(internal_ext.len() + 20);
    if log_id != 0 {
        put_uint(2, log_id, &mut out);
    }
    put_bytes(7, b"ack", &mut out);
    put_bytes(8, internal_ext, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};

    fn collect_updates(updates: &std::sync::Mutex<Vec<ChatUpdate>>) -> impl Fn(ChatUpdate) + '_ {
        move |update| updates.lock().unwrap().push(update)
    }

    /// 抖音接收链路必须按应用代理路由拨号，而不是 `connect_async` 的固定直连：
    /// 后者无法表达自定义或系统代理，自动/自定义模式下会静默绕过设置。
    /// 边缘节点会轮换，这里断言每个候选主机都按自己的 authority 走隧道。
    #[tokio::test]
    async fn receive_gateway_dials_through_the_configured_proxy() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            // 只接受前两个候选节点的 CONNECT；TLS 不完整时链路会继续轮换。
            let mut requests = Vec::new();
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut headers = Vec::new();
                while !headers.ends_with(b"\r\n\r\n") {
                    assert!(headers.len() < 4096);
                    headers.push(stream.read_u8().await.unwrap());
                }
                let headers = String::from_utf8(headers).unwrap();
                requests.push(headers.lines().next().unwrap().to_string());
                stream
                    .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                    .await
                    .unwrap();
            }
            requests
        });
        let args = DouyinDanmakuArgs {
            room_id: "522864404974".into(),
            user_unique_id: "1".into(),
            signature: "fixture".into(),
            internal_ext: "fixture".into(),
            headers: HashMap::new(),
            heartbeat_interval: Duration::from_secs(10),
        };
        let route = ProxyRoute::Custom(format!("http://{address}"));
        let updates = std::sync::Mutex::new(Vec::new());
        let events = collect_updates(&updates);

        // 一次连接尝试足够：固定代理不会完成 TLS，函数在遇到首个瞬时失败后
        // 仍会尝试下一候选节点，因此这里只取受到两次 CONNECT 前的状态。
        let _ = time::timeout(
            Duration::from_secs(5),
            run_connection_once(&events, &args, &route, SessionMode::Legacy),
        )
        .await;

        let requests = server.await.unwrap();
        assert_eq!(
            requests,
            [
                format!("CONNECT {}:443 HTTP/1.1", DOUYIN_WS_HOSTS[0]),
                format!("CONNECT {}:443 HTTP/1.1", DOUYIN_WS_HOSTS[1]),
            ]
        );
    }

    fn field_bytes(field: u32, value: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        put_bytes(field, value, &mut out);
        out
    }

    fn field_uint(field: u32, value: u64) -> Vec<u8> {
        let mut out = Vec::new();
        put_uint(field, value, &mut out);
        out
    }

    fn chat_message(method: &[u8], content: &[u8]) -> Vec<u8> {
        let user = field_bytes(3, "小明".as_bytes());
        let mut chat = field_bytes(2, &user);
        chat.extend(field_bytes(3, content));
        let mut message = field_bytes(1, method);
        message.extend(field_bytes(2, &chat));
        message
    }

    fn chat_with_common(content: &[u8], message_id: u64) -> Vec<u8> {
        let mut common = field_uint(1, 1);
        common.extend(field_uint(2, message_id));
        let mut chat = field_bytes(1, &common);
        chat.extend(field_bytes(2, &field_bytes(3, "小明".as_bytes())));
        chat.extend(field_bytes(3, content));
        chat
    }

    fn collect_events(payload: &[u8]) -> Vec<(Option<String>, DanmakuEvent)> {
        let mut events = Vec::new();
        decode_response(payload, &mut |message_id, event| {
            events.push((message_id, event));
        })
        .unwrap();
        events
    }

    #[test]
    fn decodes_gzipped_chat_and_ack_metadata() {
        let message = chat_message(b"WebcastChatMessage", "你好，直播间！".as_bytes());
        let mut response = field_bytes(1, &message);
        response.extend(field_bytes(5, b"cursor=abc"));
        response.extend(field_uint(9, 1));

        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        std::io::Write::write_all(&mut encoder, &response).unwrap();
        let compressed = encoder.finish().unwrap();
        let mut frame = field_uint(2, 42);
        frame.extend(field_bytes(8, &compressed));

        let decoded = decode_push_frame(&frame).unwrap();
        assert_eq!(decoded.log_id, 42);
        let payload = maybe_gunzip(decoded.payload).unwrap();
        let mut events = Vec::new();
        let mut message_ids = Vec::new();
        let ack = decode_response(&payload, &mut |message_id, event| {
            message_ids.push(message_id);
            events.push(event);
        })
        .unwrap();
        assert!(ack.need_ack);
        assert_eq!(ack.internal_ext, "cursor=abc");
        assert_eq!(events.len(), 1);
        assert_eq!(message_ids, vec![None]);
        assert_eq!(events[0].user, "小明");
        assert_eq!(events[0].content, "你好，直播间！");

        let ack_bytes = encode_ack(decoded.log_id, ack.internal_ext.as_bytes());
        let ack_frame = decode_push_frame(&ack_bytes).unwrap();
        assert_eq!(ack_frame.log_id, 42);
    }

    #[test]
    fn decodes_gift_and_member_messages() {
        let user = field_bytes(3, "观众".as_bytes());
        let gift = field_bytes(16, "小心心".as_bytes());
        let mut gift_body = field_bytes(7, &user);
        gift_body.extend(field_uint(29, 3));
        gift_body.extend(field_bytes(15, &gift));
        let mut gift_message = field_bytes(1, b"WebcastGiftMessage");
        gift_message.extend(field_bytes(2, &gift_body));

        let member_body = field_bytes(2, &user);
        let mut member_message = field_bytes(1, b"WebcastMemberMessage");
        member_message.extend(field_bytes(2, &member_body));

        let mut response = field_bytes(1, &gift_message);
        response.extend(field_bytes(1, &member_message));
        let events = collect_events(&response);

        assert_eq!(events.len(), 2);
        assert!(matches!(events[0].1.kind, DanmakuKind::Gift));
        assert_eq!(events[0].1.content, "赠送 小心心 × 3");
        assert!(matches!(events[1].1.kind, DanmakuKind::Enter));
    }

    #[test]
    fn decodes_likes_as_filterable_gift_messages() {
        let user = field_bytes(3, "观众".as_bytes());
        let mut like_body = field_uint(2, 33);
        like_body.extend(field_bytes(5, &user));
        let mut like_message = field_bytes(1, b"WebcastLikeMessage");
        like_message.extend(field_bytes(2, &like_body));

        let events = collect_events(&field_bytes(1, &like_message));

        assert_eq!(events.len(), 1);
        assert!(matches!(events[0].1.kind, DanmakuKind::Gift));
        assert_eq!(events[0].1.user, "观众");
        assert_eq!(events[0].1.content, "点赞 × 33");
    }

    #[test]
    fn decodes_follow_and_share_notices_as_social_messages() {
        let user = field_bytes(3, "阿森纳".as_bytes());
        let mut follow_body = field_bytes(2, &user);
        follow_body.extend(field_uint(4, 1));
        let mut follow_message = field_bytes(1, b"WebcastSocialMessage");
        follow_message.extend(field_bytes(2, &follow_body));

        let mut share_body = field_bytes(2, &user);
        share_body.extend(field_uint(4, 3));
        let mut share_message = field_bytes(1, b"WebcastSocialMessage");
        share_message.extend(field_bytes(2, &share_body));

        let mut response = field_bytes(1, &follow_message);
        response.extend(field_bytes(1, &share_message));
        let events = collect_events(&response);

        assert_eq!(events.len(), 2);
        assert!(
            events
                .iter()
                .all(|(_, event)| matches!(event.kind, DanmakuKind::Social))
        );
        assert_eq!(events[0].1.content, "阿森纳 关注了主播");
        assert_eq!(events[1].1.content, "阿森纳 分享了直播间");
    }

    #[test]
    fn extracts_message_id_for_http_write_deduplication() {
        // 官网 HTTP 成功响应给的是 msg_id_str 字符串；WSS 外层 field3 也是
        // 同一条消息的十进制 ID。Common field2 只作为旧帧的兜底来源。
        let chat = chat_with_common("你好".as_bytes(), 987654321);
        let mut message = field_bytes(1, b"WebcastChatMessage");
        message.extend(field_bytes(2, &chat));
        message.extend(field_uint(3, 7706880368884470826));
        let mut response = field_bytes(1, &message);

        let chat = chat_with_common("兜底".as_bytes(), 123456789);
        let mut fallback = field_bytes(1, b"WebcastChatMessage");
        fallback.extend(field_bytes(2, &chat));
        fallback.extend(field_uint(3, 0));
        response.extend(field_bytes(1, &fallback));

        let no_id = chat_message(b"WebcastChatMessage", "无编号".as_bytes());
        response.extend(field_bytes(1, &no_id));

        let events = collect_events(&response);
        assert_eq!(events.len(), 3);
        assert_eq!(
            events[0].0.as_deref(),
            Some("7706880368884470826"),
            "外层 msg_id 优先于 Common"
        );
        assert_eq!(events[1].0.as_deref(), Some("123456789"));
        assert_eq!(events[2].0, None);
        assert_eq!(events[0].1.content, "你好");
        assert_eq!(events[1].1.content, "兜底");
        assert_eq!(events[2].1.content, "无编号");
    }

    #[test]
    fn builds_signed_connection_and_per_host_wss_url() {
        let raw = serde_json::json!({
            "room_id": "1234567890123456789",
            "web_rid": "522864404974",
        });
        let args = build_connection("522864404974", &raw, "ttwid=fixture").unwrap();
        assert_eq!(args.room_id, "1234567890123456789");
        assert_eq!(args.user_unique_id.len(), 12);
        assert!(
            args.user_unique_id
                .bytes()
                .all(|byte| byte.is_ascii_digit())
        );
        assert!(!args.signature.is_empty());
        assert!(
            args.internal_ext
                .contains("wss_push_room_id:1234567890123456789")
        );
        assert!(args.internal_ext.contains("wss_push_did:"));
        assert_eq!(
            args.headers.get("Cookie").map(String::as_str),
            Some("ttwid=fixture")
        );
        assert_eq!(
            args.headers.get("Origin").map(String::as_str),
            Some("https://live.douyin.com")
        );

        let url =
            Url::parse(&build_wss_url("webcast3-ws-web-lq.douyin.com", &args).unwrap()).unwrap();
        assert_eq!(url.scheme(), "wss");
        assert!(url.as_str().contains("webcast3-ws-web-lq.douyin.com"));
        let pairs: HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(
            pairs.get("room_id").map(String::as_str),
            Some("1234567890123456789")
        );
        assert_eq!(pairs.get("aid").map(String::as_str), Some("6383"));
        assert!(
            pairs
                .get("signature")
                .is_some_and(|value| !value.is_empty())
        );
        assert_eq!(
            pairs.get("internal_ext").map(String::as_str),
            Some(args.internal_ext.as_str())
        );
        assert!(
            pairs
                .get("user_unique_id")
                .is_some_and(|value| value.len() == 12)
        );
    }

    #[test]
    fn build_connection_prefers_the_render_data_web_id() {
        let raw = serde_json::json!({
            "room_id": "1234567890123456789",
            "user_unique_id": "7392091211001140287",
        });
        let args = build_connection("522864404974", &raw, "").unwrap();
        assert_eq!(args.user_unique_id, "7392091211001140287");
        assert!(
            args.internal_ext
                .contains("wss_push_did:7392091211001140287")
        );

        // 没有会话 web id 时，匿名兜底值是 12 位数字。
        let raw = serde_json::json!({ "room_id": "1234567890123456789" });
        let args = build_connection("522864404974", &raw, "").unwrap();
        assert_eq!(args.user_unique_id.len(), 12);
        assert!(
            args.user_unique_id
                .bytes()
                .all(|byte| byte.is_ascii_digit())
        );
    }

    /// 填入抖音 cookie 曾直接导致弹幕不可用：房间页会把会话的 `s_v_web_id`
    /// 作为 `user_unique_id` 带上，而该值无法用于签名，
    /// 于是握手失败并报「无效的抖音用户标识」。
    /// 它必须降级为匿名 id。
    #[test]
    fn build_connection_falls_back_when_the_session_web_id_is_unsignable() {
        let raw = serde_json::json!({
            "room_id": "1234567890123456789",
            "user_unique_id": "verify_m9x0k1a2_HqLpZzXk_8T1c_4Vd2_Wm5NpQrStUvW",
        });
        let args = build_connection("522864404974", &raw, "").expect("connection");
        assert_eq!(args.user_unique_id.len(), 12);
        assert!(
            args.user_unique_id
                .bytes()
                .all(|byte| byte.is_ascii_digit())
        );
        assert!(!args.signature.is_empty());
        assert!(
            args.internal_ext
                .contains(&format!("wss_push_did:{}", args.user_unique_id))
        );
    }

    #[test]
    fn public_connection_uses_only_the_internal_room_id_and_no_cookie() {
        let args = build_public_connection("1234567890123456789").expect("connection");
        assert_eq!(args.room_id, "1234567890123456789");
        assert_eq!(args.user_unique_id.len(), 12);
        assert!(!args.headers.contains_key("Cookie"));
        assert!(
            args.internal_ext
                .contains("wss_push_room_id:1234567890123456789")
        );
        assert!(build_public_connection("522864404974").is_err());
        assert!(build_public_connection("https://live.douyin.com/522864404974").is_err());
    }

    #[test]
    fn web_chat_uses_page_identity_and_keeps_credentials_out_of_debug() {
        let page = r#"<script id="RENDER_DATA" type="application/json">%7B%22app%22%3A%7B%22odin%22%3A%7B%22user_unique_id%22%3A%227392091211001140287%22%7D%7D%7D</script>"#;
        let cookie = "sessionid=fixture-cookie; s_v_web_id=abc123";
        assert!(has_account_cookie(cookie));
        assert!(!has_account_cookie("ttwid=guest; sessionid="));
        let args = build_account_connection("7708834481884910130".into(), page, cookie).unwrap();
        assert_eq!(args.user_unique_id, "7392091211001140287");
        assert_eq!(args.headers.get("Cookie").map(String::as_str), Some(cookie));
        assert!(!format!("{args:?}").contains("fixture-cookie"));
        assert_eq!(
            page_url(Some("646454278948")).as_str(),
            "https://live.douyin.com/646454278948"
        );
        assert_eq!(
            page_url(Some("https://example.test/42")).as_str(),
            LIVE_ROOT
        );
        assert_eq!(
            account_handshake_error(Some(401)).unwrap().code,
            "douyin_danmaku_account_login_required"
        );
        assert_eq!(
            account_handshake_error(Some(429)).unwrap().code,
            "douyin_danmaku_account_rejected"
        );
        assert!(account_handshake_error(Some(504)).is_none());
    }

    #[test]
    fn public_guest_cookie_keeps_only_known_anonymous_fields() {
        let mut headers = HeaderMap::new();
        for value in [
            "ttwid=old; Path=/; HttpOnly",
            "sessionid=account-secret; Path=/",
            "msToken=unrelated-token; Path=/",
            "UIFID_TEMP=fill; Path=/",
            "ttwid=new; Path=/",
        ] {
            headers.append(SET_COOKIE, HeaderValue::from_static(value));
        }

        assert_eq!(
            public_guest_cookie(&headers).as_deref(),
            Some("ttwid=new; UIFID_TEMP=fill")
        );

        let mut fill_only = HeaderMap::new();
        fill_only.append(
            SET_COOKIE,
            HeaderValue::from_static("UIFID_TEMP=fill; Path=/"),
        );
        assert_eq!(public_guest_cookie(&fill_only), None);
    }

    #[test]
    fn public_home_requires_the_exact_trusted_https_url() {
        for accepted in ["https://live.douyin.com/"] {
            assert!(is_trusted_public_home_url(&Url::parse(accepted).unwrap()));
        }
        for rejected in [
            "http://live.douyin.com/",
            "https://www.douyin.com/",
            "https://live.douyin.com/646454278948",
            "https://live.douyin.com:8443/",
            "https://live.douyin.com/?redirect=1",
            "https://user:password@live.douyin.com/",
        ] {
            assert!(
                !is_trusted_public_home_url(&Url::parse(rejected).unwrap()),
                "{rejected}"
            );
        }
    }

    /// 握手状态决定重试类别，因此凭据被拒时直接停止，
    /// 而不是为边缘节点已经给出的答复
    /// 再花掉五分钟的退避排程。
    #[test]
    fn handshake_status_selects_the_retry_class() {
        let failure = |status: Option<u16>| ConnectFailure {
            http_status: status,
            message: "handshake".into(),
        };

        assert!(matches!(
            connect_failure_reason(failure(Some(401)), SessionMode::Legacy),
            DisconnectReason::Fatal { .. }
        ));
        for blocked in [403, 429] {
            match connect_failure_reason(failure(Some(blocked)), SessionMode::Legacy) {
                DisconnectReason::Throttled { floor, max, .. } => {
                    assert_eq!(floor.as_secs(), RECONNECT_BACKOFF_BLOCKED_FLOOR_SECS);
                    assert_eq!(max.as_secs(), RECONNECT_BACKOFF_BLOCKED_MAX_SECS);
                }
                other => panic!("expected throttling for {blocked}, got {other:?}"),
            }
        }
        match connect_failure_reason(failure(Some(504)), SessionMode::Legacy) {
            DisconnectReason::Throttled { floor, max, .. } => {
                assert_eq!(floor.as_secs(), RECONNECT_BACKOFF_GATEWAY_FLOOR_SECS);
                assert_eq!(max.as_secs(), RECONNECT_BACKOFF_GATEWAY_MAX_SECS);
            }
            other => panic!("expected gateway throttling, got {other:?}"),
        }
        // 无应答的拨号（DNS、TLS、超时）继续按普通节奏重试。
        assert!(matches!(
            connect_failure_reason(failure(None), SessionMode::Legacy),
            DisconnectReason::Transient { .. }
        ));

        for rejected in [401, 403, 429] {
            assert!(matches!(
                connect_failure_reason(failure(Some(rejected)), SessionMode::Public),
                DisconnectReason::Fatal { .. }
            ));
        }
        assert!(matches!(
            connect_failure_reason(failure(Some(504)), SessionMode::Public),
            DisconnectReason::Transient { .. }
        ));
    }

    #[test]
    fn generate_user_unique_id_is_twelve_digits() {
        let uid = generate_user_unique_id();
        assert_eq!(uid.len(), 12);
        assert!(uid.bytes().all(|byte| byte.is_ascii_digit()));
    }
}
