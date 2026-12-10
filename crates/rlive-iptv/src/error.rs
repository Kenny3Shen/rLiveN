/// IPTV 领域错误。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IptvError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

impl IptvError {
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
}

impl std::fmt::Display for IptvError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for IptvError {}

pub type Result<T> = std::result::Result<T, IptvError>;
