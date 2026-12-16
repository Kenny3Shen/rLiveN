//! rLiveN 完整数据库的创建与数据迁移。
//!
//! `create` 负责无覆盖发布与旧事务文件检查，`schema` 负责当前版本的完整表
//! 结构和连接参数。新建时拒绝已有数据库、非普通文件或残留 sidecar。
//! 手动导入确认覆盖后，仅在已有库的写事务内替换标准表记录。

mod create;
mod error;
mod migrate;
pub mod schema;

pub use create::{
    create_new_database, create_new_database_with_contents, create_new_database_with_parents,
};
pub use error::{DbSchemaError, Result};
pub use migrate::{migrate_rlive_database, replace_rlive_database};
pub use schema::{
    HISTORY_RETENTION_LIMIT, RECORDING_WATCH_PROGRESS_RETENTION_LIMIT, SCHEMA_VERSION,
    VIDEO_HISTORY_RETENTION_LIMIT, open, open_in_memory,
};
