//! 虎牙 Web 账号校验和一次性弹幕发送。

use std::time::Duration;

use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use md5::{Digest, Md5};
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, percent_encode};
use tokio::time;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{Message, http::HeaderValue};
use tokio_tungstenite::{WebSocketStream, client_async_tls_with_config};
use uuid::Uuid;

use rlive_live::error::{AppError, AppResult};
use rlive_live::sites::json::safe_upstream_text;
use rlive_settings::proxy::ProxyRoute;

use crate::bilibili::cookie_value;
use crate::huya::HuyaDanmakuArgs;
use crate::proxy::{ConnectProxy, PROXY_CONNECT_TIMEOUT, open_websocket_transport};
use crate::tars::{TarsError, TarsReader, TarsWriter, decode_wup_v3, encode_wup_v3};

// 经过认证的 Web 信令服务与上面的匿名房间订阅接口是分开的。
// 不要把接收连接复用于用户发起的写入：它刻意不附带浏览器 Cookie。
const SEND_SERVER_URLS: &[&str] = &["wss://wsapi.huya.com/", "wss://cdnws.api.huya.com/"];
const SEND_RESPONSE_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_OUTGOING_CHAT_UTF16_UNITS: usize = 30;
const MAX_COOKIE_LEN: usize = 16 * 1024;
const HUYA_APP_SOURCE: &str = "HUYA&ZH&2052";
// 这是虎牙信令的协议 UA，而不是 HTTP User-Agent 请求头。Web 客户端在
// `WSConnectParaInfo`、`WSVerifyCookieReq` 和 `UserId` 中携带它。
// 官方 Web 播放器目前在这里声明其 H5 播放器版本。
// `webh5&2.26.0&websocket` 早已停用；信令网关会结合该值与
// WSConnectParaInfo 中携带的 Cookie，判断某个浏览器会话
// 是否可以发起写入请求。
const HUYA_SIGNAL_UA: &str = "webh5&2607101000&websocket";
const HUYA_HTTP_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const WS_CMD_WUP_REQUEST: i64 = 3;
const WS_CMD_WUP_RESPONSE: i64 = 4;
const WS_CMD_VERIFY_COOKIE_REQUEST: i64 = 10;
const WS_CMD_VERIFY_COOKIE_RESPONSE: i64 = 11;

/// 用于单次明确的虎牙聊天发送的完整本地浏览器会话。
///
/// 刻意不实现 `Debug`：Cookie 内容与临时 guid 绝不能进入日志、
/// 错误信息或扩展返回值。
#[derive(Clone)]
struct HuyaSendCredentials {
    uid: i64,
    guid: String,
    cookie: String,
}

fn numeric_cookie_value(cookie: &str, names: &[&str]) -> Option<i64> {
    names.iter().find_map(|name| {
        let value = cookie_value(cookie, name)?;
        (value.len() <= 20 && value.bytes().all(|byte| byte.is_ascii_digit()))
            .then(|| value.parse::<i64>().ok())
            .flatten()
            .filter(|value| *value > 0)
    })
}

fn credentials_from_cookie(cookie: &str) -> Option<HuyaSendCredentials> {
    let cookie = cookie
        .trim()
        .strip_prefix("Cookie:")
        .unwrap_or(cookie)
        .trim();
    if cookie.is_empty()
        || cookie.len() > MAX_COOKIE_LEN
        || cookie.contains(['\r', '\n'])
        // 单个 yyuid 很容易伪造，不足以证明存在已登录的 Web 会话。
        // 浏览器导出通常带有 `udb_n` / `udb_cred`；UDB 扫码流程
        // 更常产出 `udb_biztoken`。在任何聊天写入之前，
        // 服务端的校验响应仍具有最终权威。
        || !["udb_n", "udb_cred", "udb_biztoken"]
            .iter()
            .any(|&key| cookie_value(cookie, key).is_some())
    {
        return None;
    }
    let uid = numeric_cookie_value(cookie, &["yyuid", "udb_uid"])?;
    let guid = cookie_value(cookie, "guid")
        .filter(|value| value.len() <= 256 && !value.contains(['\r', '\n']))
        .unwrap_or_else(|| Uuid::new_v4().simple().to_string());
    Some(HuyaSendCredentials {
        uid,
        guid,
        cookie: cookie.to_owned(),
    })
}

