use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use nsh_core::prelude::*;
use rlive_follow::notifications::{
    FollowNotificationTracker, LiveStatusObservation, LiveStatusObservationState,
};
use rlive_live::models::live::LiveRoomStatus;
use rlive_settings::proxy::ProxyRoute;
use tokio::sync::{OnceCell, Semaphore};
use tokio::task::JoinSet;

use crate::{run_network, store};

/// 全局同时最多进行的实际网络探测数，也是单轮创建任务的批大小。
const REFRESH_CONCURRENCY: usize = 5;

/// 单个房间的状态探测上限。失败只保留缓存，不把房间当成未开播。
const REFRESH_TIMEOUT: Duration = Duration::from_secs(20);

/// 探测完成后缓存成功或失败结果的时间。
const PROBE_CACHE_TTL: Duration = Duration::from_secs(15);

static REFRESH_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

struct RefreshGate;

impl RefreshGate {
    fn try_begin() -> Option<Self> {
        REFRESH_IN_PROGRESS
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self)
    }
}

impl Drop for RefreshGate {
    fn drop(&mut self) {
        REFRESH_IN_PROGRESS.store(false, Ordering::Release);
    }
}

#[derive(Clone, Copy)]
struct CachedProbe {
    status: Option<LiveRoomStatus>,
    completed_at: Instant,
}

struct RouteProbe {
    route: ProxyRoute,
    cell: Arc<OnceCell<CachedProbe>>,
}

/// 关注状态的轻量观察缓存。
///
/// 同一房间在不同代理路由下必须分开缓存。进行中的探测由 `OnceCell` 合并；
/// 完成后连失败结果一起短暂保留，下一次相近轮次不再发起网络请求。失败仍以
/// `None` 返回，因此调用方继续保留数据库中的旧快照。
struct StatusProbes {
    cache_ttl: Duration,
    network_slots: Semaphore,
    entries: Mutex<HashMap<(String, String), Vec<RouteProbe>>>,
}

impl StatusProbes {
    fn new(limit: usize) -> Self {
        Self::with_cache_ttl(limit, PROBE_CACHE_TTL)
    }

    fn with_cache_ttl(limit: usize, cache_ttl: Duration) -> Self {
        Self {
            cache_ttl,
            network_slots: Semaphore::new(limit),
            entries: Mutex::new(HashMap::new()),
        }
    }

    fn cell_for(
        &self,
        site_id: &str,
        room_id: &str,
        route: &ProxyRoute,
    ) -> Arc<OnceCell<CachedProbe>> {
        let now = Instant::now();
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        entries.retain(|_, probes| {
            probes.retain(|probe| match probe.cell.get() {
                Some(cached) => now.saturating_duration_since(cached.completed_at) < self.cache_ttl,
                None => Arc::strong_count(&probe.cell) > 1,
            });
            !probes.is_empty()
        });

        let room = entries
            .entry((site_id.to_owned(), room_id.to_owned()))
            .or_default();
        if let Some(probe) = room.iter().find(|probe| &probe.route == route) {
            return Arc::clone(&probe.cell);
        }

        let cell = Arc::new(OnceCell::new());
        room.push(RouteProbe {
            route: route.clone(),
            cell: Arc::clone(&cell),
        });
        cell
    }

    async fn observe<F>(
        &self,
        site_id: &str,
        room_id: &str,
        route: &ProxyRoute,
        probe: F,
    ) -> Option<LiveRoomStatus>
    where
        F: Future<Output = Option<LiveRoomStatus>> + Send,
    {
        let cell = self.cell_for(site_id, room_id, route);
        let slots = &self.network_slots;
        cell.get_or_init(|| async move {
            let status = match slots.acquire().await {
                Ok(_permit) => probe.await,
                Err(_) => None,
            };
            CachedProbe {
                status,
                completed_at: Instant::now(),
            }
        })
        .await
        .status
    }
}

static STATUS_PROBES: LazyLock<StatusProbes> =
    LazyLock::new(|| StatusProbes::new(REFRESH_CONCURRENCY));

static FOLLOW_NOTIFICATIONS: LazyLock<FollowNotificationTracker> =
    LazyLock::new(FollowNotificationTracker::new);

static TRACKER_SYNC: Mutex<()> = Mutex::new(());

