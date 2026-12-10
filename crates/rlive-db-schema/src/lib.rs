//! rLiveN 完整数据库的创建与数据迁移。
//!
//! `create` 负责无覆盖发布与旧事务文件检查，`schema` 负责当前版本的完整表
//! 结构和连接参数。已有数据库、空文件、非普通文件或残留 sidecar 一律拒绝，
//! 不覆盖、不补表，也不创建任何子集 schema。

mod create;
mod error;
mod migrate;
pub mod schema;

pub use create::{
    create_new_database, create_new_database_with_contents, create_new_database_with_parents,
};
pub use error::{DbSchemaError, Result};
pub use migrate::migrate_rlive_database;
pub use schema::{
    HISTORY_RETENTION_LIMIT, RECORDING_WATCH_PROGRESS_RETENTION_LIMIT, SCHEMA_VERSION,
    VIDEO_HISTORY_RETENTION_LIMIT, open, open_in_memory,
};
