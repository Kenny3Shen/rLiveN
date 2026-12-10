use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use rlive_live::error::{AppError, AppResult};

/// 手动弹幕发送的进程内房间级冷却，每个平台使用一个实例。
pub struct DanmakuSendLimiter {
    pub site: &'static str,
    pub label: &'static str,
    pub normalize: fn(&str) -> AppResult<String>,
    sent_at: Mutex<HashMap<String, Instant>>,
}

impl DanmakuSendLimiter {
    const COOLDOWN: Duration = Duration::from_secs(3);

    pub fn new(
        site: &'static str,
        label: &'static str,
        normalize: fn(&str) -> AppResult<String>,
    ) -> Self {
        Self {
            site,
            label,
            normalize,
            sent_at: Mutex::new(HashMap::new()),
        }
    }

    /// 发送失败或结果不明仍占用冷却；调用方不得自动重试。
    pub fn reserve(&self, room_id: &str) -> AppResult<()> {
        let mut sent_at = self
            .sent_at
            .lock()
            .map_err(|_| AppError::new("send_limiter_lock", "发送状态暂不可用"))?;
        let now = Instant::now();
        sent_at.retain(|_, sent| now.duration_since(*sent) < Duration::from_secs(90));
        if let Some(previous) = sent_at.get(room_id) {
            let elapsed = now.duration_since(*previous);
            if elapsed < Self::COOLDOWN {
                let remaining = (Self::COOLDOWN - elapsed).as_secs().max(1);
                return Err(AppError::new(
                    format!("{}_send_cooldown", self.site),
                    format!("发送过快，请在约 {remaining} 秒后再试"),
                )
                .with_site(self.site)
                .retryable());
            }
        }
        sent_at.insert(room_id.to_owned(), now);
        Ok(())
    }
}

/// B 站和斗鱼共用纯数字房间号规则；先校验再占用冷却。
pub fn validate_and_reserve_send(
    limiter: &DanmakuSendLimiter,
    room_id: &str,
    message: &str,
) -> AppResult<(String, String)> {
    let room_id = room_id.trim();
    if room_id.is_empty()
        || room_id.len() > 32
        || !room_id.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(AppError::new(
            format!("{}_send_invalid_room", limiter.site),
            format!("{}直播间号无效", limiter.label),
        )
        .with_site(limiter.site));
    }
    let message = (limiter.normalize)(message)?;
    limiter.reserve(room_id)?;
    Ok((room_id.to_owned(), message))
}

pub fn validate_huya_send_room(room_id: &str) -> AppResult<String> {
    let room_id = room_id.trim();
    if room_id.is_empty()
        || room_id.len() > 64
        || !room_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return Err(AppError::new("huya_send_invalid_room", "虎牙直播间号无效").with_site("huya"));
    }
    Ok(room_id.to_owned())
}

/// 虎牙需要先拿到房间信令参数，再占用发送冷却。
pub fn validate_and_reserve_huya_send(
    limiter: &DanmakuSendLimiter,
    room_id: &str,
    message: &str,
) -> AppResult<(String, String)> {
    let room_id = validate_huya_send_room(room_id)?;
    let message = (limiter.normalize)(message)?;
    limiter.reserve(&room_id)?;
    Ok((room_id, message))
}
