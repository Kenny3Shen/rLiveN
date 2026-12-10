use serde::{Deserialize, Serialize};

/// 斗鱼签到域的结构化错误。
///
/// `code` 供宿主分支判断，`message` 供日志和界面使用，`retryable` 决定当天
/// 是否继续按 15 分钟 / 60 分钟退避重试。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DouyuCheckinError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

impl DouyuCheckinError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            retryable: false,
        }
    }

    pub fn retryable(mut self) -> Self {
        self.retryable = true;
        self
    }

    pub(crate) fn with_retryable(
        code: impl Into<String>,
        message: impl Into<String>,
        retryable: bool,
    ) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            retryable,
        }
    }
}

impl std::fmt::Display for DouyuCheckinError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for DouyuCheckinError {}

pub type Result<T> = std::result::Result<T, DouyuCheckinError>;
