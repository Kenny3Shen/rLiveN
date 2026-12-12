use std::time::Duration;

use reqwest::StatusCode;
use serde_json::Value;

const ENDPOINT: &str = "https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&dj=1";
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

fn translation_target_language(to: &str) -> &str {
    // Google 只对源语言提供自动检测；tl=auto 会原样返回字幕。
    // 兼容已保存的 auto 目标，映射到应用默认的简体中文。
    if to == "auto" { "zh-CN" } else { to }
}

pub(crate) async fn translate(text: String, from: String, to: String) -> Result<String, String> {
    let text = text.trim().to_owned();
    validate(&text, &from, &to)?;
    let to = translation_target_language(&to).to_owned();
    if text.is_empty() || from == to {
        return Ok(text);
    }
    crate::run_network(async move {
        let route = tokio::task::spawn_blocking(crate::settings::configured_proxy_route)
            .await
            .map_err(|_| "无法读取字幕翻译代理设置".to_owned())?
            .map_err(|error| format!("无法读取字幕翻译代理设置：{}", error.message()))?;
        let client = crate::client_for_route(&route).map_err(|error| error.message)?;
        request_translation(&client, ENDPOINT, &text, &from, &to).await
    })
    .await
}

async fn request_translation(
    client: &reqwest::Client,
    endpoint: &str,
    text: &str,
    from: &str,
    to: &str,
) -> Result<String, String> {
    tokio::time::timeout(TIMEOUT, async {
        let mut response = client
            .post(endpoint)
            .timeout(TIMEOUT)
            .form(&[
                ("sl", from),
                ("tl", translation_target_language(to)),
                ("q", text),
            ])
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
        assert_eq!(translation_target_language("auto"), "zh-CN");
        assert_eq!(translation_target_language("zh-TW"), "zh-TW");
        assert_eq!(translation_target_language("en"), "en");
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
        assert_eq!(
            translate(" 中文 ".into(), "zh-CN".into(), "auto".into())
                .await
                .unwrap(),
            "中文"
        );
        assert!(
            translate("hello".into(), "auto".into(), "unknown".into())
                .await
                .is_err()
        );
    }

    // 回环 HTTP 代理同时捕获请求，避免测试读取用户设置或访问外网。
    async fn response_proxy(
        response: Vec<u8>,
    ) -> (reqwest::Client, tokio::task::JoinHandle<String>) {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            tokio::time::timeout(Duration::from_secs(3), async move {
                let (stream, _) = listener.accept().await.unwrap();
                let mut stream = BufReader::new(stream);
                let mut request = String::new();
                let mut content_length = 0;
                loop {
                    let mut line = String::new();
                    assert_ne!(stream.read_line(&mut line).await.unwrap(), 0);
                    if let Some(length) = line.to_ascii_lowercase().strip_prefix("content-length:")
                    {
                        content_length = length.trim().parse::<usize>().unwrap();
                    }
                    request.push_str(&line);
                    if line == "\r\n" {
                        break;
                    }
                }
                let mut body = vec![0; content_length];
                stream.read_exact(&mut body).await.unwrap();
                request.push_str(std::str::from_utf8(&body).unwrap());
                // 超限时客户端可能提前关闭连接。
                let _ = stream.write_all(&response).await;
                request
            })
            .await
            .unwrap()
        });
        let route = rlive_settings::proxy::ProxyRoute::Custom(format!("http://{address}"));
        (crate::client_for_route(&route).unwrap(), server)
    }

    fn http_response(status: &str, body: &[u8]) -> Vec<u8> {
        let mut response = format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        )
        .into_bytes();
        response.extend_from_slice(body);
        response
    }

    #[tokio::test]
    async fn translation_posts_encoded_form_through_the_selected_proxy() {
        let body = br#"{"sentences":[{"trans":"translated"}],"src":"ja"}"#;
        let (client, server) = response_proxy(http_response("200 OK", body)).await;
        let endpoint = ENDPOINT.replacen("https://", "http://", 1);
        let translated =
            request_translation(&client, &endpoint, "こんにちは &+?\n世界", "auto", "auto")
                .await
                .unwrap();
        assert_eq!(translated, "translated");
        let request = server.await.unwrap();
        assert!(request.starts_with(&format!("POST {endpoint} HTTP/1.1\r\n")));
        assert!(
            request
                .to_ascii_lowercase()
                .contains("content-type: application/x-www-form-urlencoded\r\n")
        );
        let form = request.split_once("\r\n\r\n").unwrap().1;
        let fields: Vec<_> = url::form_urlencoded::parse(form.as_bytes())
            .into_owned()
            .collect();
        assert_eq!(
            fields,
            [
                ("sl".into(), "auto".into()),
                ("tl".into(), "zh-CN".into()),
                ("q".into(), "こんにちは &+?\n世界".into())
            ]
        );
    }

    #[tokio::test]
    async fn translation_bounds_response_with_or_without_content_length() {
        let mut boundary = br#"{"sentences":[{"trans":"ok"}]}"#.to_vec();
        boundary.resize(MAX_RESPONSE_BYTES, b' ');
        for chunked in [false, true] {
            for oversized in [false, true] {
                let mut body = boundary.clone();
                if oversized {
                    body.push(b' ');
                }
                let response = if chunked {
                    let mut response = format!(
                        "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n",
                        body.len()
                    ).into_bytes();
                    response.extend_from_slice(&body);
                    response.extend_from_slice(b"\r\n0\r\n\r\n");
                    response
                } else {
                    http_response("200 OK", &body)
                };
                let (client, server) = response_proxy(response).await;
                let result =
                    request_translation(&client, "http://translate.invalid/", "hello", "en", "ja")
                        .await;
                if oversized {
                    assert_eq!(result.unwrap_err(), INVALID_RESPONSE);
                } else {
                    assert_eq!(result.unwrap(), "ok");
                }
                server.await.unwrap();
            }
        }
    }

    #[tokio::test]
    async fn translation_reports_http_and_invalid_body_errors() {
        for (status, body, expected) in [
            (
                "429 Too Many Requests",
                "blocked",
                status_error(StatusCode::TOO_MANY_REQUESTS),
            ),
            (
                "403 Forbidden",
                "blocked",
                status_error(StatusCode::FORBIDDEN),
            ),
            ("200 OK", "<html>blocked</html>", INVALID_RESPONSE.into()),
        ] {
            let (client, server) = response_proxy(http_response(status, body.as_bytes())).await;
            let error = request_translation(
                &client,
                "http://translate.invalid/",
                "hello",
                "auto",
                "zh-CN",
            )
            .await
            .unwrap_err();
            assert_eq!(error, expected);
            server.await.unwrap();
        }
    }

    #[tokio::test]
    async fn translation_times_out_while_reading_a_stalled_body() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = [0; 2048];
            stream.read(&mut request).await.unwrap();
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n{")
                .await
                .unwrap();
            std::future::pending::<()>().await;
        });
        let client = crate::client_for_route(&rlive_settings::proxy::ProxyRoute::Direct).unwrap();
        let result = tokio::time::timeout(
            TIMEOUT + Duration::from_secs(2),
            request_translation(&client, &endpoint, "hello", "auto", "zh-CN"),
        )
        .await;
        server.abort();
        assert_eq!(result.unwrap().unwrap_err(), "字幕翻译超时，请稍后重试");
    }

    #[tokio::test]
    #[ignore = "需要外网，使用公开样本和系统代理，不读取用户数据库"]
    async fn translation_live_google_public_samples() {
        let route =
            rlive_settings::proxy::ProxyRoute::System(rlive_settings::proxy::system_proxy());
        let client = crate::client_for_route(&route).unwrap();
        for text in ["Hello, world!", "こんにちは、世界！"] {
            let translated = request_translation(&client, ENDPOINT, text, "auto", "auto")
                .await
                .unwrap();
            println!("{text} => {translated}");
            assert_ne!(translated, text);
            assert!(translated.contains("世界"), "{translated}");
        }
    }

    #[test]
    fn translation_status_errors_are_chinese() {
        assert!(status_error(StatusCode::TOO_MANY_REQUESTS).contains("请求过于频繁"));
        assert!(status_error(StatusCode::FORBIDDEN).contains("HTTP 403"));
    }
}
