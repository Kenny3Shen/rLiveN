//! 斗鱼匿名只读弹幕：二进制分帧承载的 STT 文本。
//!
//! 接收端连接 `wss://danmuproxy.douyu.com:8501..=8506`，登录、加入弹幕组
//! 和心跳都是被封装进小端数据包的 STT 字符串。这里只迁移公开房间的匿名
//! 读取协议；认证发送仍由旧宿主保存在自己的模块中。

use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tokio::time;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::{WebSocketStream, client_async_tls_with_config, tungstenite::Message};

use rlive_live::error::{AppError, AppResult};
use rlive_live::models::live::{DanmakuEvent, DanmakuKind};
use rlive_settings::proxy::ProxyRoute;

use crate::proxy::{ConnectProxy, PROXY_CONNECT_TIMEOUT, open_websocket_transport};
use crate::reconnect::{Decision, DisconnectReason, ReconnectPolicy};
use crate::{ChatUpdate, emit_event, emit_system};

/// 官方代理端口（默认 8506，失败时轮换）。
const SERVER_PORTS: &[u16] = &[8506, 8505, 8504, 8503, 8502, 8501];
const CLIENT_TO_SERVER: u16 = 689;
const SERVER_TO_CLIENT: u16 = 690;
const HEARTBEAT_SECS: u64 = 45;
const BROWSER_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const MAX_ROOM_ID_BYTES: usize = 32;

// 斗鱼数据包由四字节外层长度加上如下固定头部组成：
// 重复的长度（4）、消息类型（2）、加密/保留位（2）。
// 声明的长度还包含 body 之后那个一字节的 NUL 结束符。
const PACKET_HEADER_LEN: usize = 12;
const PACKET_TRAILER_LEN: usize = 1;
const MIN_PACKET_FULL_LEN: usize = 4 + 2 + 1 + 1 + PACKET_TRAILER_LEN;
// 弹幕 STT 消息通常很小。设置有限上限可避免损坏的长度字段
// 让热路径反复检查一个巨大的负载，
// 同时仍为合法控制包留出充足空间。
const MAX_PACKET_FULL_LEN: usize = 256 * 1024;
// 在本地头部损坏后仍能恢复出后续的合法数据包，但不要把任意大的
// 无效 WebSocket 二进制帧变成无界的逐字节 CPU 扫描。
const MAX_PACKET_RESYNC_BYTES: usize = 4 * 1024;

#[derive(Debug, Clone)]
pub struct DouyuDanmakuArgs {
    pub room_id: String,
}

fn bad_room_id() -> AppError {
    AppError::new("danmaku_bad_room", "斗鱼房间号无效").with_site("douyu")
}

fn normalize_room_id(value: &str) -> Option<String> {
    let value = value.trim();
    (!value.is_empty()
        && value.len() <= MAX_ROOM_ID_BYTES
        && value.bytes().all(|byte| byte.is_ascii_digit())
        && value.bytes().any(|byte| byte != b'0'))
    .then(|| value.to_owned())
}

fn raw_room_id(raw: &Value) -> Option<&Value> {
    raw.get("room_id")
}

/// 从房间详情负载提取斗鱼数字房号。
///
/// `room_id` 参数应是调用方已经规范化的数字房号；`raw.room_id` 只接受
/// 十进制字符串或非负整数。两条路径都会在拼入 STT 前重新校验，任何
/// 非数字内容都不会进入登录或入组帧。
pub fn args_from_raw(room_id: &str, raw: &Value) -> AppResult<DouyuDanmakuArgs> {
    let candidate = match raw_room_id(raw) {
        None | Some(Value::Null) => room_id.to_owned(),
        Some(Value::String(value)) => value.clone(),
        Some(Value::Number(value)) => value
            .as_u64()
            .map(|value| value.to_string())
            .ok_or_else(bad_room_id)?,
        Some(_) => return Err(bad_room_id()),
    };
    let room_id = normalize_room_id(&candidate).ok_or_else(bad_room_id)?;
    Ok(DouyuDanmakuArgs { room_id })
}