/// 手动保存的 Cookie 是否具备足够的本地会话字段来尝试经过认证的虎牙信令
/// 握手。服务器的 verify 响应仍具权威性，并会在发送任何文本前被检查。
pub fn has_send_credentials(cookie: &str) -> bool {
    credentials_from_cookie(cookie).is_some()
}

/// 在调用方占用其房间级冷却之前，校验手工编写的普通聊天消息。
pub fn normalize_outgoing_message(value: &str) -> AppResult<String> {
    let message = value.trim();
    if message.is_empty() {
        return Err(AppError::new("huya_send_empty", "请输入要发送的弹幕内容").with_site("huya"));
    }
    if message.encode_utf16().count() > MAX_OUTGOING_CHAT_UTF16_UNITS {
        return Err(AppError::new(
            "huya_send_too_long",
            format!("单条弹幕最多 {MAX_OUTGOING_CHAT_UTF16_UNITS} 个字符"),
        )
        .with_site("huya"));
    }
    if message.chars().any(char::is_control) {
        return Err(
            AppError::new("huya_send_invalid_text", "弹幕不能包含换行或控制字符").with_site("huya"),
        );
    }
    Ok(message.to_owned())
}

/// 仅 RFC 3986 的未保留字符 `A-Za-z0-9-._~` 免转义；
/// base64 输出中的 `+`、`/`、`=` 等其余字节转为大写十六进制，
/// 与第一方 H5 播放器的行为一致。
const QUERY_UNRESERVED: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

fn percent_encode_query(value: &[u8]) -> String {
    percent_encode(value, QUERY_UNRESERVED).to_string()
}

/// 完全按第一方 H5 播放器为经过认证的信令连接所做的方式，
/// 序列化 HUYA.WSConnectParaInfo。
///
/// 它的 `sCookie` 字段属于 websocket URL 的 `baseinfo` 描述符（tag 8），
/// 而不仅是一个 Upgrade 请求头。留空虽然能让套接字连上，
/// 但会使其后续的 VerifyCookie / sendMessage 帧
/// 变成未认证的写入路径。
fn encode_send_baseinfo(credentials: &HuyaSendCredentials) -> Vec<u8> {
    let mut writer = TarsWriter::new();
    // 6
    // 对刻意为之的横向滑动返回相邻页签；纵向/短促手势以及位于页签条两端时返回
    // null。向左滑动按可见顺序前进；向右滑动后退。
    writer.write_i64(credentials.uid, 0);
    writer.write_string(&credentials.guid, 1);
    writer.write_string(HUYA_SIGNAL_UA, 2);
    writer.write_string(HUYA_APP_SOURCE, 3);
    writer.write_string("", 4);
    writer.write_string("", 5);
    writer.write_i64(0, 6);
    writer.write_string("", 7);
    writer.write_string(&credentials.cookie, 8);
    writer.write_string("", 9);
    writer.write_map_string_string(10, &[("HUYA_NET", "0"), ("HUYA_VSDKUA", HUYA_SIGNAL_UA)]);
    writer.into_bytes()
}

fn build_send_baseinfo(credentials: &HuyaSendCredentials) -> String {
    let encoded =
        base64::engine::general_purpose::STANDARD.encode(encode_send_baseinfo(credentials));
    percent_encode_query(encoded.as_bytes())
}

/// 把序列化后的 TARS 负载包进 `HUYA.WebSocketCommand`。
fn encode_websocket_command_with_metadata(
    command: i64,
    payload: &[u8],
    request_id: i64,
    trace_id: &str,
    md5: &str,
) -> Vec<u8> {
    let mut outer = TarsWriter::new();
    outer.write_i64(command, 0);
    outer.write_bytes(payload, 1);
    outer.write_i64(request_id, 2);
    outer.write_string(trace_id, 3);
    outer.write_i64(0, 4);
    outer.write_i64(0, 5);
    outer.write_string(md5, 6);
    outer.into_bytes()
}

fn encode_websocket_command(command: i64, payload: &[u8], request_id: i64) -> Vec<u8> {
    encode_websocket_command_with_metadata(command, payload, request_id, "", "")
}

fn decode_websocket_command(packet: &[u8]) -> Result<(i64, Vec<u8>, i64), TarsError> {
    let mut reader = TarsReader::new(packet);
    let command = reader.read_i64(0, true)?;
    let payload = reader.read_bytes(1, true)?;
    let request_id = reader.read_i64(2, false)?;
    Ok((command, payload, request_id))
}

