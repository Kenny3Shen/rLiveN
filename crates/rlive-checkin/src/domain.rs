use std::collections::HashMap;
use std::fmt;
use std::time::Duration;

use chrono::{DateTime, FixedOffset, TimeZone, Timelike, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::{DailyCheckinOutcome, DouyuCheckinError, Result};

const DOUYU_SITE_ID: &str = "douyu";

/// `settings_kv` 中按斗鱼账号保存签到状态的键。
pub const STATE_KEY: &str = "douyu_checkin_accounts";
/// 每个账号每个北京时间自然日最多尝试次数。
pub const MAX_DAILY_ATTEMPTS: u32 = 3;
/// 第一次可重试失败后等待 15 分钟。
pub const FIRST_RETRY_DELAY: Duration = Duration::from_secs(15 * 60);
/// 第二次可重试失败后等待 60 分钟。
pub const SECOND_RETRY_DELAY: Duration = Duration::from_secs(60 * 60);
/// 午夜后等待 5 秒，避开服务端自然日切换。
pub const MIDNIGHT_SETTLE_DELAY: Duration = Duration::from_secs(5);
/// 启用期间最长休眠 5 分钟，以便系统睡眠恢复后尽快重新核对。
pub const MAX_ENABLED_WAIT: Duration = Duration::from_secs(5 * 60);

/// 前端设置页使用的签到摘要。日期按北京时间计算，Cookie 与上游原始响应
/// 都不会跨越 IPC 边界。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DouyuCheckinState {
    pub enabled: bool,
    pub has_cookie: bool,
    pub last_success_date: Option<String>,
    pub last_attempt_date: Option<String>,
    pub last_status: Option<CheckinStatus>,
    pub last_message: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckinStatus {
    Success,
    Already,
    Failed,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct StoredAccountState {
    enabled: bool,
    last_success_date: Option<String>,
    last_attempt_date: Option<String>,
    last_status: Option<CheckinStatus>,
    last_message: Option<String>,
    attempt_count: u32,
    last_attempt_at_ms: Option<i64>,
    auth_rejected: bool,
}

struct AccountSnapshot {
    cookie: String,
    account_key: Option<String>,
    has_cookie: bool,
    stored: StoredAccountState,
}

/// 一次调度评估得到的状态快照和下一步动作。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckinSchedule {
    pub state: DouyuCheckinState,
    pub action: CheckinAction,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CheckinAction {
    Attempt(CheckinAttempt),
    Wait(Duration),
}

/// 宿主应立即执行的签到尝试。
///
/// `cookie` 包含账号凭据，公开它是因为宿主需要发起请求，但 `Debug` 会隐藏。
#[derive(Clone, PartialEq, Eq)]
pub struct CheckinAttempt {
    pub cookie: String,
    pub account_key: String,
    pub attempt_date: String,
    pub attempt_started_ms: i64,
}

impl fmt::Debug for CheckinAttempt {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("CheckinAttempt")
            .field("cookie", &"<redacted>")
            .field("account_key", &self.account_key)
            .field("attempt_date", &self.attempt_date)
            .field("attempt_started_ms", &self.attempt_started_ms)
            .finish()
    }
}

/// 读取当前斗鱼账号的签到摘要。
pub fn load_state(conn: &Connection) -> Result<DouyuCheckinState> {
    load_state_from_conn(conn)
}

/// 读取当前保存的斗鱼 Cookie；未设置时返回空字符串。
pub fn stored_cookie(conn: &Connection) -> Result<String> {
    load_cookie(conn)
}

/// 按账号保存自动签到开关。
///
/// 没有完整签到凭据时不能开启；关闭操作在没有账号标识时只返回当前摘要。
pub fn set_enabled(conn: &Connection, enabled: bool) -> Result<DouyuCheckinState> {
    let mut snapshot = load_account_snapshot(conn)?;
    let today = today_beijing();
    if enabled && (!snapshot.has_cookie || snapshot.account_key.is_none()) {
        return Err(DouyuCheckinError::new(
            "douyu_checkin_login_required",
            "登录凭据不完整，请重新扫码登录或粘贴完整 Cookie 后再开启自动签到",
        ));
    }

    let Some(account_key) = snapshot.account_key.as_deref() else {
        return Ok(state_from_snapshot(&snapshot, &today));
    };
    if snapshot.stored.enabled != enabled {
        let mut accounts = load_accounts(conn)?;
        accounts.entry(account_key.to_owned()).or_default().enabled = enabled;
        save_accounts(conn, &accounts)?;
        snapshot.stored.enabled = enabled;
    }
    Ok(state_from_snapshot(&snapshot, &today))
}

/// 登录或换号后刷新状态。
///
/// 重新登录时清掉该账号的认证失败暂停；其它失败摘要只按日期隐藏，不改变
/// 账号隔离和已成功日期。
pub fn account_changed(conn: &Connection, signed_in: bool) -> Result<DouyuCheckinState> {
    if signed_in {
        reset_auth_failure(conn)?;
    }
    load_state(conn)
}

/// 清除当前账号因认证失败形成的暂停，允许重新登录后当天再次尝试。
pub fn reset_auth_failure(conn: &Connection) -> Result<()> {
    let snapshot = load_account_snapshot(conn)?;
    if let Some(account_key) = snapshot.account_key
        && snapshot.stored.auth_rejected
    {
        let mut accounts = load_accounts(conn)?;
        let stored = accounts.entry(account_key).or_default();
        stored.auth_rejected = false;
        stored.last_attempt_date = None;
        stored.last_attempt_at_ms = None;
        stored.last_status = None;
        stored.last_message = None;
        stored.attempt_count = 0;
        save_accounts(conn, &accounts)?;
    }
    Ok(())
}

/// 评估当前账号在 `now_ms` 时应等待还是立即签到。
pub fn schedule(conn: &Connection, now_ms: i64) -> Result<CheckinSchedule> {
    let snapshot = load_account_snapshot(conn)?;
    let state = state_from_snapshot(&snapshot, &beijing_date(now_ms));
    let action = plan_action(now_ms, &snapshot);
    Ok(CheckinSchedule { state, action })
}

/// 保存一次签到尝试的结果。
///
/// 可重试错误累计到每日 3 次；不可确认或平台拒绝等不可重试错误直接占满
/// 当日次数，避免重复发送可能已生效的签到请求。
pub fn record_result(
    conn: &Connection,
    account_key: &str,
    attempt_date: &str,
    attempt_started_ms: i64,
    result: Result<DailyCheckinOutcome>,
) -> Result<()> {
    let mut accounts = load_accounts(conn)?;
    let stored = accounts.entry(account_key.to_owned()).or_default();
    let previous_attempts = if stored.last_attempt_date.as_deref() == Some(attempt_date) {
        stored.attempt_count
    } else {
        0
    };
    stored.last_attempt_date = Some(attempt_date.to_owned());
    stored.last_attempt_at_ms = Some(attempt_started_ms);
    stored.auth_rejected = result
        .as_ref()
        .is_err_and(|error| error.code == "douyu_checkin_auth_required");

    match result {
        Ok(DailyCheckinOutcome::Checked) => {
            stored.last_success_date = stored.last_attempt_date.clone();
            stored.last_status = Some(CheckinStatus::Success);
            stored.last_message = Some("签到成功".into());
            stored.attempt_count = 0;
        }
        Ok(DailyCheckinOutcome::AlreadyChecked) => {
            stored.last_success_date = stored.last_attempt_date.clone();
            stored.last_status = Some(CheckinStatus::Already);
            stored.last_message = Some("今日已签到".into());
            stored.attempt_count = 0;
        }
        Err(error) => {
            stored.attempt_count = if error.retryable {
                previous_attempts.saturating_add(1).min(MAX_DAILY_ATTEMPTS)
            } else {
                MAX_DAILY_ATTEMPTS
            };
            let will_retry = error.retryable && stored.attempt_count < MAX_DAILY_ATTEMPTS;
            stored.last_status = Some(CheckinStatus::Failed);
            stored.last_message = Some(checkin_failure_message(&error, will_retry));
            tracing::warn!(
                code = %error.code,
                retryable = error.retryable,
                "douyu check-in failed"
            );
        }
    }

    save_accounts(conn, &accounts)
}

/// 只向 UI 提供可行动的中文摘要；可确认的数值标识会保留，原始响应不入库。
pub fn checkin_failure_message(error: &DouyuCheckinError, will_retry: bool) -> String {
    if error.code == "douyu_checkin_auth_required" {
        "斗鱼登录已失效，请在设置中重新登录斗鱼后再签到".into()
    } else if error.code == "douyu_checkin_verification_required" {
        "斗鱼要求完成安全验证，请在斗鱼客户端处理后再重新登录 rLive".into()
    } else if error.code == "douyu_checkin_rate_limited" {
        if will_retry {
            "斗鱼限制了签到请求频率，稍后将自动重试".into()
        } else {
            "斗鱼限制了签到请求频率，今日自动重试已用尽，请稍后再试".into()
        }
    } else if error.code == "douyu_checkin_network" {
        if will_retry {
            "无法连接斗鱼签到服务，稍后将自动重试".into()
        } else {
            "无法连接斗鱼签到服务，今日自动重试已用尽，请检查网络或代理后明日再试".into()
        }
    } else if error.code == "douyu_checkin_unconfirmed" {
        "斗鱼签到回执异常，今日不再自动重试，请到斗鱼客户端核对签到状态".into()
    } else if error.code == "douyu_checkin_rejected" {
        let detail = rejected_detail(&error.message).unwrap_or_default();
        format!("斗鱼未接受本次签到请求{detail}，今日不再自动重试，请到斗鱼客户端核对账号状态")
    } else if will_retry {
        "签到失败，稍后将自动重试".into()
    } else {
        "签到失败，今日不再自动重试".into()
    }
}

fn plan_action(now_ms: i64, snapshot: &AccountSnapshot) -> CheckinAction {
    if !snapshot.stored.enabled
        || !snapshot.has_cookie
        || snapshot.account_key.is_none()
        || snapshot.stored.auth_rejected
    {
        return CheckinAction::Wait(wait_until_next_beijing_midnight(now_ms));
    }
    if let Some(settle) = midnight_settle_remaining(now_ms) {
        return CheckinAction::Wait(settle);
    }

    let next_midnight = wait_until_next_beijing_midnight(now_ms);
    let today = beijing_date(now_ms);
    if snapshot.stored.last_success_date.as_deref() == Some(today.as_str()) {
        return CheckinAction::Wait(next_midnight.min(MAX_ENABLED_WAIT));
    }

    let attempt_count = if snapshot.stored.last_attempt_date.as_deref() == Some(today.as_str()) {
        snapshot.stored.attempt_count
    } else {
        0
    };
    if attempt_count >= MAX_DAILY_ATTEMPTS {
        return CheckinAction::Wait(next_midnight.min(MAX_ENABLED_WAIT));
    }
    if attempt_count == 0 {
        return attempt_action(now_ms, snapshot, next_midnight);
    }

    let delay = retry_delay(attempt_count);
    let Some(last_attempt_at_ms) = snapshot.stored.last_attempt_at_ms else {
        return attempt_action(now_ms, snapshot, next_midnight);
    };
    let due_at_ms = last_attempt_at_ms.saturating_add(delay.as_millis() as i64);
    if due_at_ms <= now_ms {
        attempt_action(now_ms, snapshot, next_midnight)
    } else {
        CheckinAction::Wait(
            Duration::from_millis((due_at_ms - now_ms) as u64)
                .min(next_midnight)
                .min(MAX_ENABLED_WAIT),
        )
    }
}

fn attempt_action(
    now_ms: i64,
    snapshot: &AccountSnapshot,
    next_midnight: Duration,
) -> CheckinAction {
    let Some(account_key) = snapshot.account_key.clone() else {
        return CheckinAction::Wait(next_midnight);
    };
    CheckinAction::Attempt(CheckinAttempt {
        cookie: snapshot.cookie.clone(),
        account_key,
        attempt_date: beijing_date(now_ms),
        attempt_started_ms: now_ms,
    })
}

fn retry_delay(attempt_count: u32) -> Duration {
    if attempt_count <= 1 {
        FIRST_RETRY_DELAY
    } else {
        SECOND_RETRY_DELAY
    }
}

fn rejected_detail(message: &str) -> Option<String> {
    let detail = message
        .strip_prefix("斗鱼未接受本次签到请求（")?
        .strip_suffix('）')?;
    if let Some(code) = detail.strip_prefix("业务码 ") {
        return code
            .parse::<i64>()
            .ok()
            .map(|code| format!("（业务码 {code}）"));
    }
    if let Some(code) = detail.strip_prefix("HTTP ") {
        return code
            .parse::<u16>()
            .ok()
            .filter(|code| (100..=599).contains(code))
            .map(|code| format!("（HTTP {code}）"));
    }
    None
}

fn load_state_from_conn(conn: &Connection) -> Result<DouyuCheckinState> {
    Ok(state_from_snapshot(
        &load_account_snapshot(conn)?,
        &today_beijing(),
    ))
}

fn state_from_snapshot(snapshot: &AccountSnapshot, today: &str) -> DouyuCheckinState {
    let show_result = snapshot.stored.last_attempt_date.as_deref() == Some(today)
        || snapshot.stored.auth_rejected;
    DouyuCheckinState {
        enabled: snapshot.stored.enabled,
        has_cookie: snapshot.has_cookie,
        last_success_date: snapshot.stored.last_success_date.clone(),
        last_attempt_date: snapshot.stored.last_attempt_date.clone(),
        last_status: if show_result {
            snapshot.stored.last_status
        } else {
            None
        },
        last_message: if show_result {
            snapshot.stored.last_message.clone()
        } else {
            None
        },
    }
}

fn load_account_snapshot(conn: &Connection) -> Result<AccountSnapshot> {
    let cookie = load_cookie(conn)?;
    let has_cookie = !cookie.trim().is_empty();
    let account_key = crate::daily_checkin_account_id(&cookie);
    let stored = match account_key.as_deref() {
        Some(key) => load_accounts(conn)?.remove(key).unwrap_or_default(),
        None => StoredAccountState::default(),
    };
    Ok(AccountSnapshot {
        cookie,
        account_key,
        has_cookie,
        stored,
    })
}

fn load_cookie(conn: &Connection) -> Result<String> {
    let cookie: Option<String> = conn
        .query_row(
            "SELECT cookie FROM cookies WHERE site_id = ?1",
            params![DOUYU_SITE_ID],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    Ok(cookie.unwrap_or_default())
}

fn load_accounts(conn: &Connection) -> Result<HashMap<String, StoredAccountState>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM settings_kv WHERE key = ?1",
            params![STATE_KEY],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    let Some(raw) = raw else {
        return Ok(HashMap::new());
    };
    serde_json::from_str(&raw).map_err(|error| {
        tracing::warn!(error = %error, "decode douyu check-in state");
        DouyuCheckinError::new("douyu_checkin_state_invalid", "本地签到状态无法读取")
    })
}

fn save_accounts(conn: &Connection, accounts: &HashMap<String, StoredAccountState>) -> Result<()> {
    let json = serde_json::to_string(accounts).map_err(|error| {
        DouyuCheckinError::new(
            "douyu_checkin_state_encode",
            format!("encode douyu check-in state: {error}"),
        )
    })?;
    conn.execute(
        "INSERT INTO settings_kv (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![STATE_KEY, json],
    )
    .map_err(db_error)?;
    Ok(())
}

fn db_error(error: rusqlite::Error) -> DouyuCheckinError {
    tracing::warn!(error = %error, "douyu check-in database error");
    DouyuCheckinError::new("db_error", error.to_string())
}

fn beijing_offset() -> FixedOffset {
    FixedOffset::east_opt(8 * 60 * 60).expect("北京时间固定为 UTC+8")
}

fn beijing_date(timestamp_ms: i64) -> String {
    DateTime::from_timestamp_millis(timestamp_ms)
        .unwrap_or_else(Utc::now)
        .with_timezone(&beijing_offset())
        .format("%Y-%m-%d")
        .to_string()
}

fn today_beijing() -> String {
    beijing_date(Utc::now().timestamp_millis())
}

fn wait_until_next_beijing_midnight(now_ms: i64) -> Duration {
    let offset = beijing_offset();
    let Some(now) = DateTime::from_timestamp_millis(now_ms).map(|now| now.with_timezone(&offset))
    else {
        return Duration::from_secs(60 * 60);
    };
    let Some(next_day) = now.date_naive().succ_opt() else {
        return Duration::from_secs(24 * 60 * 60);
    };
    let Some(next_midnight) = next_day.and_hms_opt(0, 0, 0) else {
        return Duration::from_secs(24 * 60 * 60);
    };
    let Some(next_midnight) = offset.from_local_datetime(&next_midnight).single() else {
        return Duration::from_secs(24 * 60 * 60);
    };
    (next_midnight - now)
        .to_std()
        .map(|duration| duration + MIDNIGHT_SETTLE_DELAY)
        .unwrap_or_else(|_| Duration::from_secs(60))
}

fn midnight_settle_remaining(now_ms: i64) -> Option<Duration> {
    let now = DateTime::from_timestamp_millis(now_ms)?.with_timezone(&beijing_offset());
    let elapsed = now.time().num_seconds_from_midnight() as u64;
    (elapsed < MIDNIGHT_SETTLE_DELAY.as_secs())
        .then(|| MIDNIGHT_SETTLE_DELAY - Duration::from_secs(elapsed))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use serde_json::json;

    const COOKIE_1: &str =
        "acf_uid=1; acf_username=a; acf_stk=x; acf_biz=1; acf_ct=ct; acf_ltkid=y";
    const COOKIE_2: &str =
        "acf_uid=2; acf_username=b; acf_stk=x; acf_biz=1; acf_ct=ct; acf_ltkid=y";

    fn open_test_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE settings_kv (
               key TEXT PRIMARY KEY,
               value TEXT NOT NULL
             );
             CREATE TABLE cookies (
               site_id TEXT PRIMARY KEY,
               cookie TEXT NOT NULL,
               updated_at INTEGER NOT NULL
             );",
        )
        .unwrap();
        conn
    }

    fn set_test_cookie(conn: &Connection, cookie: &str) {
        conn.execute(
            "INSERT INTO cookies (site_id, cookie, updated_at) VALUES (?1, ?2, 0)
             ON CONFLICT(site_id) DO UPDATE SET cookie = excluded.cookie",
            params![DOUYU_SITE_ID, cookie],
        )
        .unwrap();
    }

    fn snapshot(enabled: bool) -> AccountSnapshot {
        AccountSnapshot {
            cookie: "acf_uid=1; acf_stk=token; acf_biz=1; acf_ct=ct; acf_ltkid=login".into(),
            account_key: Some("1".into()),
            has_cookie: true,
            stored: StoredAccountState {
                enabled,
                ..StoredAccountState::default()
            },
        }
    }

    #[test]
    fn schedule_returns_the_attempt_contract_for_the_current_account() {
        let conn = open_test_db();
        set_test_cookie(&conn, COOKIE_1);
        set_enabled(&conn, true).unwrap();
        let now = 1_767_240_000_000; // 2026-01-01 12:00:00 +08:00

        let schedule = schedule(&conn, now).unwrap();
        assert!(schedule.state.enabled);
        match schedule.action {
            CheckinAction::Attempt(attempt) => {
                assert_eq!(attempt.cookie, COOKIE_1);
                assert_eq!(attempt.account_key, "1");
                assert_eq!(attempt.attempt_date, "2026-01-01");
                assert_eq!(attempt.attempt_started_ms, now);
            }
            CheckinAction::Wait(duration) => panic!("unexpected wait: {duration:?}"),
        }
    }

    #[test]
    fn attempts_are_daily_and_retries_are_bounded() {
        let now = 1_767_240_000_000; // 2026-01-01 12:00:00 +08:00
        let today = beijing_date(now);
        let mut account = snapshot(true);
        assert!(matches!(
            plan_action(now, &account),
            CheckinAction::Attempt(_)
        ));

        account.stored.last_success_date = Some(today.clone());
        assert!(matches!(
            plan_action(now, &account),
            CheckinAction::Wait(duration) if duration == MAX_ENABLED_WAIT
        ));

        account.stored.last_success_date = None;
        account.stored.last_attempt_date = Some(today.clone());
        account.stored.attempt_count = 1;
        account.stored.last_attempt_at_ms = Some(now);
        assert!(matches!(
            plan_action(now, &account),
            CheckinAction::Wait(duration) if duration == MAX_ENABLED_WAIT
        ));
        assert!(matches!(
            plan_action(now + FIRST_RETRY_DELAY.as_millis() as i64, &account),
            CheckinAction::Attempt(_)
        ));

        account.stored.attempt_count = MAX_DAILY_ATTEMPTS;
        assert!(matches!(plan_action(now, &account), CheckinAction::Wait(_)));
        account.stored.enabled = false;
        assert!(matches!(plan_action(now, &account), CheckinAction::Wait(_)));
    }

    #[test]
    fn midnight_takes_priority_over_a_later_retry_deadline() {
        // 23:56:40 +08:00，下一次重试要 15 分钟，跨天只剩 200 秒。
        let now = 1_767_283_000_000;
        let today = beijing_date(now);
        let mut account = snapshot(true);
        account.stored.last_attempt_date = Some(today);
        account.stored.attempt_count = 1;
        account.stored.last_attempt_at_ms = Some(now);

        assert!(matches!(
            plan_action(now, &account),
            CheckinAction::Wait(duration)
                if duration == Duration::from_secs(200) + MIDNIGHT_SETTLE_DELAY
        ));
        assert!(matches!(
            plan_action(now + (200 * 1_000), &account),
            CheckinAction::Wait(duration) if duration == MIDNIGHT_SETTLE_DELAY
        ));
        assert!(matches!(
            plan_action(
                now + (200 * 1_000) + MIDNIGHT_SETTLE_DELAY.as_millis() as i64,
                &account
            ),
            CheckinAction::Attempt(_)
        ));
    }

    #[test]
    fn results_are_isolated_by_account_and_do_not_leak_old_failures_into_today() {
        let conn = open_test_db();
        let today = today_beijing();
        set_test_cookie(&conn, COOKIE_1);
        record_result(
            &conn,
            "1",
            &today,
            Utc::now().timestamp_millis(),
            Ok(DailyCheckinOutcome::Checked),
        )
        .unwrap();

        let first = load_state(&conn).unwrap();
        assert!(first.last_success_date.is_some());
        assert_eq!(first.last_status, Some(CheckinStatus::Success));

        set_test_cookie(&conn, COOKIE_2);
        let second = load_state(&conn).unwrap();
        assert!(!second.enabled);
        assert!(second.last_success_date.is_none());
        assert!(second.last_status.is_none());
    }

    #[test]
    fn stored_failure_from_a_previous_day_is_not_presented_as_today() {
        let conn = open_test_db();
        set_test_cookie(&conn, COOKIE_1);
        let mut accounts = HashMap::new();
        accounts.insert(
            "1".into(),
            StoredAccountState {
                enabled: true,
                last_attempt_date: Some("2000-01-01".into()),
                last_status: Some(CheckinStatus::Failed),
                last_message: Some("旧失败".into()),
                ..StoredAccountState::default()
            },
        );
        save_accounts(&conn, &accounts).unwrap();

        let state = load_state(&conn).unwrap();
        assert_eq!(state.last_attempt_date.as_deref(), Some("2000-01-01"));
        assert_eq!(state.last_status, None);
        assert_eq!(state.last_message, None);
    }

    #[test]
    fn enabled_state_is_saved_per_account() {
        let conn = open_test_db();
        assert_eq!(
            set_enabled(&conn, true).unwrap_err().code,
            "douyu_checkin_login_required"
        );
        set_test_cookie(&conn, COOKIE_1);
        assert!(set_enabled(&conn, true).unwrap().enabled);

        set_test_cookie(&conn, COOKIE_2);
        let second = set_enabled(&conn, false).unwrap();
        assert!(!second.enabled);

        set_test_cookie(&conn, COOKIE_1);
        assert!(set_enabled(&conn, true).unwrap().enabled);
    }

    #[test]
    fn complete_cookie_restores_the_same_accounts_enabled_state() {
        let conn = open_test_db();
        set_test_cookie(&conn, COOKIE_1);
        assert!(set_enabled(&conn, true).unwrap().enabled);

        set_test_cookie(&conn, "acf_username=a; acf_stk=x; acf_ltkid=y");
        let incomplete = set_enabled(&conn, false).unwrap();
        assert!(incomplete.has_cookie);
        assert!(!incomplete.enabled);

        set_test_cookie(&conn, COOKIE_1);
        assert!(set_enabled(&conn, true).unwrap().enabled);
    }

    #[test]
    fn retryable_failures_use_three_attempts_and_non_retryable_stops() {
        let conn = open_test_db();
        let now = 1_767_240_000_000;
        let today = beijing_date(now);
        let retryable = || DouyuCheckinError::new("douyu_checkin_network", "network").retryable();

        record_result(&conn, "1", &today, now, Err(retryable())).unwrap();
        let accounts = load_accounts(&conn).unwrap();
        assert_eq!(accounts["1"].attempt_count, 1);
        assert_eq!(
            accounts["1"].last_message.as_deref(),
            Some("无法连接斗鱼签到服务，稍后将自动重试")
        );

        record_result(&conn, "1", &today, now, Err(retryable())).unwrap();
        record_result(&conn, "1", &today, now, Err(retryable())).unwrap();
        let accounts = load_accounts(&conn).unwrap();
        assert_eq!(accounts["1"].attempt_count, MAX_DAILY_ATTEMPTS);
        assert_eq!(
            accounts["1"].last_message.as_deref(),
            Some("无法连接斗鱼签到服务，今日自动重试已用尽，请检查网络或代理后明日再试")
        );

        let tomorrow = beijing_date(now + 24 * 60 * 60 * 1_000);
        record_result(
            &conn,
            "1",
            &tomorrow,
            now + 24 * 60 * 60 * 1_000,
            Err(DouyuCheckinError::new("douyu_checkin_rejected", "rejected")),
        )
        .unwrap();
        let accounts = load_accounts(&conn).unwrap();
        assert_eq!(accounts["1"].attempt_count, MAX_DAILY_ATTEMPTS);
    }

    #[test]
    fn auth_failures_have_a_generic_actionable_message() {
        assert_eq!(
            checkin_failure_message(
                &DouyuCheckinError::new("douyu_checkin_auth_required", "upstream raw detail"),
                false
            ),
            "斗鱼登录已失效，请在设置中重新登录斗鱼后再签到"
        );
        assert_eq!(
            checkin_failure_message(
                &DouyuCheckinError::new("douyu_checkin_network", "upstream raw detail").retryable(),
                true
            ),
            "无法连接斗鱼签到服务，稍后将自动重试"
        );
        assert_eq!(
            checkin_failure_message(
                &DouyuCheckinError::new(
                    "douyu_checkin_verification_required",
                    "upstream raw detail"
                ),
                false
            ),
            "斗鱼要求完成安全验证，请在斗鱼客户端处理后再重新登录 rLive"
        );
    }

    #[test]
    fn rejected_failures_persist_only_typed_numeric_details() {
        for (message, expected) in [
            (
                "斗鱼未接受本次签到请求（业务码 42）",
                "斗鱼未接受本次签到请求（业务码 42），今日不再自动重试，请到斗鱼客户端核对账号状态",
            ),
            (
                "斗鱼未接受本次签到请求（HTTP 400）",
                "斗鱼未接受本次签到请求（HTTP 400），今日不再自动重试，请到斗鱼客户端核对账号状态",
            ),
        ] {
            let error = DouyuCheckinError::new("douyu_checkin_rejected", message);
            assert_eq!(checkin_failure_message(&error, false), expected);
        }

        for raw in [
            "upstream raw detail",
            "斗鱼未接受本次签到请求（业务码 secret）",
            "斗鱼未接受本次签到请求（HTTP 999）",
        ] {
            let error = DouyuCheckinError::new("douyu_checkin_rejected", raw);
            let message = checkin_failure_message(&error, false);
            assert!(!message.contains(raw), "{message}");
            assert_eq!(
                message,
                "斗鱼未接受本次签到请求，今日不再自动重试，请到斗鱼客户端核对账号状态"
            );
        }

        let conn = open_test_db();
        let now = 1_767_240_000_000;
        record_result(
            &conn,
            "1",
            &beijing_date(now),
            now,
            Err(DouyuCheckinError::new(
                "douyu_checkin_rejected",
                "斗鱼未接受本次签到请求（业务码 -7）",
            )),
        )
        .unwrap();
        let accounts = load_accounts(&conn).unwrap();
        assert_eq!(
            accounts["1"].last_message.as_deref(),
            Some(
                "斗鱼未接受本次签到请求（业务码 -7），今日不再自动重试，请到斗鱼客户端核对账号状态"
            )
        );
    }

    #[test]
    fn unconfirmed_checkin_is_not_replayed_or_presented_as_success() {
        let conn = open_test_db();
        set_test_cookie(&conn, &snapshot(true).cookie);
        set_enabled(&conn, true).unwrap();
        let now = 1_767_240_000_000;
        let today = beijing_date(now);
        record_result(
            &conn,
            "1",
            &today,
            now,
            Err(DouyuCheckinError::new(
                "douyu_checkin_unconfirmed",
                "unknown result",
            )),
        )
        .unwrap();

        let account = load_account_snapshot(&conn).unwrap();
        let state = state_from_snapshot(&account, &today);
        assert!(state.last_success_date.is_none());
        assert_eq!(state.last_status, Some(CheckinStatus::Failed));
        assert_eq!(
            state.last_message.as_deref(),
            Some("斗鱼签到回执异常，今日不再自动重试，请到斗鱼客户端核对签到状态")
        );
        assert!(matches!(
            plan_action(now + SECOND_RETRY_DELAY.as_millis() as i64, &account),
            CheckinAction::Wait(_)
        ));
        assert!(matches!(
            plan_action(now + 24 * 60 * 60 * 1_000, &account),
            CheckinAction::Attempt(_)
        ));
    }

    #[test]
    fn renewed_login_allows_a_new_attempt_after_authentication_failure() {
        let conn = open_test_db();
        set_test_cookie(&conn, COOKIE_1);
        set_enabled(&conn, true).unwrap();
        let now = 1_767_240_000_000;
        record_result(
            &conn,
            "1",
            &beijing_date(now),
            now,
            Err(DouyuCheckinError::new(
                "douyu_checkin_auth_required",
                "expired",
            )),
        )
        .unwrap();
        let snapshot = load_account_snapshot(&conn).unwrap();
        assert!(matches!(
            plan_action(now, &snapshot),
            CheckinAction::Wait(_)
        ));
        assert!(matches!(
            plan_action(now + 86_400_000, &snapshot),
            CheckinAction::Wait(_)
        ));

        account_changed(&conn, true).unwrap();
        let snapshot = load_account_snapshot(&conn).unwrap();
        assert!(snapshot.stored.enabled);
        assert!(matches!(
            plan_action(now, &snapshot),
            CheckinAction::Attempt(_)
        ));
    }

    #[test]
    fn corrupt_local_state_reports_without_echoing_its_contents() {
        let conn = open_test_db();
        set_test_cookie(&conn, COOKIE_1);
        conn.execute(
            "INSERT INTO settings_kv (key, value) VALUES (?1, ?2)",
            params![STATE_KEY, r#"{"1":{"acf_stk":"secret"},"#],
        )
        .unwrap();
        let error = load_state(&conn).unwrap_err();
        assert_eq!(error.code, "douyu_checkin_state_invalid");
        assert!(!error.message.contains("secret"));
    }

    #[test]
    fn next_midnight_is_calculated_in_beijing_time() {
        let now = 1_767_240_000_000; // 2026-01-01 12:00:00 +08:00
        assert_eq!(beijing_date(now), "2026-01-01");
        let wait = wait_until_next_beijing_midnight(now);
        assert_eq!(
            wait,
            Duration::from_secs(12 * 60 * 60) + MIDNIGHT_SETTLE_DELAY
        );
    }

    #[test]
    fn public_status_and_error_types_have_stable_json_shapes() {
        assert_eq!(
            serde_json::to_value(CheckinStatus::Already).unwrap(),
            json!("already")
        );
        assert_eq!(
            serde_json::to_value(DouyuCheckinError::new("code", "message").retryable()).unwrap(),
            json!({
                "code": "code",
                "message": "message",
                "retryable": true
            })
        );
    }
}
