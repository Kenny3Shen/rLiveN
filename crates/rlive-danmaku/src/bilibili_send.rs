//! Bilibili 直播与点播普通文本弹幕发送及响应分类。

use reqwest::{
    Client, Response,
    header::{COOKIE, HeaderValue},
};
use rlive_live::error::{AppError, AppResult};
use rlive_live::sites::bilibili::api::{DEFAULT_REFERER, DEFAULT_USER_AGENT};
use rlive_live::sites::json::{json_i64_opt, safe_upstream_text};
use serde_json::Value;

pub use crate::bilibili::{cookie_header_value, cookie_value};

const SEND_CHAT_URL: &str = "https://api.live.bilibili.com/msg/send";
const SEND_VIDEO_URL: &str = "https://api.bilibili.com/x/v2/dm/post";
/// 当前普通 Web 输入框的默认上限，按 UTF-16 码元计。
pub const MAX_OUTGOING_CHAT_UTF16_UNITS: usize = 20;

// 错误码分别以当前可访问的 API 文档备份为准：
// 直播 https://github.com/BACNext/bilibili-API-collect-backup/blob/master/docs/live/danmaku.md#L1745
// 视频 https://github.com/BACNext/bilibili-API-collect-backup/blob/master/docs/danmaku/action.md#L50
#[derive(Clone, Copy)]
pub enum BilibiliSendTarget {
    Live,
    Video,
}

impl BilibiliSendTarget {
    fn label(self) -> &'static str {
        match self {
            Self::Live => "直播间",
            Self::Video => "视频",
        }
    }
}

fn bilibili_upstream_message(value: &Value) -> Option<&str> {
    ["message", "msg"].into_iter().find_map(|key| {
        let text = value.get(key)?.as_str()?;
        safe_upstream_text(text, 120)
    })
}

fn bilibili_response_code(value: &Value) -> Option<i64> {
    value.get("code").and_then(json_i64_opt)
}

fn rejected_message(base: &str, value: &Value, code: i64) -> String {
    match bilibili_upstream_message(value) {
        Some(detail) => format!("{detail}（错误码 {code}）"),
        None => format!("{base}（错误码 {code}）"),
    }
}

fn send_rejection_error(code: i64, value: &Value, target: BilibiliSendTarget) -> AppError {
    let (error_code, base, retryable) = match code {
        -101 => (
            "bilibili_send_login_expired",
            "B站登录状态已失效，请重新登录或更新 Cookie 后重试".to_owned(),
            false,
        ),
        -111 => (
            "bilibili_send_login_expired",
            "B站登录校验已失效，请重新登录或更新 Cookie 后重试".to_owned(),
            false,
        ),
        -400 => (
            "bilibili_send_rejected",
            format!("B站认为发送参数无效，请刷新{}后重试", target.label()),
            false,
        ),
        _ => match (target, code) {
            (BilibiliSendTarget::Live, 10031) => (
                "bilibili_send_rate_limited",
                "发送过快，请稍后再试".to_owned(),
                true,
            ),
            (BilibiliSendTarget::Live, 1003212) => (
                "bilibili_send_too_long",
                "B站弹幕超出限制长度，请缩短后再试".to_owned(),
                false,
            ),
            (BilibiliSendTarget::Video, -102) => (
                "bilibili_send_permission",
                "B站账号已被封停，无法发送弹幕".to_owned(),
                false,
            ),
            (BilibiliSendTarget::Video, -404) => (
                "bilibili_send_rejected",
                "未找到对应的B站视频，请刷新后重试".to_owned(),
                false,
            ),
            (BilibiliSendTarget::Video, 36700) => (
                "bilibili_send_server_error",
                "B站弹幕系统正在升级，请稍后重试".to_owned(),
                true,
            ),
            (BilibiliSendTarget::Video, 36701) => (
                "bilibili_send_filtered",
                "弹幕包含B站禁止发送的内容，请修改后重试".to_owned(),
                false,
            ),
            (BilibiliSendTarget::Video, 36702) => (
                "bilibili_send_too_long",
                "B站视频弹幕最多 100 个字符，请缩短后再试".to_owned(),
                false,
            ),
            (BilibiliSendTarget::Video, 36703) => (
                "bilibili_send_rate_limited",
                "发送过快，请稍后再试".to_owned(),
                true,
            ),
            (BilibiliSendTarget::Video, 36704) => (
                "bilibili_send_permission",
                "该视频尚未通过审核，暂不允许发送弹幕".to_owned(),
                false,
            ),
            (BilibiliSendTarget::Video, 36705) => (
                "bilibili_send_permission",
                "B站账号等级不足，暂不能发送弹幕".to_owned(),
                false,
            ),
            (BilibiliSendTarget::Video, 36711) => (
                "bilibili_send_permission",
                "该视频已关闭弹幕发送".to_owned(),
                false,
            ),
            (BilibiliSendTarget::Video, 36712) => (
                "bilibili_send_too_long",
                "B站等级 1 账号发送视频弹幕最多 20 个字符，请缩短后再试".to_owned(),
                false,
            ),
            (BilibiliSendTarget::Video, 36714) => (
                "bilibili_send_rejected",
                "弹幕发送时间无效，请刷新视频后重试".to_owned(),
                false,
            ),
            (BilibiliSendTarget::Video, 36715) => (
                "bilibili_send_rate_limited",
                "今日发送的B站弹幕已达上限，请明天再试".to_owned(),
                false,
            ),
            _ => (
                "bilibili_send_rejected",
                "B站未接受此条弹幕".to_owned(),
                false,
            ),
        },
    };
    let error =
        AppError::new(error_code, rejected_message(&base, value, code)).with_site("bilibili");
    if retryable { error.retryable() } else { error }
}