fn encode_verify_cookie(credentials: &HuyaSendCredentials) -> Vec<u8> {
    let mut verify = TarsWriter::new();
    verify.write_i64(credentials.uid, 0);
    verify.write_string(HUYA_SIGNAL_UA, 1);
    verify.write_string(&credentials.cookie, 2);
    verify.write_string(&credentials.guid, 3);
    verify.write_bool(true, 4);
    verify.write_string(HUYA_APP_SOURCE, 5);
    encode_websocket_command(WS_CMD_VERIFY_COOKIE_REQUEST, &verify.into_bytes(), 0)
}

fn write_user_id(writer: &mut TarsWriter, credentials: &HuyaSendCredentials) {
    writer.write_i64(credentials.uid, 0);
    writer.write_string(&credentials.guid, 1);
    writer.write_string("", 2);
    writer.write_string(HUYA_SIGNAL_UA, 3);
    writer.write_string(&credentials.cookie, 4);
    writer.write_i64(0, 5);
    writer.write_string("", 6);
    writer.write_string("", 7);
}

fn write_content_format(writer: &mut TarsWriter) {
    // HUYA.ContentFormat 的 Web 默认值。
    writer.write_i64(-1, 0);
    writer.write_i64(4, 1);
    writer.write_i64(0, 2);
    writer.write_i64(-1, 3);
    writer.write_i64(-1, 4);
    writer.write_i64(-1, 5);
}

fn write_bullet_format(writer: &mut TarsWriter) {
    // HUYA.BulletFormat 的 Web 默认值。嵌套的
    // BulletBorderGroundFormat 为空是合法的：所有字段都有协议默认值。
    writer.write_i64(-1, 0);
    writer.write_i64(4, 1);
    writer.write_i64(0, 2);
    writer.write_i64(1, 3);
    writer.write_i64(0, 4);
    writer.write_struct(5, |_| {});
    writer.write_empty_list(6);
    writer.write_i64(0, 7);
    writer.write_i64(-1, 8);
}

fn write_send_message_format(writer: &mut TarsWriter) {
    // HUYA.SendMessageFormat
    writer.write_i64(0, 0);
    writer.write_i64(0, 1);
    writer.write_i64(0, 2);
}

fn encode_send_message(
    credentials: &HuyaSendCredentials,
    args: &HuyaDanmakuArgs,
    message: &str,
) -> Vec<u8> {
    let mut request = TarsWriter::new();
    request.write_struct(0, |writer| {
        // HUYA.SendMessageReq
        writer.write_struct(0, |user| write_user_id(user, credentials));
        writer.write_i64(args.top_sid, 1);
        writer.write_i64(args.sub_sid, 2);
        writer.write_string(message, 3);
        writer.write_i64(0, 4);
        writer.write_struct(5, write_content_format);
        writer.write_struct(6, write_bullet_format);
        writer.write_empty_list(7);
        writer.write_i64(
            if args.presenter_id > 0 {
                args.presenter_id
            } else {
                args.top_sid
            },
            8,
        );
        writer.write_empty_list(9);
        writer.write_struct(10, write_send_message_format);
        writer.write_i64(0, 11);
    });
    let request = request.into_bytes();
    let wup = encode_wup_v3("liveui", "sendMessage", 1, &[("tReq", &request)]);
    // 虎牙的 Web 信令客户端用 MD5 为 WUP 包装本身做认证，并携带每次请求的
    // trace 字符串。它们属于协议元数据而非用户凭据，
    // 且会为这一次性发送重新生成。
    let trace_seed = Uuid::new_v4().simple().to_string();
    let trace_seed = &trace_seed[..16];
    let trace_id = format!("{trace_seed}:{trace_seed}:0:0");
    let checksum = hex::encode(Md5::digest(&wup));
    // WUP 请求 id 位于 `wup` 内部；外层 WebSocketCommand 的 id
    // 保持为零，与官方 `sendWupNew` 传输一致。
    encode_websocket_command_with_metadata(WS_CMD_WUP_REQUEST, &wup, 0, &trace_id, &checksum)
}

type HuyaWebSocket = WebSocketStream<
    tokio_tungstenite::MaybeTlsStream<
        tokio::io::BufStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
    >,
>;

