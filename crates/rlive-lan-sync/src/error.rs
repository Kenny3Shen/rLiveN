use std::fmt;

/// 局域网同步返回的结构化错误。
///
/// `code` 是稳定错误码，`message` 供界面展示，`retryable` 标记能否重试。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LanSyncError {
    code: String,
    message: String,
    retryable: bool,
}

impl LanSyncError {
    pub(crate) fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            retryable: false,
        }
    }

    pub(crate) fn retryable(mut self) -> Self {
        self.retryable = true;
        self
    }

    pub fn code(&self) -> &str {
        &self.code
    }

    pub fn message(&self) -> &str {
        &self.message
    }

    pub fn is_retryable(&self) -> bool {
        self.retryable
    }
}

impl fmt::Display for LanSyncError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for LanSyncError {}

pub type Result<T> = std::result::Result<T, LanSyncError>;