fn http_rejection_error(
    status: reqwest::StatusCode,
    value: Option<&Value>,
    target: BilibiliSendTarget,
) -> AppError {
    let status = status.as_u16();
    let base = format!(
        "B站未接受此条弹幕（HTTP {status}），请稍后重试或检查{}状态",
        target.label()
    );
    let message = value
        .and_then(bilibili_upstream_message)
        .map(|detail| format!("{detail}（HTTP {status}）"))
        .unwrap_or(base);
    let error = AppError::new("bilibili_send_rejected", message).with_site("bilibili");
    if (500..=599).contains(&status) {
        error.retryable()
    } else {
        error
    }
}

fn unconfirmed_response_error(value: &Value, target: BilibiliSendTarget) -> AppError {
    let message = match bilibili_upstream_message(value) {
        Some(detail) => format!("{detail}（B站未提供可识别的业务码）"),
        None => format!(
            "B站返回了无法确认的发送回执，请到{}确认是否已送达",
            target.label()
        ),
    };
    AppError::new("bilibili_send_unconfirmed", message).with_site("bilibili")
}

/// 保存的浏览器 Cookie 是否包含 Bilibili 直播聊天写入接口所需的两个值。
/// 这里刻意只向调用方暴露一个布尔值；
/// Cookie 与 CSRF 值都不会离开后端。
pub fn has_send_credentials(cookie: &str) -> bool {
    cookie_value(cookie, "SESSDATA").is_some() && cookie_value(cookie, "bili_jct").is_some()
}

/// 发送一条由用户发起的普通滚动 Bilibili 弹幕。
///
/// 这里刻意不做重试，也不产生乐观的本地事件。超时仍可能意味着 Bilibili
/// 已接受该消息，而房间的正常 WebSocket 才是其最终回显的事实来源。
pub async fn send_chat(
    client: &Client,
    cookie: &str,
    room_id: &str,
    message: &str,
) -> AppResult<()> {
    send_chat_to_url(client, cookie, room_id, message, SEND_CHAT_URL).await
}

pub async fn send_video(
    client: &Client,
    cookie: &str,
    aid: &str,
    cid: i64,
    progress_ms: u32,
    message: &str,
) -> AppResult<()> {
    send_video_to_url(client, cookie, aid, cid, progress_ms, message, SEND_VIDEO_URL).await
}

