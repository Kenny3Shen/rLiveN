//! Bilibili 直播站点客户端。
//!
//! 浏览、搜索和房间信息使用公开 HTTP 接口。宿主可为直播播放接口提供 Web Cookie；
//! 本客户端不读写用户库，也不处理 TV/APP 凭据、弹幕或视频点播。

pub mod api;

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use reqwest::{
    Client, RequestBuilder, StatusCode,
    header::{COOKIE, HeaderValue},
};
use rlive_settings::proxy::ProxyRoute;
use serde::Serialize;
use serde_json::Value;
use tokio::sync::Mutex;

use crate::error::{AppError, AppResult};
use crate::models::live::{
    LiveCategory, LivePlayQuality, LiveRoomDetail, LiveRoomStatus, LiveSubCategory, PlayUrl,
    RoomListPage,
};
use crate::sites::json::json_i64_opt;
use crate::sites::traits::LiveSite;

use api::{
    DEFAULT_REFERER, DEFAULT_USER_AGENT, LIVE_HOME_PATH, LIVE_RECOMMEND_BASE, bilibili_read_error,
    live_recommend_target, map_http_error, now_unix, parse_categories, parse_category_rooms,
    parse_hls_play_urls_prefer_ts, parse_live_home_rooms, parse_live_more_recommend_rooms,
    parse_play_qualities, parse_room_detail_from_data, parse_room_live_status, parse_search_rooms,
    parse_wbi_keys, play_info_final_error, play_info_retry_delay_ms, wbi_sign_params,
};

const ROOM_PLAY_INFO_URL: &str =
    "https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo";

/// 默认使用匿名接口，可仅为播放查询配置 Web Cookie。
pub struct PublicBilibiliSite {
    client: Client,
    play_auth: Option<PlayAuth>,
    /// 实例内缓存公开 WBI 密钥，避免同一次房间/播放流程重复请求 nav。
    wbi_keys: Mutex<Option<(String, String)>>,
    play_gate: Mutex<Option<Instant>>,
}

pub type BilibiliSite = PublicBilibiliSite;

pub struct OriginalPlayInfo {
    pub qualities: Vec<LivePlayQuality>,
    response: String,
}

impl OriginalPlayInfo {
    const QN: i64 = 10000;

    pub fn sources_for(&self, quality: &LivePlayQuality) -> Vec<PlayUrl> {
        if quality.data.as_i64() != Some(Self::QN) {
            return Vec::new();
        }
        parse_hls_play_urls_prefer_ts(&self.response).unwrap_or_default()
    }
}

struct PlayAuth {
    client: Client,
    cookie: HeaderValue,
}

impl PublicBilibiliSite {
    /// 用调用方按当前代理路由构建的客户端创建匿名站点。
    ///
    /// 原生宿主可直接调用 `client_for_route(route)` 后传入；本站点不会读取
    /// 或持久化任何用户凭据。
    pub fn new(client: Client) -> Self {
        Self {
            client,
            play_auth: None,
            wbi_keys: Mutex::new(None),
            play_gate: Mutex::new(None),
        }
    }

    /// 按代理路由构建公开站点客户端。
    ///
    /// 与 [`Self::new`] 等价，只是替调用方完成 `client_for_route` 这一步。
    pub fn new_with_route(route: &ProxyRoute) -> AppResult<Self> {
        Ok(Self::new(crate::http_client::client_for_route(route)?))
    }

    pub fn new_with_play_cookie(route: &ProxyRoute, cookie: &str) -> AppResult<Self> {
        let mut cookie = HeaderValue::from_str(cookie)
            .map_err(|_| Self::err("bilibili_invalid_cookie", "B 站 Web Cookie 格式无效"))?;
        cookie.set_sensitive(true);
        let mut site = Self::new_with_route(route)?;
        site.play_auth = Some(PlayAuth {
            client: crate::http_client::build_no_redirect_client(route)?,
            cookie,
        });
        Ok(site)
    }

    pub fn has_play_cookie(&self) -> bool {
        self.play_auth.is_some()
    }

    fn err(code: &str, message: impl Into<String>) -> AppError {
        AppError::new(code, message).with_site("bilibili")
    }

    fn parse_err(message: impl Into<String>) -> AppError {
        Self::err("bilibili_parse_error", message)
    }

    fn request<T>(client: &Client, url: &str, query: &[T]) -> RequestBuilder
    where
        T: Serialize,
    {
        let mut request = client
            .get(url)
            .header("user-agent", DEFAULT_USER_AGENT)
            .header("referer", DEFAULT_REFERER);
        for pair in query {
            request = request.query(&[pair]);
        }
        request
    }

