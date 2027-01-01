use std::collections::HashMap;

use nsh_core::prelude::*;

const HEADER_USER_AGENT: &str = "user-agent";
const HEADER_REFERER: &str = "referer";

/// 频道流的传输方式。
///
/// 取值沿用 rLive 主应用现有的 `PlaybackProtocol` 契约：
/// `flv`、`hls`、`mpeg_ts`、`native` 或 `unknown`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, PropEnum)]
pub enum PlaybackProtocol {
    /// HTTP-FLV。
    Flv,
    /// HLS 清单。
    Hls,
    /// MPEG-TS。
    #[prop(rename = "mpeg_ts")]
    MpegTs,
    /// 播放器可直接解封装的视频文件。
    Native,
    /// 无法从地址元数据可靠判断。
    #[default]
    Unknown,
}

impl From<rlive_iptv::PlaybackProtocol> for PlaybackProtocol {
    fn from(protocol: rlive_iptv::PlaybackProtocol) -> Self {
        match protocol {
            rlive_iptv::PlaybackProtocol::Flv => Self::Flv,
            rlive_iptv::PlaybackProtocol::Hls => Self::Hls,
            rlive_iptv::PlaybackProtocol::MpegTs => Self::MpegTs,
            rlive_iptv::PlaybackProtocol::Native => Self::Native,
            rlive_iptv::PlaybackProtocol::Unknown => Self::Unknown,
        }
    }
}

impl From<PlaybackProtocol> for rlive_iptv::PlaybackProtocol {
    fn from(protocol: PlaybackProtocol) -> Self {
        match protocol {
            PlaybackProtocol::Flv => Self::Flv,
            PlaybackProtocol::Hls => Self::Hls,
            PlaybackProtocol::MpegTs => Self::MpegTs,
            PlaybackProtocol::Native => Self::Native,
            PlaybackProtocol::Unknown => Self::Unknown,
        }
    }
}

/// M3U 播放列表中的一条可播放频道。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct IptvChannel {
    /// 在本次播放列表结果中的稳定序号。
    pub id: String,
    /// 频道名称。
    pub name: String,
    /// 频道分组；列表未提供时为 `未分组`。
    pub group: String,
    /// 具体的 HTTP(S) 播放地址。
    pub url: String,
    /// 列表内嵌的台标地址；没有时为空。
    pub logo: Option<String>,
    /// 根据播放地址推断的传输方式。
    pub protocol: PlaybackProtocol,
    /// 列表条目要求随流请求发送的 User-Agent。
    #[prop(skip_none)]
    pub user_agent: Option<String>,
    /// 列表条目要求随流请求发送的 Referer。
    #[prop(skip_none)]
    pub referer: Option<String>,
}

impl From<rlive_iptv::IptvChannel> for IptvChannel {
    fn from(channel: rlive_iptv::IptvChannel) -> Self {
        let protocol = super::preview::channel_protocol(&channel.url, channel.protocol);
        Self {
            id: channel.id,
            name: channel.name,
            group: channel.group,
            url: channel.url,
            logo: channel.logo,
            protocol,
            user_agent: header(&channel.headers, HEADER_USER_AGENT),
            referer: header(&channel.headers, HEADER_REFERER),
        }
    }
}

impl From<rlive_iptv::favorites::IptvFavoriteRecord> for IptvChannel {
    fn from(favorite: rlive_iptv::favorites::IptvFavoriteRecord) -> Self {
        let protocol = favorite
            .protocol
            .unwrap_or_else(|| rlive_iptv::PlaybackProtocol::infer_from_url(&favorite.url));
        let protocol = super::preview::channel_protocol(&favorite.url, protocol);
        Self {
            id: favorite.id,
            name: favorite.name,
            group: favorite.group,
            url: favorite.url,
            logo: favorite.logo,
            protocol,
            user_agent: header(&favorite.headers, HEADER_USER_AGENT),
            referer: header(&favorite.headers, HEADER_REFERER),
        }
    }
}

