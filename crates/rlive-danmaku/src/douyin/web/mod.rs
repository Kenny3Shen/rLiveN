//! 抖音直播站点客户端。
//!
//! 抖音的公开列表接口受浏览器挑战保护：每个请求都携带由其自身 query 字符串
//! 派生的 `a_bogus` 签名。签名在本地计算（参见 [`a_bogus`]），
//! 因此浏览列表可以与 Web 客户端一样使用可分页的
//! `partition/detail/room/v2` 接口，从而加载多页。
//! 房间详情与线路仍来自 SSR 房间页和官方回源接口。
//! 调用方未提供 `ttwid` 会话时，从直播首页获取一份。

mod a_bogus;
mod api;
mod message;
mod send;

use std::collections::HashSet;
use std::sync::Mutex;

use reqwest::Client;
use serde_json::Value;

use rlive_live::error::{AppError, AppResult};
use rlive_live::http_client;
use rlive_live::models::live::{
    LiveCategory, LivePlayQuality, LiveRoomDetail, LiveRoomItem, LiveRoomStatus, LiveSubCategory,
    PlayUrl, RoomListPage,
};
use rlive_live::sites::douyin::parse::{
    MAX_WEB_RID_LENGTH, exact_room_item, extract_embedded_json, first_image_url, first_non_empty,
    json_str, matches_requested_web_rid, normalize_room_id, numeric_id, parse_reflow_room_detail,
    parse_reflow_room_live_status, parse_render_data_web_id, parse_room_detail_html,
    parse_room_live_status_html, parse_ssr_rooms, reflow_room_id, room_item_from_value,
    search_exact_web_rid,
};
use rlive_live::sites::douyin::playback::{has_playable_stream, play_qualities, play_urls};
use rlive_live::sites::json::{json_i64, json_i64_opt};
use rlive_live::sites::traits::{LiveSite, async_trait};
use rlive_settings::proxy::ProxyRoute;

use crate::douyin::session_web_id;
pub use api::DEFAULT_USER_AGENT;
use api::{LIVE_ROOT, generate_ms_token, normalize_cookie};
pub use message::{
    ConfirmedChat, MAX_OUTGOING_CHAT_UTF16_UNITS, has_send_credentials, normalize_outgoing_message,
};
pub use send::normalize_send_room;

const ROOM_REFLOW_URL: &str = "https://webcast.amemv.com/webcast/room/reflow/info/";
const LIVE_SEARCH_URL: &str = "https://www.douyin.com/aweme/v1/web/live/search/";
/// Web 客户端用于分类列表和首页信息流的可分页浏览接口。
const PARTITION_ROOMS_URL: &str = "https://live.douyin.com/webcast/web/partition/detail/room/v2/";
/// 首页信息流并不是真实的分类。抖音 Web 客户端用这个合成分区从分区接口读取
/// 它，这正是推荐列表能够翻页的原因。
const RECOMMEND_PARTITION_ID: &str = "720";
const RECOMMEND_PARTITION_TYPE: &str = "1";
/// Web 首页信息流接口。与分类浏览不同，每次调用返回一批轮换的推荐房间，
/// 且不带偏移量：相邻调用的结果只是部分重叠，
/// 因此重复请求能带出新房间。已保存的账号 Cookie 自动随行；
/// 匿名会话（仅新 `ttwid`）同样被服务。
const RECOMMEND_FEED_URL: &str = "https://live.douyin.com/webcast/feed/";
/// 每个列表页请求的房间数。抖音自己的 `offset` 正好按这个值推进，
/// 因此页码可以映射到稳定的偏移量。
const LIST_PAGE_SIZE: u32 = 15;
/// 每个推荐页并发抓取的信息流批次数。相邻批次高度重叠（20 个房间里约 15 个），
/// 单次往返只能带来少量新房间；
/// 两个并发批次让去重后的产出翻倍，
/// 而不增加额外等待时间。
const RECOMMEND_FEED_BATCHES: usize = 2;
/// 抖音站点实例只持有临时的、只读的请求状态。初始 cookie 来自账号存储；
/// `ttwid`、`msToken` 等响应 cookie 留在内存中，绝不写回磁盘。
pub struct DouyinSite {
    client: Client,
    /// 风控重试保留相同的应用代理路由，不私自切到直连。
    /// 字段化是为了让测试能注入可控回退通道。
    fallback_client: Client,
    cookie: Mutex<String>,
    /// 该实例是否已持有一个可用的临时 Web 会话。实例按命令调用创建，
    /// 因此首次使用通常从 `api::WEB_SESSION_CACHE` 播种，
    /// 而不是访问直播首页。
    web_session_initialized: Mutex<bool>,
}

impl Default for DouyinSite {
    fn default() -> Self {
        Self::new(http_client::default_client(), String::new())
    }
}

impl DouyinSite {
    pub fn new(client: Client, cookie: String) -> Self {
        Self::with_fallback_client(client.clone(), client, cookie)
    }

    /// 按应用当前的代理路由构建一次性的抖音写入会话。
    /// 写入客户端禁止跟随重定向，也禁止因风控响应再发同一条消息。
    pub fn with_write_route(cookie: Option<String>, route: &ProxyRoute) -> AppResult<Self> {
        Ok(Self::new(
            http_client::build_no_redirect_client(route)?,
            cookie.unwrap_or_default(),
        ))
    }

    /// 生产代码只用 [`DouyinSite::new`]；这个入口供测试注入回退通道。
    fn with_fallback_client(client: Client, fallback_client: Client, cookie: String) -> Self {
        let cookie = normalize_cookie(&cookie);
        Self {
            client,
            fallback_client,
            cookie: Mutex::new(cookie),
            web_session_initialized: Mutex::new(false),
        }
    }

    fn err(message: impl Into<String>) -> AppError {
        AppError::new("douyin_api_error", message)
            .with_site("douyin")
            .retryable()
    }

    fn parse_err(message: impl Into<String>) -> AppError {
        AppError::new("douyin_parse_error", message).with_site("douyin")
    }

    fn login_required() -> AppError {
        AppError::new(
            "douyin_login_required",
            "抖音此功能需要登录，请在账号管理中扫码登录或配置完整的抖音 Cookie",
        )
        .with_site("douyin")
    }