    fn play_info_request(&self, query: &[(&str, &str)]) -> RequestBuilder {
        match &self.play_auth {
            Some(auth) => Self::request(&auth.client, ROOM_PLAY_INFO_URL, query)
                .header(COOKIE, auth.cookie.clone()),
            None => Self::request(&self.client, ROOM_PLAY_INFO_URL, query),
        }
    }

    async fn get_text<T>(&self, url: &str, query: &[T], checks: ResponseChecks) -> AppResult<String>
    where
        T: Serialize,
    {
        Self::read_text(Self::request(&self.client, url, query), checks).await
    }

    async fn read_text(request: RequestBuilder, checks: ResponseChecks) -> AppResult<String> {
        let response = request.send().await.map_err(map_http_error)?;
        let status = response.status();
        let strict = !matches!(checks, ResponseChecks::Raw);

        if strict && status == StatusCode::TOO_MANY_REQUESTS {
            return Err(Self::err("bilibili_rate_limit", "HTTP 429 from Bilibili").retryable());
        }
        if strict && status == StatusCode::PRECONDITION_FAILED {
            return Err(Self::err("bilibili_restricted", "HTTP 412 from Bilibili"));
        }
        if matches!(checks, ResponseChecks::PlayInfo)
            && matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN)
        {
            return Err(play_info_business_error(-403));
        }
        let text = response.text().await.map_err(map_http_error)?;
        if !status.is_success() {
            let message = match checks {
                ResponseChecks::Full => format!(
                    "HTTP {status}: {}",
                    text.chars().take(200).collect::<String>()
                ),
                _ => format!("HTTP {status}"),
            };
            return Err(Self::err("bilibili_http_error", message));
        }
        if strict
            && let Ok(value) = serde_json::from_str::<Value>(&text)
            && let Some(code) = value.get("code").and_then(json_i64_opt)
            && code != 0
        {
            return Err(match checks {
                ResponseChecks::PlayInfo => play_info_business_error(code),
                _ => bilibili_read_error(code, &value),
            });
        }
        Ok(text)
    }

    async fn get_public_json<T>(&self, url: &str, query: &[T]) -> AppResult<String>
    where
        T: Serialize,
    {
        self.get_text(url, query, ResponseChecks::Full).await
    }

    async fn ensure_wbi_keys(&self) -> AppResult<(String, String)> {
        let mut cached = self.wbi_keys.lock().await;
        if let Some(keys) = cached.as_ref() {
            return Ok(keys.clone());
        }
        let text = self
            .get_text(
                "https://api.bilibili.com/x/web-interface/nav",
                &[] as &[(&str, String)],
                ResponseChecks::Raw,
            )
            .await?;
        let keys = parse_wbi_keys(&text)?;
        *cached = Some(keys.clone());
        Ok(keys)
    }

    async fn signed_query(
        &self,
        base_params: BTreeMap<String, String>,
    ) -> AppResult<Vec<(String, String)>> {
        let (img_key, sub_key) = self.ensure_wbi_keys().await?;
        Ok(wbi_sign_params(base_params, &img_key, &sub_key, now_unix())
            .into_iter()
            .collect())
    }

    async fn get_signed_json(
        &self,
        url: &str,
        params: BTreeMap<String, String>,
        checks: ResponseChecks,
    ) -> AppResult<String> {
        let query = self.signed_query(params).await?;
        self.get_text(url, &query, checks).await
    }

    async fn get_room_play_info(&self, query: BTreeMap<String, String>) -> AppResult<String> {
        let query = map_query(&query);
        let mut attempt = 0;
        loop {
            {
                let mut gate = self.play_gate.lock().await;
                if let Some(previous) = *gate {
                    let elapsed = previous.elapsed();
                    if elapsed < Duration::from_millis(450) {
                        tokio::time::sleep(Duration::from_millis(450) - elapsed).await;
                    }
                }
                *gate = Some(Instant::now());
            }

            match Self::read_text(self.play_info_request(&query), ResponseChecks::PlayInfo).await {
                Ok(text) => return Ok(text),
                Err(error) => {
                    let Some(delay) = play_info_retry_delay_ms(&error, attempt) else {
                        return Err(play_info_final_error(error));
                    };
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                    attempt += 1;
                }
            }
        }
    }

    pub async fn get_original_play_info(
        &self,
        detail: &LiveRoomDetail,
    ) -> AppResult<OriginalPlayInfo> {
        let mut params = hls_play_info_params(&detail.room_id);
        params.insert("qn".into(), OriginalPlayInfo::QN.to_string());
        let response = self.get_room_play_info(params).await?;
        let qualities = parse_play_qualities(&response)?;
        Ok(OriginalPlayInfo {
            qualities,
            response,
        })
    }
}

