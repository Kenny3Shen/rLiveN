//! Bilibili 直播只读弹幕协议。
//!
//! 游客入口使用公开设备标识：`spi` 获取 buvid，WBI 签名的 `getDanmuInfo`
//! 优先，旧 `getConf` 回退。Web 账号入口从 `nav` 读取观众 mid；旧宿主可以
//! 传入已有的连接参数。Cookie 只发往官方 API 和经过校验的弹幕网关。

use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use reqwest::{Client, Url};
use serde_json::Value;
use tokio::time;
use tokio::{io::BufStream, net::TcpStream};
use tokio_tungstenite::{
    MaybeTlsStream, client_async_tls_with_config,
    tungstenite::{Message, client::IntoClientRequest, http::HeaderValue},
};

use rlive_live::error::{AppError, AppResult};
use rlive_live::http_client::{build_no_redirect_client, client_for_route, describe_request_error};
use rlive_live::models::live::{DanmakuContentSpan, DanmakuEvent, DanmakuKind, SuperChatInfo};
use rlive_live::sites::bilibili::api::{
    DEFAULT_REFERER, DEFAULT_USER_AGENT, normalized_danmaku_hosts, now_unix, parse_buvid,
    parse_wbi_keys, wbi_sign_params, web_login_state,
};
use rlive_live::sites::cookie::merge_cookie_values;
use rlive_settings::proxy::ProxyRoute;

use crate::proxy::{ConnectProxy, PROXY_CONNECT_TIMEOUT, open_websocket_transport};
use crate::reconnect::{Decision, DisconnectReason, ReconnectPolicy};
use crate::{ChatUpdate, emit_event, emit_system};

const DANMAKU_INFO_URL: &str = "https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo";
/// 较老的官方 token 接口不需要 WBI 签名密钥，因此当带签名的 `getDanmuInfo`
/// 调用或其密钥获取失败时，它仍然可用。
const LEGACY_DANMAKU_INFO_URL: &str = "https://api.live.bilibili.com/room/v1/Danmu/getConf";
/// `getDanmuInfo` 所需 WBI 签名密钥的来源。
const NAV_URL: &str = "https://api.bilibili.com/x/web-interface/nav";
/// 公开设备标识来源。这里不携带任何账号 Cookie。
const SPI_URL: &str = "https://api.bilibili.com/x/frontend/finger/spi";
const DEFAULT_DANMAKU_HOST: &str = "broadcastlv.chat.bilibili.com";
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(30);

const PUBLIC_REJECTED_CODE: &str = "bilibili_danmaku_rejected";
const PUBLIC_REJECTED_MESSAGE: &str = "B站拒绝了匿名弹幕连接，请稍后重试";
const PUBLIC_UNAVAILABLE_CODE: &str = "bilibili_danmaku_unavailable";
const PUBLIC_UNAVAILABLE_MESSAGE: &str = "无法连接B站匿名弹幕接口，请检查网络或代理后重试";
const ACCOUNT_REJECTED_CODE: &str = "bilibili_danmaku_account_rejected";
const ACCOUNT_LOGIN_REQUIRED_CODE: &str = "bilibili_danmaku_account_login_required";
const ACCOUNT_REJECTED_MESSAGE: &str = "B 站拒绝了账号弹幕连接，请检查登录状态或稍后重试。";
const ACCOUNT_UNAVAILABLE_CODE: &str = "bilibili_danmaku_account_unavailable";
const ACCOUNT_UNAVAILABLE_MESSAGE: &str = "无法连接 B 站账号弹幕，请检查网络或代理后重试。";

/// 可从缓存房间详情传入的弹幕参数。
///
/// 游客入口使用公开 `spi` 设备标识构造临时设备 Cookie，不读取账号 Cookie。
#[derive(Clone)]
pub struct BilibiliDanmakuArgs {
    pub room_id: i64,
    pub token: String,
    pub buvid: String,
    pub server_host: String,
    /// `getDanmuInfo` 返回的全部 websocket 主机，主用节点在前。Bilibili 会定期
    /// 下线个别边缘节点，因此长连接房间需要恢复时，保留完整列表很重要。
    pub server_hosts: Vec<String>,
    /// 观众 mid。匿名时为 0。
    pub uid: i64,
    /// Web 会话 Cookie，或游客入口构造的临时设备 Cookie。
    connection_cookie: String,
}

pub fn cookie_header_value(cookie: &str) -> &str {
    let cookie = cookie.trim();
    match cookie.get(..7) {
        Some(prefix) if prefix.eq_ignore_ascii_case("cookie:") => cookie[7..].trim(),
        _ => cookie,
    }
}

pub fn cookie_value(cookie: &str, key: &str) -> Option<String> {
    let cookie = cookie_header_value(cookie);
    for part in cookie.split(';') {
        let part = part.trim();
        if let Some((name, value)) = part.split_once('=')
            && name.trim().eq_ignore_ascii_case(key)
        {
            let value = value.trim();
            if !value.is_empty() {
                return Some(value.to_string());
            }
        }
    }
    None
}

pub fn args_from_raw(room_id: &str, raw: &Value) -> AppResult<BilibiliDanmakuArgs> {
    let danmaku = raw.get("danmaku").cloned().unwrap_or(Value::Null);
    let token = danmaku
        .get("token")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let mut buvid = danmaku
        .get("buvid")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    // 旧宿主过去把浏览器 Cookie 原样交给 WS 与 token 刷新；这里保留该字段，
    // 只用于 legacy 入口，游客入口由公开 `spi` 设备 Cookie 单独构造。
    let connection_cookie = danmaku
        .get("cookie")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if buvid.is_empty() {
        buvid = cookie_value(&connection_cookie, "buvid3").unwrap_or_default();
    }
    let server_host = danmaku
        .get("server_host")
        .and_then(Value::as_str)
        .unwrap_or(DEFAULT_DANMAKU_HOST)
        .to_string();
    let mut server_hosts = collect_server_hosts(&danmaku);
    prepend_unique_host(&mut server_hosts, &server_host);

    // 加入包中的 `uid` 是观众 mid，绝不是主播的房间 uid。匿名时保持 0。
    let uid = danmaku
        .get("viewer_uid")
        .and_then(Value::as_i64)
        .or_else(|| {
            danmaku
                .get("viewer_uid")
                .and_then(Value::as_str)
                .and_then(|value| value.parse().ok())
        })
        .or_else(|| cookie_value(&connection_cookie, "DedeUserID")?.parse().ok())
        .unwrap_or(0);

    let room_id_i = raw
        .get("room_id")
        .and_then(Value::as_i64)
        .or_else(|| {
            raw.get("room_id")
                .and_then(Value::as_str)
                .and_then(|value| value.parse().ok())
        })
        .or_else(|| room_id.parse().ok())
        .unwrap_or(0);

    Ok(BilibiliDanmakuArgs {
        room_id: room_id_i,
        token,
        buvid,
        server_host,
        server_hosts,
        uid,
        connection_cookie,
    })
}

fn prepend_unique_host(hosts: &mut Vec<String>, host: &str) {
    let host = host.trim();
    if host.is_empty() {
        return;
    }
    hosts.retain(|candidate| !candidate.eq_ignore_ascii_case(host));
    hosts.insert(0, host.to_string());
}

fn collect_server_hosts(data: &Value) -> Vec<String> {
    let mut hosts = Vec::new();

    for field in [
        "server_hosts",
        "host_list",
        "host_server_list",
        "server_list",
    ] {
        let Some(items) = data.get(field).and_then(Value::as_array) else {
            continue;
        };
        for item in items {
            let Some(host) = item
                .as_str()
                .or_else(|| item.get("host").and_then(Value::as_str))
            else {
                continue;
            };
            let host = host.trim();
            if host.is_empty()
                || hosts
                    .iter()
                    .any(|candidate: &String| candidate.eq_ignore_ascii_case(host))
            {
                continue;
            }
            hosts.push(host.to_string());
        }
        if !hosts.is_empty() {
            return hosts;
        }
    }

    if let Some(host) = data.get("host").and_then(Value::as_str) {
        prepend_unique_host(&mut hosts, host);
    }
    hosts
}

impl BilibiliDanmakuArgs {
    fn host_for_attempt(&self, attempt: u32) -> &str {
        if self.server_hosts.is_empty() {
            return &self.server_host;
        }
        let index = (attempt as usize) % self.server_hosts.len();
        &self.server_hosts[index]
    }

    fn apply_refreshed_connection(&mut self, data: &Value) -> Result<(), &'static str> {
        let token = data
            .get("token")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|token| !token.is_empty())
            .ok_or("B站没有返回弹幕 token")?;

        let mut hosts = collect_server_hosts(data);
        if hosts.is_empty() {
            // 当一个本来有效的响应缺少这个可选列表时，保留已知可用的主机。
            prepend_unique_host(&mut hosts, &self.server_host);
        }
        let primary = hosts.first().cloned().ok_or("B站没有返回弹幕服务器地址")?;

        self.token = token.to_string();
        self.server_host = primary;
        self.server_hosts = hosts;
        Ok(())
    }

    /// WS 握手与 token 刷新共用的 Cookie。
    ///
    /// 旧宿主传入的会话 Cookie 原样保留；若缺失 buvid3，则补上房间详情里的
    /// 设备标识。游客入口的 `connection_cookie` 已经只含 `spi` 设备标识。
    fn refresh_cookie(&self) -> String {
        if self.connection_cookie.is_empty() {
            return if !self.buvid.is_empty() {
                format!("buvid3={};", self.buvid)
            } else {
                String::new()
            };
        }
        if self.buvid.is_empty() || self.connection_cookie.contains("buvid3=") {
            return self.connection_cookie.clone();
        }
        format!("{}; buvid3={};", self.connection_cookie, self.buvid)
    }
}

