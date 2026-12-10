//! 斗鱼认证发送状态机。
//!
//! 匿名接收、STT 分帧/解析和重连位于 [`crate::douyu`]。本模块只保存与账号
//! Cookie 绑定的发送流程，并通过宿主传入的代理路由建立一次性连接。

use std::collections::BTreeSet;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures_util::{
    SinkExt, StreamExt,
    stream::{SplitSink, SplitStream},
};
use md5::{Digest, Md5};
use reqwest::Url;
use rlive_live::error::{AppError, AppResult};
use rlive_live::http_client::build_no_redirect_client;
use rlive_live::sites::json::safe_upstream_text;
use rlive_settings::proxy::ProxyRoute;
use serde::Deserialize;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::time;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::{WebSocketStream, client_async_tls_with_config, tungstenite::Message};
use uuid::Uuid;

use crate::bilibili::cookie_value;
use crate::douyu::{for_each_packet, serialize_packet, stt_field, stt_type, unescape_slash_at};
use crate::proxy::{ConnectProxy, open_websocket_transport};

/// 取自当前第一方 Web 房间客户端的观测值。它们是协议标识符，
/// 不是 rLive 的发布版本号。
const LOGIN_PROTOCOL_VERSION: &str = "20220825";
const LOGIN_APP_VERSION: &str = "218101901";
const LOGIN_VK_SALT: &str = r#"r5*^5;}2#${XF[h+;'./.Q'1;,-]f'p["#;
const SEND_LOGIN_TIMEOUT: Duration = Duration::from_secs(8);
const SEND_RESULT_OBSERVE_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_SEND_ENCRYPTION_TOKEN_BYTES: usize = 256;
const MAX_SEND_ENCRYPTION_KEY_VERSION_BYTES: usize = 64;
// 第一方客户端从网络响应中收到这个数字，并为每个取值做一次 MD5 运算。
// 这里为合法的轮换保留充足上限，同时防止格式错误的响应
// 把一次明确的单条发送变成无界的 CPU 任务。
const MAX_SEND_ENCRYPTION_ITERATIONS: u32 = 10_000;
/// 房间可能施加更短的账号级限制。这个客户端侧的上限
/// 只是手工编写纯文本消息的防御性约束。
const MAX_OUTGOING_CHAT_UTF16_UNITS: usize = 100;
const SEND_PROXY_DISCOVERY_URL: &str = "https://www.douyu.com/swf_api/getProxyServer";
const SEND_ENCRYPTION_URL: &str = "https://www.douyu.com/wgapi/livenc/liveweb/websec/getEncryption";
const SEND_PROXY_HOST: &str = "wsproxy.douyu.com";
const SEND_PROXY_PORTS: &[u16] = &[6671, 6672, 6673, 6674, 6675];
const SEND_BROWSER_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/// 用于认证当前斗鱼 STT 聊天会话的浏览器 cookie 取值。Web 客户端会在普通聊天
/// 数据包中同时提供账号身份和设备身份；只接受历史上那三个登录字段，
/// 会让本地预检看起来就绪，
/// 却产出一个被网关静默丢弃的数据包。
///
/// 不要派生 `Debug`：调用方绝不能无意间把这些值写进日志或界面错误信息。
/// 它们只在用户明确发起的一次发送期间，从本地账号存储中复制出来。
#[derive(Clone)]
struct DouyuSendCredentials {
    username: String,
    uid: String,
    stk: String,
    ltkid: String,
    did: String,
    biz: String,
    dmjwt: String,
}

#[derive(Debug, Clone, Copy)]
struct DouyuSendTimestamp {
    seconds: u64,
    milliseconds: u128,
}

/// 经过认证的业务 websocket 的公开发现响应（有文档记载）。它刻意与弹幕读取
/// 服务器区分开：把 Cookie 派生的 STT 登录包发给读取网关既无法正确认证，
/// 也无法安全重试。
#[derive(Debug, Deserialize)]
struct SendProxyDiscoveryResponse {
    #[serde(default)]
    error: i64,
    #[serde(default)]
    servers: Vec<SendProxyServer>,
}

#[derive(Debug, Deserialize)]
struct SendProxyServer {
    ip: String,
    port: SendProxyPort,
}

/// 仅用于短时效网关挑战的公钥材料。它绝不包含用户的 Cookie 或 JWT，
/// 但仍应保持在本地：暴露它会让将来的协议变更
/// 过于容易被指纹识别。
#[derive(Deserialize)]
struct SendEncryptionResponse {
    #[serde(default)]
    error: i64,
    #[serde(default)]
    data: Option<SendEncryptionData>,
}

#[derive(Deserialize)]
struct SendEncryptionData {
    rand_str: String,
    enc_time: u32,
    cpp: SendEncryptionCpp,
}

#[derive(Deserialize)]
struct SendEncryptionCpp {
    danmu: SendEncryptionDanmu,
}

#[derive(Deserialize)]
struct SendEncryptionDanmu {
    key_ver: String,
    key: String,
}

struct SendEncryptionKey {
    key_version: String,
    key: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SendGatewayChallenge {
    nonce: String,
    iterations: u32,
}

/// 该接口返回的端口既出现过 JSON 数字也出现过十进制字符串。
/// 两种形态都接受，然后在打开 WebSocket 之前
/// 把最终取值限制在固定白名单内。
#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum SendProxyPort {
    Number(u16),
    Text(String),
}

impl SendProxyPort {
    fn parse(self) -> Option<u16> {
        match self {
            Self::Number(port) => Some(port),
            Self::Text(port) => port.parse().ok(),
        }
    }
}

fn cookie_value_any(cookie: &str, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| {
        cookie_value(cookie, key)
            // STT 网关使用的 Cookie 字段都是简短的不透明 token。
            // 在它变成 websocket 帧之前先拒绝异常的手工输入，
            // 同时把真实取值保留在本地。
            .filter(|value| value.len() <= 4_096)
    })
}

fn numeric_cookie_value(value: String) -> Option<String> {
    (!value.is_empty() && value.len() <= 32 && value.bytes().all(|byte| byte.is_ascii_digit()))
        .then_some(value)
}