#[derive(Clone, Copy)]
enum ResponseChecks {
    Full,
    Standard,
    PlayInfo,
    Raw,
}

fn play_info_business_error(code: i64) -> AppError {
    match code {
        -101 | -111 => BilibiliSite::err("bilibili_play_login_required", "B 站要求有效的 Web 登录"),
        -403 => BilibiliSite::err("bilibili_play_forbidden", "B 站拒绝了本次播放请求"),
        -352 | -412 => BilibiliSite::err("bilibili_restricted", "B 站暂时限制了此请求"),
        -509 | -799 => BilibiliSite::err("bilibili_play_busy", "B 站播放请求过于频繁"),
        _ => BilibiliSite::err(
            "bilibili_api_error",
            format!("B 站拒绝了请求（错误码 {code}）"),
        ),
    }
}

fn map_query(query: &BTreeMap<String, String>) -> Vec<(&str, &str)> {
    query
        .iter()
        .map(|(key, value)| (key.as_str(), value.as_str()))
        .collect()
}

fn hls_play_info_params(room_id: &str) -> BTreeMap<String, String> {
    BTreeMap::from([
        ("room_id".into(), room_id.to_string()),
        ("protocol".into(), "1".into()),
        ("format".into(), "1,2".into()),
        ("codec".into(), "0".into()),
        ("platform".into(), "web".into()),
    ])
}

#[async_trait::async_trait]
impl LiveSite for PublicBilibiliSite {
    async fn get_categories(&self) -> AppResult<Vec<LiveCategory>> {
        let query = [
            ("need_entrance", "1".to_string()),
            ("parent_id", "0".to_string()),
        ];
        let text = self
            .get_public_json("https://api.live.bilibili.com/room/v1/Area/getList", &query)
            .await?;
        parse_categories(&text)
    }

    async fn get_recommend_rooms(&self, page: u32) -> AppResult<RoomListPage> {
        let (path, query) = live_recommend_target(page);
        let text = self
            .get_text(
                &format!("{LIVE_RECOMMEND_BASE}{path}"),
                &query,
                ResponseChecks::Standard,
            )
            .await?;
        if path == LIVE_HOME_PATH {
            parse_live_home_rooms(&text)
        } else {
            parse_live_more_recommend_rooms(&text)
        }
    }

    async fn get_category_rooms(
        &self,
        category: &LiveSubCategory,
        page: u32,
    ) -> AppResult<RoomListPage> {
        let query = [
            ("platform", "web".to_string()),
            ("parent_area_id", category.parent_id.clone()),
            ("area_id", category.id.clone()),
            ("page", page.max(1).to_string()),
            ("page_size", "30".to_string()),
        ];
        let text = self
            .get_public_json(
                "https://api.live.bilibili.com/room/v1/Area/getRoomList",
                &query,
            )
            .await?;
        parse_category_rooms(&text, 30)
    }

    async fn search_rooms(&self, keyword: &str, page: u32) -> AppResult<RoomListPage> {
        let query = [
            ("context", String::new()),
            ("search_type", "live".to_string()),
            ("cover_type", "user_cover".to_string()),
            ("order", String::new()),
            ("keyword", keyword.to_string()),
            ("category_id", String::new()),
            ("__refresh__", String::new()),
            ("_extra", String::new()),
            ("highlight", "0".to_string()),
            ("single_column", "0".to_string()),
            ("page", page.max(1).to_string()),
        ];
        let text = self
            .get_public_json(
                "https://api.bilibili.com/x/web-interface/search/type",
                &query,
            )
            .await?;
        parse_search_rooms(&text, page)
    }

    async fn get_room_live_status(&self, room_id: &str) -> AppResult<LiveRoomStatus> {
        let query = [("room_id", room_id.to_string())];
        let text = self
            .get_public_json(
                "https://api.live.bilibili.com/room/v1/Room/get_info",
                &query,
            )
            .await?;
        parse_room_live_status(&text)
    }

    async fn get_room_detail(&self, room_id: &str) -> AppResult<LiveRoomDetail> {
        let mut params = BTreeMap::new();
        params.insert("room_id".into(), room_id.to_string());
        let text = self
            .get_signed_json(
                "https://api.live.bilibili.com/xlive/web-room/v1/index/getInfoByRoom",
                params,
                ResponseChecks::Standard,
            )
            .await?;
        let root: Value = serde_json::from_str(&text)
            .map_err(|error| Self::parse_err(format!("room info: {error}")))?;
        let data = root
            .get("data")
            .cloned()
            .ok_or_else(|| Self::parse_err("room info missing data"))?;
        parse_room_detail_from_data(&data, None, "", "")
    }