async fn send_video_to_url(
    client: &Client,
    cookie: &str,
    aid: &str,
    cid: i64,
    progress_ms: u32,
    message: &str,
    url: &str,
) -> AppResult<()> {
    use std::sync::LazyLock;

    static LIMITER: LazyLock<crate::send_limiter::DanmakuSendLimiter> = LazyLock::new(|| {
        crate::send_limiter::DanmakuSendLimiter::new("bilibili", "B站", normalize_outgoing_message)
    });

    if cid <= 0
        || aid.is_empty()
        || aid.len() > 32
        || !aid.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(
            AppError::new("bilibili_send_invalid_video", "B站视频标识无效").with_site("bilibili"),
        );
    }
    let cookie = cookie_header_value(cookie);
    if !has_send_credentials(cookie) {
        return Err(AppError::new(
            "bilibili_send_cookie_missing",
            "请先在设置中配置 B 站 Web 登录",
        )
        .with_site("bilibili"));
    }
    let message = normalize_outgoing_message(message)?;
    let csrf = cookie_value(cookie, "bili_jct").unwrap_or_default();
    let mut cookie = HeaderValue::from_str(cookie).map_err(|_| {
        AppError::new("bilibili_send_cookie_invalid", "B站 Cookie 格式无效").with_site("bilibili")
    })?;
    cookie.set_sensitive(true);
    let cid = cid.to_string();
    let form = [
        ("type", "1".to_owned()),
        ("oid", cid.clone()),
        ("aid", aid.to_owned()),
        ("msg", message),
        ("progress", progress_ms.to_string()),
        ("color", "16777215".to_owned()),
        ("fontsize", "25".to_owned()),
        ("pool", "0".to_owned()),
        ("mode", "1".to_owned()),
        ("plat", "1".to_owned()),
        ("rnd", chrono::Utc::now().timestamp_micros().to_string()),
        ("csrf", csrf.clone()),
        ("csrf_token", csrf),
    ];
    LIMITER.reserve(&cid)?;
    let response = client
        .post(url)
        .header("user-agent", DEFAULT_USER_AGENT)
        .header("referer", "https://www.bilibili.com/")
        .header("origin", "https://www.bilibili.com")
        .header(COOKIE, cookie)
        .form(&form)
        .send()
        .await
        .map_err(|_| unknown_send_result(BilibiliSendTarget::Video))?;
    finish_send_response(response, BilibiliSendTarget::Video).await
}

pub async fn finish_send_response(response: Response, target: BilibiliSendTarget) -> AppResult<()> {
    if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err(
            AppError::new("bilibili_send_rate_limited", "发送过快，请稍后再试")
                .with_site("bilibili")
                .retryable(),
        );
    }
    let status = response.status();
    if !status.is_success() {
        let value = response.json::<Value>().await.ok();
        return Err(http_rejection_error(status, value.as_ref(), target));
    }
    let value = response
        .json::<Value>()
        .await
        .map_err(|_| unknown_send_result(target))?;
    let Some(code) = bilibili_response_code(&value) else {
        return Err(unconfirmed_response_error(&value, target));
    };
    match code {
        0 => Ok(()),
        _ => Err(send_rejection_error(code, &value, target)),
    }
}

pub fn unknown_send_result(target: BilibiliSendTarget) -> AppError {
    let location = match target {
        BilibiliSendTarget::Live => "直播间",
        BilibiliSendTarget::Video => "视频页",
    };
    AppError::new(
        "bilibili_send_unknown",
        format!("发送状态未知，请到{location}确认是否已送达"),
    )
    .with_site("bilibili")
    .retryable()
}

/// 供 HTTP 契约测试使用的、可注入接口地址的内部变体。
/// 公开的发送函数刻意固定指向 Bilibili 的直播聊天接口。
async fn send_chat_to_url(
    client: &Client,
    cookie: &str,
    room_id: &str,
    message: &str,
    url: &str,
) -> AppResult<()> {
    let cookie = cookie_header_value(cookie);
    let room_id = room_id.trim();
    if room_id.is_empty()
        || room_id.len() > 32
        || !room_id.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(
            AppError::new("bilibili_send_invalid_room", "B站直播间号无效").with_site("bilibili"),
        );
    }
    if !has_send_credentials(cookie) {
        return Err(AppError::new(
            "bilibili_send_cookie_missing",
            "请先在设置中保存含 SESSDATA 和 bili_jct 的 B站 Cookie",
        )
        .with_site("bilibili"));
    }
    let message = normalize_outgoing_message(message)?;
    let csrf = cookie_value(cookie, "bili_jct").unwrap_or_default();
    let rnd = chrono::Utc::now().timestamp().to_string();
    let form = [
        ("roomid", room_id.to_string()),
        ("msg", message),
        ("mode", "1".to_string()),
        ("bubble", "0".to_string()),
        ("rnd", rnd),
        ("color", "16777215".to_string()),
        ("fontsize", "25".to_string()),
        ("csrf", csrf.clone()),
        ("csrf_token", csrf),
    ];
    let mut cookie = HeaderValue::from_str(cookie).map_err(|_| {
        AppError::new("bilibili_send_cookie_invalid", "B站 Cookie 格式无效").with_site("bilibili")
    })?;
    cookie.set_sensitive(true);
    let response = client
        .post(url)
        .header("user-agent", DEFAULT_USER_AGENT)
        .header("referer", DEFAULT_REFERER)
        .header("origin", "https://live.bilibili.com")
        .header(COOKIE, cookie)
        .form(&form)
        .send()
        .await
        .map_err(|_| unknown_send_result(BilibiliSendTarget::Live))?;
    finish_send_response(response, BilibiliSendTarget::Live).await
}

