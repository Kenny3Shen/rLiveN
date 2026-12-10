//! 虎牙匿名直播弹幕 WebSocket 与 TARS 推送协议。
//!
//! 匿名接收连接不携带 Cookie，也不复用为发送连接。房间元数据中的
//! `topSid` / `subSid` 是信令频道 id，公开房间号不能替代它们。
//! 重连遵循共享的 [`crate::reconnect`] 策略。

use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tokio::time;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::{WebSocketStream, client_async_tls_with_config};

use rlive_live::error::{AppError, AppResult};
use rlive_live::models::live::{DanmakuEvent, DanmakuKind};
use rlive_live::sites::json::json_i64_opt as json_i64;
use rlive_settings::proxy::ProxyRoute;

use crate::proxy::{ConnectProxy, PROXY_CONNECT_TIMEOUT, open_websocket_transport};
use crate::reconnect::{Decision, DisconnectReason, ReconnectPolicy};
use crate::tars::{TarsReader, TarsWriter};
use crate::{ChatUpdate, emit_event, emit_system};

const SERVER_URL: &str = "wss://cdnws.api.huya.com";
const HEARTBEAT_SECS: u64 = 60;
/// 心跳负载（base64 `ABQdAAwsNgBM` 解码后的 9 字节）。
const HEARTBEAT: [u8; 9] = [0x00, 0x14, 0x1d, 0x00, 0x0c, 0x2c, 0x36, 0x00, 0x4c];

#[derive(Debug, Clone)]
pub struct HuyaDanmakuArgs {
    pub ayyuid: i64,
    pub top_sid: i64,
    pub sub_sid: i64,
    /// 发送端使用的 `HUYA.SendMessageReq.lPid`。
    /// 匿名接收不读取该字段。
    pub presenter_id: i64,
}

pub fn args_from_raw(raw: &Value) -> AppResult<HuyaDanmakuArgs> {
    let ayyuid = raw
        .get("ayyuid")
        .and_then(json_i64)
        .or_else(|| raw.get("lYyid").and_then(json_i64))
        .unwrap_or(0);
    let mut top_sid = raw.get("topSid").and_then(json_i64).unwrap_or(0);
    let mut sub_sid = raw.get("subSid").and_then(json_i64).unwrap_or(0);

    // 在解析出的线路旁保留规范频道 id。主播 uid（`lPid`）与频道 id
    // 不能互换使用。
    if top_sid == 0
        && let Some(lines) = raw.get("lines").and_then(|value| value.as_array())
    {
        for line in lines {
            if let Some(channel) = line
                .get("topSid")
                .or_else(|| line.get("lChannelId"))
                .and_then(json_i64)
                && channel > 0
            {
                top_sid = channel;
                break;
            }
        }
    }
    if sub_sid == 0 {
        if let Some(lines) = raw.get("lines").and_then(|value| value.as_array()) {
            for line in lines {
                if let Some(channel) = line
                    .get("subSid")
                    .or_else(|| line.get("lSubChannelId"))
                    .and_then(json_i64)
                    && channel > 0
                {
                    sub_sid = channel;
                    break;
                }
            }
        }
        if sub_sid == 0 {
            sub_sid = top_sid;
        }
    }
    // 公开资料页和短房间号不是信令频道 id。把它们当作 lTid/lSid
    // 可能连接到一个看似有效但实际错误的房间。
    if top_sid <= 0 || sub_sid <= 0 {
        return Err(AppError::new(
            "danmaku_bad_room",
            "huya danmaku missing canonical channel ids (room raw incomplete)",
        )
        .with_site("huya"));
    }

    let presenter_id = raw
        .get("presenterUid")
        .and_then(json_i64)
        .or_else(|| raw.get("lp").and_then(json_i64))
        .or_else(|| raw.get("presenter_id").and_then(json_i64))
        .or_else(|| {
            raw.get("lines")
                .and_then(|value| value.as_array())
                .and_then(|lines| lines.first())
                .and_then(|line| line.get("presenterUid"))
                .and_then(json_i64)
        })
        .filter(|id| *id > 0)
        .unwrap_or(top_sid);

    Ok(HuyaDanmakuArgs {
        ayyuid: if ayyuid != 0 { ayyuid } else { top_sid },
        top_sid,
        sub_sid,
        presenter_id,
    })
}