pub(crate) fn follow_notifications() -> &'static FollowNotificationTracker {
    &FOLLOW_NOTIFICATIONS
}

/// 串行化 SQLite 短事务与 tracker 推进，避免两者之间的可见状态错位。
///
/// NSH 的 store 每次调用独立开连接，没有总数据库锁，因此这里只保护“落库后
/// 立即推进 tracker”的短阶段；网络探测绝不能持有该锁。
pub(crate) fn lock_tracker_sync() -> MutexGuard<'static, ()> {
    TRACKER_SYNC
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum RefreshMode {
    Manual,
    Background,
}

/// 一条主播关注。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AnchorFollowItem {
    /// 平台标识。
    pub site_id: String,
    /// 房间号。
    pub room_id: String,
    /// 主播名。
    pub user_name: String,
    /// 旧版缓存的主播头像 URL；缺失时为空。
    pub face: String,
    /// 所属分组标签 id。
    pub tag_ids: Vec<String>,
    pub auto_record: bool,
    /// 缓存的直播状态；`null` 表示尚未探测或旧数据没有记录。
    pub live_status: Option<bool>,
    /// 本轮开播确认时记录的开播时间；旧版与原生关注列表共用。
    pub live_started_at: Option<i64>,
}

impl From<rlive_follow::FollowRecord> for AnchorFollowItem {
    fn from(record: rlive_follow::FollowRecord) -> Self {
        Self {
            site_id: record.site_id,
            room_id: record.room_id,
            user_name: record.user_name,
            face: record.face,
            tag_ids: record.tag_ids,
            auto_record: record.auto_record,
            live_status: record.live_status.map(|status| status != 0),
            live_started_at: record.live_started_at,
        }
    }
}

/// 一个主播关注分组标签。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AnchorTagItem {
    /// 标签 id。
    pub id: String,
    /// 标签名称。
    pub name: String,
}

impl From<rlive_follow::TagRecord> for AnchorTagItem {
    fn from(record: rlive_follow::TagRecord) -> Self {
        Self {
            id: record.id,
            name: record.name,
        }
    }
}

/// 一位本轮确认开播的主播。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AnchorFollowLiveStarted {
    /// 平台标识。
    pub site_id: String,
    /// 房间号。
    pub room_id: String,
    /// 主播名。
    pub user_name: String,
}

/// 一轮开播检查的汇总，手动与后台共用。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AnchorFollowRefreshStatus {
    /// 本轮实际发起探测的关注条数。
    pub attempted: u32,
    /// 状态成功写回数据库的条数；读取后已被改写的行不计入。
    pub refreshed: u32,
    /// 本轮确认开播且需要通知的主播；首次成功探测只建立静默基线。
    pub started: Vec<AnchorFollowLiveStarted>,
}

fn empty_refresh_status() -> AnchorFollowRefreshStatus {
    AnchorFollowRefreshStatus {
        attempted: 0,
        refreshed: 0,
        started: Vec::new(),
    }
}

#[derive(Clone)]
struct ProbeTarget {
    site_id: String,
    room_id: String,
    user_name: String,
    was_live: bool,
    live_started_at: Option<i64>,
    snapshot_updated_at: i64,
}

impl From<rlive_follow::FollowRecord> for ProbeTarget {
    fn from(follow: rlive_follow::FollowRecord) -> Self {
        Self {
            site_id: follow.site_id,
            room_id: follow.room_id,
            user_name: follow.user_name,
            was_live: follow.live_status == Some(1),
            live_started_at: follow.live_started_at,
            snapshot_updated_at: follow.updated_at,
        }
    }
}

#[derive(JsObject)]
pub struct AutoRecordingTarget {
    pub site_id: String,
    pub room_id: String,
    pub live: Option<bool>,
    pub live_started_at: Option<i64>,
}

struct ProbeStatus {
    site_id: String,
    room_id: String,
    user_name: String,
    status: LiveRoomStatus,
    was_live: bool,
    live_started_at: Option<i64>,
    snapshot_updated_at: i64,
}

impl ProbeStatus {
    fn observation_state(&self) -> LiveStatusObservationState {
        if self.status.status {
            LiveStatusObservationState::Live {
                live_started_at: self.status.live_started_at,
            }
        } else {
            LiveStatusObservationState::Offline
        }
    }