    async fn get_play_qualities(&self, detail: &LiveRoomDetail) -> AppResult<Vec<LivePlayQuality>> {
        let text = self
            .get_room_play_info(hls_play_info_params(&detail.room_id))
            .await?;
        parse_play_qualities(&text)
    }

    async fn get_play_urls(
        &self,
        detail: &LiveRoomDetail,
        quality: &LivePlayQuality,
    ) -> AppResult<Vec<PlayUrl>> {
        let qn = match &quality.data {
            Value::Number(number) => number.to_string(),
            Value::String(value) => value.clone(),
            other => other.to_string(),
        };
        let mut params = hls_play_info_params(&detail.room_id);
        params.insert("qn".into(), qn);
        let text = self.get_room_play_info(params).await?;
        parse_hls_play_urls_prefer_ts(&text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::live::PlaybackProtocol;

    #[test]
    fn constructor_is_anonymous_and_uses_the_supplied_client() {
        let site = PublicBilibiliSite::new(Client::new());
        assert!(site.wbi_keys.try_lock().unwrap().is_none());
        assert!(site.play_gate.try_lock().unwrap().is_none());
        let request = site.play_info_request(&[]).build().unwrap();
        assert!(!request.headers().contains_key(COOKIE));
    }

    #[test]
    fn web_cookie_is_sensitive_and_only_added_to_the_play_info_request() {
        let site =
            BilibiliSite::new_with_play_cookie(&ProxyRoute::Direct, "SESSDATA=test-only").unwrap();
        let play = site.play_info_request(&[("room_id", "6")]).build().unwrap();
        assert_eq!(
            play.url().as_str(),
            format!("{ROOM_PLAY_INFO_URL}?room_id=6")
        );
        let cookie = &play.headers()[COOKIE];
        assert_eq!(cookie, "SESSDATA=test-only");
        assert!(cookie.is_sensitive());
    }

    #[test]
    fn public_play_info_uses_hls_ts_and_fmp4_only() {
        let params = hls_play_info_params("6");
        assert_eq!(params.get("protocol").map(String::as_str), Some("1"));
        assert_eq!(params.get("format").map(String::as_str), Some("1,2"));
        assert_eq!(params.get("codec").map(String::as_str), Some("0"));
        assert_eq!(params.get("platform").map(String::as_str), Some("web"));
        assert_eq!(params.get("room_id").map(String::as_str), Some("6"));
        assert_eq!(params.len(), 5);
    }

    #[test]
    fn original_play_info_reuses_sources_only_for_requested_quality() {
        let raw = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/bilibili_play_info.json"
        ));
        let mut root: Value = serde_json::from_str(raw).unwrap();
        root["data"]["playurl_info"]["playurl"]["stream"][0]["protocol_name"] =
            Value::String("http_hls".into());
        root["data"]["playurl_info"]["playurl"]["stream"][0]["format"][0]["format_name"] =
            Value::String("ts".into());
        root["data"]["playurl_info"]["playurl"]["stream"][0]["format"][0]["codec"][0]["current_qn"] =
            Value::Number(250.into());
        let response = root.to_string();
        let info = OriginalPlayInfo {
            qualities: parse_play_qualities(&response).unwrap(),
            response,
        };

        let urls = info.sources_for(&info.qualities[0]);
        assert_eq!(urls.len(), 2);
        assert!(urls.iter().all(|url| url.protocol == PlaybackProtocol::Hls));
        assert!(info.sources_for(&info.qualities[2]).is_empty());
    }

    #[tokio::test]
    async fn public_requests_stay_anonymous_and_upstream_rejection_is_an_error() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                request.push(stream.read_u8().await.unwrap());
            }
            let body = "<!DOCTYPE html><html>denied</html>";
            stream
                .write_all(
                    format!(
                        "HTTP/1.1 412 Precondition Failed\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .as_bytes(),
                )
                .await
                .unwrap();
            String::from_utf8_lossy(&request).into_owned()
        });

        let site =
            BilibiliSite::new_with_play_cookie(&ProxyRoute::Direct, "SESSDATA=test-only").unwrap();
        let error = site
            .get_text(
                &format!("http://{address}/x/web-interface/view"),
                &[] as &[(&str, String)],
                ResponseChecks::Full,
            )
            .await
            .expect_err("上游拒绝不能当成功");
        let request = server.await.unwrap().to_ascii_lowercase();

        assert_eq!(error.code, "bilibili_restricted");
        assert!(!error.message.contains("<!DOCTYPE"));
        assert!(!request.contains("\r\ncookie:"));
    }
}