/// 构造 WS 加入包（wscmd type=1 + UserInfo body）。
pub fn encode_join(ayyuid: i64, tid: i64, sid: i64) -> Vec<u8> {
    let mut inner = TarsWriter::new();
    inner.write_i64(ayyuid, 0);
    inner.write_bool(true, 1);
    inner.write_string("", 2);
    inner.write_string("", 3);
    inner.write_i64(tid, 4);
    inner.write_i64(sid, 5);
    inner.write_i64(0, 6);
    inner.write_i64(0, 7);
    let body = inner.into_bytes();

    let mut outer = TarsWriter::new();
    outer.write_i64(1, 0);
    outer.write_bytes(&body, 1);
    outer.into_bytes()
}

pub fn heartbeat_bytes() -> Vec<u8> {
    HEARTBEAT.to_vec()
}

fn color_hex(font_color: i64) -> Option<String> {
    if font_color <= 0 {
        return None;
    }
    Some(format!("#{:06x}", font_color as u32 & 0x00ff_ffff))
}

enum DecodedFrame {
    /// 服务端推送已成功解码，但不是聊天消息（例如在线人数）。
    NonChat,
    Chat(DanmakuEvent),
}

/// 解码一帧服务端推送。`None` 表示不是有效的 TARS 推送信封；
/// `Some(NonChat)` 仍证明服务端已经在向该连接推送数据。
fn decode_frame(data: &[u8]) -> Option<DecodedFrame> {
    let mut stream = TarsReader::new(data);
    let msg_type = stream.read_i64(0, false).ok()?;
    if msg_type != 7 {
        return None;
    }
    let push_bytes = stream.read_bytes_cow(1, false).ok()?;
    if push_bytes.is_empty() {
        return None;
    }

    let mut push = TarsReader::new(push_bytes.as_ref());
    let _push_type = push.read_i64(0, false).ok()?;
    let uri = push.read_i64(1, false).ok()?;
    let msg = push.read_bytes_cow(2, false).ok()?;
    if msg.is_empty() {
        return None;
    }
    if uri != 1400 {
        return Some(DecodedFrame::NonChat);
    }

    // HYMessage：userInfo@0、content@3、bulletFormat@6
    let mut notice = TarsReader::new(msg.as_ref());
    let mut nick = String::new();
    let mut user_id = None;
    if notice.read_struct_begin(0, false).unwrap_or(false) {
        // HYSender：uid@0、lMid@0（忽略）、nickName@2、gender@3
        let uid = notice.read_i64(0, false).unwrap_or(0);
        user_id = (uid > 0).then(|| uid.to_string());
        nick = notice.read_string(2, false).unwrap_or_default();
        let _ = notice.read_struct_end();
    }
    let content = notice.read_string(3, false).unwrap_or_default();
    if content.is_empty() {
        return Some(DecodedFrame::NonChat);
    }
    let mut font_color = 0i64;
    if notice.read_struct_begin(6, false).unwrap_or(false) {
        font_color = notice.read_i64(0, false).unwrap_or(0);
        let _ = notice.read_struct_end();
    }
    Some(DecodedFrame::Chat(DanmakuEvent {
        kind: DanmakuKind::Chat,
        user: if nick.is_empty() {
            "用户".into()
        } else {
            nick
        },
        is_self: false,
        user_id,
        content,
        color: color_hex(font_color),
        spans: None,
        super_chat: None,
        ts: chrono::Utc::now().timestamp_millis(),
    }))
}

type HuyaWebSocket = WebSocketStream<
    tokio_tungstenite::MaybeTlsStream<
        tokio::io::BufStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
    >,
>;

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