    fn into_update(self, updated_at: i64) -> rlive_follow::FollowLiveStatusGuardedUpdate {
        let Self {
            site_id,
            room_id,
            user_name: _,
            status,
            was_live,
            live_started_at: cached_live_started_at,
            snapshot_updated_at,
        } = self;
        let (live_status, live_started_at) = match status {
            LiveRoomStatus { status: false, .. } => (Some(0), None),
            LiveRoomStatus {
                status: true,
                live_started_at,
            } => (
                Some(1),
                live_started_at.or_else(|| {
                    if was_live {
                        cached_live_started_at
                    } else {
                        None
                    }
                }),
            ),
        };
        rlive_follow::FollowLiveStatusGuardedUpdate {
            update: rlive_follow::FollowLiveStatusUpdate {
                site_id,
                room_id,
                live_status,
                live_started_at,
                updated_at,
            },
            expected_updated_at: snapshot_updated_at,
        }
    }
}

/// 主播关注的读取、添加与取消。
#[module]
pub struct AnchorFollows;

#[module]
impl AnchorFollows {
    /// 开启或关闭指定关注主播的开播自动录制。
    pub async fn set_auto_record(
        site_id: String,
        room_id: String,
        enabled: bool,
    ) -> Result<(), String> {
        run_database(move || {
            store::write_database(|connection| {
                rlive_follow::set_auto_record(connection, &site_id, &room_id, enabled)
                    .map_err(|error| error.to_string())
            })
        })
        .await
    }

    /// 返回全部关注，按最近更新时间从新到旧排列。
    pub async fn list() -> Result<Vec<AnchorFollowItem>, String> {
        run_database(|| {
            store::read_database(|connection| {
                rlive_follow::list(connection)
                    .map(|records| records.into_iter().map(AnchorFollowItem::from).collect())
                    .map_err(|error| error.to_string())
            })
        })
        .await
    }

