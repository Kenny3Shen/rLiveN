//! 直播弹幕协议与虎牙账号信令的共享实现。
//!
//! Bilibili 使用 WebSocket JSON 帧，斗鱼使用 STT，虎牙使用 TARS 推送，AcFun
//! 使用 protobuf/AES 帧，Twitch 使用匿名 IRC，YouTube 使用网页聊天轮询。
//! 匿名入口不读取账号 Cookie；Bilibili 的旧宿主兼容入口保留其房间详情携带的
//! 会话 Cookie。宿主通过 [`ChatUpdate`] 接收连接状态与事件。

pub mod acfun;
pub mod bilibili;
pub mod bilibili_send;
pub mod douyin;
pub mod douyin_sign;
pub mod douyu;
pub mod douyu_send;
pub mod huya;
pub mod huya_account;
pub mod message_id_cache;
pub mod proto;
pub mod proxy;
pub mod reconnect;
pub mod send_limiter;
pub mod tars;
pub mod twitch;
pub mod youtube;

use rlive_live::models::live::{DanmakuEvent, DanmakuKind};

/// 一次弹幕会话向宿主报告的更新。
#[derive(Debug, Clone)]
pub enum ChatUpdate {
    /// 连接已收到服务端确认。确认条件由平台协议决定，不代表已有文字消息。
    Connected,
    /// 共享重连策略已安排下一次尝试；原有提示文案仍通过 `Event` 送达。
    Reconnecting,
    /// 平台聊天消息或旧宿主使用的系统提示。系统提示保持原有文案与顺序。
    Event(DanmakuEvent),
    /// 需要与宿主写入确认共享去重的平台消息。`message_id` 仅用于本地去重，
    /// 不进入前端事件负载。
    EventWithId {
        message_id: Option<String>,
        event: DanmakuEvent,
    },
}

pub(crate) fn emit_event<F>(events: &F, event: DanmakuEvent)
where
    F: Fn(ChatUpdate) + ?Sized,
{
    events(ChatUpdate::Event(event));
}

pub(crate) fn emit_system<F>(events: &F, content: impl Into<String>)
where
    F: Fn(ChatUpdate) + ?Sized,
{
    emit_event(
        events,
        DanmakuEvent {
            kind: DanmakuKind::System,
            user: "system".into(),
            is_self: false,
            user_id: None,
            content: content.into(),
            color: None,
            spans: None,
            super_chat: None,
            ts: chrono::Utc::now().timestamp_millis(),
        },
    );
}

pub(crate) fn emit_event_with_id<F>(events: &F, message_id: Option<String>, event: DanmakuEvent)
where
    F: Fn(ChatUpdate) + ?Sized,
{
    events(ChatUpdate::EventWithId { message_id, event });
}
