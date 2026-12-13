use std::collections::VecDeque;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use nsh_core::prelude::*;
use rlive_account::DanmakuIdentity;
use rlive_danmaku::message_id_cache::MessageIdCache;
use rlive_danmaku::{ChatUpdate, acfun, bilibili, douyin, douyu, huya, twitch, youtube};
use rlive_live::error::{AppError, AppResult};
use rlive_live::models::live::{
    DanmakuContentSpan, DanmakuEvent, DanmakuKind, SiteId, SuperChatInfo,
};
use rlive_live::sites::{
    acfun::parse_room_id as parse_acfun_room_id, huya::HuyaSite, traits::LiveSite,
};
use rlive_settings::proxy::ProxyRoute;
use tokio::sync::oneshot;

use crate::account::configured_site_session;

const MAX_RECENT_MESSAGES: usize = 100;
const MAX_TEXT_CHARS: usize = 2_000;
const MAX_CHAT_SPANS: usize = 32;
const MAX_CHAT_IMAGE_URL_BYTES: usize = 2_048;

static CURRENT: LazyLock<Mutex<Option<ActiveChat>>> = LazyLock::new(|| Mutex::new(None));
static NEXT_SESSION: AtomicU64 = AtomicU64::new(1);

/// 一条经过校验的弹幕文字或图片片段。
///
/// 每个片段只带一个非空字段：文字片段使用 `text`，图片片段使用 `imageUrl`。
#[derive(Clone, Debug, JsObject)]
pub struct LiveChatSpan {
    pub text: Option<String>,
    pub image_url: Option<String>,
}

/// 平台 Super Chat 事件携带的可选展示元数据。
///
/// 不包含账号、头像或协议原始字段；所有值均来自共享解码器已校验的模型。
#[derive(Clone, Debug, JsObject)]
pub struct LiveSuperChatInfo {
    pub id: Option<String>,
    pub price: Option<f64>,
    pub background_color: Option<String>,
    pub background_bottom_color: Option<String>,
    /// 高亮时长，单位为秒。
    pub duration: Option<u32>,
}

impl From<SuperChatInfo> for LiveSuperChatInfo {
    fn from(info: SuperChatInfo) -> Self {
        Self {
            id: info.id,
            price: info.price,
            background_color: info.background_color,
            background_bottom_color: info.background_bottom_color,
            duration: info.duration,
        }
    }
}

/// 一条只读聊天消息。
#[derive(Clone, Debug, JsObject)]
pub struct LiveChatMessage {
    /// 当前会话内单调递增的消息序号。
    pub id: u64,
    /// `chat`、`gift` 或 `super_chat`，供本地过滤使用。
    pub kind: String,
    pub user_name: String,
    pub text: String,
    /// 平台提供的合法 CSS 十六进制文字色；未提供或格式不安全时省略。
    pub color: Option<String>,
    /// 仅当消息含图片且片段负载通过边界校验时提供。
    pub spans: Option<Vec<LiveChatSpan>>,
    /// 仅 `super_chat` 消息携带平台已校验的展示元数据。
    pub super_chat: Option<LiveSuperChatInfo>,
    /// 是否为当前本机登录账号发出的消息。
    pub is_self: bool,
    /// 共享弹幕事件的 Unix 毫秒时间戳。
    pub ts: i64,
}

/// 当前会话状态和自上次轮询以来的新消息。
#[derive(Debug, JsObject)]
pub struct LiveChatBatch {
    /// `connecting`、`connected`、`reconnecting` 或 `closed`。
    pub state: String,
    pub error: Option<String>,
    pub messages: Vec<LiveChatMessage>,
}

/// 直播间的只读聊天。
#[module]
pub struct LiveChat;