    /// 新增一条主播关注。
    ///
    /// 同一平台和房间号已经关注时保留原有标签、自动录制、头像与开播状态，
    /// 不覆盖任何已有配置。提供 `group_id` 时先在同一事务中校验分组标签，
    /// 分组不存在则整次新增失败，不会留下未分组的关注；未提供时按未分组新增。
    pub async fn add(
        site_id: String,
        room_id: String,
        user_name: String,
        face: Option<String>,
        group_id: Option<String>,
    ) -> Result<(), String> {
        let site_id = site_id.trim().to_string();
        let room_id = room_id.trim().to_string();
        if site_id.is_empty() || room_id.is_empty() {
            return Err("invalid_follow: 平台标识和房间号不能为空".into());
        }
        let user_name = user_name.trim().to_string();
        let group_id = group_id
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty());
        let grouped = group_id.is_some();
        let reset_site_id = site_id.clone();
        let reset_room_id = room_id.clone();
        run_database(move || {
            store::write_database(move |connection| {
                let _tracker = lock_tracker_sync();
                let record = rlive_follow::FollowRecord {
                    site_id,
                    room_id,
                    user_name,
                    face: face.unwrap_or_default().trim().to_owned(),
                    tag_ids: group_id.into_iter().collect(),
                    auto_record: false,
                    live_status: None,
                    live_started_at: None,
                    updated_at: now_millis(),
                };
                if grouped {
                    rlive_follow::follow::add_with_tags(connection, record)
                        .map_err(|error| error.to_string())?;
                } else {
                    rlive_follow::add(connection, record).map_err(|error| error.to_string())?;
                }
                follow_notifications()
                    .reset_follow(&reset_site_id, &reset_room_id)
                    .map_err(|error| error.to_string())
            })
        })
        .await
    }

    /// 取消一条主播关注；记录不存在时也视为成功。
    pub async fn remove(site_id: String, room_id: String) -> Result<(), String> {
        let site_id = site_id.trim().to_string();
        let room_id = room_id.trim().to_string();
        if site_id.is_empty() || room_id.is_empty() {
            return Err("invalid_follow: 平台标识和房间号不能为空".into());
        }
        let reset_site_id = site_id.clone();
        let reset_room_id = room_id.clone();
        run_database(move || {
            store::write_database(move |connection| {
                let _tracker = lock_tracker_sync();
                rlive_follow::remove(connection, &site_id, &room_id)
                    .map_err(|error| error.to_string())?;
                follow_notifications()
                    .reset_follow(&reset_site_id, &reset_room_id)
                    .map_err(|error| error.to_string())
            })
        })
        .await
    }

    /// 检查已启用平台中所有关注主播的开播状态，供应用启动、定时与手动刷新共用。
    ///
    /// 只处理数据库里已启用的七个公开平台，复用本机代理和现有站点客户端。
    /// 探测失败或超时的关注保留原有缓存，不会被当作未开播；成功结果在一个
    /// 短事务里只写入状态、开播时间和刷新时间。返回值分别是本轮发起探测的
    /// 条数和实际写回的行数，并附带本轮需要通知的开播主播；零条关注时
    /// 正常返回空结果。
    pub async fn refresh_statuses() -> Result<AnchorFollowRefreshStatus, String> {
        refresh_live_statuses(RefreshMode::Manual).await
    }

    /// 后台检查开播状态并返回本轮需要通知的主播。
    ///
    /// 开关关闭时不读取关注、不发起任何网络探测，直接返回空结果；手动
    /// `refreshStatuses()` 不受开关影响。开关在网络等待期间被关闭时，本轮
    /// 仍会写回已探测到的状态，但通知以收尾时重读的设置和 tracker 代次为准。
    pub async fn poll_live_starts() -> Result<AnchorFollowRefreshStatus, String> {
        refresh_live_statuses(RefreshMode::Background).await
    }

    /// 返回全部分组标签，按名称升序排列。
    pub async fn list_tags() -> Result<Vec<AnchorTagItem>, String> {
        run_database(|| {
            store::read_database(|connection| {
                rlive_follow::list_tags(connection)
                    .map(|tags| tags.into_iter().map(AnchorTagItem::from).collect())
                    .map_err(|error| error.to_string())
            })
        })
        .await
    }

    /// 新建或重命名一个分组标签，并返回规范化后的记录。
    ///
    /// 名称会去除首尾空白且最多 32 个字符；未提供 `id` 时生成 UUID。
    /// 提供的 `id` 已不存在时返回错误，不会重新创建该标签。
    pub async fn save_tag(name: String, id: Option<String>) -> Result<AnchorTagItem, String> {
        let id = id
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty());
        run_database(move || {
            store::write_database(move |connection| {
                rlive_follow::save_tag(connection, &name, id.as_deref())
                    .map(AnchorTagItem::from)
                    .map_err(|error| error.to_string())
            })
        })
        .await
    }

    /// 删除一个分组标签，并在同一事务中清理所有关注里的引用。
    pub async fn remove_tag(id: String) -> Result<(), String> {
        run_database(move || {
            store::write_database(move |connection| {
                rlive_follow::remove_tag(connection, &id).map_err(|error| error.to_string())
            })
        })
        .await
    }

    /// 设置一条关注的分组标签。
    ///
    /// 标签 id 会去重；任何一个标签不存在时整次写入失败。该操作只更新
    /// 标签字段，不改动关注的其他配置。
    pub async fn set_tags(
        site_id: String,
        room_id: String,
        tag_ids: Vec<String>,
    ) -> Result<(), String> {
        let site_id = site_id.trim().to_string();
        let room_id = room_id.trim().to_string();
        if site_id.is_empty() || room_id.is_empty() {
            return Err("invalid_follow: 平台标识和房间号不能为空".into());
        }
        run_database(move || {
            store::write_database(move |connection| {
                rlive_follow::set_tags(connection, &site_id, &room_id, &tag_ids)
                    .map_err(|error| error.to_string())
            })
        })
        .await
    }
}