pub fn encode_packet(body: &[u8], operation: u32) -> Vec<u8> {
    let packet_len = (body.len() + 16) as u32;
    let mut buf = Vec::with_capacity(packet_len as usize);
    buf.extend_from_slice(&packet_len.to_be_bytes());
    buf.extend_from_slice(&16u16.to_be_bytes()); // header 长度
    buf.extend_from_slice(&0u16.to_be_bytes()); // 协议版本（发送时用 JSON）
    buf.extend_from_slice(&operation.to_be_bytes());
    buf.extend_from_slice(&1u32.to_be_bytes()); // 序号
    buf.extend_from_slice(body);
    buf
}

fn read_u16(data: &[u8], start: usize) -> Option<u16> {
    data.get(start..start + 2)
        .and_then(|bytes| bytes.try_into().ok())
        .map(u16::from_be_bytes)
}

fn read_u32(data: &[u8], start: usize) -> Option<u32> {
    data.get(start..start + 4)
        .and_then(|bytes| bytes.try_into().ok())
        .map(u32::from_be_bytes)
}

fn inflate_zlib(body: &[u8]) -> Option<Vec<u8>> {
    use flate2::read::ZlibDecoder;
    let mut decoder = ZlibDecoder::new(body);
    let mut out = Vec::new();
    if decoder.read_to_end(&mut out).is_ok() && !out.is_empty() {
        Some(out)
    } else {
        None
    }
}

fn inflate_brotli(body: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut reader = brotli::Decompressor::new(body, 4096);
    if reader.read_to_end(&mut out).is_ok() && !out.is_empty() {
        Some(out)
    } else {
        None
    }
}

/// 仅供测试使用的分配式包装，内部是流式数据包解码器。
#[cfg(test)]
fn decode_packets(data: &[u8]) -> Vec<DanmakuEvent> {
    let mut out = Vec::new();
    decode_packets_with(data, &mut |event| out.push(event));
    out
}

/// 把数据包缓冲区直接解码进调用方持有的 sink。
fn decode_packets_with(data: &[u8], emit: &mut impl FnMut(DanmakuEvent)) {
    let mut offset = 0usize;
    while offset + 16 <= data.len() {
        let packet_len = match read_u32(data, offset) {
            Some(n) if (n as usize) >= 16 => n as usize,
            _ => break,
        };
        if offset + packet_len > data.len() {
            break;
        }
        let protocol_version = read_u16(data, offset + 6).unwrap_or(0);
        let operation = read_u32(data, offset + 8).unwrap_or(0);
        let body = &data[offset + 16..offset + packet_len];
        offset += packet_len;

        match operation {
            // 心跳应答／人气值 —— 忽略
            3 => {}
            // 认证应答 —— 在连接循环中单独处理
            8 => {}
            // 通知／弹幕数据
            5 => match protocol_version {
                // 压缩帧会展开为嵌套数据包（header + body）。
                2 | 3 => {
                    let payload = if protocol_version == 2 {
                        inflate_zlib(body)
                    } else {
                        inflate_brotli(body)
                    };
                    let Some(payload) = payload else {
                        continue;
                    };
                    if payload.len() >= 16 {
                        let nested_len = read_u32(&payload, 0).unwrap_or(0) as usize;
                        if nested_len >= 16 && nested_len <= payload.len() {
                            decode_packets_with(&payload, emit);
                            continue;
                        }
                    }
                    parse_notify_body_with(&payload, emit);
                }
                _ => parse_notify_body_with(body, emit),
            },
            _ => {}
        }
    }
}

/// Bilibili 认证应答包（op=8）携带的结果。
///
/// 少数边缘节点不返回 JSON body，老客户端一向把这种情况当作加入成功。
fn auth_reply_result(data: &[u8]) -> Option<Result<(), i64>> {
    let mut offset = 0usize;
    while offset + 16 <= data.len() {
        let packet_len = match read_u32(data, offset) {
            Some(n) if (n as usize) >= 16 => n as usize,
            _ => break,
        };
        if offset + packet_len > data.len() {
            break;
        }
        let operation = read_u32(data, offset + 8).unwrap_or(0);
        if operation == 8 {
            let body = &data[offset + 16..offset + packet_len];
            let code = serde_json::from_slice::<Value>(body)
                .ok()
                .and_then(|value| value.get("code").and_then(Value::as_i64));
            return Some(match code {
                Some(0) | None => Ok(()),
                Some(code) => Err(code),
            });
        }
        offset += packet_len;
    }
    None
}

fn parse_notify_body_with(body: &[u8], emit: &mut impl FnMut(DanmakuEvent)) {
    let text = String::from_utf8_lossy(body);
    let mut emitted = false;
    // 一个 WS body 可能包含多个由控制字节粘连在一起的 JSON 对象。
    for part in text.split(|c: char| c.is_control()) {
        let part = part.trim();
        if part.len() > 2
            && part.starts_with('{')
            && let Some(event) = parse_message_json(part)
        {
            emit(event);
            emitted = true;
        }
    }
    if !emitted {
        let trimmed = text.trim();
        if trimmed.starts_with('{')
            && let Some(event) = parse_message_json(trimmed)
        {
            emit(event);
        }
    }
}

fn json_stringish(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        Value::Bool(boolean) => boolean.to_string(),
        _ => String::new(),
    }
}

const MAX_DANMAKU_CONTENT_SPANS: usize = 32;
const MAX_DANMAKU_EMOTE_TOKEN_BYTES: usize = 256;
const MAX_DANMAKU_EMOTE_URL_BYTES: usize = 2_048;

fn is_trusted_bilibili_image_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    ["hdslb.com", "bilibili.com", "biliimg.com"]
        .iter()
        .any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}")))
}

fn safe_bilibili_image_url(value: &str) -> Option<String> {
    let value = value.trim();
    if value.is_empty()
        || value.len() > MAX_DANMAKU_EMOTE_URL_BYTES
        || value.chars().any(char::is_control)
    {
        return None;
    }
    let source = if value.starts_with("//") {
        format!("https:{value}")
    } else {
        value.to_string()
    };
    let mut url = Url::parse(&source).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || !is_trusted_bilibili_image_host(url.host_str()?)
    {
        return None;
    }
    url.set_scheme("https").ok()?;
    Some(url.into())
}

#[derive(Clone)]
struct BilibiliEmote {
    url: String,
    large: bool,
}

fn add_bilibili_emote(
    emotes: &mut HashMap<String, BilibiliEmote>,
    key: &str,
    raw_url: Option<&Value>,
    large: bool,
) {
    let key = key.trim();
    if key.is_empty()
        || key.len() > MAX_DANMAKU_EMOTE_TOKEN_BYTES
        || key.chars().any(char::is_control)
    {
        return;
    }
    let Some(url) = raw_url
        .and_then(Value::as_str)
        .and_then(safe_bilibili_image_url)
    else {
        return;
    };
    emotes.insert(key.to_string(), BilibiliEmote { url, large });
}

fn add_bilibili_extra_emotes(
    emotes: &mut HashMap<String, BilibiliEmote>,
    extra: &Value,
    message: &str,
) {
    let Some(items) = extra.get("emots").and_then(Value::as_object) else {
        return;
    };
    for (key, emot) in items {
        if message.contains(key) {
            add_bilibili_emote(emotes, key, emot.get("url"), false);
        }
    }
}

fn bilibili_content_spans(info: &[Value], message: &str) -> Option<Vec<DanmakuContentSpan>> {
    let metadata = info.first()?.as_array()?;
    let mut emotes = HashMap::<String, BilibiliEmote>::new();

    if let Some(extra) = metadata.get(15).and_then(|value| value.get("extra")) {
        match extra {
            Value::String(serialized) if !serialized.is_empty() => {
                if let Ok(extra) = serde_json::from_str::<Value>(serialized) {
                    add_bilibili_extra_emotes(&mut emotes, &extra, message);
                }
            }
            Value::Object(_) => add_bilibili_extra_emotes(&mut emotes, extra, message),
            _ => {}
        }
    }

    if message.starts_with('[') && message.ends_with(']') {
        add_bilibili_emote(
            &mut emotes,
            message,
            metadata.get(13).and_then(|value| value.get("url")),
            true,
        );
    }

    if emotes.is_empty() {
        return None;
    }
    let mut keys: Vec<&String> = emotes.keys().collect();
    keys.sort_unstable_by(|left, right| {
        right
            .len()
            .cmp(&left.len())
            .then_with(|| left.as_str().cmp(right.as_str()))
    });

    let mut spans = Vec::new();
    let mut text = String::new();
    let mut remaining = message;
    while !remaining.is_empty() {
        let matched = keys
            .iter()
            .copied()
            .find(|key| remaining.starts_with(key.as_str()));
        if let Some(key) = matched {
            if !text.is_empty() {
                spans.push(DanmakuContentSpan::Text {
                    text: std::mem::take(&mut text),
                });
            }
            let emote = emotes.get(key)?;
            spans.push(DanmakuContentSpan::Image {
                image_url: emote.url.clone(),
                large: emote.large,
            });
            if spans.len() > MAX_DANMAKU_CONTENT_SPANS {
                return None;
            }
            remaining = &remaining[key.len()..];
            continue;
        }

        let character = remaining.chars().next()?;
        text.push(character);
        remaining = &remaining[character.len_utf8()..];
    }
    if !text.is_empty() {
        spans.push(DanmakuContentSpan::Text { text });
    }

    (spans
        .iter()
        .any(|span| matches!(span, DanmakuContentSpan::Image { .. }))
        && spans.len() <= MAX_DANMAKU_CONTENT_SPANS)
        .then_some(spans)
}