#[module]
impl LiveChat {
    /// 启动一个只读聊天会话并返回会话标识。
    ///
    /// `room_id` 是进房返回的弹幕标识：B 站、抖音为内部正式房号，斗鱼、虎牙、
    /// AcFun 为公开房号，Twitch 为频道 login，YouTube 为当场直播的视频 ID。
    /// `public_room_id` 仅供抖音读取官方房间页的会话标识。B 站和抖音可使用本机
    /// Web 账号。斗鱼和虎牙仅在本机识别本人消息，接收连接保持匿名。
    pub async fn start(
        site_id: String,
        room_id: String,
        public_room_id: Option<String>,
    ) -> Result<String, String> {
        let site_id = site_id.trim().to_ascii_lowercase();
        if !matches!(
            site_id.as_str(),
            "acfun" | "bilibili" | "douyin" | "douyu" | "huya" | "twitch" | "youtube"
        ) {
            return Err("live_chat_unsupported_site: 该平台尚未接入只读弹幕".into());
        }
        let room_id = room_id.trim().to_owned();
        if room_id.is_empty() {
            return Err("live_chat_missing_room: 聊天房间标识不能为空".into());
        }

        let sequence = NEXT_SESSION.fetch_add(1, Ordering::Relaxed);
        let session_id = next_session_id(sequence);
        let account_site = match site_id.as_str() {
            "bilibili" => Some(SiteId::Bilibili),
            "douyin" => Some(SiteId::Douyin),
            "douyu" => Some(SiteId::Douyu),
            "huya" => Some(SiteId::Huya),
            _ => None,
        };
        let douyin_public_room_id = if site_id == "douyin" {
            public_room_id.as_deref().map(str::trim).map(str::to_owned)
        } else {
            None
        };
        let (settings, cookie) = configured_site_session(account_site).await?;
        let state = Arc::new(Mutex::new(ChatState::default()));
        let (cancel, cancelled) = oneshot::channel();
        let task = prepare_chat(
            &site_id,
            &room_id,
            public_room_id,
            settings.proxy_route(),
            cookie,
            state.clone(),
            cancelled,
        )?;

        let previous = {
            let mut current = lock(&CURRENT);
            if NEXT_SESSION.load(Ordering::Relaxed) != sequence.wrapping_add(1) {
                return Ok(session_id);
            }
            current.replace(ActiveChat {
                id: session_id.clone(),
                douyin_public_room_id,
                state: state.clone(),
                cancel: Some(cancel),
            })
        };
        if let Some(mut previous) = previous {
            if let Some(cancel) = previous.cancel.take() {
                let _ = cancel.send(());
            }
        }

        if let Err(error) =
            crate::network::spawn_network(task).map_err(|_| "聊天任务启动失败".to_owned())
        {
            let removed = {
                let mut current = lock(&CURRENT);
                if current.as_ref().is_some_and(|chat| chat.id == session_id) {
                    current.take()
                } else {
                    None
                }
            };
            if let Some(mut removed) = removed {
                if let Some(cancel) = removed.cancel.take() {
                    let _ = cancel.send(());
                }
            }
            lock(&state).status = ChatStatus::Closed;
            return Err(error);
        }

        Ok(session_id)
    }

    /// 返回状态与消息 id 大于 `after` 的消息。
    ///
    /// 会话不存在、已停止或已被新会话替换时返回 `closed`。消息只保留最近
    /// 100 条；单次轮询也最多返回其中 100 条。轮询落后于该窗口时只能取回
    /// 仍在缓冲区内且 id 更大的消息。
    pub fn poll(session_id: String, after: u64) -> LiveChatBatch {
        let state = {
            let current = lock(&CURRENT);
            current
                .as_ref()
                .filter(|chat| chat.id == session_id.trim())
                .map(|chat| chat.state.clone())
        };
        let Some(state) = state else {
            return closed_batch();
        };
        let state = lock(&state);
        LiveChatBatch {
            state: state.status.as_str().to_owned(),
            error: state.error.clone(),
            messages: messages_after(&state, after),
        }
    }

    /// 停止指定的聊天会话；旧会话标识不会影响后来启动的会话。
    pub fn stop(session_id: String) {
        let stopped = {
            let mut current = lock(&CURRENT);
            if current
                .as_ref()
                .is_some_and(|chat| chat.id == session_id.trim())
            {
                current.take()
            } else {
                None
            }
        };
        if let Some(mut stopped) = stopped {
            if let Some(cancel) = stopped.cancel.take() {
                let _ = cancel.send(());
            }
            lock(&stopped.state).status = ChatStatus::Closed;
        }
    }
}

struct ActiveChat {
    id: String,
    douyin_public_room_id: Option<String>,
    state: Arc<Mutex<ChatState>>,
    cancel: Option<oneshot::Sender<()>>,
}

pub(crate) struct DouyinSendGuard(String);

