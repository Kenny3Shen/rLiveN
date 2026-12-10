use std::fmt;

/// 数据库 schema 初始化返回的结构化错误。
///
/// `code` 供扩展分支判断，`message` 供人阅读。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DbSchemaError {
    code: String,
    message: String,
}

impl DbSchemaError {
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

impl fmt::Display for DbSchemaError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for DbSchemaError {}

impl From<rusqlite::Error> for DbSchemaError {
    fn from(error: rusqlite::Error) -> Self {
        Self::new("db_error", error.to_string())
    }
}

pub type Result<T> = std::result::Result<T, DbSchemaError>;