const MAX_SUPER_CHAT_PRICE: f64 = 1_000_000.0;
const MAX_SUPER_CHAT_DURATION_SECS: u64 = 86_400;

fn safe_css_hex_color(value: Option<&Value>) -> Option<String> {
    let color = value?.as_str()?.trim();
    let hex = color.strip_prefix('#')?;
    if !matches!(hex.len(), 3 | 4 | 6 | 8) || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    Some(format!("#{hex}"))
}

fn safe_super_chat_id(data: &Value) -> Option<String> {
    let value = data.get("id").or_else(|| data.get("id_str"))?;
    let id = match value {
        Value::String(value) => value.trim().to_string(),
        Value::Number(value) => value.to_string(),
        _ => return None,
    };
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return None;
    }
    Some(id)
}

fn safe_super_chat_price(value: Option<&Value>) -> Option<f64> {
    let price = match value? {
        Value::Number(value) => value.as_f64(),
        Value::String(value) => value.trim().parse::<f64>().ok(),
        _ => None,
    }?;
    if !price.is_finite() || !(0.0..=MAX_SUPER_CHAT_PRICE).contains(&price) {
        return None;
    }
    Some(price)
}

fn safe_super_chat_duration(value: Option<&Value>) -> Option<u32> {
    let duration = match value? {
        Value::Number(value) => value.as_u64(),
        Value::String(value) => value.trim().parse::<u64>().ok(),
        _ => None,
    }?;
    if !(1..=MAX_SUPER_CHAT_DURATION_SECS).contains(&duration) {
        return None;
    }
    u32::try_from(duration).ok()
}

fn parse_super_chat_info(data: &Value) -> SuperChatInfo {
    SuperChatInfo {
        id: safe_super_chat_id(data),
        price: safe_super_chat_price(data.get("price")),
        background_color: safe_css_hex_color(
            data.get("background_color")
                .or_else(|| data.get("background_color_start")),
        ),
        background_bottom_color: safe_css_hex_color(
            data.get("background_bottom_color")
                .or_else(|| data.get("background_color_end")),
        ),
        duration: safe_super_chat_duration(data.get("time").or_else(|| data.get("duration"))),
    }
}

pub fn parse_message_json(json_message: &str) -> Option<DanmakuEvent> {
    let object: Value = serde_json::from_str(json_message).ok()?;
    let cmd = object.get("cmd")?.as_str()?;
    let cmd_base = cmd.split(':').next().unwrap_or(cmd);

    if cmd_base == "DANMU_MSG" || cmd.contains("DANMU_MSG") {
        let info = object.get("info")?.as_array()?;
        let message = info
            .get(1)
            .map(json_stringish)
            .filter(|text| !text.is_empty())
            .unwrap_or_default();
        if message.is_empty() {
            return None;
        }
        let color_num = info
            .first()
            .and_then(|value| value.as_array())
            .and_then(|array| array.get(3))
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let user = info
            .get(2)
            .and_then(|value| value.as_array())
            .and_then(|array| array.get(1))
            .map(json_stringish)
            .unwrap_or_else(|| "用户".into());
        let user_id = info
            .get(2)
            .and_then(|value| value.as_array())
            .and_then(|array| array.first())
            .map(json_stringish)
            .filter(|value| !value.trim().is_empty() && value != "0");
        let color = if color_num == 0 {
            None
        } else {
            Some(format!("#{:06x}", color_num & 0x00ff_ffff))
        };
        let spans = bilibili_content_spans(info, &message);
        return Some(DanmakuEvent {
            kind: DanmakuKind::Chat,
            user,
            is_self: false,
            user_id,
            content: message,
            color,
            spans,
            super_chat: None,
            ts: chrono::Utc::now().timestamp_millis(),
        });
    }

    if cmd_base == "SUPER_CHAT_MESSAGE" || cmd_base == "SUPER_CHAT_MESSAGE_JPN" {
        let data = object.get("data")?;
        let user = data
            .pointer("/user_info/uname")
            .and_then(Value::as_str)
            .unwrap_or("SC")
            .to_string();
        let message = data
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if message.is_empty() {
            return None;
        }
        let user_id = data
            .get("uid")
            .or_else(|| data.pointer("/user_info/uid"))
            .map(json_stringish)
            .filter(|value| !value.trim().is_empty() && value != "0");
        return Some(DanmakuEvent {
            kind: DanmakuKind::SuperChat,
            user,
            is_self: false,
            user_id,
            content: message,
            color: None,
            spans: None,
            super_chat: Some(parse_super_chat_info(data)),
            ts: chrono::Utc::now().timestamp_millis(),
        });
    }

    if cmd_base == "INTERACT_WORD" {
        let data = object.get("data")?;
        let user = data
            .get("uname")
            .and_then(Value::as_str)
            .unwrap_or("用户")
            .to_string();
        let user_id = data
            .get("uid")
            .map(json_stringish)
            .filter(|value| !value.trim().is_empty() && value != "0");
        return Some(DanmakuEvent {
            kind: DanmakuKind::Enter,
            user: user.clone(),
            is_self: false,
            user_id,
            content: format!("{user} 进入直播间"),
            color: None,
            spans: None,
            super_chat: None,
            ts: chrono::Utc::now().timestamp_millis(),
        });
    }

    if cmd_base == "SEND_GIFT" {
        let data = object.get("data")?;
        let user = data
            .get("uname")
            .and_then(Value::as_str)
            .unwrap_or("用户")
            .to_string();
        let gift = data
            .get("giftName")
            .and_then(Value::as_str)
            .unwrap_or("礼物");
        let num = data.get("num").and_then(Value::as_i64).unwrap_or(1);
        let user_id = data
            .get("uid")
            .map(json_stringish)
            .filter(|value| !value.trim().is_empty() && value != "0");
        return Some(DanmakuEvent {
            kind: DanmakuKind::Gift,
            user,
            is_self: false,
            user_id,
            content: format!("投喂 {gift} x{num}"),
            color: None,
            spans: None,
            super_chat: None,
            ts: chrono::Utc::now().timestamp_millis(),
        });
    }

    None
}

#[derive(Debug)]
enum InfoFailure {
    /// 平台明确拒绝了当前匿名请求。
    Rejected(String),
    /// 网络、代理或响应解析失败。
    Unavailable(String),
}

impl std::fmt::Display for InfoFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Rejected(detail) => write!(formatter, "平台拒绝：{detail}"),
            Self::Unavailable(detail) => write!(formatter, "请求失败：{detail}"),
        }
    }
}

fn public_rejected_error() -> AppError {
    AppError::new(PUBLIC_REJECTED_CODE, PUBLIC_REJECTED_MESSAGE).with_site("bilibili")
}

fn public_unavailable_error() -> AppError {
    AppError::new(PUBLIC_UNAVAILABLE_CODE, PUBLIC_UNAVAILABLE_MESSAGE).with_site("bilibili")
}

fn account_rejected_error() -> AppError {
    AppError::new(ACCOUNT_REJECTED_CODE, ACCOUNT_REJECTED_MESSAGE).with_site("bilibili")
}

fn account_unavailable_error() -> AppError {
    AppError::new(ACCOUNT_UNAVAILABLE_CODE, ACCOUNT_UNAVAILABLE_MESSAGE).with_site("bilibili")
}

fn account_info_error(failure: InfoFailure) -> AppError {
    match failure {
        InfoFailure::Rejected(_) => account_rejected_error(),
        InfoFailure::Unavailable(_) => account_unavailable_error(),
    }
}

fn sensitive_cookie_header(cookie: &str) -> Option<HeaderValue> {
    let mut value = HeaderValue::from_str(cookie).ok()?;
    if value.is_empty() {
        return None;
    }
    value.set_sensitive(true);
    Some(value)
}