/// 按斗鱼二进制协议把 STT body 封装成客户端帧。
pub fn serialize_packet(body: &str) -> Vec<u8> {
    let body_bytes = body.as_bytes();
    // 长度字段覆盖：second_len(4) + type(2) + enc(1) + rsv(1) + body + nul(1)
    let full_len = (4 + 2 + 1 + 1 + body_bytes.len() + 1) as u32;
    let mut out = Vec::with_capacity(4 + full_len as usize);
    out.extend_from_slice(&full_len.to_le_bytes());
    out.extend_from_slice(&full_len.to_le_bytes());
    out.extend_from_slice(&CLIENT_TO_SERVER.to_le_bytes());
    out.push(0); // 加密位
    out.push(0); // 保留位
    out.extend_from_slice(body_bytes);
    out.push(0); // 末尾 NUL
    out
}

/// 返回位于 `offset` 处、格式正确的数据包的 body 及总字节长度。
///
/// 两个长度字段、已知的数据包类型和末尾 NUL 都是低成本检查，
/// 能在从合法 WebSocket 帧中损坏的数据包之后重新同步时
/// 大幅减少误判。
fn packet_at(data: &[u8], offset: usize) -> Option<(usize, &[u8])> {
    let header_end = offset.checked_add(PACKET_HEADER_LEN)?;
    if header_end > data.len() {
        return None;
    }

    let full = u32::from_le_bytes(data[offset..offset + 4].try_into().ok()?) as usize;
    let duplicate_full = u32::from_le_bytes(data[offset + 4..offset + 8].try_into().ok()?) as usize;
    let packet_type = u16::from_le_bytes(data[offset + 8..offset + 10].try_into().ok()?);
    let encryption = data[offset + 10];
    let reserved = data[offset + 11];
    if full != duplicate_full
        || !(MIN_PACKET_FULL_LEN..=MAX_PACKET_FULL_LEN).contains(&full)
        || (packet_type != CLIENT_TO_SERVER && packet_type != SERVER_TO_CLIENT)
        // 这个解析器只理解明文 STT。拒绝非零标志位
        // 也让有界重同步过程中出现伪头部的可能性
        // 显著降低。
        || encryption != 0
        || reserved != 0
    {
        return None;
    }

    // `full` 不含第一个长度字段。它包含重复的长度／类型／标志位、
    // body 以及末尾的 NUL。
    let total = 4usize.checked_add(full)?;
    let packet_end = offset.checked_add(total)?;
    if packet_end > data.len() || data[packet_end - 1] != 0 {
        return None;
    }

    let body_len = full.checked_sub(MIN_PACKET_FULL_LEN)?;
    let body_start = header_end;
    let body_end = body_start.checked_add(body_len)?;
    // body 必须正好在协议的 NUL 结束符之前结束。
    if body_end != packet_end - PACKET_TRAILER_LEN {
        return None;
    }
    Some((total, &data[body_start..body_end]))
}

/// 遍历二进制缓冲区中零个或多个 UTF-8 STT body 字符串。
///
/// 斗鱼代理常把多个协议数据包合并进单个 WS 帧。把它保持为借用式的迭代器
/// 风格辅助函数，可让实时连接在不为每个 body 分配 `String` 的前提下
/// 丢弃无关数据包（尤其是 `uenter`）。遇到格式错误的数据包时前进一个字节
/// 并搜索下一个校验通过的头部，因此它无法把同一个 WebSocket 帧中
/// 后续的合法聊天包藏住。
pub fn for_each_packet(data: &[u8], mut visit: impl FnMut(&str)) {
    let mut offset = 0usize;
    let mut resync_bytes = 0usize;
    while offset
        .checked_add(PACKET_HEADER_LEN)
        .is_some_and(|header_end| header_end <= data.len())
    {
        let Some((total, body)) = packet_at(data, offset) else {
            if resync_bytes >= MAX_PACKET_RESYNC_BYTES {
                break;
            }
            offset += 1;
            resync_bytes += 1;
            continue;
        };

        if let Ok(stt) = std::str::from_utf8(body)
            && !stt.is_empty()
        {
            visit(stt);
        }
        offset += total;
        resync_bytes = 0;
    }
}

