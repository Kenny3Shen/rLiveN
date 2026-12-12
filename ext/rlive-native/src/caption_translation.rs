use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use reqwest::StatusCode;
use serde_json::Value;

const ENDPOINT: &str = "https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&dj=1";
const BATCH_ENDPOINT: &str =
    "https://translate.google.com/_/TranslateWebserverUi/data/batchexecute";
const TIMEOUT: Duration = Duration::from_secs(8);
const MAX_TEXT_CHARS: usize = 5_000;
const MAX_BATCH_ITEMS: usize = 32;
const MAX_BATCH_CHARS: usize = 20_000;
const MAX_RESPONSE_BYTES: usize = 256 * 1024;
const INVALID_RESPONSE: &str = "Google 翻译返回的数据无效，请稍后重试";
static NEXT_BATCH_REQUEST_ID: AtomicU64 = AtomicU64::new(1_000);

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

pub(crate) async fn translate_batch(
    texts: Vec<String>,
    from: String,
    to: String,
) -> Result<Vec<String>, String> {
    if texts.len() > MAX_BATCH_ITEMS {
        return Err(format!("单次字幕翻译不能超过 {MAX_BATCH_ITEMS} 条"));
    }
    let texts = texts
        .into_iter()
        .map(|text| text.trim().to_owned())
        .collect::<Vec<_>>();
    let mut total_chars = 0_usize;
    for text in &texts {
        validate(text, &from, &to)?;
        total_chars = total_chars.saturating_add(text.chars().count());
    }
    if total_chars > MAX_BATCH_CHARS {
        return Err(format!("单次字幕翻译不能超过 {MAX_BATCH_CHARS} 个字符"));
    }
    let target = translation_target_language(&to);
    if texts.iter().all(String::is_empty) || from == target {
        return Ok(texts);
    }

    crate::run_network(async move {
        let route = tokio::task::spawn_blocking(crate::settings::configured_proxy_route)
            .await
            .map_err(|_| "无法读取字幕翻译代理设置".to_owned())?
            .map_err(|error| format!("无法读取字幕翻译代理设置：{}", error.message()))?;
        let client = crate::client_for_route(&route).map_err(|error| error.message)?;
        let endpoint = batch_endpoint();
        request_translation_batch(&client, &endpoint, &texts, &from, &to).await
    })
    .await
}

fn batch_endpoint() -> String {
    let request_id = NEXT_BATCH_REQUEST_ID.fetch_add(1, Ordering::Relaxed);
    format!(
        "{BATCH_ENDPOINT}?rpcids=MkEWBc&source-path=%2F&f.sid=&bl=&hl=en-US&soc-app=1&soc-platform=1&soc-device=1&_reqid={request_id}&rt=c"
    )
}

fn base36(mut value: usize) -> String {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if value == 0 {
        return "0".into();
    }
    let mut encoded = Vec::new();
    while value > 0 {
        encoded.push(DIGITS[value % 36] as char);
        value /= 36;
    }
    encoded.iter().rev().copied().collect()
}

fn batch_request_body(texts: &[String], from: &str, to: &str) -> Result<String, String> {
    let requests = texts
        .iter()
        .enumerate()
        .filter(|(_, text)| !text.is_empty())
        .map(|(index, text)| {
            let payload = serde_json::json!([[text, from, to, false], [null]]).to_string();
            serde_json::json!(["MkEWBc", payload, null, base36(index)])
        })
        .collect::<Vec<_>>();
    let request = serde_json::to_string(&serde_json::json!([requests]))
        .map_err(|_| INVALID_RESPONSE.to_owned())?;
    Ok(format!(
        "{}&",
        url::form_urlencoded::Serializer::new(String::new())
            .append_pair("f.req", &request)
            .finish()
    ))
}

async fn request_translation_batch(
    client: &reqwest::Client,
    endpoint: &str,
    texts: &[String],
    from: &str,
    to: &str,
) -> Result<Vec<String>, String> {
    let body = batch_request_body(texts, from, translation_target_language(to))?;
    tokio::time::timeout(TIMEOUT, async {
        let mut response = client
            .post(endpoint)
            .timeout(TIMEOUT)
            .header(
                reqwest::header::CONTENT_TYPE,
                "application/x-www-form-urlencoded;charset=UTF-8",
            )
            .body(body)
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
        let parsed = parse_batch_response(&body, texts.len())?;
        texts
            .iter()
            .enumerate()
            .map(|(index, text)| {
                if text.is_empty() {
                    Ok(String::new())
                } else {
                    parsed
                        .get(index)
                        .and_then(|result| result.clone())
                        .ok_or_else(|| INVALID_RESPONSE.to_owned())
                }
            })
            .collect()
    })
    .await
    .map_err(|_| "字幕翻译超时，请稍后重试".to_owned())?
}