async fn refresh_live_statuses(mode: RefreshMode) -> Result<AnchorFollowRefreshStatus, String> {
    let _gate = match RefreshGate::try_begin() {
        Some(gate) => gate,
        None if mode == RefreshMode::Background => return Ok(empty_refresh_status()),
        None => {
            return Err("follow_refresh_in_progress: 正在检查主播开播状态，请稍后再试".to_owned());
        }
    };

    let round = run_database(move || {
        store::read_database(|connection| {
            let _tracker = lock_tracker_sync();
            let notifications_enabled =
                crate::settings::get_live_start_notifications_enabled(connection)
                    .map_err(|error| error.to_string())?;
            if mode == RefreshMode::Background && !notifications_enabled {
                return Ok(None);
            }
            let preferences = crate::settings::get_live_site_preferences(connection)
                .map_err(|error| error.to_string())?;
            let enabled: HashSet<&str> = rlive_settings::site::enabled_site_ids(
                preferences.disabled_site_ids.iter().map(String::as_str),
            )
            .into_iter()
            .collect();
            let targets = rlive_follow::list(connection)
                .map_err(|error| error.to_string())?
                .into_iter()
                .filter(|follow| enabled.contains(follow.site_id.as_str()))
                .map(ProbeTarget::from)
                .collect::<Vec<_>>();
            if targets.is_empty() {
                return Ok(None);
            }
            let token = follow_notifications()
                .begin_refresh(notifications_enabled)
                .map_err(|error| error.to_string())?;
            Ok(Some((targets, token)))
        })
    })
    .await?;

    let Some((targets, token)) = round else {
        return Ok(empty_refresh_status());
    };
    let attempted = targets.len();
    let route = crate::configured_proxy_route().map_err(|error| error.message().to_owned())?;
    let probes =
        run_network(async move { Ok::<_, String>(probe_statuses(targets, route).await) }).await?;

    let (refreshed, started) = run_database(move || {
        store::write_database(move |connection| {
            let _tracker = lock_tracker_sync();
            // 网络等待期间设置可能从任意写入路径改变。收尾必须重新读取，
            // 不能使用刷新开始时缓存的开关值。
            let current_enabled = crate::settings::get_live_start_notifications_enabled(connection)
                .map_err(|error| error.to_string())?;
            let now = now_millis();
            let observations: Vec<_> = probes
                .iter()
                .map(|probe| LiveStatusObservation {
                    site_id: probe.site_id.clone(),
                    room_id: probe.room_id.clone(),
                    user_name: probe.user_name.clone(),
                    state: probe.observation_state(),
                })
                .collect();
            let plan = follow_notifications()
                .plan_round(&token, current_enabled, &observations)
                .map_err(|error| error.to_string())?;

            let mut selected_observations = Vec::new();
            let mut updates = Vec::new();
            for (probe, observation) in probes.into_iter().zip(observations) {
                if !plan.allows(&probe.site_id, &probe.room_id) {
                    continue;
                }
                updates.push(probe.into_update(now));
                selected_observations.push(observation);
            }

            // 只更新读取快照之后没有变化的行。旧宿主刷新、取消后重加
            // 等写入会改变 updated_at，使这里的慢请求自然失效。
            let applied = rlive_follow::apply_live_status_batch_if_current(connection, &updates)
                .map_err(|error| error.to_string())?;
            let committed: Vec<_> = applied
                .iter()
                .filter_map(|index| selected_observations.get(*index).cloned())
                .collect();
            let started = follow_notifications()
                .record_round(&token, current_enabled, &committed)
                .map_err(|error| error.to_string())?
                .into_iter()
                .map(|notification| AnchorFollowLiveStarted {
                    site_id: notification.site_id,
                    room_id: notification.room_id,
                    user_name: notification.user_name,
                })
                .collect();
            let refreshed = u32::try_from(applied.len()).unwrap_or(u32::MAX);
            Ok((refreshed, started))
        })
    })
    .await?;

    Ok(AnchorFollowRefreshStatus {
        attempted: u32::try_from(attempted).unwrap_or(u32::MAX),
        refreshed,
        started,
    })
}

pub(crate) fn auto_record_enabled(site_id: &str, room_id: &str) -> Result<bool, String> {
    store::read_database(|connection| {
        let enabled =
            rlive_follow::list_auto_record(connection).map_err(|error| error.to_string())?;
        Ok(enabled
            .iter()
            .any(|item| item.site_id == site_id && item.room_id == room_id))
    })
}