    /// 从可分页浏览接口抓取一页房间。
    ///
    /// `partition` 是抖音分区 id 及其类型；首页信息流使用合成的
    /// [`RECOMMEND_PARTITION_ID`]。
    async fn get_partition_rooms(
        &self,
        partition: &str,
        partition_type: &str,
        page: u32,
        referer: &str,
    ) -> AppResult<RoomListPage> {
        self.ensure_web_session().await?;
        let offset = page.saturating_sub(1).saturating_mul(LIST_PAGE_SIZE);
        let params = vec![
            ("aid".into(), "6383".into()),
            ("app_name".into(), "douyin_web".into()),
            ("live_id".into(), "1".into()),
            ("device_platform".into(), "web".into()),
            ("language".into(), "zh-CN".into()),
            ("enter_from".into(), "web_homepage_hot".into()),
            ("cookie_enabled".into(), "true".into()),
            ("screen_width".into(), "1920".into()),
            ("screen_height".into(), "1080".into()),
            ("browser_language".into(), "zh-CN".into()),
            ("browser_platform".into(), "Win32".into()),
            ("browser_name".into(), "Chrome".into()),
            ("browser_version".into(), "125.0.0.0".into()),
            ("count".into(), LIST_PAGE_SIZE.to_string()),
            ("offset".into(), offset.to_string()),
            ("partition".into(), partition.to_string()),
            ("partition_type".into(), partition_type.to_string()),
            ("req_from".into(), "2".into()),
            ("msToken".into(), generate_ms_token()),
        ];
        let value = self
            .get_signed_json(PARTITION_ROOMS_URL, &params, referer)
            .await?;
        parse_partition_rooms(&value, offset)
    }

    async fn get_reflow_room(&self, room_id: &str) -> AppResult<Value> {
        // 这个官方回源接口使用公开房间号即可工作，
        // 并且刻意不带 `.douyin.com` Cookie/会话请求。
        let params = vec![
            ("type_id".into(), "0".into()),
            ("live_id".into(), "1".into()),
            ("room_id".into(), room_id.to_string()),
            ("sec_user_id".into(), String::new()),
            ("version_code".into(), "99.99.99".into()),
            ("app_id".into(), "6383".into()),
        ];
        self.get_json(ROOM_REFLOW_URL, &params, LIVE_ROOT).await
    }

    async fn get_reflow_room_detail(&self, room_id: &str) -> AppResult<LiveRoomDetail> {
        let root = self.get_reflow_room(room_id).await?;
        let detail = parse_reflow_room_detail(&root, room_id)?;
        if detail.status && !has_playable_stream(&detail) {
            return Err(Self::err(
                "抖音房间未返回可播放数据，会话可能已失效，请刷新后重试",
            ));
        }
        Ok(detail)
    }

    async fn get_room_detail_from_html(&self, web_rid: &str) -> AppResult<LiveRoomDetail> {
        self.ensure_web_session().await?;
        let html = self
            .get_text(
                &format!("https://live.douyin.com/{web_rid}"),
                &[],
                LIVE_ROOT,
                false,
            )
            .await?;
        let mut detail = parse_room_detail_html(&html, web_rid)?;
        // SSR 负载携带会话自身的 web id。把它附加到不透明的原始负载上，
        // 使弹幕 WSS 用与访问房间页相同的指纹签名，
        // 而不是本地随机 id。
        if let Some(web_id) = parse_render_data_web_id(&html)
            .or_else(|| session_web_id(&self.cookie().unwrap_or_default()))
            && let Some(obj) = detail.raw.as_object_mut()
        {
            obj.insert("user_unique_id".into(), Value::String(web_id));
        }
        Ok(detail)
    }

    /// 对公开 Web 房间号避免使用需浏览器签名的 web-enter 接口。
    /// SSR 页面提供内部房间 id，
    /// 官方回源接口无需重放登录 Cookie 即可提供线路元数据。
    async fn get_ssr_room_detail_or_reflow(&self, web_rid: &str) -> AppResult<LiveRoomDetail> {
        let ssr_detail = self.get_room_detail_from_html(web_rid).await?;
        // SSR 意外给了另一个公开房间号时，不能用它的内部 id 继续回源，
        // 否则会把别的主播包装成用户请求的精确房号。
        if !matches_requested_web_rid(&ssr_detail.room_id, web_rid) {
            return Err(Self::parse_err("抖音房间页返回了不匹配的房间号"));
        }
        if !ssr_detail.status || has_playable_stream(&ssr_detail) {
            return Ok(ssr_detail);
        }

        // 没有线路的直播 SSR 负载无法播放。保留回源失败原因，
        // 而不是返回不可用的元数据，
        // 把有用的诊断（如浏览器验证）掩盖成笼统的"无线路"错误。
        let internal_room_id = reflow_room_id(&ssr_detail)?;
        self.get_reflow_room_detail(&internal_room_id).await
    }

    /// Web 房间页在其 SSR 负载中暴露开播状态。与房间详情解析不同，
    /// 这里刻意不检查线路数据，也不为播放元数据解析回源兜底。
    async fn get_ssr_room_live_status(&self, web_rid: &str) -> AppResult<LiveRoomStatus> {
        let html = self.get_ssr_page(web_rid).await?;
        parse_room_live_status_html(&html)
    }

    /// 抖音内部房间 id 使用轻量的回源房间信封。关注刷新只读取其状态与开播时间。
    async fn get_reflow_room_live_status(&self, room_id: &str) -> AppResult<LiveRoomStatus> {
        let root = self.get_reflow_room(room_id).await?;
        parse_reflow_room_live_status(&root)
    }

    /// 来自 Web 首页信息流的一批轮换数据。无需请求签名；
    /// `ensure_web_session` 获得的临时 `ttwid` 足以匿名访问，
    /// 存在已保存账号 Cookie 时会一并发送。
    async fn get_recommend_feed(&self) -> AppResult<RoomListPage> {
        self.ensure_web_session().await?;
        let params = vec![
            ("aid".into(), "6383".into()),
            ("app_name".into(), "douyin_web".into()),
            ("need_map".into(), "1".into()),
            ("is_draw".into(), "1".into()),
            ("inner_from_drawer".into(), "0".into()),
            (
                "enter_source".into(),
                "web_homepage_hot_web_live_card".into(),
            ),
            ("source_key".into(), "web_homepage_hot_web_live_card".into()),
        ];
        let value = self
            .get_json(RECOMMEND_FEED_URL, &params, &format!("{LIVE_ROOT}hot_live"))
            .await?;
        parse_recommend_feed(&value)
    }