pub(crate) fn douyin_send_guard(room_id: &str) -> Option<DouyinSendGuard> {
    lock(&CURRENT)
        .as_ref()
        .filter(|chat| chat.douyin_public_room_id.as_deref() == Some(room_id))
        .map(|chat| DouyinSendGuard(chat.id.clone()))
}

pub(crate) fn apply_douyin_send_confirmation(
    guard: DouyinSendGuard,
    message_id: &str,
    event: DanmakuEvent,
) {
    if let Some(chat) = lock(&CURRENT).as_ref() {
        chat.apply_confirmation(guard, message_id, event);
    }
}

impl ActiveChat {
    fn apply_confirmation(&self, guard: DouyinSendGuard, message_id: &str, event: DanmakuEvent) {
        if self.id == guard.0 {
            let mut event = event;
            event.is_self = true;
            push_event(&self.state, event, Some(message_id));
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum ChatStatus {
    #[default]
    Connecting,
    Connected,
    Reconnecting,
    Closed,
}

impl ChatStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Connecting => "connecting",
            Self::Connected => "connected",
            Self::Reconnecting => "reconnecting",
            Self::Closed => "closed",
        }
    }
}

#[derive(Debug, Default)]
struct ChatState {
    status: ChatStatus,
    error: Option<String>,
    next_id: u64,
    messages: VecDeque<LiveChatMessage>,
    message_ids: MessageIdCache,
}

type ChatTask = Pin<Box<dyn Future<Output = AppResult<()>> + Send>>;

fn prepare_chat(
    site_id: &str,
    room_id: &str,
    public_room_id: Option<String>,
    route: ProxyRoute,
    cookie: Option<String>,
    state: Arc<Mutex<ChatState>>,
    cancelled: oneshot::Receiver<()>,
) -> Result<impl Future<Output = ()> + Send + 'static, String> {
    let identity = cookie.as_deref().and_then(|cookie| {
        SiteId::from_str_loose(site_id).map(|site| DanmakuIdentity::from_cookie(&site, cookie))
    });
    let event_state = state.clone();
    let events = move |update| apply_update(&event_state, identity.as_ref(), update);
    let connection_cookie = cookie.filter(|_| matches!(site_id, "bilibili" | "douyin"));
    let task = room_chat_task(
        site_id,
        room_id,
        public_room_id,
        route,
        connection_cookie,
        events,
    )?;
    Ok(async move {
        let _closed = CloseOnDrop(state.clone());
        tokio::select! {
            biased;
            _ = cancelled => {}
            result = task => {
                if let Err(error) = result {
                    let message = match error.code.as_str() {
                        "bilibili_danmaku_rejected" => Some("B 站拒绝了游客弹幕连接，请稍后重试。"),
                        "bilibili_danmaku_unavailable" => Some("无法连接 B 站公开弹幕，请检查网络或代理后重试。"),
                        "douyin_danmaku_rejected" => Some("抖音拒绝了游客弹幕连接，请稍后重试。"),
                        "douyin_danmaku_unavailable" => Some("无法连接抖音公开弹幕，请检查网络或代理后重试。"),
                        "bilibili_danmaku_account_login_required"
                        | "bilibili_danmaku_account_rejected"
                        | "bilibili_danmaku_account_unavailable"
                        | "douyin_danmaku_account_login_required"
                        | "douyin_danmaku_account_rejected"
                        | "douyin_danmaku_account_unavailable" => Some(error.message.as_str()),
                        _ => None,
                    };
                    if let Some(message) = message {
                        lock(&state).error = Some(message.to_owned());
                    }
                }
            }
        }
    })
}