/// 从公开 `spi` 接口获取设备标识。请求与响应都不携带账号 Cookie。
async fn fetch_public_buvids(client: &Client) -> Result<(String, String), InfoFailure> {
    let response = client
        .get(SPI_URL)
        .header("user-agent", DEFAULT_USER_AGENT)
        .header("referer", DEFAULT_REFERER)
        .send()
        .await
        .map_err(|error| InfoFailure::Unavailable(describe_request_error(&error)))?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|error| InfoFailure::Unavailable(describe_request_error(&error)))?;
    if !status.is_success() {
        return Err(InfoFailure::Rejected(format!("HTTP {status}")));
    }
    let (buvid3, buvid4) =
        parse_buvid(&text).map_err(|error| InfoFailure::Unavailable(error.message))?;
    if buvid3.trim().is_empty() && buvid4.trim().is_empty() {
        return Err(InfoFailure::Rejected("spi 未返回 buvid".into()));
    }
    Ok((buvid3, buvid4))
}

async fn fetch_nav(client: &Client, cookie: &str) -> Result<String, InfoFailure> {
    let mut request = client
        .get(NAV_URL)
        .header("user-agent", DEFAULT_USER_AGENT)
        .header("referer", DEFAULT_REFERER);
    if let Some(cookie) = sensitive_cookie_header(cookie) {
        request = request.header("cookie", cookie);
    }
    let response = request
        .send()
        .await
        .map_err(|error| InfoFailure::Unavailable(describe_request_error(&error)))?;
    let status = response.status();
    if !status.is_success() {
        return Err(info_http_error(status));
    }
    response
        .text()
        .await
        .map_err(|error| InfoFailure::Unavailable(describe_request_error(&error)))
}

fn info_http_error(status: reqwest::StatusCode) -> InfoFailure {
    let detail = format!("HTTP {status}");
    if status.is_server_error() {
        InfoFailure::Unavailable(detail)
    } else {
        InfoFailure::Rejected(detail)
    }
}

fn account_viewer_mid(nav: &str) -> AppResult<i64> {
    let response: Value = serde_json::from_str(nav).map_err(|_| account_unavailable_error())?;
    match web_login_state(&response) {
        Some(true) => response["data"]["mid"]
            .as_i64()
            .or_else(|| response["data"]["mid"].as_str()?.parse().ok())
            .filter(|mid| *mid > 0)
            .ok_or_else(account_unavailable_error),
        Some(false) => Err(AppError::new(
            ACCOUNT_LOGIN_REQUIRED_CODE,
            "B 站登录已失效，请在账号设置中重新登录。",
        )
        .with_site("bilibili")),
        None if matches!(response["code"].as_i64(), Some(-352 | -412 | -509 | -799)) => {
            Err(account_rejected_error())
        }
        None => Err(account_unavailable_error()),
    }
}

async fn request_connection_info(
    client: &Client,
    cookie: &str,
    url: &str,
    query: &[(&str, String)],
) -> Result<Value, InfoFailure> {
    let mut request = client
        .get(url)
        .query(query)
        .header("user-agent", DEFAULT_USER_AGENT)
        .header("referer", DEFAULT_REFERER)
        .header("origin", "https://live.bilibili.com");
    if let Some(cookie) = sensitive_cookie_header(cookie) {
        request = request.header("cookie", cookie);
    }
    let response = request
        .send()
        .await
        .map_err(|error| InfoFailure::Unavailable(describe_request_error(&error)))?;
    let status = response.status();
    if !status.is_success() {
        return Err(info_http_error(status));
    }
    let body = response
        .json::<Value>()
        .await
        .map_err(|error| InfoFailure::Unavailable(describe_request_error(&error)))?;
    let code = body.get("code").and_then(Value::as_i64).unwrap_or(-1);
    if code != 0 {
        return Err(InfoFailure::Rejected(format!("code={code}")));
    }
    body.get("data")
        .cloned()
        .ok_or_else(|| InfoFailure::Rejected("响应缺少 data".into()))
}

async fn fetch_signed_danmaku_info(
    client: &Client,
    cookie: &str,
    room_id: i64,
    nav: Option<String>,
) -> Result<Value, InfoFailure> {
    let nav = match nav {
        Some(nav) => nav,
        None => fetch_nav(client, cookie).await?,
    };
    let (img_key, sub_key) =
        parse_wbi_keys(&nav).map_err(|error| InfoFailure::Unavailable(error.message))?;
    let mut params = BTreeMap::new();
    params.insert("id".into(), room_id.to_string());
    params.insert("type".into(), "0".into());
    let signed = wbi_sign_params(params, &img_key, &sub_key, now_unix());
    let query: Vec<(&str, String)> = signed
        .iter()
        .map(|(key, value)| (key.as_str(), value.clone()))
        .collect();
    request_connection_info(client, cookie, DANMAKU_INFO_URL, &query).await
}

async fn fetch_legacy_danmaku_info(
    client: &Client,
    cookie: &str,
    room_id: i64,
) -> Result<Value, InfoFailure> {
    request_connection_info(
        client,
        cookie,
        LEGACY_DANMAKU_INFO_URL,
        &[
            ("room_id", room_id.to_string()),
            ("platform", "web".to_string()),
        ],
    )
    .await
}

fn connection_info_from_data(data: &Value) -> Option<(String, Vec<String>)> {
    let token = data
        .get("token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|token| !token.is_empty())?;
    let hosts = normalized_danmaku_hosts(data)
        .into_iter()
        .filter_map(|entry| {
            entry
                .get("host")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|host| !host.is_empty())
                .map(str::to_string)
        })
        .collect::<Vec<_>>();
    Some((token.to_string(), hosts))
}

/// 游客入口只由公开 `spi` 的 buvid3/buvid4 组成临时设备 Cookie。
fn public_device_cookie(buvid3: &str, buvid4: &str) -> String {
    let mut cookie = String::new();
    let buvid3 = buvid3.trim();
    let buvid4 = buvid4.trim();
    if !buvid3.is_empty() {
        cookie.push_str(&format!("buvid3={buvid3};"));
    }
    if !buvid4.is_empty() {
        if !cookie.is_empty() {
            cookie.push(' ');
        }
        cookie.push_str(&format!("buvid4={buvid4};"));
    }
    cookie
}

fn anonymous_args(
    room_id: i64,
    token: String,
    buvid3: &str,
    buvid4: &str,
    hosts: Vec<String>,
) -> BilibiliDanmakuArgs {
    let buvid = if !buvid3.trim().is_empty() {
        buvid3.trim().to_string()
    } else {
        buvid4.trim().to_string()
    };
    let server_host = hosts
        .first()
        .cloned()
        .unwrap_or_else(|| DEFAULT_DANMAKU_HOST.to_string());
    BilibiliDanmakuArgs {
        room_id,
        token,
        buvid,
        server_host,
        server_hosts: hosts,
        uid: 0,
        connection_cookie: public_device_cookie(buvid3, buvid4),
    }
}

async fn fetch_public_room_args(
    client: &Client,
    room_id: i64,
    buvid3: String,
    buvid4: String,
) -> AppResult<BilibiliDanmakuArgs> {
    let mut rejected = false;
    let cookie = public_device_cookie(&buvid3, &buvid4);

    match fetch_signed_danmaku_info(client, &cookie, room_id, None).await {
        Ok(data) => match connection_info_from_data(&data) {
            Some((token, hosts)) => {
                tracing::info!(
                    room_id,
                    endpoint = "getDanmuInfo_wbi",
                    "bilibili anonymous danmaku info ok"
                );
                return Ok(anonymous_args(room_id, token, &buvid3, &buvid4, hosts));
            }
            None => {
                rejected = true;
                tracing::warn!(
                    room_id,
                    "bilibili anonymous getDanmuInfo omitted token; trying legacy endpoint"
                );
            }
        },
        Err(error) => {
            rejected |= matches!(&error, InfoFailure::Rejected(_));
            tracing::warn!(
                error = %error,
                room_id,
                "bilibili anonymous getDanmuInfo failed; trying legacy endpoint"
            );
        }
    }

    match fetch_legacy_danmaku_info(client, &cookie, room_id).await {
        Ok(data) => match connection_info_from_data(&data) {
            Some((token, hosts)) => {
                tracing::info!(
                    room_id,
                    endpoint = "getConf",
                    "bilibili anonymous danmaku info ok"
                );
                return Ok(anonymous_args(room_id, token, &buvid3, &buvid4, hosts));
            }
            None => {
                rejected = true;
                tracing::warn!(room_id, "bilibili anonymous legacy endpoint omitted token");
            }
        },
        Err(error) => {
            rejected |= matches!(&error, InfoFailure::Rejected(_));
            tracing::warn!(
                error = %error,
                room_id,
                "bilibili anonymous legacy endpoint failed"
            );
        }
    }

    Err(if rejected {
        public_rejected_error()
    } else {
        public_unavailable_error()
    })
}

async fn refresh_connection_info(
    client: &Client,
    args: &mut BilibiliDanmakuArgs,
    nav: Option<String>,
) -> Result<(), InfoFailure> {
    let cookie = args.refresh_cookie();
    match fetch_signed_danmaku_info(client, &cookie, args.room_id, nav).await {
        Ok(data) => match args.apply_refreshed_connection(&data) {
            Ok(()) => return Ok(()),
            Err(error) => {
                tracing::warn!(
                    reason = error,
                    room_id = args.room_id,
                    "bilibili signed getDanmuInfo refresh data unusable; trying legacy endpoint"
                );
            }
        },
        Err(error) => {
            tracing::warn!(
                error = %error,
                room_id = args.room_id,
                "bilibili signed getDanmuInfo refresh failed; trying legacy endpoint"
            );
        }
    }

    let legacy = fetch_legacy_danmaku_info(client, &cookie, args.room_id).await?;
    args.apply_refreshed_connection(&legacy)
        .map_err(|error| InfoFailure::Rejected(error.to_string()))
}