/// 按应用代理路由建立虎牙 WebSocket，接收与发送网关共用。
///
/// 两个端点在同一次会话里必须走同一条出口：只代理接收链路时，在“必须走代理
/// 才能访问虎牙”的网络里写入会直接连不上，而在“代理出口被风控”的网络里
/// 没有代理的接收链路又会被限流。
async fn connect_huya_ws(
    route: &ProxyRoute,
    url: &str,
    request: tokio_tungstenite::tungstenite::handshake::client::Request,
) -> AppResult<HuyaWebSocket> {
    let parsed = reqwest::Url::parse(url).map_err(|error| {
        AppError::new("huya_danmaku_url", format!("虎牙弹幕地址无效：{error}")).with_site("huya")
    })?;
    let host = parsed
        .host_str()
        .ok_or_else(|| {
            AppError::new("huya_danmaku_url", "虎牙弹幕地址缺少主机名").with_site("huya")
        })?
        .to_owned();
    let port = parsed.port_or_known_default().unwrap_or(443);
    let proxy = ConnectProxy::from_route(route, &format!("{host}:{port}"), "huya", "虎牙")?;
    let stream = open_websocket_transport(proxy.as_ref(), &host, port, None)
        .await
        .map_err(|message| {
            AppError::new(
                "huya_danmaku_transport",
                format!("连接虎牙弹幕服务器失败：{message}"),
            )
            .with_site("huya")
            .retryable()
        })?;
    time::timeout(
        PROXY_CONNECT_TIMEOUT,
        client_async_tls_with_config(request, stream, None, None),
    )
    .await
    .map_err(|_| {
        AppError::new("huya_danmaku_transport", "虎牙弹幕 WebSocket 握手超时")
            .with_site("huya")
            .retryable()
    })?
    .map(|(socket, _)| socket)
    .map_err(|error| {
        AppError::new(
            "huya_danmaku_transport",
            format!("虎牙弹幕 WebSocket 握手失败：{error}"),
        )
        .with_site("huya")
        .retryable()
    })
}

async fn connect_send_ws(
    credentials: &HuyaSendCredentials,
    route: &ProxyRoute,
) -> AppResult<HuyaWebSocket> {
    let baseinfo = build_send_baseinfo(credentials);
    for endpoint in SEND_SERVER_URLS {
        let url = format!("{endpoint}?baseinfo={baseinfo}");
        // 写入链路必须携带 Cookie，因此不能复用接收链路的请求构造。
        let mut request = match url.as_str().into_client_request() {
            Ok(request) => request,
            Err(_) => continue,
        };
        let headers = request.headers_mut();
        let origin = HeaderValue::from_static("https://www.huya.com");
        let user_agent = HeaderValue::from_static(HUYA_HTTP_USER_AGENT);
        let mut cookie = match HeaderValue::from_str(&credentials.cookie) {
            Ok(value) => value,
            Err(_) => {
                return Err(AppError::new(
                    "huya_send_cookie_invalid",
                    "虎牙 Cookie 格式无效，请重新复制完整 Cookie",
                )
                .with_site("huya"));
            }
        };
        cookie.set_sensitive(true);
        headers.insert("Origin", origin);
        headers.insert("User-Agent", user_agent);
        headers.insert("Cookie", cookie);

        match connect_huya_ws(route, &url, request).await {
            Ok(socket) => return Ok(socket),
            // 代理地址本身无效时，换端点重试也不会成功：直接把它作为
            // 配置错误返回，而不是重试成一串网络错误。
            Err(error) if error.code.contains("danmaku_proxy") => return Err(error),
            Err(error) => {
                // 这里不要包含 URL：它的 query 中带有与用户绑定的
                // 连接描述符。端点名称和错误信息已足够诊断，
                // 无需暴露会话细节。
                tracing::warn!(host = %endpoint, code = %error.code, "huya account websocket connect failed");
            }
        }
    }
    Err(
        AppError::new("huya_send_network", "无法连接虎牙弹幕服务器，请稍后重试")
            .with_site("huya")
            .retryable(),
    )
}