pub(crate) async fn poll_auto_recording() -> Result<Vec<AutoRecordingTarget>, String> {
    let (targets, route) = run_database(|| {
        let loaded = store::read(None, |connection| {
            let settings = crate::settings::read_settings(connection)?;
            let enabled = rlive_settings::site::enabled_site_ids(
                settings.disabled_site_ids.iter().map(String::as_str),
            );
            let targets = rlive_follow::list_auto_record(connection)
                .map_err(|error| rlive_history::HistoryError::new(error.code(), error.message()))?
                .into_iter()
                .filter(|item| enabled.contains(&item.site_id.as_str()))
                .map(ProbeTarget::from)
                .collect::<Vec<_>>();
            Ok((targets, settings.proxy_route()))
        });
        match loaded {
            Err(error) if error.code() == "history_database_missing" => {
                Ok((Vec::new(), ProxyRoute::Direct))
            }
            result => result.map_err(|error| error.to_string()),
        }
    })
    .await?;
    if targets.is_empty() {
        return Ok(Vec::new());
    }
    run_network(async move {
        let probes = probe_statuses(targets.clone(), route).await;
        Ok(targets
            .into_iter()
            .map(|target| {
                let probe = probes.iter().find(|probe| {
                    probe.site_id == target.site_id && probe.room_id == target.room_id
                });
                AutoRecordingTarget {
                    site_id: target.site_id,
                    room_id: target.room_id,
                    live: probe.map(|entry| entry.status.status),
                    live_started_at: probe.and_then(|entry| entry.status.live_started_at),
                }
            })
            .collect())
    })
    .await
}

async fn probe_statuses(targets: Vec<ProbeTarget>, route: ProxyRoute) -> Vec<ProbeStatus> {
    let mut probes = Vec::with_capacity(targets.len());
    for chunk in targets.chunks(REFRESH_CONCURRENCY) {
        let mut tasks = JoinSet::new();
        for target in chunk {
            let target = target.clone();
            let route = route.clone();
            tasks.spawn(async move {
                let site_id = target.site_id.as_str();
                let room_id = target.room_id.as_str();
                let status = STATUS_PROBES
                    .observe(site_id, room_id, &route, async {
                        match tokio::time::timeout(
                            REFRESH_TIMEOUT,
                            crate::live::room_live_status(site_id, room_id, &route),
                        )
                        .await
                        {
                            Ok(Ok(status)) => Some(status),
                            _ => None,
                        }
                    })
                    .await;
                status.map(|status| (target, status))
            });
        }
        while let Some(joined) = tasks.join_next().await {
            let Ok(Some((target, status))) = joined else {
                continue;
            };
            probes.push(ProbeStatus {
                site_id: target.site_id,
                room_id: target.room_id,
                user_name: target.user_name,
                status,
                was_live: target.was_live,
                live_started_at: target.live_started_at,
                snapshot_updated_at: target.snapshot_updated_at,
            });
        }
    }
    probes
}