fn credentials_from_cookie(cookie: &str) -> Option<DouyuSendCredentials> {
    let username = cookie_value_any(cookie, &["acf_username"])?;
    let uid = cookie_value_any(cookie, &["acf_uid", "uid"])
        .or_else(|| {
            username
                .clone()
                .bytes()
                .all(|byte| byte.is_ascii_digit())
                .then_some(username.clone())
        })
        .and_then(numeric_cookie_value)?;
    let stk = cookie_value_any(cookie, &["acf_stk"])?;
    // 较旧的浏览器会话和部分扫码流程使用带下划线包裹的写法。
    // 两种形式都接受，使用户可以直接粘贴完整的 Cookie header，
    // 而不必手工编辑 token。
    let ltkid = cookie_value_any(cookie, &["acf_ltkid", "_acf_ltkid_", "acf_ltkid_"])?;
    // 不要自行编造设备 id。它同时用于登录校验和与发出的 `dy` 字段，
    // 而每次请求随机生成会破坏浏览器会话绑定。`acf_devid` 出现在较新的
    // 导出 Cookie 中；`acf_did` / `dy_did` 由 Web 客户端自己生成。
    let did = cookie_value_any(cookie, &["acf_did", "dy_did", "acf_devid"])?;
    let biz = cookie_value_any(cookie, &["acf_biz"])?;
    // 普通聊天会话使用 DM 作用域的 token，而不是通用的 Web JWT。
    // 不要回退到 `acf_jwt_token`：它的受众不同。
    let dmjwt = cookie_value_any(cookie, &["acf_dmjwt_token", "dmjwt_token"])?;
    Some(DouyuSendCredentials {
        username,
        uid,
        stk,
        ltkid,
        did,
        biz,
        dmjwt,
    })
}

/// 保存的浏览器 Cookie 是否具备认证用户发起的普通聊天提交所需的会话字段。
pub fn has_send_credentials(cookie: &str) -> bool {
    credentials_from_cookie(cookie).is_some()
}

/// 在命令占用其短暂冷却之前，校验手工编写的普通聊天消息。
/// 斗鱼会在这个保守的本地安全约束之上再施加账号／房间级限制。
pub fn normalize_outgoing_message(value: &str) -> AppResult<String> {
    let message = value.trim();
    if message.is_empty() {
        return Err(AppError::new("douyu_send_empty", "请输入要发送的弹幕内容").with_site("douyu"));
    }
    if message.encode_utf16().count() > MAX_OUTGOING_CHAT_UTF16_UNITS {
        return Err(AppError::new(
            "douyu_send_too_long",
            format!("单条弹幕最多 {MAX_OUTGOING_CHAT_UTF16_UNITS} 个字符"),
        )
        .with_site("douyu"));
    }
    if message.chars().any(char::is_control) {
        return Err(
            AppError::new("douyu_send_invalid_text", "弹幕不能包含换行或控制字符")
                .with_site("douyu"),
        );
    }
    Ok(message.to_string())
}

/// 转义单个 STT 字段值。协议把 `@=` 和 `/` 用作结构分隔符，
/// 因此发出的用户文本和不透明 Cookie 值在放入数据包之前必须先编码。
fn escape_stt(value: &str) -> String {
    value.replace('@', "@A").replace('/', "@S")
}

fn encode_stt_fields(fields: &[(&str, &str)]) -> String {
    let mut body = String::new();
    for (key, value) in fields {
        body.push_str(key);
        body.push_str("@=");
        body.push_str(&escape_stt(value));
        body.push('/');
    }
    body
}

fn current_unix_seconds() -> AppResult<u64> {
    current_send_timestamp().map(|timestamp| timestamp.seconds)
}

fn current_send_timestamp() -> AppResult<DouyuSendTimestamp> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| DouyuSendTimestamp {
            seconds: duration.as_secs(),
            milliseconds: duration.as_millis(),
        })
        .map_err(|_| {
            AppError::new("douyu_send_clock", "系统时间异常，无法验证斗鱼登录状态")
                .with_site("douyu")
        })
}

fn login_request_body(room_id: &str, credentials: &DouyuSendCredentials, now: u64) -> String {
    let now = now.to_string();
    let vk_input = format!("{now}{LOGIN_VK_SALT}{}", credentials.did);
    let vk = hex::encode(Md5::digest(vk_input.as_bytes()));
    // 字段顺序对齐当前浏览器房间客户端。网关在多数情况下对顺序是宽容的，
    // 但保持一致可让抓取到的协议契约便于复核，
    // 也避免依赖旧解析器的行为。
    encode_stt_fields(&[
        ("type", "loginreq"),
        ("roomid", room_id),
        ("dfl", ""),
        ("username", credentials.username.as_str()),
        ("password", ""),
        ("ltkid", credentials.ltkid.as_str()),
        ("biz", credentials.biz.as_str()),
        ("stk", credentials.stk.as_str()),
        ("devid", credentials.did.as_str()),
        ("ct", "0"),
        ("pt", "2"),
        ("cvr", "0"),
        ("tvr", "7"),
        ("apd", ""),
        ("jwt", credentials.dmjwt.as_str()),
        ("rt", now.as_str()),
        ("vk", vk.as_str()),
        ("ver", LOGIN_PROTOCOL_VERSION),
        ("aver", LOGIN_APP_VERSION),
        // 让声明的浏览器字段与下面设置的 User-Agent 请求头保持一致。
        // 它们不是用户可控的指纹输入。
        ("dmbt", "chrome"),
        ("dmbv", "126"),
    ])
}

fn chat_request_body(
    message: &str,
    credentials: &DouyuSendCredentials,
    timestamp: DouyuSendTimestamp,
) -> String {
    // 这是从当前 Web 房间客户端观测到的普通文本负载。特别地，`dy`、`sender`、
    // `tts` 和 `cst` 属于普通消息的账号／设备上下文；旧的
    // receiver/scope/pid 形态在 TCP 层会被接受，但可能被静默丢弃。
    let seconds = timestamp.seconds.to_string();
    let milliseconds = timestamp.milliseconds.to_string();
    encode_stt_fields(&[
        ("pe", "0"),
        ("content", message),
        ("col", "0"),
        ("type", "chatmessage"),
        ("dy", credentials.did.as_str()),
        ("sender", credentials.uid.as_str()),
        ("ifs", "0"),
        ("nc", "0"),
        ("dat", "0"),
        ("rev", "0"),
        ("tts", seconds.as_str()),
        ("admzq", "0"),
        ("cst", milliseconds.as_str()),
    ])
}

/// 让 Cookie 派生的登录包只发往斗鱼为业务 websocket 流量公布的那类端点。
/// 发现接口的响应即使来自可信的 HTTPS 源，也被当作不可信输入：
/// 只有预期的主机和已知的少量端口才可能收到该数据包。
fn parse_send_proxy_urls(payload: SendProxyDiscoveryResponse) -> AppResult<Vec<String>> {
    if payload.error != 0 {
        return Err(AppError::new(
            "douyu_send_server_discovery",
            "斗鱼发送服务器暂时不可用，请稍后重试",
        )
        .with_site("douyu")
        .retryable());
    }

    let ports = payload
        .servers
        .into_iter()
        .filter_map(|server| {
            let port = server.port.parse()?;
            (server.ip.eq_ignore_ascii_case(SEND_PROXY_HOST) && SEND_PROXY_PORTS.contains(&port))
                .then_some(port)
        })
        .collect::<BTreeSet<_>>();
    if ports.is_empty() {
        return Err(AppError::new(
            "douyu_send_server_discovery",
            "斗鱼发送服务器地址无效，请稍后重试",
        )
        .with_site("douyu")
        .retryable());
    }

    Ok(ports
        .into_iter()
        .map(|port| format!("wss://{SEND_PROXY_HOST}:{port}/"))
        .collect())
}

