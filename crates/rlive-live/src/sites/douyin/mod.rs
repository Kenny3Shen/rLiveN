//! 抖音公开直播站点与播放数据解析。
//!
//! 共享站点使用 SSR 房间页、公开 reflow 接口和 `hot_live` 首屏推荐。
//! 宿主可仅为正式进房的 SSR 请求传入本机 Web Cookie。站点不读写账号库、不生成
//! 签名，遇到浏览器验证直接报错。播放清晰度与线路解析见 [`playback`]。

pub mod parse;
pub mod playback;

use reqwest::{
    Client, RequestBuilder, StatusCode,
    header::{COOKIE, HeaderValue},
};
use rlive_settings::proxy::ProxyRoute;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::http_client;
use crate::models::live::{
    LiveCategory, LivePlayQuality, LiveRoomDetail, LiveRoomItem, LiveRoomStatus, LiveSubCategory,
    PlayUrl, RoomListPage,
};
use crate::sites::json::json_i64_opt;
use crate::sites::traits::LiveSite;

use parse::{
    MAX_WEB_RID_LENGTH, exact_room_item, matches_requested_web_rid, normalize_room_id,
    parse_reflow_room_detail, parse_reflow_room_live_status, parse_room_detail_html,
    parse_room_live_status_html, parse_ssr_rooms, reflow_room_id, search_exact_web_rid,
};
pub use playback::{
    has_hls_stream, has_playable_stream, hls_play_qualities, parse_play_qualities, play_hls_urls,
    play_qualities, play_urls,
};

pub const DEFAULT_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";
pub const LIVE_ROOT: &str = "https://live.douyin.com/";
const ROOM_REFLOW_URL: &str = "https://webcast.amemv.com/webcast/room/reflow/info/";

/// 默认为游客；仅正式房间页可由宿主提供 Web Cookie。分类和关键词搜索不在此实现中。
pub struct DouyinSite {
    client: Client,
    play_auth: Option<PlayAuth>,
}

struct PlayAuth {
    client: Client,
    cookie: HeaderValue,
}

impl DouyinSite {
    pub fn new(client: Client) -> Self {
        Self {
            client,
            play_auth: None,
        }
    }

    pub fn new_with_play_cookie(route: &ProxyRoute, cookie: &str) -> AppResult<Self> {
        let mut cookie = HeaderValue::from_str(cookie).map_err(|_| {
            AppError::new("douyin_invalid_cookie", "抖音 Web Cookie 格式无效").with_site("douyin")
        })?;
        cookie.set_sensitive(true);
        Ok(Self {
            client: http_client::client_for_route(route)?,
            play_auth: Some(PlayAuth {
                client: http_client::build_no_redirect_client(route)?,
                cookie,
            }),
        })
    }

    pub fn has_play_cookie(&self) -> bool {
        self.play_auth.is_some()
    }

    fn request(&self, url: &str) -> RequestBuilder {
        if let Some(auth) = &self.play_auth
            && url.strip_prefix(LIVE_ROOT).is_some_and(|room_id| {
                !room_id.is_empty()
                    && room_id.len() <= MAX_WEB_RID_LENGTH
                    && room_id.bytes().all(|byte| byte.is_ascii_digit())
            })
        {
            return auth.client.get(url).header(COOKIE, auth.cookie.clone());
        }
        self.client.get(url)
    }

    fn err(message: impl Into<String>) -> AppError {
        AppError::new("douyin_api_error", message)
            .with_site("douyin")
            .retryable()
    }

    fn http_err(message: &str) -> AppError {
        AppError::new("douyin_http_error", message)
            .with_site("douyin")
            .retryable()
    }

    fn parse_err(message: impl Into<String>) -> AppError {
        AppError::new("douyin_parse_error", message).with_site("douyin")
    }

    fn unsupported(message: impl Into<String>) -> AppError {
        AppError::new("douyin_unsupported", message).with_site("douyin")
    }

    fn challenge() -> AppError {
        AppError::new(
            "douyin_browser_verification",
            "抖音要求网页访问验证，应用无法自动完成；请稍后重试或在官方网页观看",
        )
        .with_site("douyin")
        .retryable()
    }