const INBOUND_IDLE_TIMEOUT: Duration = Duration::from_secs(90);
const INBOUND_IDLE_CHECK_INTERVAL: Duration = Duration::from_secs(15);
const CLOSE_GRACE_PERIOD: Duration = Duration::from_secs(2);

struct ConnectionEnd {
    message_count: u64,
    authenticated: bool,
    /// 当网关明确拒绝加入凭据时设置。token 是短时效的，因此第一次被拒值得
    /// 刷新后重试；换成新 token 后再次被拒，说明匿名凭据本身不被接受。
    auth_rejected: Option<i64>,
    reason: String,
    connected_for: Duration,
}

const TCP_KEEPALIVE_IDLE: Duration = Duration::from_secs(30);
const TCP_KEEPALIVE_INTERVAL: Duration = Duration::from_secs(10);

fn tune_danmaku_socket(stream: &TcpStream) {
    let _ = stream.set_nodelay(true);
    let keepalive = socket2::TcpKeepalive::new()
        .with_time(TCP_KEEPALIVE_IDLE)
        .with_interval(TCP_KEEPALIVE_INTERVAL);
    let _ = socket2::SockRef::from(stream).set_tcp_keepalive(&keepalive);
}

async fn open_danmaku_transport(
    host: &str,
    proxy: Option<&ConnectProxy>,
) -> Result<BufStream<MaybeTlsStream<TcpStream>>, String> {
    open_websocket_transport(proxy, host, 443, Some(tune_danmaku_socket)).await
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

/// 只接受 `*.chat.bilibili.com` 的合法 DNS label 主机。
///
/// API 响应中的主机在携带 token/Cookie 拨号前必须通过此校验；这里拒绝 IP、
/// 端口、路径、空标签、非法字符与任意后缀欺骗。
fn trusted_danmaku_host(value: &str) -> Option<String> {
    let host = value.trim();
    if host.is_empty() || host.len() > 253 || host.ends_with('.') {
        return None;
    }
    let host = host.to_ascii_lowercase();
    if !host.bytes().all(|byte| {
        byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-' || byte == b'.'
    }) {
        return None;
    }
    let prefix = host.strip_suffix(".chat.bilibili.com")?;
    if prefix.is_empty()
        || !host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
        })
    {
        return None;
    }
    Some(host)
}