async fn wait_for_command(
    write: &mut futures_util::stream::SplitSink<HuyaWebSocket, Message>,
    read: &mut futures_util::stream::SplitStream<HuyaWebSocket>,
    expected_command: i64,
) -> AppResult<Vec<u8>> {
    let result = time::timeout(SEND_RESPONSE_TIMEOUT, async {
        loop {
            let frame = match read.next().await {
                Some(Ok(frame)) => frame,
                Some(Err(_)) => {
                    return Err(AppError::new(
                        "huya_send_network",
                        "虎牙弹幕服务器连接中断，请稍后重试",
                    )
                    .with_site("huya")
                    .retryable());
                }
                None => {
                    return Err(AppError::new(
                        "huya_send_network",
                        "虎牙弹幕服务器已关闭连接，请稍后重试",
                    )
                    .with_site("huya")
                    .retryable());
                }
            };
            match frame {
                Message::Binary(data) => {
                    let Ok((command, payload, _request_id)) = decode_websocket_command(&data)
                    else {
                        // 忽略无关的推送／控制包。这个一次性连接
                        // 只等待与之匹配的认证响应或 WUP 响应。
                        continue;
                    };
                    if command == expected_command {
                        return Ok(payload);
                    }
                }
                Message::Ping(payload) => {
                    write.send(Message::Pong(payload)).await.map_err(|_| {
                        AppError::new("huya_send_network", "虎牙弹幕服务器连接中断，请稍后重试")
                            .with_site("huya")
                            .retryable()
                    })?;
                }
                Message::Close(_) => {
                    return Err(AppError::new(
                        "huya_send_network",
                        "虎牙弹幕服务器已关闭连接，请稍后重试",
                    )
                    .with_site("huya")
                    .retryable());
                }
                _ => {}
            }
        }
    })
    .await;
    result.map_err(|_| {
        AppError::new("huya_send_timeout", "虎牙弹幕服务器响应超时，请稍后重试")
            .with_site("huya")
            .retryable()
    })?
}

/// 信令网关对 `WSVerifyCookieReq` 的裁决。`Some(true)` 表示平台接受该会话，
/// `Some(false)` 表示明确拒绝（未登录／token 已失效），`None` 表示负载解不开——
/// 它既不能当成一次登录确认，也不能当成一次明确的拒绝。
///
/// tag 0 按可选字段读取是刻意的：TARS 会省略零值字段，因此「缺 tag 0」正是裁决
/// 为 0（已接受）的线路表示，把它当成必填会让每次成功校验都失败。
fn verify_cookie_verdict(payload: &[u8]) -> Option<bool> {
    let mut reader = TarsReader::new(payload);
    Some(reader.read_i64(0, false).ok()? == 0)
}

fn verify_cookie_response(payload: &[u8]) -> AppResult<()> {
    match verify_cookie_verdict(payload) {
        Some(true) => Ok(()),
        Some(false) => Err(AppError::new(
            "huya_send_cookie_expired",
            "虎牙登录状态已失效，请重新保存完整 Cookie 后重试",
        )
        .with_site("huya")),
        None => Err(AppError::new(
            "huya_send_auth_response",
            "无法确认虎牙登录状态，请重新扫码或更新 Cookie 后重试",
        )
        .with_site("huya")),
    }
}

/// 保存的虎牙浏览器 Cookie 是否仍被平台接受。
///
/// 虎牙没有可匿名调用的第一方「账号资料」读接口，其 Web 业务接口也不接受浏览器
/// Cookie 单独作为凭据（移动版关注列表恒回 `Token验证不通过！`，与会话是否有效
/// 无关），因此这里复用发送弹幕前的同一条 `verifyCookie` 信令校验。它是平台对
/// 该会话的权威裁决，也让设置页的登录态徽标与实际能否发送弹幕保持一致。
///
/// 平台接受该会话时返回 `Some(true)`；明确拒绝时返回 `Some(false)`；无法判定
/// （缺少会话字段、连接失败、超时或响应无法解码）时返回 `None`。调用方据此提示
/// 重新登录，因此这里对 `false` 保持保守：只有网关给出的可识别拒绝才算失效。
///
/// 与虎牙其余信令一致，这条探针沿用应用代理路由；代理独占的网络下
/// 连接失败只会留在「未知」，不会把仍然有效的账号判成已失效。调用的
/// `open_websocket_transport` 自建 TCP 流，因此路由始终按参数决定，
/// 不会受进程环境变量影响。
pub async fn cookie_session_status(cookie: &str, route: &ProxyRoute) -> Option<bool> {
    // 缺少数字账号标识或任一登录凭据时无法构造校验请求。这是本地形状问题，
    // 而不是平台给出的拒绝，因此留在「未知」。
    let credentials = credentials_from_cookie(cookie)?;
    let socket = connect_send_ws(&credentials, route).await.ok()?;
    let (mut write, mut read) = socket.split();
    write
        .send(Message::Binary(encode_verify_cookie(&credentials).into()))
        .await
        .ok()?;
    let payload = wait_for_command(&mut write, &mut read, WS_CMD_VERIFY_COOKIE_RESPONSE)
        .await
        .ok()?;
    verify_cookie_verdict(&payload)
}