pub(crate) fn favorite_record(
    source_id: String,
    channel: IptvChannel,
) -> rlive_iptv::favorites::IptvFavoriteRecord {
    let mut headers = HashMap::new();
    for (name, value) in [
        (HEADER_USER_AGENT, channel.user_agent),
        (HEADER_REFERER, channel.referer),
    ] {
        if let Some(value) = value.filter(|value| !value.trim().is_empty()) {
            headers.insert(name.to_string(), value);
        }
    }
    rlive_iptv::favorites::IptvFavoriteRecord {
        source_id,
        id: channel.id,
        name: channel.name,
        group: channel.group,
        favorite_group_id: None,
        logo: channel.logo,
        url: channel.url,
        protocol: Some(channel.protocol.into()),
        headers,
        updated_at: 0,
    }
}

/// 收藏库中的一条关注，保留所属频道源与收藏分组。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct IptvFavoriteEntry {
    /// 该关注所属的频道源。
    pub source_id: String,
    /// 收藏分组；未分组时为空。
    pub favorite_group_id: Option<String>,
    /// 最近一次关注或更新的 Unix 毫秒时间。
    pub updated_at: i64,
    /// 关注时保存的频道快照。
    pub channel: IptvChannel,
}

impl From<rlive_iptv::favorites::IptvFavoriteRecord> for IptvFavoriteEntry {
    fn from(favorite: rlive_iptv::favorites::IptvFavoriteRecord) -> Self {
        Self {
            source_id: favorite.source_id.clone(),
            favorite_group_id: favorite.favorite_group_id.clone(),
            updated_at: favorite.updated_at,
            channel: favorite.into(),
        }
    }
}

/// 用户创建的 IPTV 收藏分组。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct IptvFavoriteGroup {
    /// 分组标识；新建时由桥生成 UUID。
    pub id: String,
    /// 分组名称。
    pub name: String,
}

impl From<rlive_iptv::favorites::IptvFavoriteGroupRecord> for IptvFavoriteGroup {
    fn from(group: rlive_iptv::favorites::IptvFavoriteGroupRecord) -> Self {
        Self {
            id: group.id,
            name: group.name,
        }
    }
}

/// 跨频道源的收藏与分组快照。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct IptvFavoriteLibrary {
    /// 全部频道源下的关注，按更新时间从新到旧排列。
    pub favorites: Vec<IptvFavoriteEntry>,
    /// 全部分组，按名称升序排列。
    pub groups: Vec<IptvFavoriteGroup>,
}

/// 一次频道可用性检测的目标。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct IptvChannelCheck {
    /// 要检测的 HTTP(S) 播放地址。
    pub url: String,
    /// 检测请求应携带的 User-Agent。
    #[prop(skip_none)]
    pub user_agent: Option<String>,
    /// 检测请求应携带的 Referer。
    #[prop(skip_none)]
    pub referer: Option<String>,
}

impl From<IptvChannelCheck> for rlive_iptv::IptvChannelCheck {
    fn from(check: IptvChannelCheck) -> Self {
        let mut headers = HashMap::new();
        if let Some(value) = check.user_agent.filter(|value| !value.trim().is_empty()) {
            headers.insert(HEADER_USER_AGENT.to_string(), value);
        }
        if let Some(value) = check.referer.filter(|value| !value.trim().is_empty()) {
            headers.insert(HEADER_REFERER.to_string(), value);
        }
        Self {
            url: check.url,
            headers,
        }
    }
}

/// 一条频道可用性检测结果。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct IptvChannelAvailability {
    /// 被检测的播放地址。
    pub url: String,
    /// 网络可达且返回了可识别的媒体清单或媒体字节；不代表已验证其引用的分片。
    pub available: bool,
    /// 从发起请求到取得可判定响应的耗时，毫秒。
    pub latency_ms: u64,
    /// 服务端返回的 HTTP 状态码；连接阶段失败时为空。
    pub http_status: Option<u16>,
    /// 不可用原因；可用时为空。
    pub message: Option<String>,
}

impl From<rlive_iptv::IptvChannelAvailability> for IptvChannelAvailability {
    fn from(result: rlive_iptv::IptvChannelAvailability) -> Self {
        Self {
            url: result.url,
            available: result.available,
            latency_ms: result.latency_ms,
            http_status: result.http_status,
            message: result.message,
        }
    }
}

fn header(headers: &HashMap<String, String>, name: &str) -> Option<String> {
    headers
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.clone())
}
