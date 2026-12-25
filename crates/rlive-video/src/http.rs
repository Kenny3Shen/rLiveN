use std::collections::BTreeMap;
use std::sync::Mutex;
use std::time::Duration;

use reqwest::{Client, StatusCode};
use rlive_live::sites::bilibili::api::{
    as_i64, as_str, avatar_thumb, now_unix, parse_buvid, parse_wbi_keys, strip_em_tags,
    wbi_sign_params,
};
use serde_json::Value;

use crate::VideoError;
use crate::model::media_error;

pub(crate) const VIDEO_REFERER: &str = "https://www.bilibili.com";
const VIDEO_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

pub(crate) struct BiliHttp {
    client: Client,
    cookie: String,
    wbi: Mutex<Option<(String, String)>>,
    buvid: Mutex<Option<(String, String)>>,
}

impl BiliHttp {
    pub fn new(client: Client, cookie: &str) -> Self {
        Self {
            client,
            cookie: active_cookie(cookie, now_unix()),
            wbi: Mutex::new(None),
            buvid: Mutex::new(None),
        }
    }

    pub fn client(&self) -> &Client {
        &self.client
    }

    pub fn cookie(&self) -> &str {
        &self.cookie
    }

    fn base_request(&self, url: &str, include_cookie: bool) -> reqwest::RequestBuilder {
        let request = self
            .client
            .get(url)
            .header("user-agent", VIDEO_USER_AGENT)
            .header("referer", VIDEO_REFERER)
            .timeout(Duration::from_secs(25));
        if !include_cookie {
            return request;
        }
        let cookie = self.cookie_with_device_ids();
        if cookie.is_empty() {
            request
        } else {
            request.header("cookie", cookie)
        }
    }

    fn has_session_cookie(&self) -> bool {
        rlive_live::sites::cookie::cookie_pairs(&self.cookie)
            .iter()
            .any(|(name, value)| name.eq_ignore_ascii_case("SESSDATA") && !value.is_empty())
    }

    fn cookie_with_device_ids(&self) -> String {
        let ids = self
            .buvid
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let Some((buvid3, buvid4)) = ids else {
            return self.cookie.clone();
        };
        merge_cookie_value(
            &merge_cookie_value(&self.cookie, "buvid3", &buvid3),
            "buvid4",
            &buvid4,
        )
    }