async fn run_connection<F>(
    events: &F,
    args: &BilibiliDanmakuArgs,
    host: &str,
    proxy: Option<&ConnectProxy>,
) -> ConnectionEnd
where
    F: Fn(ChatUpdate) + ?Sized,
{
    let Some(host) = trusted_danmaku_host(host) else {
        return ConnectionEnd {
            message_count: 0,
            authenticated: false,
            auth_rejected: None,
            reason: "拒绝连接非B站弹幕网关".to_string(),
            connected_for: Duration::ZERO,
        };
    };
    let url = format!("wss://{host}/sub");
    let mut request = match url.as_str().into_client_request() {
        Ok(request) => request,
        Err(error) => {
            return ConnectionEnd {
                message_count: 0,
                authenticated: false,
                auth_rejected: None,
                reason: format!("构造连接请求失败: {error}"),
                connected_for: Duration::ZERO,
            };
        }
    };
    {
        let headers = request.headers_mut();
        headers.insert(
            "Origin",
            HeaderValue::from_static("https://live.bilibili.com"),
        );
        headers.insert("User-Agent", HeaderValue::from_static(DEFAULT_USER_AGENT));
        // 旧宿主保留其会话 Cookie；游客入口的取值只含公开 spi 设备标识。
        if let Some(cookie) = sensitive_cookie_header(&args.refresh_cookie()) {
            headers.insert("Cookie", cookie);
        }
    }
    let stream = match open_danmaku_transport(&host, proxy).await {
        Ok(stream) => stream,
        Err(error) => {
            return ConnectionEnd {
                message_count: 0,
                authenticated: false,
                auth_rejected: None,
                reason: format!("连接失败: {error}"),
                connected_for: Duration::ZERO,
            };
        }
    };
    let (ws, _) = match time::timeout(
        PROXY_CONNECT_TIMEOUT,
        client_async_tls_with_config(request, stream, None, None),
    )
    .await
    {
        Ok(Ok(connection)) => connection,
        Ok(Err(error)) => {
            return ConnectionEnd {
                message_count: 0,
                authenticated: false,
                auth_rejected: None,
                reason: format!("连接失败: {error}"),
                connected_for: Duration::ZERO,
            };
        }
        Err(_) => {
            return ConnectionEnd {
                message_count: 0,
                authenticated: false,
                auth_rejected: None,
                reason: "连接失败: 弹幕 WebSocket 握手超时".to_string(),
                connected_for: Duration::ZERO,
            };
        }
    };
    let connected_at = time::Instant::now();
    let (mut write, mut read) = ws.split();

    let join_body = serde_json::json!({
        "uid": args.uid,
        "roomid": args.room_id,
        "protover": 3,
        "buvid": args.buvid,
        "platform": "web",
        "type": 2,
        "key": args.token,
    })
    .to_string();
    let join_packet = encode_packet(join_body.as_bytes(), 7);
    if let Err(error) = write.send(Message::Binary(join_packet.into())).await {
        return ConnectionEnd {
            message_count: 0,
            authenticated: false,
            auth_rejected: None,
            reason: format!("认证发送失败: {error}"),
            connected_for: connected_at.elapsed(),
        };
    }

    let mut heartbeat = time::interval(HEARTBEAT_INTERVAL);
    heartbeat.set_missed_tick_behavior(time::MissedTickBehavior::Skip);
    heartbeat.tick().await;
    let mut idle_check = time::interval(INBOUND_IDLE_CHECK_INTERVAL);
    idle_check.set_missed_tick_behavior(time::MissedTickBehavior::Skip);
    idle_check.tick().await;

    let mut auth_ok = false;
    let mut auth_rejected = None;
    let mut message_count: u64 = 0;
    let mut last_inbound = time::Instant::now();
    let reason = loop {
        tokio::select! {
            _ = heartbeat.tick() => {
                let packet = encode_packet(b"", 2);
                if let Err(error) = write.send(Message::Binary(packet.into())).await {
                    break format!("心跳发送失败: {error}");
                }
            }
            _ = idle_check.tick() => {
                if last_inbound.elapsed() >= INBOUND_IDLE_TIMEOUT {
                    break format!("超过 {} 秒未收到服务器数据", INBOUND_IDLE_TIMEOUT.as_secs());
                }
            }
            message = read.next() => {
                match message {
                    Some(Ok(message)) => {
                        last_inbound = time::Instant::now();
                        match message {
                            Message::Binary(binary) => {
                                if !auth_ok {
                                    match auth_reply_result(&binary) {
                                        Some(Ok(())) => confirm_connection(events, &mut auth_ok),
                                        Some(Err(code)) => {
                                            auth_rejected = Some(code);
                                            break format!("认证被B站拒绝（code={code}）");
                                        }
                                        None => {}
                                    }
                                }
                                decode_packets_with(&binary, &mut |event| {
                                    confirm_connection(events, &mut auth_ok);
                                    message_count = message_count.saturating_add(1);
                                    emit_event(events, event);
                                });
                            }
                            Message::Text(text) => {
                                decode_packets_with(text.as_bytes(), &mut |event| {
                                    confirm_connection(events, &mut auth_ok);
                                    message_count = message_count.saturating_add(1);
                                    emit_event(events, event);
                                });
                            }
                            Message::Ping(payload) => {
                                if let Err(error) = write.send(Message::Pong(payload)).await {
                                    break format!("Pong 发送失败: {error}");
                                }
                            }
                            Message::Close(_) => break "服务器关闭连接".to_string(),
                            _ => {}
                        }
                    }
                    Some(Err(error)) => break format!("读取失败: {error}"),
                    None => break "服务器已关闭连接".to_string(),
                }
            }
        }
    };

    let _ = time::timeout(CLOSE_GRACE_PERIOD, write.close()).await;
    ConnectionEnd {
        message_count,
        authenticated: auth_ok,
        auth_rejected,
        reason,
        connected_for: connected_at.elapsed(),
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SessionMode {
    Legacy,
    Public,
    WebAccount,
}

async fn run_session<F>(
    events: F,
    mut args: BilibiliDanmakuArgs,
    route: ProxyRoute,
    mode: SessionMode,
) -> AppResult<()>
where
    F: Fn(ChatUpdate) + Send + Sync,
{
    // 房间详情已经使用该路由；重连刷新 token 与主机列表也必须走同一出口。
    let proxy = ConnectProxy::from_route(&route, "live.bilibili.com:443", "bilibili", "B站")?;
    let refresh_client = if mode == SessionMode::WebAccount {
        build_no_redirect_client(&route)?
    } else {
        client_for_route(&route)?
    };
    let mut host_attempt = 0_u32;
    let mut token_refreshed_after_rejection = false;
    let mut policy = ReconnectPolicy::with_defaults("bilibili");

    loop {
        let host = args.host_for_attempt(host_attempt).to_string();
        if policy.attempts() == 0 {
            emit_system(&events, "正在连接弹幕服务器…");
        } else {
            emit_system(&events, "正在重连弹幕服务器…");
        }

        let ended = run_connection(&events, &args, &host, proxy.as_ref()).await;
        let log_host = match trusted_danmaku_host(&host) {
            Some(_) => host.as_str(),
            None => "<untrusted>",
        };
        tracing::warn!(
            host = %log_host,
            received = ended.message_count,
            authenticated = ended.authenticated,
            auth_rejected = ended.auth_rejected.is_some(),
            reason = %ended.reason,
            "bilibili danmaku connection interrupted; scheduling reconnect"
        );

        let rejected = ended.auth_rejected.is_some();
        let reason = if rejected && token_refreshed_after_rejection {
            let message = match mode {
                SessionMode::Public => PUBLIC_REJECTED_MESSAGE.to_string(),
                SessionMode::WebAccount => ACCOUNT_REJECTED_MESSAGE.to_string(),
                SessionMode::Legacy => {
                    format!("{}（请在设置中重新保存B站 Cookie）", ended.reason)
                }
            };
            DisconnectReason::fatal(message)
        } else if ended.authenticated || ended.message_count > 0 {
            DisconnectReason::dropped(
                ended.message_count,
                ended.connected_for,
                ended.reason.clone(),
            )
        } else if rejected && mode == SessionMode::Public {
            DisconnectReason::transient(PUBLIC_REJECTED_MESSAGE)
        } else {
            DisconnectReason::transient(ended.reason.clone())
        };

        match policy.on_disconnect(reason) {
            Decision::Retry { delay, notice } => {
                emit_system(&events, notice);
                events(ChatUpdate::Reconnecting);
                time::sleep(delay).await;
            }
            Decision::Stop { notice, .. } => {
                emit_system(&events, notice);
                if mode == SessionMode::WebAccount {
                    return Err(if rejected {
                        account_rejected_error()
                    } else {
                        account_unavailable_error()
                    });
                }
                return Ok(());
            }
        }

        // token 和边缘主机都是短时效的。每次重试前按原会话刷新，既应对 token 过期，
        // 也离开不健康的网关；元数据接口暂时不可用时保留此前的取值。
        match refresh_connection_info(&refresh_client, &mut args, None).await {
            Ok(()) => {
                if rejected {
                    token_refreshed_after_rejection = true;
                }
            }
            Err(error) => {
                tracing::warn!(
                    error = %error,
                    room_id = args.room_id,
                    "bilibili danmaku refresh failed; using previous connection info"
                );
            }
        }
        host_attempt = host_attempt.wrapping_add(1);
    }
}

/// 使用调用方提供的初始 token 与主机连接。
///
/// WS 握手与重连刷新沿用房间详情携带的会话 Cookie，行为与原接收链路一致。
pub async fn run_loop(
    events: impl Fn(ChatUpdate) + Send + Sync,
    args: BilibiliDanmakuArgs,
    route: ProxyRoute,
) -> AppResult<()> {
    if args.room_id <= 0 {
        return Err(AppError::new("danmaku_bad_room", "B站直播间号无效").with_site("bilibili"));
    }
    if args.token.is_empty() {
        return Err(AppError::new(
            "danmaku_missing_token",
            "弹幕 token 为空（请在设置中保存有效 B 站 Cookie）",
        )
        .with_site("bilibili"));
    }
    run_session(events, args, route, SessionMode::Legacy).await
}

/// 匿名公开直播间的只读弹幕入口。
///
/// 每次连接都使用公开设备标识与匿名 token 获取链路，不读取账号 Cookie，
/// 也不发送聊天消息。
pub async fn run_public_room(
    events: impl Fn(ChatUpdate) + Send + Sync,
    room_id: i64,
    route: ProxyRoute,
) -> AppResult<()> {
    if room_id <= 0 {
        return Err(AppError::new("danmaku_bad_room", "B站直播间号无效").with_site("bilibili"));
    }

    let client = client_for_route(&route)?;
    let (buvid3, buvid4) = match fetch_public_buvids(&client).await {
        Ok(buvids) => buvids,
        Err(error) => {
            tracing::warn!(
                error = %error,
                room_id,
                "bilibili anonymous buvid fetch failed; continuing without device id"
            );
            (String::new(), String::new())
        }
    };
    let args = fetch_public_room_args(&client, room_id, buvid3, buvid4).await?;
    run_session(events, args, route, SessionMode::Public).await
}

pub async fn run_room(
    events: impl Fn(ChatUpdate) + Send + Sync,
    room_id: i64,
    route: ProxyRoute,
    cookie: Option<String>,
) -> AppResult<()> {
    let Some(cookie) = cookie
        .as_deref()
        .map(cookie_header_value)
        .filter(|cookie| cookie_value(cookie, "SESSDATA").is_some())
    else {
        return run_public_room(events, room_id, route).await;
    };
    if room_id <= 0 {
        return Err(AppError::new("danmaku_bad_room", "B 站直播间号无效").with_site("bilibili"));
    }
    let client = build_no_redirect_client(&route).map_err(|_| account_unavailable_error())?;
    let nav = fetch_nav(&client, cookie)
        .await
        .map_err(account_info_error)?;
    let uid = account_viewer_mid(&nav)?;
    let connection_cookie = if cookie_value(cookie, "buvid3").is_none() {
        match fetch_public_buvids(&client).await {
            Ok((buvid3, buvid4)) => {
                merge_cookie_values(&public_device_cookie(&buvid3, &buvid4), cookie)
            }
            Err(_) => cookie.to_owned(),
        }
    } else {
        cookie.to_owned()
    };
    let mut args = BilibiliDanmakuArgs {
        room_id,
        token: String::new(),
        buvid: cookie_value(&connection_cookie, "buvid3").unwrap_or_default(),
        uid,
        server_host: DEFAULT_DANMAKU_HOST.into(),
        server_hosts: Vec::new(),
        connection_cookie,
    };
    refresh_connection_info(&client, &mut args, Some(nav))
        .await
        .map_err(account_info_error)?;
    run_session(events, args, route, SessionMode::WebAccount).await
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    use super::*;

    /// 这里要防的 RST（`os error 10054`）来自中间设备丢弃空闲映射，
    /// 因此只有内核确实接受了这些选项，修复才算真实生效。
    #[tokio::test]
    async fn a_danmaku_socket_gets_keepalive_and_nodelay() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let accepted = tokio::spawn(async move { listener.accept().await.unwrap() });
        let stream = tokio::net::TcpStream::connect(address).await.unwrap();
        let _server = accepted.await.unwrap();

        assert!(!stream.nodelay().unwrap(), "nodelay is on before tuning");
        assert!(
            !socket2::SockRef::from(&stream).keepalive().unwrap(),
            "keepalive is on before tuning"
        );

        tune_danmaku_socket(&stream);

        assert!(stream.nodelay().unwrap(), "nodelay was not applied");
        let socket = socket2::SockRef::from(&stream);
        assert!(socket.keepalive().unwrap(), "keepalive was not enabled");
        #[cfg(not(target_os = "windows"))]
        {
            assert_eq!(socket.tcp_keepalive_time().unwrap(), TCP_KEEPALIVE_IDLE);
            assert_eq!(
                socket.tcp_keepalive_interval().unwrap(),
                TCP_KEEPALIVE_INTERVAL
            );
        }
    }

    #[tokio::test]
    async fn proxy_transport_does_not_resolve_the_bilibili_edge_locally() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut buffer = [0_u8; 512];
            while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                let received = stream.read(&mut buffer).unwrap();
                assert_ne!(received, 0);
                request.extend_from_slice(&buffer[..received]);
            }
            let request = String::from_utf8(request).unwrap();
            assert!(
                request
                    .starts_with("CONNECT edge.invalid:443 HTTP/1.1\r\nHost: edge.invalid:443\r\n")
            );
            stream
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .unwrap();
        });
        let proxy =
            ConnectProxy::from_setting(Some(&format!("http://{address}")), "bilibili", "B站")
                .unwrap()
                .unwrap();

        let transport = open_danmaku_transport("edge.invalid", Some(&proxy))
            .await
            .expect("proxy tunnel should not resolve edge.invalid");
        match transport.get_ref() {
            MaybeTlsStream::Plain(stream) => {
                assert!(stream.nodelay().unwrap());
                assert!(socket2::SockRef::from(stream).keepalive().unwrap());
            }
            _ => panic!("HTTP proxy should leave the tunnel stream plain"),
        }
        drop(transport);
        server.join().unwrap();
    }

    #[tokio::test]
    async fn reconnect_refresh_and_rotated_host_use_the_configured_proxy() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = async {
            let mut requests = Vec::new();
            for _ in 0..4 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut headers = Vec::new();
                while !headers.ends_with(b"\r\n\r\n") {
                    assert!(headers.len() < 4096);
                    headers.push(stream.read_u8().await.unwrap());
                }
                let headers = String::from_utf8(headers).unwrap();
                assert!(!headers.contains("session-secret"));
                assert!(!headers.contains("test-token"));
                requests.push(headers.lines().next().unwrap().to_string());
                stream
                    .write_all(
                        b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    )
                    .await
                    .unwrap();
            }
            requests
        };
        let args = args_from_raw(
            "12345",
            &serde_json::json!({
                "danmaku": {
                    "token": "test-token",
                    "cookie": "SESSDATA=session-secret",
                    "server_host": "edge.chat.bilibili.com",
                    "server_hosts": [
                        "edge.chat.bilibili.com",
                        "backup.chat.bilibili.com"
                    ]
                }
            }),
        )
        .unwrap();

        let requests = time::timeout(Duration::from_secs(5), async {
            tokio::select! {
                result = run_loop(
                    |_| {},
                    args,
                    ProxyRoute::Custom(format!("http://{address}")),
                ) => {
                    panic!("reconnect loop stopped before the next host: {result:?}")
                }
                requests = server => requests,
            }
        })
        .await
        .unwrap();
        assert_eq!(
            requests,
            [
                "CONNECT edge.chat.bilibili.com:443 HTTP/1.1",
                "CONNECT api.bilibili.com:443 HTTP/1.1",
                "CONNECT api.live.bilibili.com:443 HTTP/1.1",
                "CONNECT backup.chat.bilibili.com:443 HTTP/1.1",
            ]
        );
    }

    #[test]
    fn encode_packet_header() {
        let packet = encode_packet(b"{}", 7);
        assert_eq!(packet.len(), 18);
        let len = u32::from_be_bytes([packet[0], packet[1], packet[2], packet[3]]);
        assert_eq!(len, 18);
        let operation = u32::from_be_bytes([packet[8], packet[9], packet[10], packet[11]]);
        assert_eq!(operation, 7);
    }

    #[test]
    fn parse_danmu_msg() {
        let json = r#"{
          "cmd":"DANMU_MSG",
          "info":[[0,1,25,16777215], "hello world", [1, "alice", 0], [], [], [], 0]
        }"#;
        let event = parse_message_json(json).unwrap();
        assert_eq!(event.user, "alice");
        assert_eq!(event.user_id.as_deref(), Some("1"));
        assert_eq!(event.content, "hello world");
        assert!(matches!(event.kind, DanmakuKind::Chat));
    }

    #[test]
    fn parse_danmu_msg_colon_cmd() {
        let json = r#"{"cmd":"DANMU_MSG:4:0:0:0","info":[[0,1,25,16777215],"hi",[1,"bob",0]]}"#;
        let event = parse_message_json(json).unwrap();
        assert_eq!(event.user, "bob");
        assert_eq!(event.content, "hi");
    }

    #[test]
    fn parse_danmu_msg_keeps_bilibili_image_emotes_in_order() {
        let mut metadata = vec![Value::Null; 16];
        metadata[3] = serde_json::json!(16777215);
        metadata[15] = serde_json::json!({
            "extra": serde_json::json!({
                "emots": {
                    "[鸣潮·共鸣与群星_问号]": {
                        "url": "//i0.hdslb.com/bfs/emote/wuthering-question.png"
                    },
                    "[Ave Mujica_怎么突然]": {
                        "url": "http://i0.hdslb.com/bfs/emote/ave-mujica.png"
                    }
                }
            })
            .to_string()
        });
        let payload = serde_json::json!({
            "cmd": "DANMU_MSG",
            "info": [
                metadata,
                "前缀[鸣潮·共鸣与群星_问号]中间[Ave Mujica_怎么突然]后缀",
                [1, "alice", 0]
            ]
        });

        let event = parse_message_json(&payload.to_string()).unwrap();
        assert_eq!(
            event.spans,
            Some(vec![
                DanmakuContentSpan::Text {
                    text: "前缀".into()
                },
                DanmakuContentSpan::Image {
                    image_url: "https://i0.hdslb.com/bfs/emote/wuthering-question.png".into(),
                    large: false,
                },
                DanmakuContentSpan::Text {
                    text: "中间".into()
                },
                DanmakuContentSpan::Image {
                    image_url: "https://i0.hdslb.com/bfs/emote/ave-mujica.png".into(),
                    large: false,
                },
                DanmakuContentSpan::Text {
                    text: "后缀".into()
                },
            ])
        );
    }

    #[test]
    fn parse_danmu_msg_reads_one_off_emote_metadata_and_rejects_untrusted_url() {
        let mut metadata = vec![Value::Null; 14];
        metadata[13] = serde_json::json!({
            "url": "http://i0.hdslb.com/bfs/live/b3495aaa935b045bfc2e1d52738ea7b124e0d552.png"
        });
        let payload = serde_json::json!({
            "cmd": "DANMU_MSG",
            "info": [metadata, "[单独表情]", [1, "alice", 0]]
        });
        let event = parse_message_json(&payload.to_string()).unwrap();
        assert_eq!(
            event.spans,
            Some(vec![DanmakuContentSpan::Image {
                image_url:
                    "https://i0.hdslb.com/bfs/live/b3495aaa935b045bfc2e1d52738ea7b124e0d552.png"
                        .into(),
                large: true,
            }])
        );

        let mut unsafe_metadata = vec![Value::Null; 16];
        unsafe_metadata[15] = serde_json::json!({
            "extra": serde_json::json!({
                "emots": {"[单独表情]": {"url": "https://evil.example/emote.png"}}
            })
            .to_string()
        });
        let unsafe_payload = serde_json::json!({
            "cmd": "DANMU_MSG",
            "info": [unsafe_metadata, "[单独表情]", [1, "alice", 0]]
        });
        assert!(
            parse_message_json(&unsafe_payload.to_string())
                .unwrap()
                .spans
                .is_none()
        );
    }

    #[test]
    fn parse_danmu_msg_prefers_the_one_off_emote_when_both_sources_carry_the_token() {
        let mut metadata = vec![Value::Null; 16];
        metadata[13] = serde_json::json!({
            "url": "https://i0.hdslb.com/bfs/live/one-off.png"
        });
        metadata[15] = serde_json::json!({
            "extra": serde_json::json!({
                "emots": {"[同款]": {"url": "https://i0.hdslb.com/bfs/emote/inline.png"}}
            })
            .to_string()
        });
        let payload = serde_json::json!({
            "cmd": "DANMU_MSG",
            "info": [metadata, "[同款]", [1, "alice", 0]]
        });

        let event = parse_message_json(&payload.to_string()).unwrap();
        assert_eq!(
            event.spans,
            Some(vec![DanmakuContentSpan::Image {
                image_url: "https://i0.hdslb.com/bfs/live/one-off.png".into(),
                large: true,
            }])
        );
    }

    #[test]
    fn parse_super_chat_metadata() {
        let json = r##"{
          "cmd":"SUPER_CHAT_MESSAGE",
          "data": {
            "id": 123456,
            "message": "辛苦了！",
            "price": 30,
            "currency": "cny",
            "background_color": "#2A60B2",
            "background_bottom_color": "#1D4A92",
            "time": 60,
            "user_info": {
              "uname": "SC 用户",
              "face": "//i0.hdslb.com/bfs/face/sc-user.jpg"
            }
          }
        }"##;
        let event = parse_message_json(json).unwrap();
        assert!(matches!(event.kind, DanmakuKind::SuperChat));
        assert_eq!(event.user, "SC 用户");
        assert_eq!(event.content, "辛苦了！");

        let info = event.super_chat.as_ref().unwrap();
        assert_eq!(info.id.as_deref(), Some("123456"));
        assert_eq!(info.price, Some(30.0));
        assert_eq!(info.background_color.as_deref(), Some("#2A60B2"));
        assert_eq!(info.background_bottom_color.as_deref(), Some("#1D4A92"));
        assert_eq!(info.duration, Some(60));
    }

    #[test]
    fn parse_super_chat_ignores_unsafe_metadata() {
        let json = r##"{
          "cmd":"SUPER_CHAT_MESSAGE",
          "data": {
            "id": "<bad-id>",
            "message": "仍应显示",
            "price": -1,
            "currency": "CNY; color:red",
            "background_color": "url(javascript:alert(1))",
            "background_color_end": "#not-a-color",
            "duration": 999999,
            "user_info": {"face": "https://evil.example/avatar.jpg"}
          }
        }"##;
        let event = parse_message_json(json).unwrap();
        let info = event.super_chat.as_ref().unwrap();
        assert_eq!(info, &SuperChatInfo::default());
    }

    #[test]
    fn parse_enter() {
        let json = r#"{"cmd":"INTERACT_WORD","data":{"uname":"访客"}}"#;
        let event = parse_message_json(json).unwrap();
        assert!(event.content.contains("进入"));
    }

    #[test]
    fn args_from_raw_uses_viewer_uid_not_streamer() {
        let raw = serde_json::json!({
            "room_id": 12345,
            "uid": "999999",
            "danmaku": {
                "token": "tok",
                "server_host": "broadcastlv.chat.bilibili.com",
                "buvid": "b3",
                "cookie": "DedeUserID=1732227; SESSDATA=x",
                "viewer_uid": 1732227
            }
        });
        let args = args_from_raw("12345", &raw).unwrap();
        assert_eq!(args.token, "tok");
        assert_eq!(args.room_id, 12345);
        assert_eq!(args.uid, 1732227);
        assert_eq!(args.buvid, "b3");
        assert_eq!(args.server_hosts, ["broadcastlv.chat.bilibili.com"]);
    }

    #[test]
    fn legacy_args_from_raw_keeps_cookie_fallbacks() {
        let raw = serde_json::json!({
            "room_id": 12345,
            "danmaku": {
                "token": "tok",
                "server_host": "broadcastlv.chat.bilibili.com",
                "cookie": "DedeUserID=1732227; buvid3=cookie-device; SESSDATA=secret"
            }
        });
        let args = args_from_raw("12345", &raw).unwrap();
        // 旧宿主兼容入口保留原 Cookie 回退，游客入口不会经过这里。
        assert_eq!(
            args.refresh_cookie(),
            "DedeUserID=1732227; buvid3=cookie-device; SESSDATA=secret"
        );
        assert_eq!(args.uid, 1732227);
        assert_eq!(args.buvid, "cookie-device");
    }

    #[test]
    fn receive_cookie_modes_stay_separate() {
        let legacy = args_from_raw(
            "12345",
            &serde_json::json!({
                "danmaku": {
                    "token": "tok",
                    "server_host": "h",
                    "cookie": "SESSDATA=secret",
                    "buvid": "detail-device"
                }
            }),
        )
        .unwrap();
        assert_eq!(
            legacy.refresh_cookie(),
            "SESSDATA=secret; buvid3=detail-device;"
        );

        let guest = anonymous_args(12345, "tok".into(), "spi-b3", "spi-b4", vec!["h".into()]);
        assert_eq!(guest.refresh_cookie(), "buvid3=spi-b3; buvid4=spi-b4;");
        assert_eq!(guest.uid, 0);
    }

    #[test]
    fn account_viewer_identity_comes_from_nav_and_refusals_stay_distinct() {
        assert_eq!(
            account_viewer_mid(r#"{"code":0,"data":{"isLogin":true,"mid":42}}"#).unwrap(),
            42
        );
        for (body, code) in [
            (r#"{"code":-101}"#, ACCOUNT_LOGIN_REQUIRED_CODE),
            (r#"{"code":-352}"#, ACCOUNT_REJECTED_CODE),
            (
                r#"{"code":0,"data":{"isLogin":true}}"#,
                ACCOUNT_UNAVAILABLE_CODE,
            ),
            ("<html>fixture</html>", ACCOUNT_UNAVAILABLE_CODE),
        ] {
            assert_eq!(account_viewer_mid(body).unwrap_err().code, code);
        }
        let header = sensitive_cookie_header("SESSDATA=fixture").unwrap();
        assert!(header.is_sensitive());
    }

    #[test]
    fn args_keep_all_bilibili_hosts_for_reconnect_rotation() {
        let raw = serde_json::json!({
            "room_id": 12345,
            "danmaku": {
                "token": "tok",
                "server_host": "primary.example",
                "server_hosts": [
                    "primary.example",
                    "backup.example",
                    "BACKUP.example",
                    ""
                ]
            }
        });
        let args = args_from_raw("12345", &raw).unwrap();

        assert_eq!(args.server_hosts, ["primary.example", "backup.example"]);
        assert_eq!(args.host_for_attempt(0), "primary.example");
        assert_eq!(args.host_for_attempt(1), "backup.example");
        assert_eq!(args.host_for_attempt(2), "primary.example");
    }

    #[test]
    fn refreshed_connection_replaces_token_and_hosts() {
        let raw = serde_json::json!({
            "room_id": 12345,
            "danmaku": {
                "token": "old-token",
                "server_host": "old.example"
            }
        });
        let mut args = args_from_raw("12345", &raw).unwrap();
        let fresh = serde_json::json!({
            "token": "fresh-token",
            "host_list": [
                {"host": "new-primary.example"},
                {"host": "new-backup.example"}
            ]
        });

        args.apply_refreshed_connection(&fresh).unwrap();

        assert_eq!(args.token, "fresh-token");
        assert_eq!(args.server_host, "new-primary.example");
        assert_eq!(
            args.server_hosts,
            ["new-primary.example", "new-backup.example"]
        );
    }

    #[test]
    fn refreshed_connection_accepts_legacy_get_conf_hosts() {
        let raw = serde_json::json!({
            "room_id": 12345,
            "danmaku": {
                "token": "old-token",
                "server_host": "old.example"
            }
        });
        let mut args = args_from_raw("12345", &raw).unwrap();
        let fresh = serde_json::json!({
            "token": "fresh-token",
            "host_server_list": [
                {"host": "legacy-primary.example", "wss_port": 443},
                {"host": "legacy-backup.example", "wss_port": 443}
            ]
        });

        args.apply_refreshed_connection(&fresh).unwrap();

        assert_eq!(args.token, "fresh-token");
        assert_eq!(args.server_host, "legacy-primary.example");
        assert_eq!(
            args.server_hosts,
            ["legacy-primary.example", "legacy-backup.example"]
        );
    }

    #[test]
    fn auth_reply_distinguishes_rejection_from_success() {
        let success = encode_packet(br#"{"code":0}"#, 8);
        let rejected = encode_packet(br#"{"code":-101}"#, 8);

        assert!(matches!(auth_reply_result(&success), Some(Ok(()))));
        assert!(matches!(auth_reply_result(&rejected), Some(Err(-101))));
    }

    #[test]
    fn danmaku_hosts_are_limited_to_the_bilibili_chat_domain() {
        for host in [
            "broadcastlv.chat.bilibili.com",
            "tx-bj-live-comet-02.chat.bilibili.com",
            "BROADCASTLV.CHAT.BILIBILI.COM",
            "a.b.chat.bilibili.com",
        ] {
            assert!(trusted_danmaku_host(host).is_some(), "{host} should pass");
        }
        for host in [
            "",
            "chat.bilibili.com",
            "evil.example",
            "broadcastlv.chat.bilibili.com.evil",
            "broadcastlv.chat.bilibili.com.",
            "broadcastlv..chat.bilibili.com",
            "-broadcastlv.chat.bilibili.com",
            "broadcastlv-.chat.bilibili.com",
            "broadcastlv_x.chat.bilibili.com",
            "broadcastlv.chat.bilibili.com:443",
            "broadcastlv/chat.bilibili.com",
            "127.0.0.1",
            "broadcastlv.chat.bilibili.com/path",
        ] {
            assert!(
                trusted_danmaku_host(host).is_none(),
                "{host} should be rejected"
            );
        }
        let long_label = format!("{}.chat.bilibili.com", "a".repeat(64));
        assert!(trusted_danmaku_host(&long_label).is_none());
    }

    #[tokio::test]
    async fn run_connection_rejects_untrusted_host_before_dialing() {
        let args = anonymous_args(
            12345,
            "test-token".into(),
            "device-3",
            "device-4",
            vec!["evil.example".into()],
        );
        let ended = run_connection(&|_| {}, &args, "evil.example", None).await;
        assert_eq!(ended.message_count, 0);
        assert!(!ended.authenticated);
        assert!(ended.auth_rejected.is_none());
        assert_eq!(ended.reason, "拒绝连接非B站弹幕网关");
    }

    #[test]
    fn zlib_nested_packet_roundtrip() {
        let inner_json = br#"{"cmd":"DANMU_MSG","info":[[0,1,25,0],"nested",[1,"carol",0]]}"#;
        let inner = encode_packet(inner_json, 5);
        use flate2::Compression;
        use flate2::write::ZlibEncoder;
        use std::io::Write;
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(&inner).unwrap();
        let compressed = encoder.finish().unwrap();

        let mut outer = Vec::new();
        let packet_len = (compressed.len() + 16) as u32;
        outer.extend_from_slice(&packet_len.to_be_bytes());
        outer.extend_from_slice(&16u16.to_be_bytes());
        outer.extend_from_slice(&2u16.to_be_bytes());
        outer.extend_from_slice(&5u32.to_be_bytes());
        outer.extend_from_slice(&1u32.to_be_bytes());
        outer.extend_from_slice(&compressed);

        let events = decode_packets(&outer);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].user, "carol");
        assert_eq!(events[0].content, "nested");
    }

    #[test]
    fn streaming_decoder_forwards_all_packets_in_order() {
        let first = encode_packet(
            br#"{"cmd":"DANMU_MSG","info":[[0,1,25,0],"first",[1,"alice",0]]}"#,
            5,
        );
        let second = encode_packet(
            br#"{"cmd":"DANMU_MSG","info":[[0,1,25,0],"second",[1,"bob",0]]}"#,
            5,
        );
        let mut frame = first;
        frame.extend(second);

        let mut received = Vec::new();
        decode_packets_with(&frame, &mut |event| {
            received.push((event.user, event.content))
        });

        assert_eq!(
            received,
            vec![
                ("alice".to_string(), "first".to_string()),
                ("bob".to_string(), "second".to_string()),
            ]
        );
    }

    #[tokio::test]
    async fn public_room_rejects_bad_room_before_network() {
        let error = run_public_room(|_| {}, 0, ProxyRoute::Direct)
            .await
            .unwrap_err();
        assert_eq!(error.code, "danmaku_bad_room");
    }
}