    /// 抖音直播频道的关键词搜索；首屏调用者可能再合并一条精确房号结果。
    async fn text_search_rooms(&self, keyword: &str, page: u32) -> AppResult<RoomListPage> {
        let keyword = keyword.trim();
        if keyword.is_empty() {
            return Ok(RoomListPage::empty());
        }
        let page = page.max(1);
        let params = vec![
            ("device_platform".into(), "webapp".into()),
            ("aid".into(), "6383".into()),
            ("channel".into(), "channel_pc_web".into()),
            ("search_channel".into(), "aweme_live".into()),
            ("keyword".into(), keyword.to_string()),
            ("search_source".into(), "switch_tab".into()),
            ("query_correct_type".into(), "1".into()),
            ("is_filter_search".into(), "0".into()),
            ("offset".into(), ((page - 1) * 10).to_string()),
            ("count".into(), "10".into()),
            ("pc_client_type".into(), "1".into()),
            ("version_code".into(), "170400".into()),
            ("version_name".into(), "17.4.0".into()),
            ("cookie_enabled".into(), "true".into()),
            ("screen_width".into(), "1980".into()),
            ("screen_height".into(), "1080".into()),
            ("browser_language".into(), "zh-CN".into()),
            ("browser_platform".into(), "Win32".into()),
            ("browser_name".into(), "Edge".into()),
            ("browser_version".into(), "125.0.0.0".into()),
            ("browser_online".into(), "true".into()),
            ("engine_name".into(), "Blink".into()),
            ("engine_version".into(), "125.0.0.0".into()),
            ("os_name".into(), "Windows".into()),
            ("os_version".into(), "10".into()),
            ("platform".into(), "PC".into()),
        ];
        let result = self
            .get_json(
                LIVE_SEARCH_URL,
                &params,
                &format!("https://www.douyin.com/search/{keyword}?type=live"),
            )
            .await?;
        parse_search_rooms(&result)
    }
}

#[async_trait]
impl LiveSite for DouyinSite {
    fn danmaku_session_cookie(&self) -> AppResult<Option<String>> {
        let cookie = self.cookie()?;
        Ok((!cookie.is_empty()).then_some(cookie))
    }

    async fn get_categories(&self) -> AppResult<Vec<LiveCategory>> {
        self.ensure_web_session().await?;
        let html = self.get_text(LIVE_ROOT, &[], LIVE_ROOT, false).await?;
        parse_categories_html(&html)
    }

    async fn get_recommend_rooms(&self, page: u32) -> AppResult<RoomListPage> {
        // 优先使用 Web 首页信息流：每次调用都会产出一批部分轮换的结果，配合前端的
        // 跨页去重，可在每次刷新或加载更多时呈现新房间。该信息流没有分页游标，
        // 因此每个页码只是再请求一批；由于相邻批次高度重叠，
        // 会并发抓取多批。信息流不可用时（风控、空负载），
        // 回退到热门分区浏览 —— 它通过合成分区 id 稳定分页，
        // 其第一页与 `hot_live` SSR 负载一致，
        // 仅作为该页的最后兜底保留。
        let page = page.max(1);
        let requests = (0..RECOMMEND_FEED_BATCHES).map(|_| self.get_recommend_feed());
        let results = futures_util::future::join_all(requests).await;
        let batches = results.into_iter().flatten().collect::<Vec<_>>();
        let combined = combine_feed_batches(batches);
        if !combined.items.is_empty() {
            return Ok(combined);
        }
        match self
            .get_partition_rooms(
                RECOMMEND_PARTITION_ID,
                RECOMMEND_PARTITION_TYPE,
                page,
                &format!("{LIVE_ROOT}hot_live"),
            )
            .await
        {
            Ok(rooms) => Ok(rooms),
            // 即使签名接口不可用也要保证首屏可用；
            // 后续页面没有 SSR 等价物可供兜底。
            Err(error) if page == 1 => match self.get_ssr_page("hot_live").await {
                Ok(html) => parse_ssr_rooms(&html),
                Err(_) => Err(error),
            },
            Err(error) => Err(error),
        }
    }

    async fn get_category_rooms(
        &self,
        category: &LiveSubCategory,
        page: u32,
    ) -> AppResult<RoomListPage> {
        let (partition, partition_type) = category_partition(category)?;
        self.get_partition_rooms(
            partition,
            partition_type,
            page.max(1),
            &format!("{LIVE_ROOT}category/{partition}_{partition_type}"),
        )
        .await
    }

    async fn search_rooms(&self, keyword: &str, page: u32) -> AppResult<RoomListPage> {
        let keyword = keyword.trim();
        if keyword.is_empty() {
            return Ok(RoomListPage::empty());
        }
        self.ensure_web_session().await?;
        let page = page.max(1);
        let Some(web_rid) = search_exact_web_rid(keyword, page) else {
            return self.text_search_rooms(keyword, page).await;
        };

        // 「全部」调用关键词接口，而「房间号」直接调用 get_room_detail。
        // 抖音关键词接口可能漏掉精确房号；首屏并行复用同一条房间详情链，
        // 让两个搜索范围给出一致的精确结果，同时保留其他关键词命中。
        let (text_result, exact_result) = futures_util::future::join(
            self.text_search_rooms(keyword, page),
            LiveSite::get_room_detail(self, &web_rid),
        )
        .await;
        let exact = exact_result
            .ok()
            .and_then(|detail| exact_room_item(detail, &web_rid));
        combine_search_results(text_result, exact)
    }

    async fn get_room_live_status(&self, room_id: &str) -> AppResult<LiveRoomStatus> {
        let room_id = normalize_room_id(room_id)?;
        // 公开 Web 房间号较短，而回源返回的内部 id 更长。公开路径保持在 SSR 页面上，
        // 使刷新关注绝不需要为了知道开播状态而去构建播放元数据。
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
        play_qualities(detail)
    }

