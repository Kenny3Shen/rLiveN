use std::fmt;

/// 关注存储返回的结构化错误。
///
/// `code` 供调用方分支判断，`message` 供人阅读；主应用会把它映射为自己的
/// IPC 错误类型。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FollowError {
    code: String,
    message: String,
}

impl FollowError {
    /// 用稳定错误码和可读说明创建错误。
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }

    /// 稳定错误码。
    pub fn code(&self) -> &str {
        &self.code
    }

    /// 可读错误说明。
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for FollowError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for FollowError {}

impl From<rusqlite::Error> for FollowError {
    fn from(error: rusqlite::Error) -> Self {
        Self::new("db_error", error.to_string())
    }
}

/// 本 crate 的结果类型。
pub type Result<T> = std::result::Result<T, FollowError>;