    async fn send_text(
        &self,
        url: &str,
        params: &[(&str, String)],
        referer: &str,
        accept_json: bool,
    ) -> AppResult<String> {
        let mut request = self
            .request(url)
            .header("user-agent", DEFAULT_USER_AGENT)
            .header("referer", referer)
            .header("accept-language", "zh-CN,zh;q=0.9,en;q=0.8")
            .header(
                "accept",
                if accept_json {
                    "application/json, text/plain, */*"
                } else {
                    "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
                },
            );
        for (key, value) in params {
            request = request.query(&[(key, value.as_str())]);
        }
        let response = request
            .send()
            .await
            .map_err(|_| Self::http_err("抖音网络请求失败"))?;
        let status = response.status();
        if status == StatusCode::TOO_MANY_REQUESTS {
            return Err(Self::err("抖音请求过于频繁，请稍后重试").retryable());
        }
        if status == StatusCode::FORBIDDEN {
            return Err(Self::challenge());
        }
        if !status.is_success() {
            return Err(Self::err(format!("抖音返回 HTTP {}", status.as_u16())));
        }
        let text = response
            .text()
            .await
            .map_err(|_| Self::http_err("抖音响应读取失败"))?;
        if text.trim() == "blocked"
            || text.contains("访问验证")
            || text.contains("ArgusSecurityPlugin")
        {
            return Err(Self::challenge());
        }
        Ok(text)
    }

    async fn get_text(&self, url: &str, referer: &str, accept_json: bool) -> AppResult<String> {
        self.send_text(url, &[], referer, accept_json).await
    }

    async fn get_json(
        &self,
        url: &str,
        params: &[(&str, String)],
        referer: &str,
    ) -> AppResult<Value> {
        let text = self.send_text(url, params, referer, true).await?;
        if text.trim().is_empty() {
            return Err(Self::err("抖音接口返回为空，可能触发访问验证"));
        }
        let value: Value = serde_json::from_str(&text)
            .map_err(|error| Self::parse_err(format!("JSON 响应解析失败: {error}")))?;
        self.ensure_api_success(&value)?;
        Ok(value)
    }

    fn ensure_api_success(&self, value: &Value) -> AppResult<()> {
        let Some(code) = value.get("status_code").and_then(json_i64_opt) else {
            return Ok(());
        };
        if code == 0 {
            return Ok(());
        }
        let message = parse::json_str(
            value
                .get("status_msg")
                .or_else(|| value.get("message"))
                .unwrap_or(&Value::Null),
        );
        if code == 2483 {
            return Err(AppError::new(
                "douyin_login_required",
                "抖音此功能需要登录，公开匿名站点不支持账号操作",
            )
            .with_site("douyin"));
        }
        if code == 101 || code == 444 || message.contains("验证") {
            return Err(Self::challenge());
        }
        Err(Self::err(format!("抖音接口错误 code={code}")))
    }

    async fn get_ssr_page(&self, path: &str) -> AppResult<String> {
        self.get_text(&format!("{LIVE_ROOT}{path}"), LIVE_ROOT, false)
            .await
    }

    async fn get_reflow_room(&self, room_id: &str) -> AppResult<Value> {
        let params = vec![
            ("type_id", "0".to_string()),
            ("live_id", "1".to_string()),
            ("room_id", room_id.to_string()),
            ("sec_user_id", String::new()),
            ("version_code", "99.99.99".to_string()),
            ("app_id", "6383".to_string()),
        ];
        self.get_json(ROOM_REFLOW_URL, &params, LIVE_ROOT).await
    }

    async fn get_reflow_room_detail(&self, room_id: &str) -> AppResult<LiveRoomDetail> {
        let root = self.get_reflow_room(room_id).await?;
        parse_reflow_room_detail(&root, room_id)
    }

    async fn get_room_detail_from_html(&self, web_rid: &str) -> AppResult<LiveRoomDetail> {
        let html = self.get_ssr_page(web_rid).await?;
        parse_room_detail_html(&html, web_rid)
    }

    async fn get_ssr_room_detail_or_reflow(&self, web_rid: &str) -> AppResult<LiveRoomDetail> {
        let ssr_detail = self.get_room_detail_from_html(web_rid).await?;
        if !matches_requested_web_rid(&ssr_detail.room_id, web_rid) {
            return Err(Self::parse_err("抖音房间页返回了不匹配的房间号"));
        }
        if !needs_reflow_for_hls(&ssr_detail) {
            return Ok(ssr_detail);
        }
        let internal_room_id = reflow_room_id(&ssr_detail)?;
        let detail = self.get_reflow_room_detail(&internal_room_id).await?;
        verify_reflow_identity(&detail, web_rid, &internal_room_id)?;
        Ok(detail)
    }

