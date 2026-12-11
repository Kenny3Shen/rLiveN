use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

impl DownloadError {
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

impl fmt::Display for DownloadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for DownloadError {}

pub type DownloadResult<T> = Result<T, DownloadError>;

/// 错误文本可能来自上游，不能把带令牌的地址带进状态或 `entry.json`。
pub(crate) fn sanitize_error(message: &str) -> String {
    let mut output = String::with_capacity(message.len());
    let mut rest = message;
    loop {
        let next = ["http://", "https://"]
            .into_iter()
            .filter_map(|prefix| rest.find(prefix).map(|index| (index, prefix.len())))
            .min_by_key(|(index, _)| *index);
        let Some((index, prefix_len)) = next else {
            output.push_str(rest);
            break;
        };
        output.push_str(&rest[..index]);
        let url = &rest[index..];
        let end = url
            .char_indices()
            .skip(prefix_len)
            .find_map(|(offset, ch)| {
                (ch.is_whitespace() || matches!(ch, '"' | '\'' | ')' | ']' | '>' | ','))
                    .then_some(offset)
            })
            .unwrap_or(url.len());
        output.push_str("[链接已隐藏]");
        rest = &url[end..];
    }
    output
}

#[cfg(test)]
mod tests {
    use super::sanitize_error;

    #[test]
    fn strips_private_urls_from_persisted_errors() {
        let message = "取流失败：https://cdn.example/video.m4s?token=secret 和 http://x/y";
        let sanitized = sanitize_error(message);
        assert_eq!(sanitized, "取流失败：[链接已隐藏] 和 [链接已隐藏]");
        assert!(!sanitized.contains("token"));
    }
}