/// 仅供测试使用的便捷包装，内部是借用式数据包遍历器。
#[cfg(test)]
fn deserialize_packets(data: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    for_each_packet(data, |body| out.push(body.to_owned()));
    out
}

/// 反转义斗鱼 STT 的 `@S` / `@A` 序列。
pub fn unescape_slash_at(s: &str) -> String {
    s.replace("@S", "/").replace("@A", "@")
}

/// 在不构造 map 的前提下读取消息类型。斗鱼把 `type` 作为第一个字段发送，
/// 但仍保留通用兜底，使格式错误／字段乱序的数据包
/// 维持此前解析器的行为。
pub fn stt_type(stt: &str) -> Option<&str> {
    if let Some(rest) = stt.strip_prefix("type@=")
        && let Some(value) = rest.split('/').next().filter(|value| !value.is_empty())
    {
        return Some(value);
    }

    stt.split('/').find_map(|field| {
        let (key, value) = field.split_once("@=")?;
        (key == "type" && !value.is_empty()).then_some(value)
    })
}

/// 读取单个 STT 字段；只返回借用值，不构造 map。
pub fn stt_field<'a>(stt: &'a str, expected_key: &str) -> Option<&'a str> {
    stt.split('/').find_map(|field| {
        let (key, value) = field.split_once("@=")?;
        (key == expected_key).then_some(value)
    })
}

/// 只有确实存在 STT 转义语法时才对取值做解码。
fn decode_value(value: &str) -> String {
    if value.contains("@S") || value.contains("@A") {
        unescape_slash_at(value)
    } else {
        value.to_owned()
    }
}

/// 部分上游中继变体把进房通知编码为 `chatmsg`，而不是常规的高频 `uenter`
/// 数据包。它们在聊天界面没有价值，此前会以
/// "某某进入直播间"之类的文本跨越 IPC 边界。
/// 这个检查放在借用的 STT 字段上，
/// 先于转义解码和分配 [`DanmakuEvent`]。
const ROOM_ENTER_SUFFIXES: [&str; 3] = ["进入直播间", "进入了直播间", "进入直播间了"];

fn has_room_enter_suffix(content: &str) -> bool {
    // The normal packet path avoids any allocation. `进入直播间了` ends in
    // `了`, so it must not be skipped by the usual final-`间` shortcut.
    if !matches!(content.chars().next_back(), Some('间' | '了')) {
        return false;
    }
    ROOM_ENTER_SUFFIXES
        .iter()
        .any(|suffix| content.ends_with(suffix))
}

fn ends_with_room_enter_suffix_ignoring_whitespace(content: &str, suffix: &str) -> bool {
    let mut content_chars = content
        .chars()
        .rev()
        .filter(|character| !character.is_whitespace());
    suffix
        .chars()
        .rev()
        .all(|expected| content_chars.next() == Some(expected))
}

fn is_room_enter_noise(content: &str) -> bool {
    let content = content.trim();
    if has_room_enter_suffix(content) {
        return true;
    }
    if !matches!(content.chars().next_back(), Some('间' | '了'))
        || !content.chars().any(char::is_whitespace)
    {
        return false;
    }
    ROOM_ENTER_SUFFIXES
        .iter()
        .any(|suffix| ends_with_room_enter_suffix_ignoring_whitespace(content, suffix))
}