fn parse_batch_response(body: &[u8], expected_count: usize) -> Result<Vec<Option<String>>, String> {
    let response = std::str::from_utf8(body).map_err(|_| INVALID_RESPONSE.to_owned())?;
    let response = response
        .strip_prefix(")]}'\n\n")
        .ok_or_else(|| INVALID_RESPONSE.to_owned())?;
    let mut translated = vec![None; expected_count];
    for line in response.lines().filter(|line| line.starts_with('[')) {
        let records: Value = serde_json::from_str(line).map_err(|_| INVALID_RESPONSE.to_owned())?;
        let Some(records) = records.as_array() else {
            return Err(INVALID_RESPONSE.into());
        };
        for record in records {
            let Some(record) = record.as_array() else {
                continue;
            };
            if record.first().and_then(Value::as_str) != Some("wrb.fr")
                || record.get(1).and_then(Value::as_str) != Some("MkEWBc")
            {
                continue;
            }
            let index = record
                .last()
                .and_then(Value::as_str)
                .and_then(|value| usize::from_str_radix(value, 36).ok())
                .filter(|index| *index < expected_count)
                .ok_or_else(|| INVALID_RESPONSE.to_owned())?;
            let payload = record
                .get(2)
                .and_then(Value::as_str)
                .ok_or_else(|| INVALID_RESPONSE.to_owned())?;
            let payload: Value =
                serde_json::from_str(payload).map_err(|_| INVALID_RESPONSE.to_owned())?;
            translated[index] = Some(parse_batch_translation(&payload)?);
        }
    }
    Ok(translated)
}

fn parse_batch_translation(payload: &Value) -> Result<String, String> {
    if let Some(parts) = payload.pointer("/1/0/0/5").and_then(Value::as_array) {
        let translated = parts
            .iter()
            .filter_map(|part| part.get(0).and_then(Value::as_str))
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        if !translated.trim().is_empty() {
            return Ok(translated.trim().to_owned());
        }
    }
    payload
        .pointer("/1/0/0/0")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| INVALID_RESPONSE.to_owned())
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

    fn batch_record(index: usize, original: &str, translated: &str) -> Value {
        let sentence = serde_json::json!([
            null,
            null,
            null,
            null,
            null,
            [[translated, null, null, null, null, null, original, 1]],
            null
        ]);
        let payload = serde_json::json!([[], [[sentence]], "zh-CN", 1, "en", []]).to_string();
        serde_json::json!(["wrb.fr", "MkEWBc", payload, null, null, null, base36(index)])
    }

    fn batch_response(records: Vec<Value>) -> Vec<u8> {
        let mut body = b")]}\'\n\n".to_vec();
        body.extend_from_slice(serde_json::json!(records).to_string().as_bytes());
        body.extend_from_slice(b"\n");
        body
    }

    #[test]
    fn batch_translation_parses_response_by_base36_index() {
        let body = batch_response(vec![
            batch_record(1, "world", "世界"),
            batch_record(0, "hello", "你好"),
        ]);
        assert_eq!(
            parse_batch_response(&body, 2).unwrap(),
            [Some("你好".into()), Some("世界".into())]
        );
        assert_eq!(base36(0), "0");
        assert_eq!(base36(35), "z");
        assert_eq!(base36(36), "10");
    }

    #[test]
    fn batch_translation_encodes_texts_and_keeps_empty_slots() {
        let texts = vec![" Hello & + ".to_owned(), String::new(), "世界".to_owned()];
        let body = batch_request_body(&texts, "auto", translation_target_language("auto")).unwrap();
        let fields: Vec<_> = url::form_urlencoded::parse(body.as_bytes())
            .into_owned()
            .collect();
        assert_eq!(fields.len(), 1);
        let request: Value = serde_json::from_str(&fields[0].1).unwrap();
        let jobs = request[0].as_array().unwrap();
        assert_eq!(jobs.len(), 2);
        assert_eq!(jobs[0][0], "MkEWBc");
        assert_eq!(jobs[0][3], "0");
        assert_eq!(jobs[1][3], "2");
        let first: Value = serde_json::from_str(jobs[0][1].as_str().unwrap()).unwrap();
        assert_eq!(first[0][0], " Hello & + ");
        assert_eq!(first[0][1], "auto");
        assert_eq!(first[0][2], "zh-CN");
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
    async fn batch_translation_posts_encoded_form_through_the_selected_proxy() {
        let response = batch_response(vec![
            batch_record(0, "Hello", "你好"),
            batch_record(1, "world", "世界"),
        ]);
        let (client, server) = response_proxy(http_response("200 OK", &response)).await;
        let endpoint = batch_endpoint().replacen("https://", "http://", 1);
        let texts = vec!["Hello".to_owned(), "world".to_owned()];
        let translated = request_translation_batch(&client, &endpoint, &texts, "auto", "auto")
            .await
            .unwrap();
        assert_eq!(translated, ["你好", "世界"]);
        let request = server.await.unwrap();
        assert!(request.starts_with(&format!("POST {endpoint} HTTP/1.1\r\n")));
        assert!(
            request
                .to_ascii_lowercase()
                .contains("content-type: application/x-www-form-urlencoded;charset=utf-8")
        );
        let form = request.split_once("\r\n\r\n").unwrap().1;
        let fields: Vec<_> = url::form_urlencoded::parse(form.as_bytes())
            .into_owned()
            .collect();
        assert_eq!(fields.len(), 1);
        let payload: Value = serde_json::from_str(&fields[0].1).unwrap();
        assert_eq!(payload[0].as_array().unwrap().len(), 2);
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
    async fn translation_live_google_batch_public_samples() {
        let route =
            rlive_settings::proxy::ProxyRoute::System(rlive_settings::proxy::system_proxy());
        let client = crate::client_for_route(&route).unwrap();
        let texts = vec!["Hello, world!".into(), "こんにちは、世界！".into()];
        let translated =
            request_translation_batch(&client, &batch_endpoint(), &texts, "auto", "auto")
                .await
                .unwrap();
        assert_eq!(translated.len(), texts.len());
        for text in translated {
            println!("{text}");
            assert!(text.contains("世界"), "{text}");
        }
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