pub(crate) fn room_chat_task(
    site_id: &str,
    room_id: &str,
    public_room_id: Option<String>,
    route: ProxyRoute,
    cookie: Option<String>,
    events: impl Fn(ChatUpdate) + Send + Sync + 'static,
) -> Result<ChatTask, String> {
    let raw = serde_json::Value::Null;
    let task: ChatTask = match site_id {
        "acfun" => {
            let room_id =
                parse_acfun_room_id(room_id).ok_or("live_chat_bad_room: 无效的 AcFun 房号")?;
            Box::pin(async move { acfun::run_room(events, &room_id, route).await })
        }
        "bilibili" => {
            let room_id =
                parse_bilibili_room_id(room_id).ok_or("live_chat_bad_room: 无效的 B 站直播房号")?;
            Box::pin(bilibili::run_room(events, room_id, route, cookie))
        }
        "douyu" => {
            let args = douyu::args_from_raw(room_id, &raw).map_err(|error| error.to_string())?;
            Box::pin(douyu::run_loop(events, args, route))
        }
        "douyin" => {
            if !douyin::is_internal_room_id(room_id) {
                return Err("live_chat_bad_room: 抖音弹幕需要内部正式房号".into());
            }
            Box::pin(douyin::run_room(
                events,
                room_id.to_owned(),
                public_room_id,
                route,
                cookie,
            ))
        }
        "huya" if is_huya_room_id(room_id) => Box::pin(run_huya(events, room_id.to_owned(), route)),
        "huya" => return Err("live_chat_bad_room: 无效的虎牙房号".into()),
        "twitch" => {
            let args = twitch::args_from_raw(room_id, &raw).map_err(|error| error.to_string())?;
            Box::pin(twitch::run_loop(events, args, route))
        }
        "youtube" => {
            let args = youtube::args_from_raw(room_id, &raw).map_err(|error| error.to_string())?;
            Box::pin(youtube::run_loop(events, args, route))
        }
        _ => return Err("live_chat_unsupported_site: 该平台尚未接入只读弹幕".into()),
    };
    Ok(task)
}

pub(crate) fn parse_bilibili_room_id(room_id: &str) -> Option<i64> {
    room_id.parse::<i64>().ok().filter(|id| *id > 0)
}