fn parse_chat_message(stt: &str) -> Option<DanmakuEvent> {
    let mut user = None;
    let mut user_id = None;
    let mut content = None;
    let mut color = None;
    let mut has_dms = false;

    // 只检查真正构成聊天事件所需的字段。旧的通用 HashMap 解析器会为每个数据包
    // 的每个字段都做分配，包括繁忙房间里嘈杂的
    // 进房／心跳／控制包。
    for field in stt.split('/') {
        let Some((key, value)) = field.split_once("@=") else {
            continue;
        };
        match key {
            "dms" => has_dms = true,
            "nn" => user = Some(value),
            "uid" => user_id = Some(value),
            "txt" => content = Some(value),
            "col" => color = Some(value),
            _ => {}
        }
    }

    // simple_live filters messages without `dms` (anti-spam / "阴间弹幕").
    if !has_dms {
        return None;
    }

    let raw_content = content?;
    if is_room_enter_noise(raw_content) {
        return None;
    }

    let content = decode_value(raw_content);
    if content.is_empty() {
        return None;
    }
    let user = user
        .map(decode_value)
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "用户".into());
    let user_id = user_id
        .map(decode_value)
        .filter(|value| !value.is_empty() && value != "0");
    let col = color
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(0);

    Some(DanmakuEvent {
        kind: DanmakuKind::Chat,
        user,
        is_self: false,
        user_id,
        content,
        color: color_from_col(col),
        spans: None,
        super_chat: None,
        ts: chrono::Utc::now().timestamp_millis(),
    })
}

fn parse_gift_message(stt: &str) -> DanmakuEvent {
    let mut user = None;
    let mut user_id = None;
    let mut gift_name = None;
    let mut fallback_gift_name = None;
    let mut gift_count = None;
    let mut fallback_gift_count = None;

    for field in stt.split('/') {
        let Some((key, value)) = field.split_once("@=") else {
            continue;
        };
        match key {
            "nn" => user = Some(value),
            "uid" => user_id = Some(value),
            "gfn" => gift_name = Some(value),
            "gn" => fallback_gift_name = Some(value),
            "gfcnt" => gift_count = Some(value),
            "hits" => fallback_gift_count = Some(value),
            _ => {}
        }
    }

    let user = user
        .map(decode_value)
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "用户".into());
    let user_id = user_id
        .map(decode_value)
        .filter(|value| !value.is_empty() && value != "0");
    let gift = gift_name
        .or(fallback_gift_name)
        .map(decode_value)
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "礼物".into());
    let count = gift_count
        .or(fallback_gift_count)
        .map(decode_value)
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "1".into());

    DanmakuEvent {
        kind: DanmakuKind::Gift,
        user,
        is_self: false,
        user_id,
        content: format!("投喂 {gift} x{count}"),
        color: None,
        spans: None,
        super_chat: None,
        ts: chrono::Utc::now().timestamp_millis(),
    }
}

fn color_from_col(col: i64) -> Option<String> {
    // 读取弹幕颜色字段（getColor）
    let rgb = match col {
        1 => (255, 0, 0),
        2 => (30, 135, 240),
        3 => (122, 200, 75),
        4 => (255, 127, 0),
        5 => (155, 57, 244),
        6 => (255, 105, 180),
        _ => return None,
    };
    Some(format!("#{:02x}{:02x}{:02x}", rgb.0, rgb.1, rgb.2))
}

pub fn parse_stt_message(stt: &str) -> Option<DanmakuEvent> {
    match stt_type(stt)? {
        "chatmsg" => parse_chat_message(stt),
        // `uenter` 是高频的房间在场通知，不是用户聊天。在 JSON/IPC/UI 处理之前
        // 就抑制它，可以去掉诸如"xxx 进入直播间"的消息，同时为其他站点实现
        // 保留 `Enter` 事件类型，也为斗鱼保留正常的聊天／礼物事件。
        "uenter" => None,
        "dgb" | "odfbc" | "rndp" => Some(parse_gift_message(stt)),
        _ => None,
    }
}

#[cfg(test)]
fn decode_binary_with(data: &[u8], mut emit: impl FnMut(DanmakuEvent)) {
    for_each_packet(data, |stt| {
        if let Some(event) = parse_stt_message(stt) {
            emit(event);
        }
    });
}

#[cfg(test)]
fn decode_binary(data: &[u8]) -> Vec<DanmakuEvent> {
    let mut events = Vec::new();
    decode_binary_with(data, |event| events.push(event));
    events
}

fn is_connection_confirmation(stt: &str) -> bool {
    matches!(stt_type(stt), Some("loginres" | "joingroupres"))
}

fn confirm_connection<F>(events: &F, connected: &mut bool)
where
    F: Fn(ChatUpdate) + ?Sized,
{
    if *connected {
        return;
    }
    *connected = true;
    emit_system(events, "弹幕服务器连接成功");
    events(ChatUpdate::Connected);
}