    async fn send(
        &self,
        url: &str,
        query: &[(String, String)],
        public: bool,
        raw: bool,
        extra_headers: &[(&str, String)],
    ) -> crate::VideoResult<String> {
        let (mut status, mut text) = self
            .send_once(url, query, public, extra_headers, true)
            .await?;
        if !public
            && !raw
            && status.is_success()
            && self.has_session_cookie()
            && serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|root| root.get("code").and_then(Value::as_i64))
                == Some(-101)
        {
            (status, text) = self
                .send_once(url, query, true, extra_headers, false)
                .await?;
        }
        if status == StatusCode::TOO_MANY_REQUESTS {
            return Err(media_error("bilibili_rate_limit", "Bilibili 请求过于频繁").retryable());
        }
        if status == StatusCode::PRECONDITION_FAILED {
            return Err(media_error(
                "bilibili_restricted",
                "Bilibili 暂时拒绝该请求",
            ));
        }
        if !status.is_success() {
            let body = text.chars().take(200).collect::<String>();
            return Err(media_error(
                "bilibili_http",
                format!("Bilibili 返回 HTTP {}：{body}", status.as_u16()),
            ));
        }
        if !raw {
            let root: Value = serde_json::from_str(&text)
                .map_err(|error| media_error("bilibili_json", format!("Bilibili JSON：{error}")))?;
            if let Some(code) = root.get("code").and_then(Value::as_i64)
                && code != 0
            {
                let message = root
                    .get("message")
                    .or_else(|| root.get("msg"))
                    .map(as_str)
                    .filter(|message| !message.is_empty())
                    .unwrap_or_else(|| format!("code={code}"));
                return Err(media_error("bilibili_api", message));
            }
        }
        Ok(text)
    }

    async fn send_once(
        &self,
        url: &str,
        query: &[(String, String)],
        public: bool,
        extra_headers: &[(&str, String)],
        include_cookie: bool,
    ) -> crate::VideoResult<(StatusCode, String)> {
        let mut request = self
            .base_request(url, include_cookie && !public)
            .query(query);
        for (name, value) in extra_headers {
            request = request.header(*name, value);
        }
        let response = request
            .send()
            .await
            .map_err(|error| http_error("Bilibili 请求失败", &error))?;
        let status = response.status();
        let text = response
            .text()
            .await
            .map_err(|error| http_error("Bilibili 响应读取失败", &error))?;
        Ok((status, text))
    }

    pub async fn json(&self, url: &str, query: &[(String, String)]) -> crate::VideoResult<Value> {
        let text = self.send(url, query, false, false, &[]).await?;
        parse_json(&text, "Bilibili")
    }

    pub async fn json_unchecked(
        &self,
        url: &str,
        query: &[(String, String)],
    ) -> crate::VideoResult<Value> {
        let text = self.send(url, query, false, true, &[]).await?;
        parse_json(&text, "Bilibili")
    }

    pub async fn public_json(
        &self,
        url: &str,
        query: &[(String, String)],
    ) -> crate::VideoResult<Value> {
        let text = self.send(url, query, true, false, &[]).await?;
        parse_json(&text, "Bilibili")
    }

    pub async fn json_with_buvid(
        &self,
        url: &str,
        query: &[(String, String)],
    ) -> crate::VideoResult<Value> {
        let (buvid, _) = self.ensure_buvid().await;
        let extra = if buvid.is_empty() {
            Vec::new()
        } else {
            vec![("buvid", buvid)]
        };
        let text = self.send(url, query, false, false, &extra).await?;
        parse_json(&text, "Bilibili")
    }

    pub async fn text(&self, url: &str) -> crate::VideoResult<String> {
        self.send(url, &[], false, true, &[]).await
    }

    async fn ensure_wbi(&self) -> crate::VideoResult<(String, String)> {
        if let Some(keys) = self
            .wbi
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
        {
            return Ok(keys);
        }
        let text = self
            .send(
                "https://api.bilibili.com/x/web-interface/nav",
                &[],
                false,
                true,
                &[],
            )
            .await?;
        let keys =
            parse_wbi_keys(&text).map_err(|error| media_error("bilibili_wbi", error.message))?;
        *self
            .wbi
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(keys.clone());
        Ok(keys)
    }

    async fn signed_query(
        &self,
        params: BTreeMap<String, String>,
    ) -> crate::VideoResult<Vec<(String, String)>> {
        let (img, sub) = self.ensure_wbi().await?;
        Ok(wbi_sign_params(params, &img, &sub, now_unix())
            .into_iter()
            .collect())
    }

    pub async fn signed_json(
        &self,
        url: &str,
        params: BTreeMap<String, String>,
    ) -> crate::VideoResult<Value> {
        let _ = self.ensure_buvid().await;
        let query = self.signed_query(params).await?;
        let text = self.send(url, &query, false, false, &[]).await?;
        parse_json(&text, "Bilibili")
    }

    pub async fn public_signed_json(
        &self,
        url: &str,
        params: BTreeMap<String, String>,
    ) -> crate::VideoResult<Value> {
        let query = self.signed_query(params).await?;
        let text = self.send(url, &query, true, false, &[]).await?;
        parse_json(&text, "Bilibili")
    }

    pub async fn ensure_buvid(&self) -> (String, String) {
        if let Some(ids) = self
            .buvid
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
        {
            return ids;
        }
        let text = match self
            .send(
                "https://api.bilibili.com/x/frontend/finger/spi",
                &[],
                false,
                true,
                &[],
            )
            .await
        {
            Ok(text) => text,
            Err(_) => return (String::new(), String::new()),
        };
        let ids = parse_buvid(&text).unwrap_or_default();
        *self
            .buvid
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(ids.clone());
        ids
    }
}

fn merge_cookie_value(cookie: &str, name: &str, value: &str) -> String {
    let value = value.trim();
    if value.is_empty() {
        return cookie.to_string();
    }
    let mut found = false;
    let mut parts = Vec::new();
    for part in cookie
        .split(';')
        .map(str::trim)
        .filter(|part| !part.is_empty())
    {
        let Some((key, existing)) = part.split_once('=') else {
            parts.push(part.to_string());
            continue;
        };
        if !key.trim().eq_ignore_ascii_case(name) {
            parts.push(part.to_string());
            continue;
        }
        if found {
            continue;
        }
        found = true;
        if existing.trim().is_empty() {
            parts.push(format!("{name}={value}"));
        } else {
            parts.push(part.to_string());
        }
    }
    if !found {
        parts.push(format!("{name}={value}"));
    }
    parts.join("; ")
}

pub(crate) fn normalize_cookie(value: &str) -> String {
    let value = value.trim();
    match value.get(..7) {
        Some(prefix) if prefix.eq_ignore_ascii_case("cookie:") => value[7..].trim().to_string(),
        _ => value.to_string(),
    }
}

fn active_cookie(value: &str, now: i64) -> String {
    let cookie = normalize_cookie(value);
    if !sessdata_expired(&cookie, now) {
        return cookie;
    }
    rlive_live::sites::cookie::cookie_pairs(&cookie)
        .into_iter()
        .filter(|(name, _)| !is_session_cookie(name))
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; ")
}

fn sessdata_expired(cookie: &str, now: i64) -> bool {
    rlive_live::sites::cookie::cookie_pairs(cookie)
        .into_iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("SESSDATA"))
        .and_then(|(_, value)| {
            let decoded =
                rlive_account::percent_decode_cookie_value(value.trim().trim_matches('"'));
            let mut fields = decoded.split(',');
            let _session = fields.next()?;
            fields.next()?.trim().parse::<i64>().ok()
        })
        .is_some_and(|expires_at| expires_at > 0 && expires_at <= now)
}

