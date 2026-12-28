//! rLive 的主播关注、标签与开播状态存储。
//!
//! 这里只放与界面无关的 SQL 与业务规则，供桌面应用和 Windows NSH 扩展共同
//! 使用。数据库的初始化、迁移、连接设置与版本校验仍由宿主负责；本 crate
//! 不创建数据库，也不在读写时补齐缺失的表。

mod error;
pub mod follow;
pub mod notifications;
pub mod video_favorite;
pub mod video_follow;

pub use error::{FollowError, Result};
pub use follow::{
    FollowLiveStatusGuardedUpdate, FollowLiveStatusUpdate, FollowRecord, SCHEMA,
    TAG_NAME_MAX_CHARS, TagRecord, add, apply_live_status_batch,
    apply_live_status_batch_if_current, list, list_auto_record, list_tags, normalize_tag_name,
    remove, remove_tag, save_tag, set_auto_record, set_tags, upsert, upsert_tag,
};
pub use notifications::{
    FOLLOW_LIVE_STARTED_EVENT, FollowLiveStartedPayload, FollowNotificationTracker,
    LiveStatusObservation, LiveStatusObservationState, RefreshToken, RoundPlan,
};