async fn discover_send_proxy_urls(
    route: &ProxyRoute,
    room_id: &str,
    attempt_id: &Uuid,
) -> AppResult<Vec<String>> {
    let client = build_no_redirect_client(route)?;
    let response = client
        .get(SEND_PROXY_DISCOVERY_URL)
        .header("Referer", "https://www.douyu.com/")
        .send()
        .await
        .map_err(|error| {
            // 请求 URL 是固定的且不含账号数据。不要包含配置的代理 URL、
            // Cookie 或原始响应 body。
            tracing::warn!(
                %attempt_id,
                room_id,
                stage = "server_discovery_request",
                error = %error,
                "douyu send server discovery request failed"
            );
            AppError::new(
                "douyu_send_server_discovery",
                "无法获取斗鱼发送服务器，请稍后重试",
            )
            .with_site("douyu")
            .retryable()
        })?;
    if !response.status().is_success() {
        tracing::warn!(
            %attempt_id,
            room_id,
            stage = "server_discovery_response",
            status = response.status().as_u16(),
            "douyu send server discovery returned a non-success status"
        );
        return Err(AppError::new(
            "douyu_send_server_discovery",
            "无法获取斗鱼发送服务器，请稍后重试",
        )
        .with_site("douyu")
        .retryable());
    }
    let payload = response
        .json::<SendProxyDiscoveryResponse>()
        .await
        .map_err(|error| {
            tracing::warn!(
                %attempt_id,
                room_id,
                stage = "server_discovery_parse",
                error = %error,
                "douyu send server discovery response could not be parsed"
            );
            AppError::new(
                "douyu_send_server_discovery",
                "斗鱼发送服务器返回无效数据，请稍后重试",
            )
            .with_site("douyu")
            .retryable()
        })?;
    let urls = parse_send_proxy_urls(payload).inspect_err(|error| {
        tracing::warn!(
            %attempt_id,
            room_id,
            stage = "server_discovery_validate",
            error_code = %error.code,
            "douyu send server discovery response was rejected"
        );
    })?;
    Ok(urls)
}

fn encryption_token(value: &str, max_len: usize) -> Option<String> {
    (!value.is_empty()
        && value.len() <= max_len
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.')))
    .then(|| value.to_owned())
}

fn encryption_key(value: &str) -> Option<String> {
    (!value.is_empty()
        && value.len() <= MAX_SEND_ENCRYPTION_TOKEN_BYTES
        && value
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && byte != b'/' && byte != b'@'))
    .then(|| value.to_owned())
}

fn validate_encryption_iterations(iterations: u32) -> Option<u32> {
    (iterations <= MAX_SEND_ENCRYPTION_ITERATIONS).then_some(iterations)
}

fn encryption_key_from_response(response: SendEncryptionResponse) -> AppResult<SendEncryptionKey> {
    if response.error != 0 {
        return Err(AppError::new(
            "douyu_send_encryption",
            "斗鱼弹幕认证参数暂时不可用，请稍后重试",
        )
        .with_site("douyu")
        .retryable());
    }
    let data = response.data.ok_or_else(|| {
        AppError::new("douyu_send_encryption", "斗鱼弹幕认证参数无效，请稍后重试")
            .with_site("douyu")
            .retryable()
    })?;

    // 第一方客户端在发送 `livreq` 之前，会用这两个值计算一次签名来预热其密钥
    // 缓存。首次签名不会被发送，但校验这两个值可以确保在使用该响应的
    // `cpp.danmu` 密钥参与服务器挑战之前，其结构与长度都在预期范围内。
    if encryption_token(&data.rand_str, MAX_SEND_ENCRYPTION_TOKEN_BYTES).is_none()
        || validate_encryption_iterations(data.enc_time).is_none()
    {
        return Err(
            AppError::new("douyu_send_encryption", "斗鱼弹幕认证参数无效，请稍后重试")
                .with_site("douyu")
                .retryable(),
        );
    }

    let key_version = encryption_token(
        &data.cpp.danmu.key_ver,
        MAX_SEND_ENCRYPTION_KEY_VERSION_BYTES,
    )
    .ok_or_else(|| {
        AppError::new("douyu_send_encryption", "斗鱼弹幕认证参数无效，请稍后重试")
            .with_site("douyu")
            .retryable()
    })?;
    let key = encryption_key(&data.cpp.danmu.key).ok_or_else(|| {
        AppError::new("douyu_send_encryption", "斗鱼弹幕认证参数无效，请稍后重试")
            .with_site("douyu")
            .retryable()
    })?;
    Ok(SendEncryptionKey { key_version, key })
}

/// 只获取公开的、短时效的网关挑战密钥。这个接口刻意不带用户 Cookie 请求：
/// 官方 Web 协议是从浏览器设备 id 派生它的，
/// 而账号认证仍留在 STT `loginreq` 数据包内部。
async fn fetch_send_encryption_key(
    route: &ProxyRoute,
    did: &str,
    room_id: &str,
    attempt_id: &Uuid,
) -> AppResult<SendEncryptionKey> {
    let mut url = Url::parse(SEND_ENCRYPTION_URL).expect("fixed Douyu encryption URL");
    url.query_pairs_mut().append_pair("did", did);
    let client = build_no_redirect_client(route)?;
    let response = client
        .get(url)
        .header("Referer", "https://www.douyu.com/")
        .header("User-Agent", SEND_BROWSER_USER_AGENT)
        .send()
        .await
        .map_err(|_| {
            tracing::warn!(
                %attempt_id,
                room_id,
                stage = "encryption_request",
                "douyu send encryption request failed"
            );
            AppError::new(
                "douyu_send_encryption",
                "无法获取斗鱼弹幕认证参数，请稍后重试",
            )
            .with_site("douyu")
            .retryable()
        })?;
    if !response.status().is_success() {
        tracing::warn!(
            %attempt_id,
            room_id,
            stage = "encryption_response",
            status = response.status().as_u16(),
            "douyu send encryption endpoint returned a non-success status"
        );
        return Err(AppError::new(
            "douyu_send_encryption",
            "无法获取斗鱼弹幕认证参数，请稍后重试",
        )
        .with_site("douyu")
        .retryable());
    }
    let response = response
        .json::<SendEncryptionResponse>()
        .await
        .map_err(|_| {
            tracing::warn!(
                %attempt_id,
                room_id,
                stage = "encryption_parse",
                "douyu send encryption response could not be parsed"
            );
            AppError::new("douyu_send_encryption", "斗鱼弹幕认证参数无效，请稍后重试")
                .with_site("douyu")
                .retryable()
        })?;
    encryption_key_from_response(response).inspect_err(|error| {
        tracing::warn!(
            %attempt_id,
            room_id,
            stage = "encryption_validate",
            error_code = %error.code,
            "douyu send encryption response was rejected"
        );
    })
}