    async fn get_play_urls(
        &self,
        detail: &LiveRoomDetail,
        quality: &LivePlayQuality,
    ) -> AppResult<Vec<PlayUrl>> {
        play_urls(detail, quality, DEFAULT_USER_AGENT)
    }
}

/// 精确房号命中排在最前，同 room_id 的关键词结果不再重复出现。
fn combine_search_results(
    text_result: AppResult<RoomListPage>,
    exact: Option<LiveRoomItem>,
) -> AppResult<RoomListPage> {
    match text_result {
        Ok(page) => {
            let Some(exact) = exact else {
                return Ok(page);
            };
            let mut items = Vec::with_capacity(page.items.len() + 1);
            items.push(exact.clone());
            items.extend(
                page.items
                    .into_iter()
                    .filter(|item| item.room_id != exact.room_id),
            );
            Ok(RoomListPage {
                has_more: page.has_more,
                items,
            })
        }
        // 词搜需要登录 Cookie，且风控/上游失败很常见；能精确确认房间时，
        // 不能把这条已核实的结果错报成「没有匹配结果」或搜索失败。
        Err(text_error) => match exact {
            Some(item) => Ok(RoomListPage {
                has_more: false,
                items: vec![item],
            }),
            None => Err(text_error),
        },
    }
}

/// 把存储的分类 id 拆分为抖音的 `partition` 与 `partition_type`。
///
/// [`parse_categories_html`] 把它们以 `id,type` 形式拼接存储；
/// 浏览接口需要它们作为独立参数。两者都必须是数字，
/// 使任何一方都无法向签名后的字符串注入额外的 query 参数。
fn split_partition(category_id: &str) -> AppResult<(&str, &str)> {
    let (partition, partition_type) = category_id
        .split_once(',')
        .ok_or_else(|| DouyinSite::parse_err("抖音分区标识缺少类型，请刷新分类后重试"))?;
    Ok((
        numeric_id(partition.trim(), "分区标识")?,
        numeric_id(partition_type.trim(), "分区类型")?,
    ))
}

/// 解析某个分类要浏览的 `partition` / `partition_type`。
///
/// 分类浏览器会在最前面放一个 id 为 `0` 的合成"全部<分区>"条目，
/// 它不是真实分区；浏览它等于浏览其父分区。
fn category_partition(category: &LiveSubCategory) -> AppResult<(&str, &str)> {
    let id = if category.id.trim() == "0" {
        category.parent_id.trim()
    } else {
        category.id.trim()
    };
    split_partition(id)
}

/// 读取可分页浏览接口的一页。
///
/// 抖音在这里不发送 `has_more`，因此只有当返回的是整页、且其自身的 `offset`
/// 持续越过所请求的值时才假设还有下一页。这可以避免 UI 提供一个
/// 永远返回相同房间的"加载更多"。
fn parse_partition_rooms(value: &Value, requested_offset: u32) -> AppResult<RoomListPage> {
    let data = value
        .get("data")
        .ok_or_else(|| DouyinSite::parse_err("抖音房间列表缺少 data"))?;
    let rooms = data
        .get("data")
        .and_then(Value::as_array)
        .ok_or_else(|| DouyinSite::parse_err("抖音房间列表缺少 data 数组"))?;
    let items = rooms
        .iter()
        .filter_map(|item| room_item_from_value(item.get("room").unwrap_or(item)))
        .collect::<Vec<_>>();

    let next_offset = data.get("offset").map(json_i64).unwrap_or_default();
    let advanced = next_offset > i64::from(requested_offset);
    let has_more = match data.get("has_more").and_then(Value::as_bool) {
        Some(has_more) => has_more && advanced,
        None => rooms.len() >= LIST_PAGE_SIZE as usize && advanced,
    };

    Ok(RoomListPage { has_more, items })
}

/// 解析 Web 首页信息流的一批轮换数据。
///
/// 负载是信封列表，每个信封把一个房间包装成对象或内嵌 JSON 字符串
/// （两种形态都观测到过）。广告卡片与没有可用房间号的条目会被丢弃；
/// 同一批次内的重复房间号会被合并。
fn parse_recommend_feed(value: &Value) -> AppResult<RoomListPage> {
    let envelopes = value
        .get("data")
        .and_then(Value::as_array)
        .ok_or_else(|| DouyinSite::parse_err("抖音推荐流缺少 data 数组"))?;
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    for envelope in envelopes {
        let Some(item) = feed_room_item(envelope) else {
            continue;
        };
        if seen.insert(item.room_id.clone()) {
            items.push(item);
        }
    }
    // 非空批次说明信息流还有更多：下一次请求会返回另一份部分轮换的选择。
    // 空批次则结束。
    Ok(RoomListPage {
        has_more: !items.is_empty(),
        items,
    })
}

/// 把并发的信息流批次合并为一页，保留每个房间的首次出现并维持批次顺序。
fn combine_feed_batches(batches: Vec<RoomListPage>) -> RoomListPage {
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    for batch in batches {
        for item in batch.items {
            if seen.insert(item.room_id.clone()) {
                items.push(item);
            }
        }
    }
    RoomListPage {
        has_more: !items.is_empty(),
        items,
    }
}

/// 从一个信息流信封中提取房间条目。
fn feed_room_item(envelope: &Value) -> Option<LiveRoomItem> {
    if envelope
        .get("is_ad")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return None;
    }
    let owned;
    let room = match envelope.get("data") {
        Some(value) if value.is_object() => value,
        Some(Value::String(text)) if text.trim_start().starts_with('{') => {
            owned = serde_json::from_str(text).ok()?;
            &owned
        }
        // 某些代次的信封直接携带房间字段。
        _ => envelope,
    };
    let mut item = room_item_from_value(room)?;
    // 公开的短 web_rid 附着在信封上；优先使用它而不是内部长 id，
    // 使详情/播放请求继续走快速的 SSR 路径而不是回源。
    let web_rid = first_non_empty([
        json_str(envelope.get("web_rid").unwrap_or(&Value::Null)),
        json_str(room.pointer("/owner/web_rid").unwrap_or(&Value::Null)),
    ]);
    if !web_rid.is_empty() {
        item.room_id = web_rid;
    }
    Some(item)
}