fn send_response_status(payload: &[u8]) -> AppResult<(i64, String)> {
    let response = decode_wup_v3(payload).map_err(|_| {
        AppError::new("huya_send_response", "虎牙弹幕服务器返回异常，请稍后重试")
            .with_site("huya")
            .retryable()
    })?;
    if response.function != "sendMessage" {
        return Err(AppError::new(
            "huya_send_response",
            "虎牙弹幕服务器返回了未知响应，请稍后重试",
        )
        .with_site("huya")
        .retryable());
    }
    let Some((_, response_body)) = response.data.iter().find(|(key, _)| key == "tRsp") else {
        return Err(
            AppError::new("huya_send_response", "虎牙未确认弹幕发送，请稍后重试")
                .with_site("huya")
                .retryable(),
        );
    };
    // WUP v3 在 `tRsp` 处存放序列化后的 `SendMessageRsp` 结构体。
    // 第一个字段是 tag 0 处的外层结构体包装；把它当作
    // `iStatus` 会让成功的服务器响应看起来格式错误。
    let mut reader = TarsReader::new(response_body);
    reader.read_struct_begin(0, true).map_err(|_| {
        AppError::new("huya_send_response", "虎牙弹幕响应格式异常，请稍后重试")
            .with_site("huya")
            .retryable()
    })?;
    let status = reader.read_i64(0, false).map_err(|_| {
        AppError::new("huya_send_response", "虎牙弹幕响应格式异常，请稍后重试")
            .with_site("huya")
            .retryable()
    })?;
    // tag 1 是内容丰富的 MessageNotice。我们既不暴露也不需要它；
    // 跳过整个嵌套结构体，使 tag 2 处的提示信息仍能安全读取。
    if reader.read_struct_begin(1, false).map_err(|_| {
        AppError::new("huya_send_response", "虎牙弹幕响应格式异常，请稍后重试")
            .with_site("huya")
            .retryable()
    })? {
        reader.read_struct_end().map_err(|_| {
            AppError::new("huya_send_response", "虎牙弹幕响应格式异常，请稍后重试")
                .with_site("huya")
                .retryable()
        })?;
    }
    let toast = reader.read_string(2, false).unwrap_or_default();
    reader.read_struct_end().map_err(|_| {
        AppError::new("huya_send_response", "虎牙弹幕响应格式异常，请稍后重试")
            .with_site("huya")
            .retryable()
    })?;
    Ok((status, toast))
}

fn send_rejection_message(status: i64, toast: &str) -> String {
    match safe_upstream_text(toast, 120) {
        Some(toast) => format!("{toast}（错误码 {status}）"),
        None if status == 905 => {
            format!("虎牙要求先绑定手机号后才能发送弹幕（错误码 {status}）")
        }
        None => format!("虎牙未接受此条弹幕（错误码 {status}）"),
    }
}

