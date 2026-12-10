use std::fmt;

/// 配置档案解析、导出与导入返回的结构化错误。
///
/// `code` 是稳定错误码，`message` 供人阅读。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProfileError {
    pub code: String,
    pub message: String,
}

impl ProfileError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }

    pub fn code(&self) -> &str {
        &self.code
    }

    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for ProfileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for ProfileError {}

impl From<rusqlite::Error> for ProfileError {
    fn from(error: rusqlite::Error) -> Self {
        Self::new("db_error", error.to_string())
    }
}

impl From<rlive_follow::FollowError> for ProfileError {
    fn from(error: rlive_follow::FollowError) -> Self {
        Self::new(error.code(), error.message())
    }
}

impl From<rlive_history::HistoryError> for ProfileError {
    fn from(error: rlive_history::HistoryError) -> Self {
        Self::new(error.code(), error.message())
    }
}

impl From<rlive_iptv::IptvError> for ProfileError {
    fn from(error: rlive_iptv::IptvError) -> Self {
        Self::new(error.code, error.message)
    }
}

impl From<rlive_settings::store::SettingsStoreError> for ProfileError {
    fn from(error: rlive_settings::store::SettingsStoreError) -> Self {
        Self::new(error.code(), error.message())
    }
}

pub type Result<T> = std::result::Result<T, ProfileError>;