fn parse_categories_html(html: &str) -> AppResult<Vec<LiveCategory>> {
    let raw = extract_embedded_json(html, "categoryData", '[')?;
    let data: Value = serde_json::from_str(&raw)
        .map_err(|error| DouyinSite::parse_err(format!("分类 SSR JSON 解析失败: {error}")))?;
    let Some(categories) = data.as_array() else {
        return Err(DouyinSite::parse_err("分类 SSR 数据不是数组"));
    };

    let mut output = Vec::new();
    for category in categories {
        let partition = category.get("partition").unwrap_or(&Value::Null);
        let id = partition_id(partition);
        let name = json_str(partition.get("title").unwrap_or(&Value::Null));
        if id.is_empty() || name.is_empty() {
            continue;
        }
        let image = first_image_url(partition);
        let mut children = vec![LiveSubCategory {
            id: id.clone(),
            name: name.clone(),
            parent_id: id.clone(),
            pic: (!image.is_empty()).then_some(image.clone()),
        }];
        collect_subcategories(category.get("sub_partition"), &id, &image, &mut children);
        output.push(LiveCategory { id, name, children });
    }
    if output.is_empty() {
        return Err(DouyinSite::parse_err("未在抖音 SSR 页面中找到直播分类"));
    }
    Ok(output)
}

fn partition_id(partition: &Value) -> String {
    let id = first_non_empty([
        json_str(partition.get("id_str").unwrap_or(&Value::Null)),
        json_str(partition.get("id").unwrap_or(&Value::Null)),
        json_str(partition.get("partition_id").unwrap_or(&Value::Null)),
    ]);
    let partition_type = first_non_empty([
        json_str(partition.get("type").unwrap_or(&Value::Null)),
        json_str(partition.get("partition_type").unwrap_or(&Value::Null)),
    ]);
    if id.is_empty() {
        String::new()
    } else if partition_type.is_empty() {
        id
    } else {
        format!("{id},{partition_type}")
    }
}

fn collect_subcategories(
    values: Option<&Value>,
    parent_id: &str,
    inherited_image: &str,
    output: &mut Vec<LiveSubCategory>,
) {
    let Some(values) = values.and_then(Value::as_array) else {
        return;
    };
    for item in values {
        let partition = item.get("partition").unwrap_or(&Value::Null);
        let id = partition_id(partition);
        let name = json_str(partition.get("title").unwrap_or(&Value::Null));
        if id.is_empty() || name.is_empty() {
            continue;
        }
        let image = first_image_url(partition);
        output.push(LiveSubCategory {
            id: id.clone(),
            name,
            parent_id: parent_id.to_string(),
            pic: (!image.is_empty())
                .then_some(image.clone())
                .or_else(|| (!inherited_image.is_empty()).then_some(inherited_image.to_string())),
        });
        collect_subcategories(
            item.get("sub_partition"),
            &id,
            if image.is_empty() {
                inherited_image
            } else {
                &image
            },
            output,
        );
    }
}

