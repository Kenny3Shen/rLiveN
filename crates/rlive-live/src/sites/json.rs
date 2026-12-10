//! 站点响应中宽松字段的取值工具：上游常把数字和字符串混用。

use serde_json::Value;

/// 平台提示可能混入 HTML、链接、控制字符或请求中的凭据。只返回长度有限、
/// 形态像普通业务说明的原始文本片段，调用方可直接展示，无需再做文本变换。
pub fn safe_upstream_text(text: &str, max_chars: usize) -> Option<&str> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > max_chars || text.chars().any(char::is_control) {
        return None;
    }
    let lower = text.to_ascii_lowercase();
    if text.parse::<i64>().is_ok()
        || matches!(
            lower.as_str(),
            "unknown" | "error" | "failed" | "null" | "none" | "ok" | "success"
        )
        || text.contains('<')
        || text.contains('>')
        || lower.contains("http://")
        || lower.contains("https://")
        || lower.contains("www.")
    {
        return None;
    }
    const SECRET_MARKERS: &[&str] = &[
        "sessdata=",
        "bili_jct=",
        "csrf=",
        "sessionid=",
        "sessionid_ss=",
        "authorization=",
        "bearer ",
        "password=",
        "passwd=",
        "token=",
        "jwt=",
        "acf_stk=",
        "acf_ltkid=",
        "acf_dmjwt_token=",
        "udb_cred=",
        "udb_biztoken=",
    ];
    if SECRET_MARKERS.iter().any(|marker| lower.contains(marker)) {
        return None;
    }
    Some(text)
}

/// 宽容读取整数：接受 JSON number（i64/u64）与十进制字符串（允许首尾空白）。
/// 超出 i64 的值视为无法识别，不回绕成负数。
pub fn json_i64_opt(v: &Value) -> Option<i64> {
    v.as_i64()
        .or_else(|| v.as_u64().and_then(|u| i64::try_from(u).ok()))
        .or_else(|| v.as_str()?.trim().parse().ok())
}

/// 同 [`json_i64_opt`]，缺失或无法解析时为 0；只用于展示类字段。
pub fn json_i64(v: &Value) -> i64 {
    json_i64_opt(v).unwrap_or(0)
}

/// 标量按文本取出，`null` 为空串，其他结构保留 JSON 文本。
pub fn json_str(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Null => String::new(),
        _ => v.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::safe_upstream_text;

    #[test]
    fn upstream_text_rejects_markup_links_placeholders_and_credential_echoes() {
        assert_eq!(
            safe_upstream_text(" 当前直播间已关闭发送功能 ", 120),
            Some("当前直播间已关闭发送功能")
        );
        for unsafe_text in [
            "<b>发送失败</b>",
            "详情见 https://example.com/error",
            "SESSDATA=secret",
            "authorization=Bearer secret",
            "unknown",
            "error",
            "10011",
            "发送\n失败",
        ] {
            assert_eq!(safe_upstream_text(unsafe_text, 120), None, "{unsafe_text}");
        }
        assert_eq!(safe_upstream_text(&"长".repeat(121), 120), None);
    }
}
