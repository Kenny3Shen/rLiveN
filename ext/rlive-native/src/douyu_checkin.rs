use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use nsh_core::prelude::*;
use rlive_checkin::{
    self as checkin, CheckinAction, CheckinAttempt, CheckinStatus, DailyCheckinOutcome,
    DouyuCheckinError, DouyuCheckinState,
};
use rlive_history::{HistoryError, Result as StoreResult};
use rlive_settings::proxy::ProxyRoute;
use rusqlite::{Connection, Transaction, TransactionBehavior};
use tokio::sync::Notify;
use tokio::task::{JoinHandle, spawn_blocking};

use crate::{network::spawn_network, run, settings, store};

static TASK: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);
static WAKE: Notify = Notify::const_new();

/// 设置页使用的签到摘要，不返回账号标识或凭据。
#[derive(Default, JsObject)]
pub struct DouyuCheckinSummary {
    pub enabled: bool,
    /// 当前账号的签到凭据字段是否齐全。
    pub has_cookie: bool,
    pub last_success_date: Option<String>,
    pub last_status: Option<String>,
    pub last_message: Option<String>,
}

impl From<DouyuCheckinState> for DouyuCheckinSummary {
    fn from(state: DouyuCheckinState) -> Self {
        Self {
            enabled: state.enabled,
            has_cookie: state.has_cookie,
            last_success_date: state.last_success_date,
            last_status: state.last_status.map(|status| match status {
                CheckinStatus::Success => "success".into(),
                CheckinStatus::Already => "already".into(),
                CheckinStatus::Failed => "failed".into(),
            }),
            last_message: state.last_message,
        }
    }
}

/// 斗鱼账号的应用内每日自动签到。
#[module]
pub struct DouyuCheckin;

#[module]
impl DouyuCheckin {
    /// 启动应用级调度；重复调用不会创建多个任务。
    pub async fn start() -> Result<(), String> {
        ensure_scheduler()
    }

    /// 读取当前账号的签到开关和今日结果。
    pub async fn status() -> Result<DouyuCheckinSummary, String> {
        run(|| match store::read(None, read_status) {
            Err(error) if error.code() == "history_database_missing" => {
                Ok(DouyuCheckinSummary::default())
            }
            result => result,
        })
        .await
    }

    /// 只更新当前账号的开关；启动调度不要求设置页保持打开。
    pub async fn set_enabled(enabled: bool) -> Result<DouyuCheckinSummary, String> {
        ensure_scheduler()?;
        let summary = run(move || {
            store::write(None, |connection| {
                let transaction =
                    Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
                let state = checkin::set_enabled(&transaction, enabled).map_err(store_error)?;
                let summary = summarize(&transaction, state)?;
                transaction.commit()?;
                Ok(summary)
            })
        })
        .await?;
        wake();
        Ok(summary)
    }
}

pub(crate) fn account_signed_in(connection: &Connection) {
    let _ = checkin::reset_auth_failure(connection);
}

pub(crate) fn wake() {
    WAKE.notify_one();
}

fn store_error(error: DouyuCheckinError) -> HistoryError {
    HistoryError::new(error.code, error.message)
}

fn read_status(connection: &Connection) -> StoreResult<DouyuCheckinSummary> {
    if !connection.table_exists(Some("main"), "cookies")? {
        return Ok(DouyuCheckinSummary::default());
    }
    let snapshot = connection.unchecked_transaction()?;
    let state = checkin::load_state(&snapshot).map_err(store_error)?;
    summarize(&snapshot, state)
}

fn summarize(
    connection: &Connection,
    state: DouyuCheckinState,
) -> StoreResult<DouyuCheckinSummary> {
    let mut summary = DouyuCheckinSummary::from(state);
    if summary.has_cookie {
        let credential = checkin::stored_cookie(connection).map_err(store_error)?;
        summary.has_cookie = checkin::daily_checkin_account_id(&credential).is_some();
    }
    Ok(summary)
}

fn ensure_scheduler() -> Result<(), String> {
    let mut task = TASK.lock().map_err(|_| "无法启动斗鱼签到任务".to_owned())?;
    if task.as_ref().is_none_or(JoinHandle::is_finished) {
        *task = Some(spawn_network(scheduler_loop())?);
    }
    Ok(())
}

async fn wait(duration: Duration) {
    tokio::select! {
        _ = tokio::time::sleep(duration) => {},
        _ = WAKE.notified() => {},
    }
}

enum NextStep {
    Wait(Duration),
    Request(CheckinAttempt, ProxyRoute),
}

fn next_step() -> StoreResult<NextStep> {
    store::read(None, |connection| {
        if !connection.table_exists(Some("main"), "cookies")? {
            return Ok(NextStep::Wait(checkin::MAX_ENABLED_WAIT));
        }
        let snapshot = connection.unchecked_transaction()?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| {
                elapsed.as_millis().min(i64::MAX as u128) as i64
            });
        let action = checkin::schedule(&snapshot, now)
            .map_err(store_error)?
            .action;
        match action {
            CheckinAction::Wait(duration) => Ok(NextStep::Wait(duration)),
            CheckinAction::Attempt(attempt) => Ok(NextStep::Request(
                attempt,
                settings::read_proxy_route(&snapshot)?,
            )),
        }
    })
}

fn save_if_current(
    attempt: CheckinAttempt,
    result: checkin::Result<DailyCheckinOutcome>,
) -> StoreResult<()> {
    store::write(None, |connection| {
        let transaction = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
        let current = checkin::stored_cookie(&transaction).map_err(store_error)?;
        if current.trim() == attempt.cookie.trim() {
            checkin::record_result(
                &transaction,
                &attempt.account_key,
                &attempt.attempt_date,
                attempt.attempt_started_ms,
                result,
            )
            .map_err(store_error)?;
        }
        transaction.commit()?;
        Ok(())
    })
}

async fn scheduler_loop() {
    loop {
        match spawn_blocking(next_step).await {
            Ok(Ok(NextStep::Request(attempt, route))) => {
                let result = checkin::daily_checkin(&attempt.cookie, &route).await;
                persist_attempt(attempt, result).await;
            }
            Ok(Ok(NextStep::Wait(duration))) => wait(duration).await,
            _ => wait(checkin::MAX_ENABLED_WAIT).await,
        }
    }
}

async fn persist_attempt(attempt: CheckinAttempt, result: checkin::Result<DailyCheckinOutcome>) {
    loop {
        let pending = (attempt.clone(), result.clone());
        if matches!(
            spawn_blocking(|| save_if_current(pending.0, pending.1)).await,
            Ok(Ok(()))
        ) {
            return;
        }
        wait(checkin::MAX_ENABLED_WAIT).await;
    }
}