fn parse_search_rooms(value: &Value) -> AppResult<RoomListPage> {
    let data = value
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut items = Vec::new();
    for item in data {
        let raw = item
            .pointer("/lives/rawdata")
            .or_else(|| item.pointer("/live/rawdata"))
            .and_then(Value::as_str);
        let room = raw
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            .unwrap_or(item);
        if let Some(room) = room_item_from_value(&room) {
            items.push(room);
        }
    }
    let has_more = value
        .get("has_more")
        .and_then(Value::as_bool)
        .unwrap_or(items.len() >= 10);
    Ok(RoomListPage { has_more, items })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rlive_live::models::live::SiteId;
    use rlive_live::sites::douyin::playback::parse_play_qualities;

    /// 抖音图片对象总会在 `url_list` 旁附带裸的 `uri` 存储键。当 CDN 列表缺失或为
    /// 空时，键查找绝不能把这个键交回去：没有任何东西能抓取它，
    /// 存了它的录制将永远带着无法加载的缩略图。
    /// 房间详情随后会落到主播头像这一兜底上。
    #[test]
    fn image_lookup_skips_bare_storage_keys() {
        let uri_only = serde_json::json!({
            "url_list": [],
            "uri": "aweme-avatar/tos-cn-i-0813_owu79eqipENAAAA02CuixC0iIOBA7uAVFgfLgz",
        });
        assert_eq!(first_image_url(&uri_only), "");

        // 可用的 CDN 地址仍然胜出，协议相对地址会被升级。
        let with_urls = serde_json::json!({
            "url_list": ["//p11-webcast.douyinpic.com/img/cover.image"],
            "uri": "aweme-avatar/tos-cn-i-0813_owu79eqip",
        });
        assert_eq!(
            first_image_url(&with_urls),
            "https://p11-webcast.douyinpic.com/img/cover.image"
        );
    }

    #[test]
    fn parses_nested_ssr_categories() {
        let html = r#"<script>categoryData\":[{\"partition\":{\"id_str\":\"103\",\"type\":4,\"title\":\"游戏\",\"icon\":\"//img.example/game.png\"},\"sub_partition\":[{\"partition\":{\"id_str\":\"1\",\"type\":1,\"title\":\"射击\"},\"sub_partition\":[{\"partition\":{\"id_str\":\"1010032\",\"type\":1,\"title\":\"和平精英\"},\"sub_partition\":[]}]}]}]</script>"#;
        let categories = parse_categories_html(html).expect("categories");
        assert_eq!(categories.len(), 1);
        assert_eq!(categories[0].id, "103,4");
        assert!(
            categories[0]
                .children
                .iter()
                .any(|item| item.id == "1010032,1")
        );
        assert_eq!(
            categories[0].children[0].pic.as_deref(),
            Some("https://img.example/game.png")
        );
    }

    #[test]
    fn parses_ssr_room_list() {
        let html = r#"<script>roomsData\":{\"count\":15,\"offset\":15,\"data\":[{\"room\":{\"id_str\":\"7666175273884879635\",\"title\":\"测试直播\",\"cover\":{\"url_list\":[\"https://img.example/cover.jpg\"]},\"owner\":{\"web_rid\":\"522864404974\",\"nickname\":\"主播\"},\"room_view_stats\":{\"display_value\":42}}}]}</script>"#;
        let page = parse_ssr_rooms(html).expect("room page");
        assert!(!page.has_more);
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].room_id, "522864404974");
        assert_eq!(page.items[0].online, 42);
    }

    /// 浏览接口的一页，形态与直播响应一致：公开的 `web_rid`
    /// 位于外层条目和 `room.owner` 上。
    fn partition_page(count: usize, offset: i64) -> Value {
        let rooms = (0..count)
            .map(|index| {
                serde_json::json!({
                    "web_rid": format!("100000000{index}"),
                    "room": {
                        "id_str": format!("76661752738848796{index:02}"),
                        "title": format!("房间 {index}"),
                        "cover": {"url_list": ["https://img.example/cover.jpg"]},
                        "owner": {
                            "web_rid": format!("100000000{index}"),
                            "nickname": format!("主播 {index}")
                        },
                        "room_view_stats": {"display_value": 1_000 + index}
                    }
                })
            })
            .collect::<Vec<_>>();
        serde_json::json!({
            "status_code": 0,
            "data": {"count": count, "offset": offset, "data": rooms}
        })
    }

    #[test]
    fn full_partition_page_with_advancing_offset_has_more() {
        let page = parse_partition_rooms(&partition_page(15, 15), 0).expect("partition page");

        assert_eq!(page.items.len(), 15);
        assert_eq!(page.items[0].room_id, "1000000000");
        assert_eq!(page.items[0].online, 1_000);
        assert!(page.has_more);
    }

    #[test]
    fn short_partition_page_ends_pagination() {
        let page = parse_partition_rooms(&partition_page(7, 22), 15).expect("partition page");

        assert_eq!(page.items.len(), 7);
        assert!(!page.has_more);
    }

    /// 停滞的游标会让无限滚动永远重新抓取相同的房间，
    /// 因此不再前进的偏移必须结束分页。
    #[test]
    fn stalled_offset_ends_pagination_even_on_a_full_page() {
        let page = parse_partition_rooms(&partition_page(15, 15), 15).expect("partition page");

        assert_eq!(page.items.len(), 15);
        assert!(!page.has_more);
    }

    #[test]
    fn explicit_has_more_false_is_respected() {
        let mut value = partition_page(15, 30);
        value["data"]["has_more"] = Value::Bool(false);

        assert!(!parse_partition_rooms(&value, 15).unwrap().has_more);
    }

    fn feed_envelope(web_rid: &str, title: &str) -> Value {
        serde_json::json!({
            "type": 1,
            "web_rid": web_rid,
            "is_ad": false,
            "data": {
                "id_str": format!("760000000000000000{i}", i = &web_rid[web_rid.len() - 2..]),
                "title": title,
                "user_count": 88,
                "cover": {"url_list": ["https://img.example/cover.jpg"]},
                "owner": {"nickname": format!("{title} 主播")}
            }
        })
    }

    #[test]
    fn feed_batch_prefers_the_envelope_web_rid() {
        let payload = serde_json::json!({
            "status_code": 0,
            "data": [feed_envelope("33233584288", "推荐房间")],
        });

        let page = parse_recommend_feed(&payload).expect("feed page");

        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].room_id, "33233584288");
        assert_eq!(page.items[0].title, "推荐房间");
        assert_eq!(page.items[0].user_name, "推荐房间 主播");
        assert_eq!(page.items[0].online, 88);
        assert!(page.has_more);
    }

    /// 两种信封形态都在真实环境中出现过：房间作为内嵌 JSON 字符串
    /// （2026 年之后的响应）或普通对象。
    #[test]
    fn feed_batch_decodes_embedded_json_string_rooms() {
        let mut envelope = feed_envelope("50828500437", "字符串房间");
        let room = envelope["data"].clone();
        envelope["data"] = Value::String(room.to_string());
        let payload = serde_json::json!({"status_code": 0, "data": [envelope]});

        let page = parse_recommend_feed(&payload).expect("feed page");

        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].room_id, "50828500437");
        assert_eq!(page.items[0].title, "字符串房间");
    }

    #[test]
    fn feed_batch_drops_ads_and_duplicate_rooms() {
        let mut ad = feed_envelope("44444444444", "广告房间");
        ad["is_ad"] = Value::Bool(true);
        let payload = serde_json::json!({
            "status_code": 0,
            "data": [
                feed_envelope("33233584288", "第一次出现"),
                feed_envelope("33233584288", "重复出现"),
                ad,
            ],
        });

        let page = parse_recommend_feed(&payload).expect("feed page");

        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].title, "第一次出现");
    }

    #[test]
    fn empty_feed_batch_ends_pagination() {
        let payload = serde_json::json!({"status_code": 0, "data": []});

        let page = parse_recommend_feed(&payload).expect("feed page");

        assert!(page.items.is_empty());
        assert!(!page.has_more);
    }

    #[test]
    fn combine_feed_batches_dedupes_across_batches() {
        let batch = |ids: &[&str]| RoomListPage {
            has_more: true,
            items: ids
                .iter()
                .map(|id| LiveRoomItem {
                    site_id: SiteId::Douyin,
                    room_id: (*id).to_string(),
                    title: "标题".into(),
                    cover: String::new(),
                    user_name: "主播".into(),
                    online: 1,
                    live_status: None,
                })
                .collect(),
        };

        let combined = combine_feed_batches(vec![batch(&["a", "b", "c"]), batch(&["b", "d"])]);

        let ids = combined
            .items
            .iter()
            .map(|item| item.room_id.as_str())
            .collect::<Vec<_>>();
        assert_eq!(ids, vec!["a", "b", "c", "d"]);
        assert!(combined.has_more);
    }

    #[test]
    fn category_partition_splits_id_and_type() {
        assert_eq!(
            category_partition(&sub_category("1010032,1", "103,4")).unwrap(),
            ("1010032", "1")
        );
        assert_eq!(
            category_partition(&sub_category("103,4", "103,4")).unwrap(),
            ("103", "4")
        );
    }

    #[test]
    fn render_data_web_id_is_extracted_from_room_page() {
        let html = r#"<html><head></head><body><script id="RENDER_DATA" type="application/json">%7B%22app%22%3A%7B%22odin%22%3A%7B%22user_unique_id%22%3A%227392091211001140287%22%7D%7D%7D</script></body></html>"#;
        assert_eq!(
            parse_render_data_web_id(html).as_deref(),
            Some("7392091211001140287")
        );
        assert_eq!(parse_render_data_web_id("<html></html>"), None);
        // 缺少 odin 块时不得 panic。
        let empty =
            r#"<script id="RENDER_DATA" type="application/json">%7B%22app%22%3A%7B%7D%7D</script>"#;
        assert_eq!(parse_render_data_web_id(empty), None);
    }

    #[test]
    fn session_web_id_prefers_s_v_web_id() {
        let cookie = "ttwid=1|abc; s_v_web_id=deadbeef; msToken=xyz";
        assert_eq!(session_web_id(cookie).as_deref(), Some("deadbeef"));
        assert_eq!(session_web_id("ttwid=1|abc; msToken=xyz"), None);
        assert_eq!(session_web_id(""), None);
    }

    /// 浏览器真实的 `s_v_web_id` 是弹幕签名无法消费的 `verify_…` 指纹，
    /// 因此不能把它附加为房间的 `user_unique_id`。
    #[test]
    fn session_web_id_drops_unsignable_verify_fingerprints() {
        let cookie = "ttwid=1|abc; s_v_web_id=verify_m9x0k1a2_HqLpZzXk_8T1c_4Vd2_Wm5NpQrStUvW";
        assert_eq!(session_web_id(cookie), None);
    }

    /// 分类浏览器注入 id 为 `0` 的合成"全部X"磁贴。
    /// 它不是抖音分区，因此必须使用其父级分区。
    #[test]
    fn all_category_falls_back_to_its_parent_partition() {
        assert_eq!(
            category_partition(&sub_category("0", "103,4")).unwrap(),
            ("103", "4")
        );
    }

    #[test]
    fn category_partition_rejects_non_numeric_ids() {
        assert!(category_partition(&sub_category("103;drop,4", "103,4")).is_err());
        assert!(category_partition(&sub_category("103", "0")).is_err());
    }

    fn sub_category(id: &str, parent_id: &str) -> LiveSubCategory {
        LiveSubCategory {
            id: id.into(),
            name: "测试分区".into(),
            parent_id: parent_id.into(),
            pic: None,
        }
    }

    /// 等价性锚点：RENDER_DATA 解码不把 `+` 当空格，非法转义按字面保留。
    #[test]
    fn render_data_percent_decode_keeps_plus_literal() {
        let html = r#"<script id="RENDER_DATA" type="application/json">{"app":{"odin":{"user_unique_id":"a+b%20%2B%E4%B8%AD50%"}}}</script>"#;
        assert_eq!(
            parse_render_data_web_id(html).as_deref(),
            Some("a+b +中50%")
        );
    }

    #[test]
    fn ssr_room_metadata_uses_its_internal_id_for_reflow() {
        let html = r#"<script>roomInfo\":{\"room\":{\"id_str\":\"7666175273884879635\",\"status\":2,\"title\":\"轻量房间数据\",\"owner\":{\"web_rid\":\"522864404974\",\"nickname\":\"主播\"},\"stream_url\":{}},\"anchor\":{\"nickname\":\"主播\"}}</script>"#;
        let detail = parse_room_detail_html(html, "522864404974").expect("SSR room detail");

        assert!(detail.status);
        assert!(!has_playable_stream(&detail));
        assert_eq!(reflow_room_id(&detail).unwrap(), "7666175273884879635");
    }

    #[test]
    fn parses_ssr_room_live_status_without_stream_metadata() {
        let html = r#"<script>roomInfo\":{\"room\":{\"status\":2,\"live_start_time\":\"1720000000\",\"stream_url\":{\"ignored\":true}}}</script>"#;

        let status = parse_room_live_status_html(html).expect("SSR room status");

        assert!(status.status);
        assert_eq!(status.live_started_at, Some(1_720_000_000_000));
    }

    #[test]
    fn parses_reflow_offline_status_without_a_start_time() {
        let status = parse_reflow_room_live_status(&serde_json::json!({
            "data": {
                "room": {
                    "status": 4,
                    "live_start_time": "1720000000",
                    "stream_url": {"ignored": true}
                }
            }
        }))
        .expect("reflow room status");

        assert!(!status.status);
        assert_eq!(status.live_started_at, None);
    }

    #[test]
    fn parses_detail_and_sorts_play_qualities() {
        let stream_data = serde_json::json!({
            "data": {
                "origin": {"main": {"flv": "https://cdn.example/origin.flv", "hls": "https://cdn.example/origin.m3u8"}},
                "ld": {"main": {"flv": "https://cdn.example/ld.flv", "hls": "https://cdn.example/ld.m3u8"}}
            }
        });
        let room = serde_json::json!({
            "id_str": "7666175273884879635",
            "status": 2,
            "title": "测试直播",
            "cover": {"url_list": ["https://img.example/cover.jpg"]},
            "owner": {
                "web_rid": "522864404974",
                "nickname": "主播",
                "avatar_thumb": {"url_list": ["https://img.example/avatar.jpg"]}
            },
            "room_view_stats": {"display_value": 42},
            "stream_url": {
                "live_core_sdk_data": {
                    "pull_data": {
                        "stream_data": stream_data.to_string(),
                        "options": {"qualities": [
                            {"name": "流畅", "sdk_key": "ld", "level": 1},
                            {"name": "蓝光", "sdk_key": "origin", "level": 4}
                        ]}
                    }
                }
            }
        });
        let detail = parse_reflow_room_detail(
            &serde_json::json!({
                "data": {
                    "room": room,
                    "user": {"nickname": "主播"}
                }
            }),
            "522864404974",
        )
        .expect("reflow detail");
        assert!(detail.status);
        assert_eq!(detail.room_id, "522864404974");
        assert!(has_playable_stream(&detail));
        let qualities =
            parse_play_qualities(detail.raw.get("stream_url").unwrap()).expect("qualities");
        assert_eq!(qualities[0].quality, "蓝光");
        assert_eq!(qualities[1].quality, "流畅");
        assert_eq!(
            qualities[0].data.pointer("/urls/0").and_then(Value::as_str),
            Some("https://cdn.example/origin.flv")
        );
    }

    #[test]
    fn extracts_room_detail_from_ssr_fallback() {
        let html = r#"<script>roomInfo\":{} roomInfo\":{\"room\":{\"id_str\":\"7666175273884879635\",\"status\":2,\"title\":\"回退直播\",\"owner\":{\"web_rid\":\"522864404974\",\"nickname\":\"主播\"},\"stream_url\":{}},\"anchor\":{\"nickname\":\"主播\"}}</script>"#;
        let detail = parse_room_detail_html(html, "522864404974").expect("fallback detail");
        assert!(detail.status);
        assert_eq!(detail.title, "回退直播");
    }

    #[test]
    fn ssr_detail_remains_usable_without_a_web_enter_payload() {
        let html = r#"<script>roomInfo\":{\"room\":{\"id_str\":\"7666175273884879635\",\"status\":2,\"title\":\"SSR 直播\",\"owner\":{\"web_rid\":\"522864404974\",\"nickname\":\"主播\"},\"stream_url\":{}},\"anchor\":{\"nickname\":\"主播\"}}</script>"#;
        let detail = parse_room_detail_html(html, "522864404974").expect("SSR fallback detail");
        assert_eq!(detail.title, "SSR 直播");
    }

    /// 搜索首页的房号与「房间号」筛选共用同一条详情链；主播名、内部长 id
    /// 和链接错误域/路径都只走原关键词搜索，翻页也不会再次注入精确结果。
    #[test]
    fn exact_search_only_accepts_public_web_rids_on_the_first_page() {
        assert_eq!(
            search_exact_web_rid("67876457927", 1).as_deref(),
            Some("67876457927")
        );
        assert_eq!(
            search_exact_web_rid("  https://live.douyin.com/67876457927?x=1  ", 1).as_deref(),
            Some("67876457927")
        );
        assert_eq!(
            search_exact_web_rid("http://live.douyin.com/67876457927#live", 1).as_deref(),
            Some("67876457927")
        );
        assert_eq!(search_exact_web_rid("67876457927", 2), None);
        for keyword in [
            "0",
            "00",
            "000",
            "玩机器CSGO",
            "7666175273884879635",
            "6787645792a",
            "https://live.douyin.com.example/67876457927",
            "https://live.douyin.com/67876457927/other",
            "https://www.douyin.com/67876457927",
            "67876457927?x=1",
            "67876457927/other",
        ] {
            assert_eq!(search_exact_web_rid(keyword, 1), None, "{keyword}");
        }
    }

    fn test_detail(room_id: &str, title: &str, user_name: &str, status: bool) -> LiveRoomDetail {
        LiveRoomDetail {
            site_id: SiteId::Douyin,
            room_id: room_id.to_owned(),
            title: title.to_owned(),
            cover: String::new(),
            user_name: user_name.to_owned(),
            user_avatar: String::new(),
            online: 26_000,
            status,
            live_started_at: None,
            notice: String::new(),
            url: String::new(),
            raw: Value::Null,
        }
    }

    fn test_item(room_id: &str, title: &str) -> LiveRoomItem {
        LiveRoomItem {
            site_id: SiteId::Douyin,
            room_id: room_id.to_owned(),
            title: title.to_owned(),
            cover: String::new(),
            user_name: "主播".into(),
            online: 1,
            live_status: None,
        }
    }

    #[test]
    fn exact_detail_keeps_the_requested_public_room_id_and_real_status() {
        // 回源结果只带内部 id 时仍属于这一条公开房号的详情请求。
        let detail = test_detail(
            "7666175273884879635",
            "玩机器CSGO正在直播",
            "玩机器CSGO",
            true,
        );
        let exact = exact_room_item(detail, "67876457927").expect("精确房间");
        assert_eq!(exact.room_id, "67876457927");
        assert_eq!(exact.title, "玩机器CSGO正在直播");
        assert_eq!(exact.user_name, "玩机器CSGO");
        assert_eq!(exact.live_status, Some(true));

        let offline = test_detail("67876457927", "主播名", "", false);
        assert_eq!(
            exact_room_item(offline, "67876457927").and_then(|item| item.live_status),
            Some(false)
        );

        // 另一个公开房号、以及缺少主播名和标题的退化负载都不能冒充命中。
        assert!(
            exact_room_item(
                test_detail("123456", "其它房间", "主播", true),
                "67876457927"
            )
            .is_none()
        );
        assert!(
            exact_room_item(test_detail("67876457927", "", "", false), "67876457927").is_none()
        );
        for invalid_id in ["invalid_internal_room_id", "0000000000000000000"] {
            assert!(
                exact_room_item(
                    test_detail(invalid_id, "其它房间", "主播", true),
                    "67876457927"
                )
                .is_none(),
                "{invalid_id}"
            );
        }
    }

    #[test]
    fn exact_search_result_precedes_and_deduplicates_text_hits() {
        let exact = exact_room_item(
            test_detail("67876457927", "玩机器CSGO正在直播", "玩机器CSGO", true),
            "67876457927",
        );
        let page = RoomListPage {
            has_more: true,
            items: vec![
                test_item("67876457927", "关键词里的重复房间"),
                test_item("11111", "另一个房间"),
            ],
        };
        let combined = combine_search_results(Ok(page), exact).expect("合并后的搜索结果");
        assert_eq!(
            combined
                .items
                .iter()
                .map(|item| item.room_id.as_str())
                .collect::<Vec<_>>(),
            ["67876457927", "11111"]
        );
        assert_eq!(combined.items[0].title, "玩机器CSGO正在直播");
        assert!(combined.has_more);
    }

    #[test]
    fn exact_search_result_survives_a_failed_keyword_search() {
        let exact = exact_room_item(
            test_detail("67876457927", "玩机器CSGO正在直播", "玩机器CSGO", true),
            "67876457927",
        );
        let combined = combine_search_results(Err(DouyinSite::login_required()), exact.clone())
            .expect("已确认的精确房间不能被词搜失败吞掉");
        assert_eq!(combined.items.len(), 1);
        assert_eq!(combined.items[0].room_id, exact.unwrap().room_id);
        assert!(!combined.has_more);

        let error = combine_search_results(Err(DouyinSite::login_required()), None).unwrap_err();
        assert_eq!(error.code, "douyin_login_required");
    }

    #[test]
    fn empty_keyword_search_is_preserved_without_an_exact_room() {
        let page = combine_search_results(Ok(RoomListPage::empty()), None).expect("空词搜结果");
        assert!(page.items.is_empty());
        assert!(!page.has_more);
    }
}