pub async fn run_loop(
    events: impl Fn(ChatUpdate) + Send + Sync,
    args: HuyaDanmakuArgs,
    route: ProxyRoute,
) -> AppResult<()> {
    if args.top_sid == 0 && args.sub_sid == 0 {
        return Err(
            AppError::new("danmaku_bad_room", "虎牙频道号缺失，无法连接弹幕").with_site("huya"),
        );
    }

    let mut policy = ReconnectPolicy::with_defaults("huya");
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
    args: &HuyaDanmakuArgs,
    route: &ProxyRoute,
) -> DisconnectReason
where
    F: Fn(ChatUpdate) + ?Sized,
{
    emit_system(events, "正在连接弹幕服务器…");

    let ws = match connect_huya_ws(
        route,
        SERVER_URL,
        match SERVER_URL.into_client_request() {
            Ok(request) => request,
            Err(error) => {
                return DisconnectReason::transient(format!("连接虎牙弹幕服务器失败：{error}"));
            }
        },
    )
    .await
    {
        Ok(ws) => ws,
        Err(error) => {
            if error.code.contains("danmaku_proxy") {
                return DisconnectReason::fatal(error.message);
            }
            return DisconnectReason::transient(error.message);
        }
    };
    let connected_at = Instant::now();
    let (mut write, mut read) = ws.split();

    // 加入时把 topSid 同时用作 tid 和 sid。
    let tid = if args.top_sid != 0 {
        args.top_sid
    } else {
        args.sub_sid
    };
    let sid = tid;
    let join = encode_join(args.ayyuid, tid, sid);
    if write.send(Message::Binary(join.into())).await.is_err() {
        return DisconnectReason::transient("加入虎牙弹幕频道失败");
    }

    emit_system(events, "弹幕服务器连接成功");

    let hb_payload = heartbeat_bytes();
    let mut heartbeat = time::interval(Duration::from_secs(HEARTBEAT_SECS));
    heartbeat.tick().await;
    let mut msg_count: u64 = 0;
    let mut confirmed = false;

    loop {
        tokio::select! {
            _ = heartbeat.tick() => {
                if write.send(Message::Binary(hb_payload.clone().into())).await.is_err() {
                    break;
                }
            }
            msg = read.next() => {
                match msg {
                    Some(Ok(Message::Binary(bin))) => {
                        if let Some(frame) = decode_frame(&bin) {
                            if !confirmed {
                                confirmed = true;
                                events(ChatUpdate::Connected);
                            }
                            if let DecodedFrame::Chat(event) = frame {
                                msg_count += 1;
                                emit_event(events, event);
                            }
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        let _ = write.send(Message::Pong(payload)).await;
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(error)) => {
                        tracing::warn!(error = %error, msgs = msg_count, "huya danmaku read error");
                        break;
                    }
                    _ => {}
                }
            }
        }
    }

    DisconnectReason::Dropped {
        messages: msg_count,
        connected_for: connected_at.elapsed(),
        detail: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn join_packet_non_empty() {
        let packet = encode_join(1_346_609_715, 1_346_609_715, 1_346_609_715);
        assert!(packet.len() > 10);
        let mut reader = TarsReader::new(&packet);
        assert_eq!(reader.read_i64(0, true).unwrap(), 1);
        assert!(!reader.read_bytes(1, true).unwrap().is_empty());
    }

    #[test]
    fn heartbeat_matches_simple_live() {
        assert_eq!(
            heartbeat_bytes(),
            vec![0x00, 0x14, 0x1d, 0x00, 0x0c, 0x2c, 0x36, 0x00, 0x4c]
        );
    }

    #[tokio::test]
    async fn missing_channel_ids_refuse_to_dial_at_all() {
        let args = HuyaDanmakuArgs {
            ayyuid: 1,
            top_sid: 0,
            sub_sid: 0,
            presenter_id: 0,
        };
        let error = run_loop(|_| {}, args, ProxyRoute::Direct)
            .await
            .unwrap_err();
        assert_eq!(error.code, "danmaku_bad_room");
    }

    #[test]
    fn args_from_raw_reads_fields() {
        let raw = serde_json::json!({
            "ayyuid": 1486578378,
            "topSid": 1346609715,
            "subSid": 1346609715,
            "presenterUid": 9988,
        });
        let args = args_from_raw(&raw).unwrap();
        assert_eq!(args.ayyuid, 1486578378);
        assert_eq!(args.top_sid, 1346609715);
        assert_eq!(args.presenter_id, 9988);
    }

    #[test]
    fn args_keep_channel_ids_distinct_from_presenter_fallback() {
        let raw = serde_json::json!({
            "ayyuid": 123,
            "lines": [{
                "topSid": 456,
                "subSid": 457,
                "presenterUid": 999,
            }],
        });
        let args = args_from_raw(&raw).unwrap();
        assert_eq!(args.top_sid, 456);
        assert_eq!(args.sub_sid, 457);
        assert_eq!(args.presenter_id, 999);
    }

    #[test]
    fn missing_signal_channels_are_rejected() {
        let raw = serde_json::json!({"ayyuid": 99});
        assert!(args_from_raw(&raw).is_err());
    }

    #[test]
    fn decode_empty_is_empty() {
        assert!(decode_frame(&[]).is_none());
        assert!(decode_frame(&[0x0c]).is_none()); // tag0 处为 ZERO → type 0
    }

    #[test]
    fn decoder_preserves_a_chat_push() {
        let mut notice = TarsWriter::new();
        notice.write_head(crate::tars::ty::STRUCT_BEGIN, 0);
        notice.write_i64(42, 0);
        notice.write_string("虎牙观众", 2);
        notice.write_head(crate::tars::ty::STRUCT_END, 0);
        notice.write_string("测试弹幕", 3);
        notice.write_head(crate::tars::ty::STRUCT_BEGIN, 6);
        notice.write_i64(0x11_22_33, 0);
        notice.write_head(crate::tars::ty::STRUCT_END, 0);
        let notice = notice.into_bytes();

        let mut push = TarsWriter::new();
        push.write_i64(0, 0);
        push.write_i64(1400, 1);
        push.write_bytes(&notice, 2);
        let push = push.into_bytes();

        let mut frame = TarsWriter::new();
        frame.write_i64(7, 0);
        frame.write_bytes(&push, 1);

        let Some(DecodedFrame::Chat(event)) = decode_frame(&frame.into_bytes()) else {
            panic!("expected chat event");
        };
        assert_eq!(event.user, "虎牙观众");
        assert_eq!(event.user_id.as_deref(), Some("42"));
        assert_eq!(event.content, "测试弹幕");
        assert_eq!(event.color.as_deref(), Some("#112233"));
    }

    #[test]
    fn non_chat_push_confirms_the_server_stream() {
        let mut push = TarsWriter::new();
        push.write_i64(0, 0);
        push.write_i64(8006, 1);
        push.write_bytes(b"online", 2);
        let push = push.into_bytes();

        let mut frame = TarsWriter::new();
        frame.write_i64(7, 0);
        frame.write_bytes(&push, 1);
        assert!(matches!(
            decode_frame(&frame.into_bytes()),
            Some(DecodedFrame::NonChat)
        ));
    }

    #[tokio::test]
    async fn receive_gateway_uses_the_configured_proxy() {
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

        assert!(
            connect_huya_ws(
                &route,
                SERVER_URL,
                SERVER_URL.into_client_request().unwrap(),
            )
            .await
            .is_err(),
            "固定代理只发 CONNECT 不应完成 TLS 握手"
        );
        assert_eq!(
            server.await.unwrap(),
            "CONNECT cdnws.api.huya.com:443 HTTP/1.1"
        );
    }

    #[tokio::test]
    async fn off_mode_dials_the_receive_gateway_directly() {
        let error = connect_huya_ws(
            &ProxyRoute::Direct,
            "wss://127.0.0.1:1/",
            "wss://127.0.0.1:1/".into_client_request().unwrap(),
        )
        .await
        .expect_err("闭端口必须报错");
        assert!(!error.message.is_empty());
    }
}