fn is_session_cookie(name: &str) -> bool {
    [
        "SESSDATA",
        "bili_jct",
        "DedeUserID",
        "DedeUserID__ckMd5",
        "sid",
    ]
    .iter()
    .any(|session| name.eq_ignore_ascii_case(session))
}

pub(crate) fn parse_json(text: &str, name: &str) -> crate::VideoResult<Value> {
    serde_json::from_str(text)
        .map_err(|error| media_error("video_json", format!("{name} JSON：{error}")))
}

fn http_error(what: &str, error: &reqwest::Error) -> VideoError {
    media_error(
        "video_network",
        format!(
            "{what}：{}",
            rlive_live::http_client::describe_request_error(error)
        ),
    )
    .retryable()
}

pub(crate) fn remote_image_url(raw: &str) -> String {
    let raw = raw.trim();
    if raw.is_empty() {
        return String::new();
    }
    if let Some(rest) = raw.strip_prefix("//") {
        format!("https://{rest}")
    } else if let Some(rest) = raw.strip_prefix("http://") {
        format!("https://{rest}")
    } else if raw.starts_with("https://") {
        raw.to_string()
    } else {
        format!("https://{raw}")
    }
}

pub(crate) fn video_cover(raw: &str) -> String {
    let url = remote_image_url(raw);
    if url.is_empty() {
        return url;
    }
    let Ok(parsed) = reqwest::Url::parse(&url) else {
        return url;
    };
    let host = parsed.host_str().unwrap_or_default();
    if host != "hdslb.com" && !host.ends_with(".hdslb.com") {
        return url;
    }
    let split_at = url
        .char_indices()
        .find_map(|(index, ch)| matches!(ch, '?' | '#').then_some(index))
        .unwrap_or(url.len());
    let (path, tail) = url.split_at(split_at);
    let file_name = path.rsplit('/').next().unwrap_or_default();
    if file_name.is_empty() || file_name.contains('@') {
        url
    } else {
        format!("{path}@480w.webp{tail}")
    }
}

pub(crate) fn avatar(raw: &str) -> Option<String> {
    let value = avatar_thumb(raw);
    (!value.is_empty()).then_some(value)
}

pub(crate) fn strip_tags(value: &str) -> String {
    strip_em_tags(value)
}

pub(crate) fn json_string(value: &Value) -> String {
    as_str(value)
}

pub(crate) fn json_i64(value: &Value) -> i64 {
    as_i64(value)
}

pub(crate) fn json_i64_opt(value: Option<&Value>) -> i64 {
    value.map(as_i64).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{BiliHttp, active_cookie, merge_cookie_value, now_unix};

    #[test]
    fn device_ids_only_fill_missing_cookie_fields() {
        assert_eq!(
            merge_cookie_value("SESSDATA=abc; buvid3=", "buvid3", "generated"),
            "SESSDATA=abc; buvid3=generated"
        );
        assert_eq!(
            merge_cookie_value("SESSDATA=abc", "buvid4", "device"),
            "SESSDATA=abc; buvid4=device"
        );
        assert_eq!(
            merge_cookie_value("buvid3=user; buvid3=duplicate", "buvid3", "generated"),
            "buvid3=user"
        );
        assert_eq!(merge_cookie_value("", "buvid3", ""), "");
    }

    #[test]
    fn expired_session_is_removed_but_device_ids_are_kept() {
        let now = 1_800_000_000;
        assert_eq!(
            active_cookie(
                "buvid3=device; SESSDATA=session%2C1799999999%2Ctail; DedeUserID=42; bili_jct=csrf; buvid4=next",
                now,
            ),
            "buvid3=device; buvid4=next"
        );
        assert_eq!(
            active_cookie(
                "buvid3=device; SESSDATA=session%2C1800000001%2Ctail; DedeUserID=42",
                now,
            ),
            "buvid3=device; SESSDATA=session%2C1800000001%2Ctail; DedeUserID=42"
        );
        assert_eq!(
            active_cookie("SESSDATA=opaque; DedeUserID=42", now),
            "SESSDATA=opaque; DedeUserID=42"
        );
    }

    #[tokio::test]
    async fn not_logged_in_response_retries_once_without_cookie() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let mut requests = Vec::new();
            for body in [
                r#"{"code":-101,"message":"账号未登录"}"#,
                r#"{"code":0,"data":{"playable":true}}"#,
            ] {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    request.push(stream.read_u8().await.unwrap());
                }
                requests.push(String::from_utf8(request).unwrap().to_ascii_lowercase());
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(response.as_bytes()).await.unwrap();
            }
            requests
        });

        let expires = now_unix() + 3600;
        let cookie = format!("SESSDATA=session%2C{expires}%2Ctail; buvid3=device");
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let value = tokio::time::timeout(
            Duration::from_secs(2),
            BiliHttp::new(client, &cookie).json(&format!("http://{address}/playurl"), &[]),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(value["data"]["playable"], true);

        let requests = tokio::time::timeout(Duration::from_secs(2), server)
            .await
            .unwrap()
            .unwrap();
        assert!(requests[0].contains("\r\ncookie: sessdata=session%2c"));
        assert!(!requests[1].contains("\r\ncookie:"));
    }
}