fn md5_hex(value: impl AsRef<[u8]>) -> String {
    hex::encode(Md5::digest(value.as_ref()))
}

fn gateway_signature(
    room_id: &str,
    did: &str,
    timestamp_seconds: u64,
    challenge: &SendGatewayChallenge,
    key: &SendEncryptionKey,
) -> String {
    let mut value = challenge.nonce.clone();
    for _ in 0..challenge.iterations {
        value = md5_hex(format!("{value}{}", key.key));
    }
    md5_hex(format!(
        "{value}{}{room_id}{did}{timestamp_seconds}",
        key.key
    ))
}

fn gateway_challenge_request_body(key_version: &str) -> String {
    encode_stt_fields(&[
        ("type", "livreq"),
        ("alg_ver", "1.0"),
        ("key_ver", key_version),
    ])
}

fn gateway_signature_request_body(signature: &str, timestamp_seconds: u64) -> String {
    let timestamp_seconds = timestamp_seconds.to_string();
    encode_stt_fields(&[
        ("type", "lsigreq"),
        ("sig", signature),
        ("ts", timestamp_seconds.as_str()),
    ])
}

fn endpoint_host_and_port(url: &str) -> AppResult<(String, u16)> {
    let endpoint = Url::parse(url).map_err(|_| {
        AppError::new("douyu_send_network", "斗鱼发送服务器地址无效，请稍后重试")
            .with_site("douyu")
            .retryable()
    })?;
    let host = endpoint.host_str().ok_or_else(|| {
        AppError::new("douyu_send_network", "斗鱼发送服务器地址无效，请稍后重试")
            .with_site("douyu")
            .retryable()
    })?;
    let port = endpoint.port_or_known_default().ok_or_else(|| {
        AppError::new("douyu_send_network", "斗鱼发送服务器地址无效，请稍后重试")
            .with_site("douyu")
            .retryable()
    })?;
    Ok((host.to_owned(), port))
}

/// 发送链路原本就在拨号后关闭 Nagle：一条发送只含一两个小帧，等待合并只会
/// 增加网关往返延迟。接收链路沿用内核默认值，与替换前的行为保持一致。
fn tune_send_socket(stream: &tokio::net::TcpStream) {
    let _ = stream.set_nodelay(true);
}