async fn run_database<T, F>(task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    blocking(task)
        .await
        .map_err(|error| format!("follow_database_error: 数据库任务异常结束: {error}"))?
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(i64::MAX as u128) as i64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use tokio::sync::Notify;

    fn live() -> LiveRoomStatus {
        LiveRoomStatus {
            status: true,
            live_started_at: Some(100),
        }
    }

    fn offline() -> LiveRoomStatus {
        LiveRoomStatus {
            status: false,
            live_started_at: None,
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn in_flight_probe_is_shared_by_room_and_route() {
        let probes = Arc::new(StatusProbes::new(REFRESH_CONCURRENCY));
        let calls = Arc::new(AtomicUsize::new(0));
        let started = Arc::new(Notify::new());
        let release = Arc::new(Notify::new());
        let route = ProxyRoute::Direct;

        let spawn = |probes: Arc<StatusProbes>,
                     calls: Arc<AtomicUsize>,
                     started: Arc<Notify>,
                     release: Arc<Notify>| {
            let route = route.clone();
            tokio::spawn(async move {
                probes
                    .observe("bilibili", "1", &route, async move {
                        calls.fetch_add(1, Ordering::SeqCst);
                        started.notify_one();
                        release.notified().await;
                        Some(live())
                    })
                    .await
            })
        };

        let first = spawn(
            Arc::clone(&probes),
            Arc::clone(&calls),
            Arc::clone(&started),
            Arc::clone(&release),
        );
        let second = spawn(
            Arc::clone(&probes),
            Arc::clone(&calls),
            Arc::clone(&started),
            Arc::clone(&release),
        );

        started.notified().await;
        release.notify_one();
        assert_eq!(first.await.unwrap(), Some(live()));
        assert_eq!(second.await.unwrap(), Some(live()));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn successful_result_is_reused_until_its_cache_expires() {
        let probes = StatusProbes::with_cache_ttl(REFRESH_CONCURRENCY, Duration::from_millis(20));
        let calls = AtomicUsize::new(0);
        let route = ProxyRoute::Direct;

        let first = probes
            .observe("bilibili", "1", &route, async {
                calls.fetch_add(1, Ordering::SeqCst);
                Some(live())
            })
            .await;
        let second = probes
            .observe("bilibili", "1", &route, async {
                calls.fetch_add(1, Ordering::SeqCst);
                Some(offline())
            })
            .await;

        assert_eq!(first, Some(live()));
        assert_eq!(second, Some(live()));
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        tokio::time::sleep(Duration::from_millis(30)).await;
        let third = probes
            .observe("bilibili", "1", &route, async {
                calls.fetch_add(1, Ordering::SeqCst);
                Some(offline())
            })
            .await;

        assert_eq!(third, Some(offline()));
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn failed_result_is_reused_without_becoming_an_offline_observation() {
        let probes = StatusProbes::new(REFRESH_CONCURRENCY);
        let calls = AtomicUsize::new(0);
        let route = ProxyRoute::Direct;

        let first = probes
            .observe("bilibili", "1", &route, async {
                calls.fetch_add(1, Ordering::SeqCst);
                None
            })
            .await;
        let second = probes
            .observe("bilibili", "1", &route, async {
                calls.fetch_add(1, Ordering::SeqCst);
                Some(live())
            })
            .await;

        assert_eq!(first, None);
        assert_eq!(second, None);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn different_proxy_routes_do_not_share_probe_results() {
        let probes = StatusProbes::new(REFRESH_CONCURRENCY);
        let calls = AtomicUsize::new(0);
        let direct = ProxyRoute::Direct;
        let custom = ProxyRoute::Custom("http://127.0.0.1:7890".into());

        let first = probes
            .observe("bilibili", "1", &direct, async {
                calls.fetch_add(1, Ordering::SeqCst);
                Some(offline())
            })
            .await;
        let second = probes
            .observe("bilibili", "1", &custom, async {
                calls.fetch_add(1, Ordering::SeqCst);
                Some(live())
            })
            .await;

        assert_eq!(first, Some(offline()));
        assert_eq!(second, Some(live()));
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn network_slots_limit_actual_probe_concurrency() {
        let probes = Arc::new(StatusProbes::new(2));
        let active = Arc::new(AtomicUsize::new(0));
        let maximum = Arc::new(AtomicUsize::new(0));
        let mut tasks = Vec::new();
        let route = ProxyRoute::Direct;

        for index in 0..4 {
            let probes = Arc::clone(&probes);
            let active = Arc::clone(&active);
            let maximum = Arc::clone(&maximum);
            let route = route.clone();
            tasks.push(tokio::spawn(async move {
                probes
                    .observe("bilibili", &index.to_string(), &route, async move {
                        let current = active.fetch_add(1, Ordering::SeqCst) + 1;
                        maximum.fetch_max(current, Ordering::SeqCst);
                        tokio::time::sleep(Duration::from_millis(20)).await;
                        active.fetch_sub(1, Ordering::SeqCst);
                        Some(live())
                    })
                    .await
            }));
        }

        for task in tasks {
            assert_eq!(task.await.unwrap(), Some(live()));
        }
        assert!(maximum.load(Ordering::SeqCst) <= 2);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn cancelled_probe_does_not_block_the_next_attempt() {
        let probes = Arc::new(StatusProbes::new(REFRESH_CONCURRENCY));
        let started = Arc::new(Notify::new());
        let route = ProxyRoute::Direct;

        let task = {
            let probes = Arc::clone(&probes);
            let started = Arc::clone(&started);
            let route = route.clone();
            tokio::spawn(async move {
                probes
                    .observe("bilibili", "1", &route, async move {
                        started.notify_one();
                        std::future::pending::<Option<LiveRoomStatus>>().await
                    })
                    .await
            })
        };

        started.notified().await;
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());

        let retried = probes
            .observe("bilibili", "1", &route, async { Some(live()) })
            .await;
        assert_eq!(retried, Some(live()));
    }
}
