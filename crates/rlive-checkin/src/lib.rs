//! 斗鱼每日签到协议、状态持久化与调度规则。
//!
//! 本 crate 负责账号隔离、北京时间日期边界和重试策略；NSH 扩展负责定时器、
//! 事件和把错误映射到自己的 IPC 错误类型。

mod domain;
mod error;
mod protocol;

pub use domain::{
    CheckinAction, CheckinAttempt, CheckinSchedule, CheckinStatus, DouyuCheckinState,
    FIRST_RETRY_DELAY, MAX_DAILY_ATTEMPTS, MAX_ENABLED_WAIT, MIDNIGHT_SETTLE_DELAY,
    SECOND_RETRY_DELAY, STATE_KEY, account_changed, checkin_failure_message, load_state,
    record_result, reset_auth_failure, schedule, set_enabled, stored_cookie,
};
pub use error::{DouyuCheckinError, Result};
pub use protocol::{DailyCheckinOutcome, daily_checkin, daily_checkin_account_id};