/// 供 CONNECT 目标与直连目标共用的 `host:port` 文本，IPv6 字面量加方括号。
fn socket_address(host: &str, port: u16) -> String {
    if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

async fn connect_douyu_send_ws(
    route: &ProxyRoute,
    room_id: &str,
    attempt_id: &Uuid,
) -> AppResult<
    tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<
            tokio::io::BufStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
        >,
    >,
> {
    let urls = discover_send_proxy_urls(route, room_id, attempt_id).await?;
    for url in urls {
        let mut request = match url.as_str().into_client_request() {
            Ok(request) => request,
            Err(_) => {
                continue;
            }
        };
        let headers = request.headers_mut();
        if let Ok(value) = HeaderValue::from_str("https://www.douyu.com/") {
            headers.insert("Origin", value);
        }
        if let Ok(value) = HeaderValue::from_str(SEND_BROWSER_USER_AGENT) {
            headers.insert("User-Agent", value);
        }
        let (host, port) = match endpoint_host_and_port(&url) {
            Ok(target) => target,
            Err(error) => {
                tracing::warn!(
                    %attempt_id,
                    room_id,
                    endpoint = %url,
                    stage = "server_target",
                    error_code = %error.code,
                    "douyu send websocket target was invalid"
                );
                continue;
            }
        };
        // 每个下发地址是独立的 authority：代理地址与绕过规则都按实际目标判定，
        // 而不是预设一个固定的 wsproxy 域名。代理地址本身无效时，换端点重试
        // 也不会成功：直接作为配置错误返回，而不是模糊成网络失败。
        let proxy = ConnectProxy::from_route(route, &socket_address(&host, port), "douyu", "斗鱼")
            .inspect_err(|error| {
                tracing::warn!(
                    %attempt_id,
                    room_id,
                    endpoint = %url,
                    stage = "server_proxy",
                    error_code = %error.code,
                    "douyu send websocket proxy was invalid"
                );
            })?;
        let socket =
            match open_websocket_transport(proxy.as_ref(), &host, port, Some(tune_send_socket))
                .await
            {
                Ok(socket) => socket,
                Err(error) => {
                    tracing::warn!(
                        %attempt_id,
                        room_id,
                        endpoint = %url,
                        stage = "server_transport",
                        error = %error,
                        "douyu send websocket transport connect failed"
                    );
                    continue;
                }
            };
        match client_async_tls_with_config(request, socket, None, None).await {
            Ok((ws, _)) => return Ok(ws),
            Err(error) => {
                tracing::warn!(
                    %attempt_id,
                    room_id,
                    endpoint = %url,
                    stage = "server_connect",
                    error = %error,
                    "douyu send websocket connect failed"
                );
            }
        }
    }
    Err(
        AppError::new("douyu_send_network", "无法连接斗鱼发送服务器，请稍后重试")
            .with_site("douyu")
            .retryable(),
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum SendGatewayReply {
    Login { user_id: Option<String> },
    EncryptionChallenge(SendGatewayChallenge),
    EncryptionChallengeInvalid,
    ChatAccepted,
    Rejected(Option<SendGatewayRejection>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SendGatewayRejection {
    code: Option<String>,
    message: Option<String>,
}

fn safe_gateway_code(stt: &str) -> Option<String> {
    // `chatres` 在 `res` 中报告结果；`error` 数据包通常使用 `code`。
    // 把 `res` 放在前面，避免合并帧中的拒绝结果仅因为没有 `code`
    // 就被误判为一次成功的聊天确认。
    ["res", "code", "ec", "err"]
        .iter()
        .find_map(|key| stt_field(stt, key))
        .map(str::trim)
        .filter(|value| {
            !value.is_empty()
                && value.len() <= 64
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
        })
        .map(str::to_owned)
}

fn safe_gateway_message(stt: &str) -> Option<String> {
    let message = ["msg", "message", "tip"]
        .iter()
        .find_map(|key| stt_field(stt, key))?
        .trim();
    if message.is_empty() {
        return None;
    }
    safe_upstream_text(&unescape_slash_at(message), 120).map(str::to_owned)
}

fn gateway_rejection(stt: &str) -> SendGatewayRejection {
    SendGatewayRejection {
        code: safe_gateway_code(stt),
        message: safe_gateway_message(stt),
    }
}

fn gateway_login_user_id(stt: &str) -> Option<String> {
    stt_field(stt, "userid")
        .or_else(|| stt_field(stt, "uid"))
        .map(str::trim)
        .filter(|value| {
            !value.is_empty()
                && value.len() <= 32
                && value.bytes().all(|byte| byte.is_ascii_digit())
        })
        .map(str::to_owned)
}

fn gateway_challenge_from_stt(stt: &str) -> Option<SendGatewayChallenge> {
    let nonce = encryption_token(stt_field(stt, "nonce")?, MAX_SEND_ENCRYPTION_TOKEN_BYTES)?;
    let iterations = stt_field(stt, "its")?
        .parse::<u32>()
        .ok()
        .and_then(validate_encryption_iterations)?;
    Some(SendGatewayChallenge { nonce, iterations })
}

fn send_gateway_reply_from_stt(stt: &str) -> Option<SendGatewayReply> {
    match stt_type(stt)? {
        "loginres" => Some(SendGatewayReply::Login {
            user_id: gateway_login_user_id(stt),
        }),
        "livres" => Some(
            gateway_challenge_from_stt(stt)
                .map(SendGatewayReply::EncryptionChallenge)
                .unwrap_or(SendGatewayReply::EncryptionChallengeInvalid),
        ),
        "error" => Some(SendGatewayReply::Rejected(Some(gateway_rejection(stt)))),
        // 业务网关用 `chatres` 数据包确认普通文本提交。只有 `res=0` 才是肯定确认。
        // 缺少 `res` 的数据包只说明该套接字收到了相关更新，
        // 并不表示平台已接受该消息。
        "chatres" => match stt_field(stt, "res").map(str::trim) {
            Some("0") => Some(SendGatewayReply::ChatAccepted),
            Some(_) => Some(SendGatewayReply::Rejected(Some(gateway_rejection(stt)))),
            None => None,
        },
        _ => None,
    }
}

fn send_gateway_reply_from_binary(data: &[u8]) -> Option<SendGatewayReply> {
    let mut reply = None;
    for_each_packet(data, |stt| {
        let Some(candidate) = send_gateway_reply_from_stt(stt) else {
            return;
        };
        // 代理可能把多个 STT 数据包合并进一个 WebSocket 帧。同一帧中，终态的拒绝
        // 必须优先于更早出现的看似成功的数据包，
        // 使客户端绝不会报告虚假的发送成功。
        let terminal = matches!(
            &candidate,
            SendGatewayReply::Rejected(_) | SendGatewayReply::EncryptionChallengeInvalid
        );
        if terminal || reply.is_none() {
            reply = Some(candidate);
        }
    });
    reply
}

async fn next_send_gateway_reply<S>(
    write: &mut SplitSink<WebSocketStream<S>, Message>,
    read: &mut SplitStream<WebSocketStream<S>>,
    room_id: &str,
    attempt_id: &Uuid,
    stage: &'static str,
) -> AppResult<SendGatewayReply>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    loop {
        let frame = match read.next().await {
            Some(Ok(frame)) => frame,
            Some(Err(error)) => {
                tracing::warn!(
                    %attempt_id,
                    room_id,
                    stage,
                    error = %error,
                    "douyu send gateway response read failed"
                );
                return Err(AppError::new(
                    "douyu_send_network",
                    "斗鱼弹幕服务器连接中断，请稍后重试",
                )
                .with_site("douyu")
                .retryable());
            }
            None => {
                tracing::warn!(
                    %attempt_id,
                    room_id,
                    stage,
                    "douyu send gateway websocket closed before a response"
                );
                return Err(AppError::new(
                    "douyu_send_network",
                    "斗鱼弹幕服务器连接中断，请稍后重试",
                )
                .with_site("douyu")
                .retryable());
            }
        };
        let reply = match frame {
            Message::Binary(data) => send_gateway_reply_from_binary(&data),
            Message::Text(text) => send_gateway_reply_from_stt(text.as_str()),
            Message::Ping(payload) => {
                write.send(Message::Pong(payload)).await.map_err(|error| {
                    tracing::warn!(
                        %attempt_id,
                        room_id,
                        stage,
                        error = %error,
                        "douyu send gateway ping response failed"
                    );
                    AppError::new("douyu_send_network", "斗鱼弹幕服务器连接中断，请稍后重试")
                        .with_site("douyu")
                        .retryable()
                })?;
                None
            }
            Message::Close(frame) => {
                tracing::warn!(
                    %attempt_id,
                    room_id,
                    stage,
                    close_frame = frame.is_some(),
                    "douyu send gateway websocket closed"
                );
                return Err(AppError::new(
                    "douyu_send_network",
                    "斗鱼弹幕服务器连接中断，请稍后重试",
                )
                .with_site("douyu")
                .retryable());
            }
            _ => None,
        };
        if let Some(reply) = reply {
            return Ok(reply);
        }
    }
}

async fn wait_for_send_gateway_reply<S, F>(
    write: &mut SplitSink<WebSocketStream<S>, Message>,
    read: &mut SplitStream<WebSocketStream<S>>,
    room_id: &str,
    attempt_id: &Uuid,
    stage: &'static str,
    mut matches_stage: F,
) -> AppResult<SendGatewayReply>
where
    S: AsyncRead + AsyncWrite + Unpin,
    F: FnMut(&SendGatewayReply) -> bool,
{
    loop {
        let reply = next_send_gateway_reply(write, read, room_id, attempt_id, stage).await?;
        let terminal = matches!(
            &reply,
            SendGatewayReply::Rejected(_) | SendGatewayReply::EncryptionChallengeInvalid
        );
        if terminal || matches_stage(&reply) {
            return Ok(reply);
        }
    }
}

fn authentication_rejected_error(stage: &'static str) -> AppError {
    let (code, message) = match stage {
        "login" => (
            "douyu_send_login_rejected",
            "斗鱼登录状态已失效，请重新扫码或更新 Cookie 后重试",
        ),
        _ => (
            "douyu_send_auth_rejected",
            "斗鱼弹幕认证被拒绝，请更新 Cookie 后重试",
        ),
    };
    AppError::new(code, message).with_site("douyu")
}

fn send_unknown_error() -> AppError {
    // 不要把它标记为可重试。WebSocket 写入可能已经到达斗鱼，
    // 因此自动或条件反射式的重试会带来重复发送的风险。
    AppError::new(
        "douyu_send_unknown",
        "发送请求已提交，但未收到斗鱼确认；请到直播间确认是否显示",
    )
    .with_site("douyu")
}

fn send_rejected_error(rejection: Option<SendGatewayRejection>) -> AppError {
    let code = rejection
        .as_ref()
        .and_then(|rejection| rejection.code.as_deref());
    let upstream = rejection
        .as_ref()
        .and_then(|rejection| rejection.message.as_deref());
    let message = match (upstream, code) {
        (Some(upstream), Some(code)) => format!("{upstream}（错误码 {code}）"),
        (Some(upstream), None) => upstream.to_owned(),
        (None, Some(code)) => format!("斗鱼未接受此条弹幕（错误码 {code}）"),
        (None, None) => "斗鱼未接受此条弹幕".to_owned(),
    };
    AppError::new("douyu_send_rejected", message).with_site("douyu")
}

/// 认证一次短时效 websocket 会话，并提交一条普通的斗鱼聊天消息。
///
/// 这里刻意不做自动重试，也不产生乐观的本地事件。只有收到
/// `chatres(res=0)` 之后才报告写入成功；写入后出现任何不确定情况时，
/// 调用方都会收到明确的未知状态，
/// 使其不会因后台重试而意外重复发送消息。
pub async fn send_chat(
    cookie: &str,
    room_id: &str,
    message: &str,
    route: &ProxyRoute,
) -> AppResult<()> {
    let room_id = room_id.trim();
    if room_id.is_empty()
        || room_id.len() > 32
        || !room_id.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(AppError::new("douyu_send_invalid_room", "斗鱼直播间号无效").with_site("douyu"));
    }
    let message = normalize_outgoing_message(message)?;
    let credentials = credentials_from_cookie(cookie).ok_or_else(|| {
        AppError::new(
            "douyu_send_cookie_missing",
            "请先在设置中扫码登录或保存包含账号、设备和弹幕令牌字段的斗鱼 Cookie",
        )
        .with_site("douyu")
    })?;
    // 失败诊断用这个 id 关联各阶段。Cookie 字段与发出的文本
    // 都不得进入持久化日志。
    let attempt_id = Uuid::new_v4();
    let login = login_request_body(room_id, &credentials, current_unix_seconds()?);

    let ws = match connect_douyu_send_ws(route, room_id, &attempt_id).await {
        Ok(ws) => ws,
        Err(error) => {
            // `connect_douyu_ws` 会记录各端口各自的失败。这里保留最终的安全错误码，
            // 以便把它们与本次发送尝试关联起来。
            tracing::warn!(
                %attempt_id,
                room_id,
                stage = "connect",
                error_code = %error.code,
                retryable = error.retryable,
                "douyu send websocket connection failed"
            );
            return Err(error);
        }
    };
    let (mut write, mut read) = ws.split();
    write
        .send(Message::Binary(serialize_packet(&login).into()))
        .await
        .map_err(|error| {
            tracing::warn!(
                %attempt_id,
                room_id,
                stage = "login_write",
                error = %error,
                "douyu send login packet write failed"
            );
            AppError::new("douyu_send_network", "斗鱼弹幕服务器连接中断，请稍后重试")
                .with_site("douyu")
                .retryable()
        })?;
    let login_reply = match time::timeout(
        SEND_LOGIN_TIMEOUT,
        wait_for_send_gateway_reply(
            &mut write,
            &mut read,
            room_id,
            &attempt_id,
            "login",
            |reply| matches!(reply, SendGatewayReply::Login { .. }),
        ),
    )
    .await
    {
        Ok(result) => result?,
        Err(_) => {
            tracing::warn!(
                %attempt_id,
                room_id,
                stage = "login_timeout",
                timeout_seconds = SEND_LOGIN_TIMEOUT.as_secs(),
                "douyu send login confirmation timed out"
            );
            return Err(AppError::new(
                "douyu_send_login_timeout",
                "斗鱼登录确认超时，请检查 Cookie 后重试",
            )
            .with_site("douyu")
            .retryable());
        }
    };
    match &login_reply {
        SendGatewayReply::Login {
            user_id: Some(user_id),
        } if user_id == &credentials.uid => {}
        SendGatewayReply::Login { .. } | SendGatewayReply::Rejected(_) => {
            let gateway_code = match &login_reply {
                SendGatewayReply::Rejected(Some(rejection)) => {
                    rejection.code.as_deref().unwrap_or("unknown")
                }
                _ => "unknown",
            };
            tracing::warn!(
                %attempt_id,
                room_id,
                stage = "login_response",
                gateway_code,
                "douyu send login was not authenticated as the Cookie account"
            );
            return Err(authentication_rejected_error("login"));
        }
        SendGatewayReply::EncryptionChallengeInvalid => {
            return Err(
                AppError::new("douyu_send_encryption", "斗鱼弹幕认证挑战无效，请稍后重试")
                    .with_site("douyu")
                    .retryable(),
            );
        }
        _ => {
            return Err(AppError::new(
                "douyu_send_login_timeout",
                "斗鱼登录确认异常，请检查 Cookie 后重试",
            )
            .with_site("douyu")
            .retryable());
        }
    }

    // 当前 Web 房间在 `loginres` 之后要求这个挑战。获取公钥时刻意不带 Cookie
    // 请求头；账号会话已在上面的 STT 登录包中完成认证。
    let encryption =
        fetch_send_encryption_key(route, &credentials.did, room_id, &attempt_id).await?;
    write
        .send(Message::Binary(
            serialize_packet(&gateway_challenge_request_body(&encryption.key_version)).into(),
        ))
        .await
        .map_err(|error| {
            tracing::warn!(
                %attempt_id,
                room_id,
                stage = "livreq_write",
                error = %error,
                "douyu send encryption challenge request write failed"
            );
            AppError::new("douyu_send_network", "斗鱼弹幕认证连接中断，请稍后重试")
                .with_site("douyu")
                .retryable()
        })?;
    let challenge_reply = match time::timeout(
        SEND_LOGIN_TIMEOUT,
        wait_for_send_gateway_reply(
            &mut write,
            &mut read,
            room_id,
            &attempt_id,
            "encryption_challenge",
            |reply| matches!(reply, SendGatewayReply::EncryptionChallenge(_)),
        ),
    )
    .await
    {
        Ok(result) => result?,
        Err(_) => {
            tracing::warn!(
                %attempt_id,
                room_id,
                stage = "encryption_challenge_timeout",
                timeout_seconds = SEND_LOGIN_TIMEOUT.as_secs(),
                "douyu send encryption challenge timed out"
            );
            return Err(AppError::new(
                "douyu_send_encryption_timeout",
                "斗鱼弹幕认证确认超时，请稍后重试",
            )
            .with_site("douyu")
            .retryable());
        }
    };
    let challenge = match challenge_reply {
        SendGatewayReply::EncryptionChallenge(challenge) => challenge,
        SendGatewayReply::Rejected(rejection) => {
            tracing::warn!(
                %attempt_id,
                room_id,
                stage = "encryption_challenge_response",
                gateway_code = rejection
                    .as_ref()
                    .and_then(|rejection| rejection.code.as_deref())
                    .unwrap_or("unknown"),
                "douyu send encryption challenge was rejected"
            );
            return Err(authentication_rejected_error("encryption"));
        }
        SendGatewayReply::EncryptionChallengeInvalid => {
            return Err(
                AppError::new("douyu_send_encryption", "斗鱼弹幕认证挑战无效，请稍后重试")
                    .with_site("douyu")
                    .retryable(),
            );
        }
        _ => {
            return Err(
                AppError::new("douyu_send_encryption", "斗鱼弹幕认证确认异常，请稍后重试")
                    .with_site("douyu")
                    .retryable(),
            );
        }
    };
    let signature_timestamp = current_unix_seconds()?;
    let signature = gateway_signature(
        room_id,
        &credentials.did,
        signature_timestamp,
        &challenge,
        &encryption,
    );
    write
        .send(Message::Binary(
            serialize_packet(&gateway_signature_request_body(
                &signature,
                signature_timestamp,
            ))
            .into(),
        ))
        .await
        .map_err(|error| {
            tracing::warn!(
                %attempt_id,
                room_id,
                stage = "lsigreq_write",
                error = %error,
                "douyu send encryption signature write failed"
            );
            AppError::new("douyu_send_network", "斗鱼弹幕认证连接中断，请稍后重试")
                .with_site("douyu")
                .retryable()
        })?;

    // `send` 会刷出完整的 WebSocket 帧。此后不要自动重试：
    // 即使后续读取失败，平台也可能已经接受了该消息。
    let chat_timestamp = current_send_timestamp()?;
    write
        .send(Message::Binary(
            serialize_packet(&chat_request_body(&message, &credentials, chat_timestamp)).into(),
        ))
        .await
        .map_err(|error| {
            tracing::warn!(
                %attempt_id,
                room_id,
                stage = "chat_write",
                error = %error,
                "douyu send chat packet write failed"
            );
            send_unknown_error()
        })?;

    match time::timeout(
        SEND_RESULT_OBSERVE_TIMEOUT,
        wait_for_send_gateway_reply(
            &mut write,
            &mut read,
            room_id,
            &attempt_id,
            "chat_result",
            |reply| matches!(reply, SendGatewayReply::ChatAccepted),
        ),
    )
    .await
    {
        Ok(Ok(SendGatewayReply::ChatAccepted)) => Ok(()),
        Ok(Ok(SendGatewayReply::Rejected(rejection))) => {
            tracing::warn!(
                %attempt_id,
                room_id,
                stage = "chat_result",
                gateway_code = rejection
                    .as_ref()
                    .and_then(|rejection| rejection.code.as_deref())
                    .unwrap_or("unknown"),
                "douyu rejected a chat submission"
            );
            Err(send_rejected_error(rejection))
        }
        Ok(Ok(_)) | Ok(Err(_)) | Err(_) => {
            tracing::warn!(
                %attempt_id,
                room_id,
                stage = "chat_result_unknown",
                timeout_millis = SEND_RESULT_OBSERVE_TIMEOUT.as_millis(),
                "douyu chat submission was written without a confirmed result"
            );
            Err(send_unknown_error())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn outgoing_send_requires_the_authenticated_cookie_fields() {
        assert!(!has_send_credentials("acf_username=viewer"));
        assert!(!has_send_credentials("acf_stk=session; acf_ltkid=login"));
        assert!(!has_send_credentials(
            "acf_username=viewer; acf_uid=42; acf_stk=session; acf_ltkid=login; acf_devid=device; acf_biz=1"
        ));
        assert!(!has_send_credentials(
            "acf_username=viewer; acf_stk=session; acf_ltkid=login; acf_devid=device; acf_biz=1; acf_dmjwt_token=token"
        ));
        assert!(has_send_credentials(
            "acf_username=viewer; acf_uid=42; acf_stk=session; acf_ltkid=login; acf_devid=device; acf_dmjwt_token=token; acf_biz=1"
        ));
        let credentials = credentials_from_cookie(
            "Cookie: acf_username=42; acf_stk=session; _acf_ltkid_=legacy-login; acf_did=device; acf_dmjwt_token=token; acf_biz=1",
        )
        .expect("complete legacy cookie");
        assert_eq!(credentials.uid, "42");
        assert_eq!(credentials.did, "device");
    }

    #[test]
    fn send_proxy_discovery_only_accepts_the_trusted_business_websocket_hosts() {
        let response: SendProxyDiscoveryResponse = serde_json::from_value(serde_json::json!({
            "error": 0,
            "servers": [
                { "ip": "wsproxy.douyu.com", "port": "6675" },
                { "ip": "WSPROXY.DOUYU.COM", "port": 6671 },
                { "ip": "wsproxy.douyu.com", "port": 6671 },
                { "ip": "wsproxy.douyu.com", "port": 8506 },
                { "ip": "untrusted.example", "port": 6672 }
            ]
        }))
        .unwrap();
        assert_eq!(
            parse_send_proxy_urls(response).unwrap(),
            vec![
                "wss://wsproxy.douyu.com:6671/".to_string(),
                "wss://wsproxy.douyu.com:6675/".to_string(),
            ]
        );

        let invalid: SendProxyDiscoveryResponse = serde_json::from_value(serde_json::json!({
            "error": 0,
            "servers": [{ "ip": "127.0.0.1", "port": 6671 }]
        }))
        .unwrap();
        assert_eq!(
            parse_send_proxy_urls(invalid).unwrap_err().code,
            "douyu_send_server_discovery"
        );
    }

    #[test]
    fn outgoing_message_is_single_line_and_bounded() {
        assert_eq!(normalize_outgoing_message("  你好  ").unwrap(), "你好");
        assert!(normalize_outgoing_message("\n").is_err());
        assert!(normalize_outgoing_message("hello\nworld").is_err());
        assert!(normalize_outgoing_message(&"a".repeat(MAX_OUTGOING_CHAT_UTF16_UNITS)).is_ok());
        assert!(
            normalize_outgoing_message(&"a".repeat(MAX_OUTGOING_CHAT_UTF16_UNITS + 1)).is_err()
        );
        assert!(normalize_outgoing_message(&"😀".repeat(50)).is_ok());
        assert!(normalize_outgoing_message(&"😀".repeat(51)).is_err());
    }

    #[test]
    fn outgoing_stt_body_escapes_user_text_and_cookie_values() {
        let credentials = DouyuSendCredentials {
            username: "u/name@site".into(),
            uid: "42".into(),
            stk: "stk/value".into(),
            ltkid: "login@key".into(),
            did: "device".into(),
            biz: "1".into(),
            dmjwt: "dm/jwt".into(),
        };
        let body = chat_request_body(
            "@主播/冲啊",
            &credentials,
            DouyuSendTimestamp {
                seconds: 1_700_000_000,
                milliseconds: 1_700_000_000_123,
            },
        );
        assert!(body.starts_with("pe@=0/content@=@A主播@S冲啊/col@=0/type@=chatmessage/"));
        assert!(body.contains("dy@=device/"));
        assert!(body.contains("sender@=42/"));
        assert!(body.contains("tts@=1700000000/"));
        assert!(body.contains("cst@=1700000000123/"));

        let login = login_request_body("123", &credentials, 1_700_000_000);
        assert!(login.starts_with("type@=loginreq/roomid@=123/dfl@=/username@=u@Sname@Asite/"));
        assert!(login.contains("stk@=stk@Svalue/"));
        assert!(login.contains("ltkid@=login@Akey/"));
        assert!(login.contains("jwt@=dm@Sjwt/"));
        assert!(login.contains("vk@="));
    }

    #[test]
    fn gateway_replies_require_the_cookie_account_and_a_known_chat_res() {
        let login = serialize_packet("type@=loginres/userid@=42/username@=viewer/");
        assert_eq!(
            send_gateway_reply_from_binary(&login),
            Some(SendGatewayReply::Login {
                user_id: Some("42".into())
            })
        );
        assert_eq!(
            send_gateway_reply_from_stt("type@=loginres/userid@=anonymous/"),
            Some(SendGatewayReply::Login { user_id: None })
        );
        assert_eq!(
            send_gateway_reply_from_stt("type@=chatres/res@=0/cd@=1/"),
            Some(SendGatewayReply::ChatAccepted)
        );
        assert_eq!(
            send_gateway_reply_from_stt("type@=chatres/res@=308/cd@=1/msg@=发言太频繁/"),
            Some(SendGatewayReply::Rejected(Some(SendGatewayRejection {
                code: Some("308".into()),
                message: Some("发言太频繁".into()),
            })))
        );
        assert_eq!(send_gateway_reply_from_stt("type@=chatres/cd@=1/"), None);
    }

    #[test]
    fn gateway_challenge_and_rejections_are_parsed_without_raw_packet_data() {
        assert_eq!(
            send_gateway_reply_from_stt("type@=livres/nonce@=nonce_123/its@=2/"),
            Some(SendGatewayReply::EncryptionChallenge(
                SendGatewayChallenge {
                    nonce: "nonce_123".into(),
                    iterations: 2,
                }
            ))
        );
        assert_eq!(
            send_gateway_reply_from_stt("type@=livres/nonce@=nonce/its@=10001/"),
            Some(SendGatewayReply::EncryptionChallengeInvalid)
        );

        let accepted = serialize_packet("type@=chatres/res@=0/");
        let rejected = serialize_packet("type@=error/code@=59/");
        let mut bundled = accepted;
        bundled.extend(rejected);
        assert_eq!(
            send_gateway_reply_from_binary(&bundled),
            Some(SendGatewayReply::Rejected(Some(SendGatewayRejection {
                code: Some("59".into()),
                message: None,
            })))
        );
    }

    #[test]
    fn send_rejections_keep_gateway_code_and_upstream_text() {
        let error = send_rejected_error(Some(SendGatewayRejection {
            code: Some("308".into()),
            message: Some("发言太快，请稍后再试".into()),
        }));
        assert_eq!(error.code, "douyu_send_rejected");
        assert!(error.message.contains("发言太快，请稍后再试"));
        assert!(error.message.contains("错误码 308"));
        assert!(!error.message.contains("禁言"));
    }

    #[test]
    fn gateway_signature_matches_the_web_client_algorithm() {
        let signature = gateway_signature(
            "123",
            "device",
            1_700_000_000,
            &SendGatewayChallenge {
                nonce: "nonce".into(),
                iterations: 2,
            },
            &SendEncryptionKey {
                key_version: "1.0".into(),
                key: "key".into(),
            },
        );
        assert_eq!(signature, "6d1bb79d38efa8dbb401e167f9cafaa3");
        assert_eq!(
            gateway_challenge_request_body("1.0"),
            "type@=livreq/alg_ver@=1.0/key_ver@=1.0/"
        );
        assert_eq!(
            gateway_signature_request_body("abc", 1_700_000_000),
            "type@=lsigreq/sig@=abc/ts@=1700000000/"
        );
    }

    #[test]
    fn encryption_response_is_validated_before_the_gateway_challenge() {
        let response: SendEncryptionResponse = serde_json::from_value(serde_json::json!({
            "error": 0,
            "data": {
                "rand_str": "seed",
                "enc_time": 1,
                "cpp": { "danmu": { "key_ver": "1.0", "key": "key" } }
            }
        }))
        .unwrap();
        let key = encryption_key_from_response(response).unwrap();
        assert_eq!(key.key_version, "1.0");
        assert_eq!(key.key, "key");

        let invalid: SendEncryptionResponse = serde_json::from_value(serde_json::json!({
            "error": 0,
            "data": {
                "rand_str": "seed",
                "enc_time": 10001,
                "cpp": { "danmu": { "key_ver": "1.0", "key": "key" } }
            }
        }))
        .unwrap();
        let error = match encryption_key_from_response(invalid) {
            Err(error) => error,
            Ok(_) => panic!("oversized encryption iteration count must be rejected"),
        };
        assert_eq!(error.code, "douyu_send_encryption");
    }

    /// 发送链路必须遵守应用代理设置，不能绕过配置直连业务网关。
    #[tokio::test]
    async fn send_gateway_transport_uses_the_configured_proxy() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut headers = Vec::new();
            while !headers.ends_with(b"\r\n\r\n") {
                assert!(headers.len() < 4096);
                headers.push(stream.read_u8().await.unwrap());
            }
            stream
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await
                .unwrap();
            String::from_utf8(headers).unwrap()
        });

        let proxy = ConnectProxy::from_setting(Some(&format!("http://{address}")), "douyu", "斗鱼")
            .unwrap()
            .expect("proxy");
        // 隧道建立本身只证明“经过了代理”；TLS 与 WebSocket 握手由
        // `client_async_tls_with_config` 继续完成。
        assert!(
            open_websocket_transport(Some(&proxy), "wsproxy.douyu.com", 6671, None)
                .await
                .is_ok(),
            "发送链路的传输层必须经代理建立 CONNECT"
        );
        let request = server.await.unwrap();
        assert!(request.contains("wsproxy.douyu.com:6671"), "{request}");
    }
}