    async fn get_ssr_room_live_status(&self, web_rid: &str) -> AppResult<LiveRoomStatus> {
        let html = self.get_ssr_page(web_rid).await?;
        parse_room_live_status_html(&html)
    }

    async fn get_reflow_room_live_status(&self, room_id: &str) -> AppResult<LiveRoomStatus> {
        let root = self.get_reflow_room(room_id).await?;
        parse_reflow_room_live_status(&root)
    }
}

fn verify_reflow_identity(
    detail: &LiveRoomDetail,
    requested_web_rid: &str,
    requested_internal_id: &str,
) -> AppResult<()> {
    if detail.room_id != requested_web_rid {
        return Err(DouyinSite::parse_err(
            "抖音 reflow 返回的公开房间号与请求不一致",
        ));
    }
    let internal_id = detail
        .raw
        .get("room_id")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if internal_id != requested_internal_id {
        return Err(DouyinSite::parse_err(
            "抖音 reflow 返回的内部房间号与请求不一致",
        ));
    }
    Ok(())
}

#[async_trait::async_trait]
impl LiveSite for DouyinSite {
    async fn get_categories(&self) -> AppResult<Vec<LiveCategory>> {
        Err(Self::unsupported("原生抖音接入暂不支持分类浏览"))
    }

    async fn get_recommend_rooms(&self, page: u32) -> AppResult<RoomListPage> {
        if page > 1 {
            return Ok(RoomListPage::empty());
        }
        let html = self.get_ssr_page("hot_live").await?;
        parse_ssr_rooms(&html)
    }

    async fn get_category_rooms(
        &self,
        _category: &LiveSubCategory,
        _page: u32,
    ) -> AppResult<RoomListPage> {
        Err(Self::unsupported("原生抖音接入暂不支持分类浏览"))
    }

    async fn search_rooms(&self, keyword: &str, page: u32) -> AppResult<RoomListPage> {
        if page > 1 {
            return Ok(RoomListPage::empty());
        }
        let Some(web_rid) = search_exact_web_rid(keyword, page) else {
            return Err(Self::unsupported(
                "原生抖音搜索仅支持数字房号或 live.douyin.com 房间链接",
            ));
        };
        let detail = self.get_room_detail(&web_rid).await?;
        let items = exact_room_item(detail, &web_rid)
            .into_iter()
            .collect::<Vec<LiveRoomItem>>();
        Ok(RoomListPage {
            has_more: false,
            items,
        })
    }

    async fn get_room_live_status(&self, room_id: &str) -> AppResult<LiveRoomStatus> {
        let room_id = normalize_room_id(room_id)?;
        if room_id.len() <= MAX_WEB_RID_LENGTH {
            self.get_ssr_room_live_status(&room_id).await
        } else {
            self.get_reflow_room_live_status(&room_id).await
        }
    }

    async fn get_room_detail(&self, room_id: &str) -> AppResult<LiveRoomDetail> {
        let room_id = normalize_room_id(room_id)?;
        if room_id.len() <= MAX_WEB_RID_LENGTH {
            self.get_ssr_room_detail_or_reflow(&room_id).await
        } else {
            self.get_reflow_room_detail(&room_id).await
        }
    }

    async fn get_play_qualities(&self, detail: &LiveRoomDetail) -> AppResult<Vec<LivePlayQuality>> {
        hls_play_qualities(detail)
    }

    async fn get_play_urls(
        &self,
        detail: &LiveRoomDetail,
        quality: &LivePlayQuality,
    ) -> AppResult<Vec<PlayUrl>> {
        play_hls_urls(detail, quality, DEFAULT_USER_AGENT)
    }
}