fn handle_stt<F>(stt: &str, events: &F, connected: &mut bool, message_count: &mut u64)
where
    F: Fn(ChatUpdate) + ?Sized,
{
    if is_connection_confirmation(stt) {
        confirm_connection(events, connected);
    }
    let Some(event) = parse_stt_message(stt) else {
        return;
    };
    confirm_connection(events, connected);
    *message_count = message_count.saturating_add(1);
    emit_event(events, event);
}

type DouyuWebSocket = WebSocketStream<
    tokio_tungstenite::MaybeTlsStream<
        tokio::io::BufStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
    >,
>;

fn socket_address(host: &str, port: u16) -> String {
    if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

async fn connect_douyu_ws(route: &ProxyRoute) -> AppResult<DouyuWebSocket> {
    let mut last_err = String::new();
    for &port in SERVER_PORTS {
        let authority = socket_address("danmuproxy.douyu.com", port);
        let url = format!("wss://{authority}/");
        let mut req = match url.as_str().into_client_request() {
            Ok(request) => request,
            Err(error) => {
                last_err = format!("bad url {url}: {error}");
                continue;
            }
        };
        let headers = req.headers_mut();
        // 类浏览器请求头能提高部分边缘节点的接受率。
        if let Ok(value) = HeaderValue::from_str("https://www.douyu.com/") {
            headers.insert("Origin", value);
        }
        if let Ok(value) = HeaderValue::from_str(BROWSER_USER_AGENT) {
            headers.insert("User-Agent", value);
        }
        // 这里绝不要提供 `Sec-WebSocket-Protocol` 子协议：弹幕代理从不回显它，
        // 而 tungstenite（遵循 RFC 6455）随后会以
        // `SecWebSocketSubProtocolError::NoSubProtocol` 拒绝握手。
        // 接收链路与发送链路共用同一个应用代理路由；每个端口是一个独立的
        // authority，便于 NO_PROXY 中的端口规则生效。
        // 代理地址无效是配置问题：换端口重试不会成功，保持原始错误码交给
        // 上层判为不可恢复，而不是伪装成临时网络故障。
        let proxy = ConnectProxy::from_route(&route, &authority, "douyu", "斗鱼")?;
        let stream = match open_websocket_transport(
            proxy.as_ref(),
            "danmuproxy.douyu.com",
            port,
            None,
        )
        .await
        {
            Ok(stream) => stream,
            Err(error) => {
                last_err = format!("{authority}: {error}");
                tracing::warn!(port, error = %error, "douyu danmaku transport connect failed");
                continue;
            }
        };
        match time::timeout(
            PROXY_CONNECT_TIMEOUT,
            client_async_tls_with_config(req, stream, None, None),
        )
        .await
        {
            Ok(Ok((ws, _))) => return Ok(ws),
            Ok(Err(error)) => {
                last_err = format!("{authority}: {error}");
                tracing::warn!(port, error = %error, "douyu danmaku ws connect failed");
            }
            Err(_) => {
                last_err = format!("{authority}: 握手超时");
                tracing::warn!(port, "douyu danmaku ws connect timed out");
            }
        }
    }
    Err(AppError::new(
        "danmaku_ws_error",
        format!("douyu connect failed (all ports): {last_err}"),
    )
    .with_site("douyu")
    .retryable())
}

pub async fn run_loop(
    events: impl Fn(ChatUpdate) + Send + Sync,
    args: DouyuDanmakuArgs,
    route: ProxyRoute,
) -> AppResult<()> {
    let mut policy = ReconnectPolicy::with_defaults("douyu");
    loop {
        let reason = run_connection_once(&events, &args, &route).await;
        match policy.on_disconnect(reason) {
            Decision::Retry { delay, notice } => {
                emit_system(&events, notice);
                events(ChatUpdate::Reconnecting);
                time::sleep(delay).await;
            }
            Decision::Stop { notice, .. } => {
                emit_system(&events, notice);
                return Ok(());
            }
        }
    }
}

async fn run_connection_once<F>(
    events: &F,
    args: &DouyuDanmakuArgs,
    route: &ProxyRoute,
) -> DisconnectReason
where
    F: Fn(ChatUpdate) + ?Sized,
{
    match connect_and_read(events, args, route).await {
        Ok(reason) => reason,
        // 代理地址无效属于配置问题，反复重连同一份设置没有意义。
        Err(error) if error.code.contains("danmaku_proxy") => {
            DisconnectReason::fatal(error.message)
        }
        // 其余读取路径上的错误都是拨号或传输失败，映射为临时性原因；
        // 由策略决定这串失败何时结束。
        Err(error) => DisconnectReason::transient(error.message),
    }
}

async fn connect_and_read<F>(
    events: &F,
    args: &DouyuDanmakuArgs,
    route: &ProxyRoute,
) -> Result<DisconnectReason, AppError>
where
    F: Fn(ChatUpdate) + ?Sized,
{
    emit_system(events, "正在连接弹幕服务器…");

    let ws = connect_douyu_ws(route).await?;
    let (mut write, mut read) = ws.split();

    // 登录 + 加入弹幕组
    let login = format!("type@=loginreq/roomid@={}/", args.room_id);
    let join = format!("type@=joingroup/rid@={}/gid@=-9999/", args.room_id);
    write
        .send(Message::Binary(serialize_packet(&login).into()))
        .await
        .map_err(|error| {
            AppError::new("danmaku_ws_error", format!("login send: {error}")).with_site("douyu")
        })?;
    write
        .send(Message::Binary(serialize_packet(&join).into()))
        .await
        .map_err(|error| {
            AppError::new("danmaku_ws_error", format!("join send: {error}")).with_site("douyu")
        })?;

    let connected_at = Instant::now();
    let mut heartbeat = time::interval(Duration::from_secs(HEARTBEAT_SECS));
    heartbeat.tick().await;
    let mut connected = false;
    let mut message_count = 0_u64;

    loop {
        tokio::select! {
            _ = heartbeat.tick() => {
                let heartbeat = serialize_packet("type@=mrkl/");
                if write.send(Message::Binary(heartbeat.into())).await.is_err() {
                    break;
                }
            }
            message = read.next() => {
                match message {
                    Some(Ok(Message::Binary(data))) => {
                        for_each_packet(&data, |stt| {
                            handle_stt(stt, events, &mut connected, &mut message_count);
                        });
                    }
                    Some(Ok(Message::Text(text))) => {
                        // 部分代理可能下发文本帧；直接尝试按 STT 解析。
                        handle_stt(text.as_str(), events, &mut connected, &mut message_count);
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        let _ = write.send(Message::Pong(payload)).await;
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(error)) => {
                        tracing::warn!(
                            error = %error,
                            msgs = message_count,
                            "douyu danmaku read error"
                        );
                        break;
                    }
                    _ => {}
                }
            }
        }
    }

    Ok(DisconnectReason::Dropped {
        messages: message_count,
        connected_for: connected_at.elapsed(),
        // 这个循环退出时不保留传输层原因；策略会退回到其稳定的概要描述。
        detail: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn room_id_accepts_canonical_and_raw_numeric_values_only() {
        let args = args_from_raw("12345", &Value::Null).unwrap();
        assert_eq!(args.room_id, "12345");
        let args = args_from_raw("ignored", &serde_json::json!({"room_id": "678"})).unwrap();
        assert_eq!(args.room_id, "678");
        let args = args_from_raw("ignored", &serde_json::json!({"room_id": 910})).unwrap();
        assert_eq!(args.room_id, "910");
        let args = args_from_raw(" 123 ", &Value::Null).unwrap();
        assert_eq!(args.room_id, "123");

        for (room_id, raw) in [
            ("", Value::Null),
            ("0", Value::Null),
            ("12/type@=loginreq", Value::Null),
            (
                "ignored",
                serde_json::json!({"room_id": "12/type@=loginreq"}),
            ),
            ("ignored", serde_json::json!({"room_id": -1})),
            ("ignored", serde_json::json!({"room_id": true})),
        ] {
            assert_eq!(
                args_from_raw(room_id, &raw).unwrap_err().code,
                "danmaku_bad_room",
                "{room_id} {raw}"
            );
        }
    }

    #[test]
    fn serialize_roundtrip_body() {
        let body = "type@=loginreq/roomid@=123/";
        let packet = serialize_packet(body);
        let decoded = deserialize_packets(&packet);
        assert_eq!(decoded.len(), 1);
        assert_eq!(decoded[0], body);
    }

    #[test]
    fn login_res_is_a_connection_confirmation_but_chat_is_handled_separately() {
        assert!(is_connection_confirmation(
            "type@=loginres/userid@=0/roomgroup@=1/"
        ));
        assert!(is_connection_confirmation("type@=joingroupres/rid@=1/"));
        assert!(!is_connection_confirmation(
            "type@=chatmsg/nn@=alice/txt@=hello/dms@=1/"
        ));
    }

    #[test]
    fn parse_chatmsg() {
        let stt = "type@=chatmsg/nn@=alice/uid@=42/txt@=hello world/col@=1/dms@=5/";
        let event = parse_stt_message(stt).unwrap();
        assert_eq!(event.user, "alice");
        assert_eq!(event.user_id.as_deref(), Some("42"));
        assert_eq!(event.content, "hello world");
        assert_eq!(event.color.as_deref(), Some("#ff0000"));
        assert!(matches!(event.kind, DanmakuKind::Chat));
    }

    #[test]
    fn parse_chatmsg_filters_without_dms() {
        let stt = "type@=chatmsg/nn@=bob/txt@=spam/col@=0/";
        assert!(parse_stt_message(stt).is_none());
    }

    #[test]
    fn parse_chatmsg_accepts_reordered_type_field() {
        let stt = "nn@=alice/txt@=hello/dms@=1/type@=chatmsg/";
        let event = parse_stt_message(stt).expect("chat event");
        assert_eq!(event.user, "alice");
        assert_eq!(event.content, "hello");
    }

    #[test]
    fn parse_uenter_is_suppressed() {
        let stt = "type@=uenter/nn@=热心观众/uid@=12345/";
        assert!(parse_stt_message(stt).is_none());
    }

    #[test]
    fn parse_chatmsg_suppresses_textual_room_entry_noise() {
        for text in [
            "热心观众进入直播间",
            "热心观众 进入直播间",
            "热心观众进入了直播间",
            "热心观众进入直播间了",
            "热 心 观 众 进 入 了 直 播 间",
            "热 心 观 众 进 入 直 播 间 了",
        ] {
            let stt = format!("type@=chatmsg/nn@=热心观众/txt@={text}/dms@=1/");
            assert!(
                parse_stt_message(&stt).is_none(),
                "entry notice must not become a chat event: {text}"
            );
        }

        let normal = "type@=chatmsg/nn@=热心观众/txt@=刚进入直播间就看到好节目/dms@=1/";
        assert!(parse_stt_message(normal).is_some());
    }

    #[test]
    fn parse_gift_preserves_user_and_gift_fields() {
        let stt = "type@=dgb/nn@=alice/gfn@=火箭/gfcnt@=2/gn@=备用礼物/hits@=3/";
        let event = parse_stt_message(stt).expect("gift event");
        assert!(matches!(event.kind, DanmakuKind::Gift));
        assert_eq!(event.user, "alice");
        assert_eq!(event.content, "投喂 火箭 x2");
    }

    #[test]
    fn parse_chatmsg_preserves_stt_escapes() {
        let stt = "type@=chatmsg/nn@=a@Sb/txt@=加油@A主播@S冲啊/dms@=1/";
        let event = parse_stt_message(stt).expect("chat event");
        assert_eq!(event.user, "a/b");
        assert_eq!(event.content, "加油@主播/冲啊");
    }

    #[test]
    fn unescape_at() {
        assert_eq!(unescape_slash_at("a@Sb@Ac"), "a/b@c");
    }

    #[test]
    fn multi_packet_buffer() {
        let a = serialize_packet("type@=chatmsg/nn@=u1/txt@=a/dms@=1/");
        let b = serialize_packet("type@=chatmsg/nn@=u2/txt@=b/dms@=1/");
        let mut buffer = a;
        buffer.extend_from_slice(&b);
        let events = decode_binary(&buffer);
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].content, "a");
        assert_eq!(events[1].content, "b");
    }

    #[test]
    fn decode_binary_skips_uenter_without_dropping_useful_events() {
        let chat = serialize_packet("type@=chatmsg/nn@=u1/txt@=聊天/dms@=1/");
        let enter = serialize_packet("type@=uenter/nn@=路人/");
        let text_enter = serialize_packet("type@=chatmsg/nn@=路人/txt@=路人进入直播间/dms@=1/");
        let gift = serialize_packet("type@=odfbc/nn@=u2/gn@=荧光棒/hits@=4/");
        let mut buffer = chat;
        buffer.extend_from_slice(&enter);
        buffer.extend_from_slice(&text_enter);
        buffer.extend_from_slice(&gift);

        let events = decode_binary(&buffer);
        assert_eq!(events.len(), 2);
        assert!(matches!(events[0].kind, DanmakuKind::Chat));
        assert!(matches!(events[1].kind, DanmakuKind::Gift));
        assert_eq!(events[1].content, "投喂 荧光棒 x4");
    }

    #[test]
    fn packet_parser_accepts_server_packets_and_recovers_after_bad_header() {
        let mut corrupt = serialize_packet("type@=chatmsg/nn@=bad/txt@=bad/dms@=1/");
        // 重复长度字段不匹配：必须忽略该数据包，
        // 而不能让它的 body 被当作后续的头部来解释。
        corrupt[4] ^= 0x01;

        let mut valid = serialize_packet("type@=chatmsg/nn@=ok/txt@=仍可收到/dms@=1/");
        valid[8..10].copy_from_slice(&SERVER_TO_CLIENT.to_le_bytes());
        corrupt.extend_from_slice(&valid);

        let events = decode_binary(&corrupt);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].user, "ok");
        assert_eq!(events[0].content, "仍可收到");
    }

    #[test]
    fn packet_parser_rejects_bad_terminator_and_truncated_packets() {
        let mut bad_terminator = serialize_packet("type@=chatmsg/nn@=bad/txt@=bad/dms@=1/");
        *bad_terminator.last_mut().expect("packet terminator") = 1;
        let valid = serialize_packet("type@=chatmsg/nn@=ok/txt@=good/dms@=1/");
        bad_terminator.extend_from_slice(&valid);

        let events = decode_binary(&bad_terminator);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].content, "good");

        let truncated = &valid[..valid.len() - 1];
        assert!(decode_binary(truncated).is_empty());
    }

    #[test]
    fn packet_parser_rejects_non_plaintext_headers_and_resyncs() {
        let mut unsupported = serialize_packet("type@=chatmsg/nn@=bad/txt@=bad/dms@=1/");
        unsupported[10] = 1;
        let valid = serialize_packet("type@=chatmsg/nn@=ok/txt@=good/dms@=1/");
        unsupported.extend_from_slice(&valid);

        let events = decode_binary(&unsupported);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].content, "good");
    }

    /// 接收链路必须遵守应用代理设置；固定代理只完成 CONNECT，
    /// TLS 必然失败，断言的是每个端口都先向代理报到。
    #[tokio::test]
    async fn receive_gateway_uses_the_configured_proxy() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let mut requests = Vec::new();
            while requests.len() < SERVER_PORTS.len() {
                let Ok(accepted) = time::timeout(Duration::from_secs(3), listener.accept()).await
                else {
                    break;
                };
                let Ok((mut stream, _)) = accepted else {
                    break;
                };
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
        let route = ProxyRoute::Custom(format!("http://{address}"));

        assert!(connect_douyu_ws(&route).await.is_err());
        let requests = server.await.unwrap();
        assert!(
            requests
                .iter()
                .any(|request| request.contains("danmuproxy.douyu.com:8506")),
            "{requests:?}"
        );
    }
}