/// 认证一次性的虎牙信令 websocket，并只提交一条文本消息。不做自动重试，
/// 也不做乐观的本地回显：最后一次写入之后的超时
/// 仍可能意味着远端服务已经接受了它。
pub async fn send_chat(
    cookie: &str,
    args: HuyaDanmakuArgs,
    message: &str,
    route: &ProxyRoute,
) -> AppResult<()> {
    let message = normalize_outgoing_message(message)?;
    if args.top_sid <= 0 || args.sub_sid <= 0 {
        return Err(AppError::new(
            "huya_send_room_unavailable",
            "无法获取虎牙直播间信息，请刷新房间后重试",
        )
        .with_site("huya"));
    }
    let credentials = credentials_from_cookie(cookie).ok_or_else(|| {
        AppError::new(
            "huya_send_cookie_missing",
            "请先在设置中扫码登录或保存含 yyuid/udb_uid，以及 udb_n/udb_cred/udb_biztoken 的完整虎牙 Cookie",
        )
        .with_site("huya")
    })?;

    let socket = connect_send_ws(&credentials, route).await?;
    let (mut write, mut read) = socket.split();
    write
        .send(Message::Binary(encode_verify_cookie(&credentials).into()))
        .await
        .map_err(|_| {
            AppError::new("huya_send_network", "虎牙登录验证连接中断，请稍后重试")
                .with_site("huya")
                .retryable()
        })?;
    let verify = wait_for_command(&mut write, &mut read, WS_CMD_VERIFY_COOKIE_RESPONSE).await?;
    verify_cookie_response(&verify)?;

    write
        .send(Message::Binary(
            encode_send_message(&credentials, &args, &message).into(),
        ))
        .await
        .map_err(|_| {
            AppError::new(
                "huya_send_unknown",
                "虎牙弹幕发送状态未知，请到直播间确认是否已送达",
            )
            .with_site("huya")
            .retryable()
        })?;
    let response = wait_for_command(&mut write, &mut read, WS_CMD_WUP_RESPONSE).await?;
    let (status, toast) = send_response_status(&response)?;
    if status == 0 {
        return Ok(());
    }
    let message = send_rejection_message(status, &toast);
    Err(AppError::new("huya_send_rejected", message).with_site("huya"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn send_rejections_keep_server_text_and_status() {
        assert_eq!(
            send_rejection_message(905, ""),
            "虎牙要求先绑定手机号后才能发送弹幕（错误码 905）"
        );
        assert_eq!(
            send_rejection_message(123, "当前直播间已开启发言限制"),
            "当前直播间已开启发言限制（错误码 123）"
        );
    }

    /// 会话判定只接受能解码的网关裁决。注意 TARS 会省略零值字段，因此缺 tag 0
    /// 正是「裁决为 0 = 已接受」的线路表示，不能当成无法判定；只有真正解不开的
    /// 负载才留在「未知」，否则设置页会把有效账号判成已失效并自动退出登录。
    #[test]
    fn verify_cookie_verdict_only_trusts_decodable_gateway_replies() {
        let accepted = {
            let mut writer = TarsWriter::new();
            writer.write_i64(0, 0);
            writer.into_bytes()
        };
        assert_eq!(verify_cookie_verdict(&accepted), Some(true));

        // 非零裁决是网关明确拒绝该会话（未登录／token 已失效）。
        let rejected = {
            let mut writer = TarsWriter::new();
            writer.write_i64(1, 0);
            writer.into_bytes()
        };
        assert_eq!(verify_cookie_verdict(&rejected), Some(false));

        // 省略 tag 0（只写了后续字段）与显式写 0 等价，都是已接受。
        let omitted_zero = {
            let mut writer = TarsWriter::new();
            writer.write_i64(7, 1);
            writer.into_bytes()
        };
        assert_eq!(verify_cookie_verdict(&omitted_zero), Some(true));

        // tag 0 声明为 LONG 但负载被截断：解不开的响应必须留在「未知」。
        assert_eq!(verify_cookie_verdict(&[0x03, 0x00]), None);
    }

    /// 发送网关必须沿用应用代理路由。固定代理只完成 CONNECT，因此 TLS
    /// 握手必然失败；测试断言的是发送链路先去代理报到，而不是直连目标。
    #[tokio::test]
    async fn send_gateway_uses_the_configured_proxy() {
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
            let headers = String::from_utf8(headers).unwrap();
            stream
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await
                .unwrap();
            headers.lines().next().unwrap().to_string()
        });
        let route = ProxyRoute::Custom(format!("http://{address}"));

        let credentials = credentials_from_cookie("yyuid=42; udb_n=viewer; udb_cred=secret")
            .expect("fixture credentials");
        assert!(connect_send_ws(&credentials, &route).await.is_err());

        assert_eq!(server.await.unwrap(), "CONNECT wsapi.huya.com:443 HTTP/1.1");
    }
    #[test]
    fn percent_encode_query_keeps_unreserved_and_uppercases_hex() {
        // 期望值取自替换前的手写实现：仅 A-Za-z0-9-._~ 免转义，
        // 其余字节输出大写十六进制。
        assert_eq!(percent_encode_query(b"abcXYZ019-._~"), "abcXYZ019-._~");
        assert_eq!(percent_encode_query(b"QWJjZA=="), "QWJjZA%3D%3D");
        assert_eq!(percent_encode_query(b"+/"), "%2B%2F");
        assert_eq!(percent_encode_query(b"a b"), "a%20b");
    }

    #[test]
    fn huya_sender_accepts_current_browser_session_shapes() {
        assert!(has_send_credentials(
            "yyuid=12345; udb_uid=12345; udb_n=viewer; guid=test-guid"
        ));
        assert!(has_send_credentials(
            "udb_uid=12345; udb_cred=opaque-session-proof; guid=test-guid"
        ));
        assert!(has_send_credentials(
            "udb_uid=12345; udb_biztoken=qr-session-token; guid=test-guid"
        ));
        assert!(!has_send_credentials("yyuid=12345; udb_uid=12345"));
        assert!(!has_send_credentials(
            "yyuid=not-a-number; udb_cred=opaque-session-proof"
        ));
    }

    #[test]
    fn authenticated_baseinfo_carries_cookie_at_protocol_tag_eight() {
        let credentials = credentials_from_cookie(
            "yyuid=12345; udb_uid=12345; udb_cred=opaque-session-proof; guid=test-guid",
        )
        .unwrap();
        let bytes = encode_send_baseinfo(&credentials);
        let mut reader = TarsReader::new(&bytes);
        assert_eq!(reader.read_i64(0, true).unwrap(), 12345);
        assert_eq!(reader.read_string(1, true).unwrap(), "test-guid");
        assert_eq!(reader.read_string(2, true).unwrap(), HUYA_SIGNAL_UA);
        assert_eq!(reader.read_string(3, true).unwrap(), HUYA_APP_SOURCE);
        assert_eq!(reader.read_string(4, true).unwrap(), "");
        assert_eq!(reader.read_string(5, true).unwrap(), "");
        assert_eq!(reader.read_i64(6, true).unwrap(), 0);
        assert_eq!(reader.read_string(7, true).unwrap(), "");
        assert_eq!(reader.read_string(8, true).unwrap(), credentials.cookie);
    }

    #[test]
    fn huya_sender_validates_plain_text_and_length() {
        assert_eq!(normalize_outgoing_message("  你好  ").unwrap(), "你好");
        assert!(normalize_outgoing_message("\n").is_err());
        assert!(normalize_outgoing_message(&"a".repeat(31)).is_err());
        assert!(normalize_outgoing_message("第一行\n第二行").is_err());
    }

    #[test]
    fn authenticated_send_packet_keeps_room_and_message_fields() {
        let credentials = credentials_from_cookie(
            "yyuid=12345; udb_uid=12345; udb_cred=opaque-session-proof; guid=test-guid",
        )
        .unwrap();
        let args = HuyaDanmakuArgs {
            ayyuid: 1,
            top_sid: 200,
            sub_sid: 201,
            presenter_id: 202,
        };
        let packet = encode_send_message(&credentials, &args, "发送测试");
        let (command, wup, request_id) = decode_websocket_command(&packet).unwrap();
        assert_eq!(command, WS_CMD_WUP_REQUEST);
        assert_eq!(request_id, 0);

        let wup = decode_wup_v3(&wup).unwrap();
        assert_eq!(wup.servant, "liveui");
        assert_eq!(wup.function, "sendMessage");
        let request = wup
            .data
            .into_iter()
            .find_map(|(key, value)| (key == "tReq").then_some(value))
            .unwrap();
        let mut reader = TarsReader::new(&request);
        assert!(reader.read_struct_begin(0, true).unwrap());
        assert!(reader.read_struct_begin(0, true).unwrap());
        assert_eq!(reader.read_i64(0, true).unwrap(), 12345);
        assert_eq!(reader.read_string(1, true).unwrap(), "test-guid");
        reader.read_struct_end().unwrap();
        assert_eq!(reader.read_i64(1, true).unwrap(), 200);
        assert_eq!(reader.read_i64(2, true).unwrap(), 201);
        assert_eq!(reader.read_string(3, true).unwrap(), "发送测试");
        assert_eq!(reader.read_i64(4, true).unwrap(), 0);
        assert!(reader.read_struct_begin(5, true).unwrap());
        reader.read_struct_end().unwrap();
        assert!(reader.read_struct_begin(6, true).unwrap());
        reader.read_struct_end().unwrap();
        assert_eq!(reader.read_list_len(7, true).unwrap(), 0);
        assert_eq!(reader.read_i64(8, true).unwrap(), 202);
    }

    #[test]
    fn send_response_parses_status_and_safe_toast() {
        let mut rsp = TarsWriter::new();
        rsp.write_struct(0, |writer| {
            writer.write_i64(905, 0);
            writer.write_struct(1, |_| {});
            writer.write_string("请绑定手机", 2);
        });
        let rsp = rsp.into_bytes();
        let packet = encode_wup_v3("liveui", "sendMessage", 1, &[("tRsp", &rsp)]);
        assert_eq!(
            send_response_status(&packet).unwrap(),
            (905, "请绑定手机".into())
        );
    }
}