fn needs_reflow_for_hls(detail: &LiveRoomDetail) -> bool {
    detail.status && !has_hls_stream(detail)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::live::SiteId;

    fn site() -> DouyinSite {
        DouyinSite::new(Client::new())
    }

    #[test]
    fn play_cookie_is_only_sent_to_official_public_room_pages() {
        let room = "https://live.douyin.com/646454278948";
        let guest = site().request(room).build().unwrap();
        assert!(!guest.headers().contains_key(COOKIE));

        let site =
            DouyinSite::new_with_play_cookie(&ProxyRoute::Direct, "sessionid=test-only").unwrap();
        let request = site.request(room).build().unwrap();
        let cookie = request.headers().get(COOKIE).unwrap();
        assert_eq!(cookie, "sessionid=test-only");
        assert!(cookie.is_sensitive());

        for url in [
            ROOM_REFLOW_URL,
            LIVE_ROOT,
            "https://live.douyin.com/hot_live",
            "https://live.douyin.com/7716932656985901865",
            "https://live.douyin.com.example.test/646454278948",
            "http://live.douyin.com/646454278948",
        ] {
            let request = site.request(url).build().unwrap();
            assert!(!request.headers().contains_key(COOKIE), "{url}");
        }
    }

    #[tokio::test]
    async fn unsupported_surfaces_are_explicit() {
        let site = site();
        assert_eq!(
            site.get_categories().await.unwrap_err().code,
            "douyin_unsupported"
        );
        let category = LiveSubCategory {
            id: "103,4".into(),
            name: "游戏".into(),
            parent_id: "103,4".into(),
            pic: None,
        };
        assert_eq!(
            site.get_category_rooms(&category, 1)
                .await
                .unwrap_err()
                .code,
            "douyin_unsupported"
        );
        assert_eq!(
            site.search_rooms("主播名", 1).await.unwrap_err().code,
            "douyin_unsupported"
        );
    }

    #[tokio::test]
    async fn recommendations_and_exact_search_are_first_page_only() {
        assert!(
            site()
                .get_recommend_rooms(2)
                .await
                .unwrap()
                .items
                .is_empty()
        );
        assert!(
            site()
                .search_rooms("67876457927", 2)
                .await
                .unwrap()
                .items
                .is_empty()
        );
    }

    #[test]
    fn challenge_and_login_codes_stop_without_bypassing() {
        let site = site();
        assert_eq!(
            site.ensure_api_success(&serde_json::json!({"status_code": 101}))
                .unwrap_err()
                .code,
            "douyin_browser_verification"
        );
        assert_eq!(
            site.ensure_api_success(&serde_json::json!({"status_code": 2483}))
                .unwrap_err()
                .code,
            "douyin_login_required"
        );
        let error = site
            .ensure_api_success(&serde_json::json!({"status_code": 7}))
            .unwrap_err();
        assert_eq!(error.code, "douyin_api_error");
        assert!(error.retryable);
    }

    #[test]
    fn reflow_identity_checks_public_and_internal_room_ids() {
        let detail = LiveRoomDetail {
            site_id: SiteId::Douyin,
            room_id: "522864404974".into(),
            title: "测试直播".into(),
            cover: String::new(),
            user_name: "主播".into(),
            user_avatar: String::new(),
            online: 1,
            status: true,
            live_started_at: None,
            notice: String::new(),
            url: String::new(),
            raw: serde_json::json!({"room_id": "7666175273884879635"}),
        };
        assert!(verify_reflow_identity(&detail, "522864404974", "7666175273884879635").is_ok());

        let mut wrong_public = detail.clone();
        wrong_public.room_id = "12345678901".into();
        assert_eq!(
            verify_reflow_identity(&wrong_public, "522864404974", "7666175273884879635")
                .unwrap_err()
                .code,
            "douyin_parse_error"
        );

        let mut wrong_internal = detail;
        wrong_internal.raw["room_id"] = "7666175273884879999".into();
        assert_eq!(
            verify_reflow_identity(&wrong_internal, "522864404974", "7666175273884879635")
                .unwrap_err()
                .code,
            "douyin_parse_error"
        );
    }

    #[test]
    fn reflow_is_needed_for_live_ssr_with_only_flv() {
        let flv_only = LiveRoomDetail {
            site_id: SiteId::Douyin,
            room_id: "522864404974".into(),
            title: "测试直播".into(),
            cover: String::new(),
            user_name: "主播".into(),
            user_avatar: String::new(),
            online: 1,
            status: true,
            live_started_at: None,
            notice: String::new(),
            url: String::new(),
            raw: serde_json::json!({
                "stream_url": {
                    "flv_pull_url": {"FULL_HD1": "https://cdn.example/full.flv"}
                }
            }),
        };
        assert!(needs_reflow_for_hls(&flv_only));

        let mut hls_only = flv_only.clone();
        hls_only.raw = serde_json::json!({
            "stream_url": {
                "hls_pull_url": "https://cdn.example/full.m3u8"
            }
        });
        assert!(!needs_reflow_for_hls(&hls_only));

        hls_only.status = false;
        assert!(!needs_reflow_for_hls(&hls_only));
    }
}
