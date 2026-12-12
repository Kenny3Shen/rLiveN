use std::time::Duration;

use reqwest::StatusCode;
use serde_json::Value;

const ENDPOINT: &str = "https://translate.google.com/translate_a/single?client=at&dt=t&dt=rm&dj=1";
const TIMEOUT: Duration = Duration::from_secs(8);
const MAX_TEXT_CHARS: usize = 5_000;
const MAX_RESPONSE_BYTES: usize = 256 * 1024;
const INVALID_RESPONSE: &str = "Google 翻译返回的数据无效，请稍后重试";

pub(crate) fn is_supported_language(language: &str) -> bool {
    matches!(
        language,
        "ar" | "de"
            | "en"
            | "es"
            | "fr"
            | "hi"
            | "id"
            | "it"
            | "ja"
            | "ko"
            | "ms"
            | "nl"
            | "pl"
            | "pt"
            | "ru"
            | "th"
            | "tr"
            | "uk"
            | "vi"
            | "zh-CN"
            | "zh-TW"
    )
}

fn validate(text: &str, from: &str, to: &str) -> Result<(), String> {
    if from != "auto" && !is_supported_language(from) {
        return Err("不支持的字幕翻译源语言".into());
    }
    if to != "auto" && !is_supported_language(to) {
        return Err("不支持的字幕翻译目标语言".into());
    }
    if text.chars().count() > MAX_TEXT_CHARS {
        return Err(format!("字幕翻译文本不能超过 {MAX_TEXT_CHARS} 个字符"));
    }
    Ok(())
}

pub(crate) async fn translate(text: String, from: String, to: String) -> Result<String, String> {
    let text = text.trim().to_owned();
    validate(&text, &from, &to)?;
    if text.is_empty() || (from == to && from != "auto") {
        return Ok(text);
    }
    crate::run_network(async move {
        let route = tokio::task::spawn_blocking(crate::settings::configured_proxy_route)
            .await
            .map_err(|_| "无法读取字幕翻译代理设置".to_owned())?
            .map_err(|error| format!("无法读取字幕翻译代理设置：{}", error.message()))?;
        let client = crate::client_for_route(&route).map_err(|error| error.message)?;
        tokio::time::timeout(TIMEOUT, async move {
            let mut response = client
                .post(ENDPOINT)
                .timeout(TIMEOUT)
                .form(&[("sl", from), ("tl", to), ("q", text)])
                .send()
                .await
                .map_err(request_error)?;
            if !response.status().is_success() {
                return Err(status_error(response.status()));
            }
            let mut body = Vec::new();
            while let Some(chunk) = response.chunk().await.map_err(request_error)? {
                if body.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
                    return Err(INVALID_RESPONSE.into());
                }
                body.extend_from_slice(&chunk);
            }
            parse_response(&body)
        })
        .await
        .map_err(|_| "字幕翻译超时，请稍后重试".to_owned())?
    })
    .await
}

fn request_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "字幕翻译超时，请稍后重试".into()
    } else {
        "无法连接 Google 翻译，请检查网络或应用代理设置".into()
    }
}

fn status_error(status: StatusCode) -> String {
    if status == StatusCode::TOO_MANY_REQUESTS {
        "Google 翻译请求过于频繁，请稍后重试或更换应用代理".into()
    } else {
        format!(
            "Google 翻译暂时不可用（HTTP {}），请稍后重试",
            status.as_u16()
        )
    }
}

fn parse_response(body: &[u8]) -> Result<String, String> {
    let response: Value = serde_json::from_slice(body).map_err(|_| INVALID_RESPONSE.to_owned())?;
    let sentences = response["sentences"]
        .as_array()
        .ok_or_else(|| INVALID_RESPONSE.to_owned())?;
    let mut translated = String::new();
    for sentence in sentences {
        if let Some(text) = sentence.get("trans") {
            translated.push_str(text.as_str().ok_or_else(|| INVALID_RESPONSE.to_owned())?);
        } else if sentence.get("translit").and_then(Value::as_str).is_none() {
            return Err(INVALID_RESPONSE.into());
        }
    }
    let translated = translated.trim();
    if translated.is_empty() {
        return Err("Google 翻译返回了空字幕，请稍后重试".into());
    }
    Ok(translated.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn translation_joins_sentences_without_originals_or_pronunciation() {
        let body = serde_json::json!({
            "sentences": [
                { "trans": " 你好，", "orig": "Hello, " },
                { "trans": "世界！ ", "orig": "world!" },
                { "translit": "nǐ hǎo" }
            ],
        });
        let translated = parse_response(body.to_string().as_bytes()).unwrap();
        assert_eq!(translated, "你好，世界！");
    }

    #[test]
    fn translation_rejects_malformed_and_incomplete_responses() {
        for body in [
            "<html>blocked</html>",
            "null",
            "[]",
            "{}",
            r#"{"sentences":null}"#,
            r#"{"sentences":[{"trans":"完成"},{"trans":null}]}"#,
            r#"{"sentences":[{"trans":"完成"},{}]}"#,
            r#"{"sentences":[{"trans":3}]}"#,
        ] {
            assert_eq!(
                parse_response(body.as_bytes()).unwrap_err(),
                INVALID_RESPONSE
            );
        }
        for body in [
            r#"{"sentences":[]}"#,
            r#"{"sentences":[{"trans":"  \n"}]}"#,
            r#"{"sentences":[{"translit":"hello"}]}"#,
        ] {
            assert!(
                parse_response(body.as_bytes())
                    .unwrap_err()
                    .contains("空字幕")
            );
        }
    }

    #[test]
    fn translation_validates_languages_and_unicode_length() {
        assert!(validate(&"中".repeat(MAX_TEXT_CHARS), "auto", "zh-CN").is_ok());
        assert!(validate("你好", "auto", "auto").is_ok());
        assert!(validate(&"🙂".repeat(MAX_TEXT_CHARS + 1), "en", "zh-TW").is_err());
        assert!(validate("hello", "auto", "auto").is_ok());
        for (from, to) in [("EN", "zh-CN"), ("auto", "zh"), (" en", "ja"), ("en", "")] {
            assert!(validate("hello", from, to).is_err());
        }
    }

    #[tokio::test]
    async fn translation_skips_empty_or_identical_language_requests() {
        assert_eq!(
            translate(" \n".into(), "auto".into(), "zh-CN".into())
                .await
                .unwrap(),
            ""
        );
        assert_eq!(
            translate(" 原文 ".into(), "ja".into(), "ja".into())
                .await
                .unwrap(),
            "原文"
        );
        assert!(
            translate("hello".into(), "auto".into(), "unknown".into())
                .await
                .is_err()
        );
    }

    #[test]
    fn translation_status_errors_are_chinese() {
        assert!(status_error(StatusCode::TOO_MANY_REQUESTS).contains("请求过于频繁"));
        assert!(status_error(StatusCode::FORBIDDEN).contains("HTTP 403"));
    }
}