pub(crate) fn is_huya_room_id(room_id: &str) -> bool {
    (1..=64).contains(&room_id.len())
        && room_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

async fn run_huya(
    events: impl Fn(ChatUpdate) + Send + Sync,
    room_id: String,
    route: ProxyRoute,
) -> AppResult<()> {
    let site = HuyaSite::new(crate::client_for_route(&route)?, String::new());
    let detail = site.get_room_detail(&room_id).await?;
    if !detail.status {
        return Err(AppError::new("danmaku_offline", "虎牙直播间未开播").with_site("huya"));
    }
    let args = huya::args_from_raw(&detail.raw)?;
    huya::run_loop(events, args, route).await
}

struct CloseOnDrop(Arc<Mutex<ChatState>>);

impl Drop for CloseOnDrop {
    fn drop(&mut self) {
        lock(&self.0).status = ChatStatus::Closed;
    }
}

fn apply_update(state: &Mutex<ChatState>, identity: Option<&DanmakuIdentity>, update: ChatUpdate) {
    let (mut event, message_id) = match update {
        ChatUpdate::Connected => return lock(state).status = ChatStatus::Connected,
        ChatUpdate::Reconnecting => return lock(state).status = ChatStatus::Reconnecting,
        ChatUpdate::Event(event) => (event, None),
        ChatUpdate::EventWithId { message_id, event } => (event, message_id),
    };
    if let Some(identity) = identity {
        identity.mark(&mut event);
    }
    push_event(state, event, message_id.as_deref());
}

fn push_event(state: &Mutex<ChatState>, event: DanmakuEvent, message_id: Option<&str>) {
    let kind = match event.kind {
        DanmakuKind::Chat => "chat",
        DanmakuKind::Gift => "gift",
        DanmakuKind::SuperChat => "super_chat",
        _ => return,
    };
    let super_chat = if kind == "super_chat" {
        event.super_chat.map(LiveSuperChatInfo::from)
    } else {
        None
    };
    let text = normalize_text(&event.content, MAX_TEXT_CHARS);
    if text.is_empty() {
        return;
    }
    let spans = normalize_chat_spans(event.spans.as_deref());
    let mut state = lock(state);
    if let Some(message_id) = message_id {
        if state.message_ids.contains(message_id) {
            return;
        }
        state.message_ids.remember(message_id);
    }
    let id = state.next_id.saturating_add(1);
    state.next_id = id;
    if state.messages.len() >= MAX_RECENT_MESSAGES {
        state.messages.pop_front();
    }
    state.messages.push_back(LiveChatMessage {
        id,
        kind: kind.to_owned(),
        user_name: event.user.trim().to_owned(),
        text,
        color: safe_chat_color(event.color),
        spans,
        super_chat,
        is_self: event.is_self,
        ts: event.ts,
    });
}

fn safe_chat_color(value: Option<String>) -> Option<String> {
    let value = value?;
    let value = value.trim();
    let hex = value.strip_prefix('#')?;
    if !matches!(hex.len(), 3 | 4 | 6 | 8) || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    Some(format!("#{hex}"))
}

fn flush_chat_span_text(output: &mut Vec<LiveChatSpan>, text: &mut String) {
    if text.is_empty() {
        return;
    }
    if let Some(previous) = output.last_mut()
        && previous.image_url.is_none()
        && let Some(existing) = previous.text.as_mut()
    {
        existing.push_str(text);
        text.clear();
        return;
    }
    output.push(LiveChatSpan {
        text: Some(std::mem::take(text)),
        image_url: None,
    });
}

fn normalize_chat_span_image_url(value: &str) -> Option<String> {
    let value = value.trim();
    if value.is_empty()
        || value.len() > MAX_CHAT_IMAGE_URL_BYTES
        || value.chars().any(char::is_control)
    {
        return None;
    }
    crate::images::safe_image_url(value).map(Into::into)
}

fn push_chat_span_char(text: &mut String, chars: &mut usize, character: char) -> Option<()> {
    if *chars >= MAX_TEXT_CHARS {
        return None;
    }
    text.push(character);
    *chars += 1;
    Some(())
}

fn normalize_chat_spans(spans: Option<&[DanmakuContentSpan]>) -> Option<Vec<LiveChatSpan>> {
    let spans = spans?;
    if spans.is_empty() || spans.len() > MAX_CHAT_SPANS {
        return None;
    }

    let mut output = Vec::with_capacity(spans.len());
    let mut text = String::new();
    let mut chars = 0;
    let mut images = 0;
    let mut pending_space = false;

    for span in spans {
        match span {
            DanmakuContentSpan::Text { text: chunk } => {
                for character in chunk.chars() {
                    if character.is_whitespace() || character.is_control() {
                        pending_space = !output.is_empty() || !text.is_empty();
                        continue;
                    }
                    if pending_space {
                        push_chat_span_char(&mut text, &mut chars, ' ')?;
                        pending_space = false;
                    }
                    push_chat_span_char(&mut text, &mut chars, character)?;
                }
            }
            DanmakuContentSpan::Image { image_url, .. } => {
                let image_url = normalize_chat_span_image_url(image_url)?;
                if pending_space && (!output.is_empty() || !text.is_empty()) {
                    push_chat_span_char(&mut text, &mut chars, ' ')?;
                }
                pending_space = false;
                flush_chat_span_text(&mut output, &mut text);
                images += 1;
                output.push(LiveChatSpan {
                    text: None,
                    image_url: Some(image_url),
                });
            }
        }
    }
    flush_chat_span_text(&mut output, &mut text);
    (images > 0).then_some(output)
}

fn messages_after(state: &ChatState, after: u64) -> Vec<LiveChatMessage> {
    state
        .messages
        .iter()
        .filter(|message| message.id > after)
        .take(MAX_RECENT_MESSAGES)
        .cloned()
        .collect()
}

fn normalize_text(value: &str, limit: usize) -> String {
    let mut output = String::with_capacity(value.len().min(limit.saturating_mul(4)));
    let mut chars = 0;
    let mut pending_space = false;
    for character in value.chars() {
        if chars >= limit {
            break;
        }
        if character.is_whitespace() || character.is_control() {
            pending_space = !output.is_empty();
            continue;
        }
        if pending_space && chars < limit {
            output.push(' ');
            chars += 1;
            pending_space = false;
        }
        if chars >= limit {
            break;
        }
        output.push(character);
        chars += 1;
    }
    output.trim_end().to_owned()
}

fn closed_batch() -> LiveChatBatch {
    LiveChatBatch {
        state: ChatStatus::Closed.as_str().to_owned(),
        error: None,
        messages: Vec::new(),
    }
}

fn next_session_id(sequence: u64) -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or_default();
    format!("live-chat-{millis}-{sequence}")
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rlive_live::models::live::DanmakuContentSpan;

    #[test]
    fn douyin_confirmation_is_fenced_and_deduplicated_against_the_socket() {
        let chat = ActiveChat {
            id: "current".into(),
            douyin_public_room_id: Some("123".into()),
            state: Arc::new(Mutex::new(ChatState::default())),
            cancel: None,
        };
        let event = chat_event("发言者", None, "确认回执");
        chat.apply_confirmation(DouyinSendGuard("previous".into()), "41", event.clone());
        chat.apply_confirmation(DouyinSendGuard("current".into()), "42", event.clone());
        apply_update(
            &chat.state,
            None,
            ChatUpdate::EventWithId {
                message_id: Some("42".into()),
                event,
            },
        );
        let state = lock(&chat.state);
        assert_eq!(state.messages.len(), 1);
        assert_eq!(state.messages[0].text, "确认回执");
        assert!(state.messages[0].is_self);
        assert!(!state.message_ids.contains("41"));
    }

    fn chat_event(user: &str, user_id: Option<&str>, content: &str) -> DanmakuEvent {
        DanmakuEvent {
            kind: DanmakuKind::Chat,
            user: user.into(),
            is_self: false,
            user_id: user_id.map(str::to_owned),
            content: content.into(),
            color: None,
            spans: None,
            super_chat: None,
            ts: 0,
        }
    }

    #[test]
    fn identity_marks_both_chat_update_variants() {
        let identity = DanmakuIdentity::from_cookie(&SiteId::Bilibili, "DedeUserID=42");
        let state = Mutex::new(ChatState::default());

        apply_update(
            &state,
            Some(&identity),
            ChatUpdate::Event(chat_event("别人", Some("99"), "本人回显")),
        );
        apply_update(
            &state,
            Some(&identity),
            ChatUpdate::Event(chat_event("本人", Some("42"), "本人回显")),
        );
        apply_update(
            &state,
            Some(&identity),
            ChatUpdate::EventWithId {
                message_id: Some("message-1".into()),
                event: chat_event("本人", Some("42"), "本人回显"),
            },
        );

        let messages = messages_after(&lock(&state), 0);
        assert_eq!(messages.len(), 3);
        assert!(!messages[0].is_self);
        assert!(messages[1].is_self);
        assert!(messages[2].is_self);
    }

    #[test]
    fn first_message_is_visible_after_zero() {
        let state = Mutex::new(ChatState::default());
        push_event(
            &state,
            DanmakuEvent {
                kind: DanmakuKind::Chat,
                user: "观众甲".into(),
                is_self: false,
                user_id: None,
                content: "第一条".into(),
                color: Some("#1E90FF".into()),
                spans: None,
                super_chat: None,
                ts: 1_800_000_000_000,
            },
            None,
        );

        let messages = messages_after(&lock(&state), 0);
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].id, 1);
        assert_eq!(messages[0].kind, "chat");
        assert_eq!(messages[0].user_name, "观众甲");
        assert_eq!(messages[0].text, "第一条");
        assert_eq!(messages[0].color.as_deref(), Some("#1E90FF"));
        assert!(messages[0].spans.is_none());
        assert_eq!(messages[0].ts, 1_800_000_000_000);
    }

    #[test]
    fn chat_color_is_limited_to_css_hex_values() {
        for (input, expected) in [
            (Some(" #abc ".into()), Some("#abc")),
            (Some("#ABCDEF".into()), Some("#ABCDEF")),
            (Some("#11223344".into()), Some("#11223344")),
            (Some("red".into()), None),
            (Some("#12".into()), None),
            (Some("#GGGGGG".into()), None),
            (Some("#ffffff;display:none".into()), None),
            (None, None),
        ] {
            assert_eq!(safe_chat_color(input).as_deref(), expected);
        }
    }

    #[test]
    fn super_chat_metadata_is_exposed_only_for_super_chat_messages() {
        let state = Mutex::new(ChatState::default());
        let info = SuperChatInfo {
            id: Some("sc-42".into()),
            price: Some(30.0),
            background_color: Some("#2A60B2".into()),
            background_bottom_color: Some("#1D4A92".into()),
            duration: Some(60),
        };
        push_event(
            &state,
            DanmakuEvent {
                kind: DanmakuKind::SuperChat,
                user: "观众丙".into(),
                is_self: false,
                user_id: Some("private-user-id".into()),
                content: "辛苦了".into(),
                color: None,
                spans: None,
                super_chat: Some(info.clone()),
                ts: 1_800_000_000_002,
            },
            None,
        );
        push_event(
            &state,
            DanmakuEvent {
                kind: DanmakuKind::Chat,
                user: "观众丁".into(),
                is_self: false,
                user_id: None,
                content: "普通消息".into(),
                color: None,
                spans: None,
                super_chat: Some(info),
                ts: 1_800_000_000_003,
            },
            None,
        );

        let messages = messages_after(&lock(&state), 0);
        let super_chat = messages[0].super_chat.as_ref().unwrap();
        assert_eq!(super_chat.id.as_deref(), Some("sc-42"));
        assert_eq!(super_chat.price, Some(30.0));
        assert_eq!(super_chat.background_color.as_deref(), Some("#2A60B2"));
        assert_eq!(
            super_chat.background_bottom_color.as_deref(),
            Some("#1D4A92")
        );
        assert_eq!(super_chat.duration, Some(60));
        assert!(messages[1].super_chat.is_none());
    }

    #[test]
    fn rich_spans_keep_ordered_images_spacing_and_plain_text() {
        let state = Mutex::new(ChatState::default());
        push_event(
            &state,
            DanmakuEvent {
                kind: DanmakuKind::Chat,
                user: "观众乙".into(),
                is_self: false,
                user_id: None,
                content: "前 [doge] [doge] 后".into(),
                color: None,
                spans: Some(vec![
                    DanmakuContentSpan::Text {
                        text: " \t前 ".into(),
                    },
                    DanmakuContentSpan::Image {
                        image_url: "https://i0.hdslb.com/bfs/emote/doge.png".into(),
                        large: false,
                    },
                    DanmakuContentSpan::Text { text: " ".into() },
                    DanmakuContentSpan::Image {
                        image_url: "https://i0.hdslb.com/bfs/emote/heart.png".into(),
                        large: false,
                    },
                    DanmakuContentSpan::Text {
                        text: " 后 \n".into(),
                    },
                ]),
                super_chat: None,
                ts: 1_800_000_000_001,
            },
            None,
        );

        let messages = messages_after(&lock(&state), 0);
        assert_eq!(messages[0].text, "前 [doge] [doge] 后");
        let spans = messages[0].spans.as_ref().unwrap();
        assert_eq!(spans.len(), 5);
        assert_eq!(spans[0].text.as_deref(), Some("前 "));
        assert_eq!(
            spans[1].image_url.as_deref(),
            Some("https://i0.hdslb.com/bfs/emote/doge.png")
        );
        assert_eq!(spans[2].text.as_deref(), Some(" "));
        assert_eq!(
            spans[3].image_url.as_deref(),
            Some("https://i0.hdslb.com/bfs/emote/heart.png")
        );
        assert_eq!(spans[4].text.as_deref(), Some(" 后"));
    }

    #[test]
    fn rich_spans_require_images_and_safe_bounded_payloads() {
        let text_only = vec![DanmakuContentSpan::Text {
            text: "只有文字".into(),
        }];
        assert!(normalize_chat_spans(Some(&text_only)).is_none());

        for image_url in [
            "https://evil.example/doge.png",
            "https://i0.hdslb.com@evil.example/doge.png",
            "https://i0.hdslb.com:444/doge.png",
        ] {
            let spans = vec![DanmakuContentSpan::Image {
                image_url: image_url.into(),
                large: false,
            }];
            assert!(normalize_chat_spans(Some(&spans)).is_none(), "{image_url}");
        }

        let mut too_many = Vec::new();
        for _ in 0..=MAX_CHAT_SPANS {
            too_many.push(DanmakuContentSpan::Text { text: "x".into() });
        }
        assert!(normalize_chat_spans(Some(&too_many)).is_none());
    }

    #[test]
    fn rich_spans_reject_text_over_the_character_budget() {
        let long = format!("\u{0}\t{}  ", "a".repeat(MAX_TEXT_CHARS + 20));
        let spans = vec![
            DanmakuContentSpan::Image {
                image_url: "https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0".into(),
                large: false,
            },
            DanmakuContentSpan::Text { text: long },
        ];
        assert!(normalize_chat_spans(Some(&spans)).is_none());
    }
}