/// 在消耗手动发送冷却之前校验用户编写的普通消息。发送函数会重复这套校验，
/// 以保护未预先校验的调用方。
pub fn normalize_outgoing_message(value: &str) -> AppResult<String> {
    let message = value.trim();
    if message.is_empty() {
        return Err(
            AppError::new("bilibili_send_empty", "请输入要发送的弹幕内容").with_site("bilibili"),
        );
    }
    if message.encode_utf16().count() > MAX_OUTGOING_CHAT_UTF16_UNITS {
        return Err(AppError::new(
            "bilibili_send_too_long",
            format!("单条弹幕最多 {MAX_OUTGOING_CHAT_UTF16_UNITS} 个字符"),
        )
        .with_site("bilibili"));
    }
    if message.chars().any(char::is_control) {
        return Err(
            AppError::new("bilibili_send_invalid_text", "弹幕不能包含换行或控制字符")
                .with_site("bilibili"),
        );
    }
    Ok(message.to_string())
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    use super::*;

    fn response_server(status: &str, body: &str) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let status = status.to_owned();
        let body = body.to_owned();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut buffer = [0_u8; 1_024];
            let header_end = loop {
                let read = stream.read(&mut buffer).unwrap();
                assert!(read > 0, "request ended before headers");
                request.extend_from_slice(&buffer[..read]);
                if let Some(index) = request
                    .windows(4)
                    .position(|window| window == b"\r\n\r\n")
                    .map(|index| index + 4)
                {
                    break index;
                }
            };
            let headers = std::str::from_utf8(&request[..header_end]).unwrap();
            let content_length = headers
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.trim().parse::<usize>().unwrap())
                })
                .unwrap_or(0);
            while request.len() < header_end + content_length {
                let read = stream.read(&mut buffer).unwrap();
                assert!(read > 0, "request ended before body");
                request.extend_from_slice(&buffer[..read]);
            }

            let response = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(response.as_bytes()).unwrap();
            String::from_utf8(request).unwrap()
        });
        (format!("http://{address}/msg/send"), server)
    }

    #[test]
    fn cookie_value_parses() {
        let cookie = "a=1; DedeUserID=42; b=2";
        assert_eq!(cookie_value(cookie, "DedeUserID").as_deref(), Some("42"));
        assert_eq!(
            cookie_value("Cookie: SESSDATA=session; bili_jct=csrf", "SESSDATA").as_deref(),
            Some("session")
        );
    }

    #[test]
    fn outgoing_send_requires_complete_login_cookie() {
        assert!(!has_send_credentials("SESSDATA=abc"));
        assert!(!has_send_credentials("bili_jct=csrf"));
        assert!(has_send_credentials("SESSDATA=abc; bili_jct=csrf"));
        assert!(has_send_credentials("Cookie: SESSDATA=abc; bili_jct=csrf"));
    }

    #[test]
    fn send_rejections_keep_business_code_and_respect_endpoint_specific_codes() {
        let error = send_rejection_error(
            12345,
            &serde_json::json!({"code": 12345, "message": "直播间当前关闭了发送功能"}),
            BilibiliSendTarget::Live,
        );
        assert_eq!(error.code, "bilibili_send_rejected");
        assert!(error.message.contains("直播间当前关闭了发送功能"));
        assert!(error.message.contains("错误码 12345"));

        let error = send_rejection_error(
            36701,
            &serde_json::json!({"code": 36701, "message": "0"}),
            BilibiliSendTarget::Video,
        );
        assert_eq!(error.code, "bilibili_send_filtered");
        assert!(error.message.contains("禁止发送的内容"));
        assert!(error.message.contains("错误码 36701"));

        let cross_endpoint = send_rejection_error(
            36701,
            &serde_json::json!({"code": 36701}),
            BilibiliSendTarget::Live,
        );
        assert_eq!(cross_endpoint.code, "bilibili_send_rejected");
        assert!(!cross_endpoint.message.contains("禁止发送的内容"));

        let cross_endpoint = send_rejection_error(
            10031,
            &serde_json::json!({"code": 10031}),
            BilibiliSendTarget::Video,
        );
        assert_eq!(cross_endpoint.code, "bilibili_send_rejected");
        assert!(!cross_endpoint.message.contains("发送过快"));
    }

    #[test]
    fn send_rejection_uses_first_displayable_text_and_numeric_string_codes() {
        let value = serde_json::json!({
            "code": "10031",
            "message": "",
            "msg": "请稍后再发送",
        });
        assert_eq!(bilibili_response_code(&value), Some(10031));
        assert_eq!(bilibili_upstream_message(&value), Some("请稍后再发送"));

        let unconfirmed = unconfirmed_response_error(&value, BilibiliSendTarget::Live);
        assert_eq!(unconfirmed.code, "bilibili_send_unconfirmed");
        assert!(unconfirmed.message.contains("请稍后再发送"));

        for value in [
            serde_json::json!({"message": "发送失败"}),
            serde_json::json!({"code": null}),
            serde_json::json!({"code": "not-a-number"}),
        ] {
            assert_eq!(bilibili_response_code(&value), None);
        }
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
        assert!(normalize_outgoing_message(&"😀".repeat(10)).is_ok());
        assert!(normalize_outgoing_message(&"😀".repeat(11)).is_err());
        assert!(normalize_outgoing_message(&"中".repeat(20)).is_ok());
        assert!(normalize_outgoing_message(&"e\u{301}".repeat(10)).is_ok());
        assert!(normalize_outgoing_message(&"e\u{301}".repeat(11)).is_err());
    }

    #[tokio::test]
    async fn video_send_posts_the_current_part_and_media_time() {
        let (url, server) = response_server("200 OK", r#"{"code":0}"#);
        let client = Client::new();
        send_video_to_url(&client, "SESSDATA=test; bili_jct=csrf", "42", 733, 15_320, "test", &url)
            .await
            .unwrap();
        let request = server.join().unwrap();
        let (header, body) = request.split_once("\r\n\r\n").unwrap();
        assert!(header.contains("cookie: SESSDATA=test; bili_jct=csrf"));
        assert!(header.contains("origin: https://www.bilibili.com"));
        for value in ["aid=42", "oid=733", "progress=15320", "msg=test", "csrf=csrf"] {
            assert!(body.split('&').any(|item| item == value));
        }
    }

    #[tokio::test]
    async fn outgoing_send_posts_authenticated_form() {
        let (url, server) = response_server("200 OK", r#"{"code":0}"#);
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();

        send_chat_to_url(
            &client,
            "SESSDATA=session; bili_jct=csrf-token",
            "123",
            "hello",
            &url,
        )
        .await
        .unwrap();

        let request = server.join().unwrap();
        let headers = request.to_ascii_lowercase();
        assert!(headers.starts_with("post /msg/send http/1.1\r\n"));
        assert!(headers.contains("cookie: sessdata=session; bili_jct=csrf-token"));
        assert!(headers.contains("origin: https://live.bilibili.com"));
        assert!(headers.contains("referer: https://live.bilibili.com"));
        assert!(request.contains("roomid=123"));
        assert!(request.contains("msg=hello"));
        assert!(request.contains("mode=1"));
        assert!(request.contains("csrf=csrf-token"));
        assert!(request.contains("csrf_token=csrf-token"));
    }

    #[tokio::test]
    async fn outgoing_send_maps_http_rate_limit() {
        let (url, server) = response_server("429 Too Many Requests", r#"{"code":-1}"#);
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();

        let error = send_chat_to_url(
            &client,
            "SESSDATA=session; bili_jct=csrf-token",
            "123",
            "hello",
            &url,
        )
        .await
        .unwrap_err();

        assert_eq!(error.code, "bilibili_send_rate_limited");
        assert!(error.retryable);
        server.join().unwrap();
    }
}
