//! rLive 的本机历史存储。
//!
//! 这里只放与界面无关的 SQL 与业务规则，供桌面应用和
//! Windows NSH 扩展共同使用。数据库的初始化、迁移与连接设置仍由主应用负责；
//! 本 crate 只打开已经存在的数据库，并在读写前校验表结构，避免把缺失或错误
//! 的路径误建成空库。

mod creation;
pub mod danmaku;
pub mod danmaku_favorite;
mod database;
mod error;
pub mod live;
mod locations;
pub mod video;

pub use creation::{
    confirm_creation_path, migrate_selected_database, resolve_creation_target,
    resolve_or_migrate_database,
};
pub use database::{
    HISTORY_RETENTION_LIMIT, SCHEMA_VERSION, VIDEO_HISTORY_RETENTION_LIMIT,
    open_existing_read_only, open_existing_read_write,
};
pub use error::{HistoryError, Result};
pub use locations::{
    DATA_DIR_ENV, DB_PATH_ENV, configure_data_directory, resolve_existing_database,
};

#[cfg(any(test, feature = "test-support"))]
pub mod test_support;
