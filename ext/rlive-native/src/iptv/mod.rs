//! NSH 的 IPTV 桥。
//!
//! TSX 从 `rlive-native` 导入 `Iptv`，复用 `rlive-iptv` 的 M3U 解析、
//! 大小上限、批量检测上限、去重、并发与媒体探测规则。扩展只负责把
//! `headers` 白名单拆成 JS 侧的 `userAgent` / `referer`，并在共用的
//! Tokio 运行时上执行网络请求。
//!
//! 列表与探测读取本次会话的数据库设置，按主应用的 `ProxyRoute` 路由。

mod playlist_cache;
mod preview;
mod types;

use nsh_core::prelude::*;
use uuid::Uuid;

use crate::{client_for_route, configured_proxy_route, read_database, run_network, write_database};

use types::favorite_record;
pub use types::{
    IptvChannel, IptvChannelAvailability, IptvChannelCheck, IptvFavoriteEntry, IptvFavoriteGroup,
    IptvFavoriteLibrary, PlaybackProtocol,
};

/// IPTV 播放列表、频道探测和原生预览。
#[module]
pub struct Iptv;

#[module]
impl Iptv {
    /// 为 HLS 或 MP4 频道创建仅在本机可用的播放地址，转发频道请求头。
    pub async fn open_preview(
        channel: IptvChannelCheck,
        protocol: PlaybackProtocol,
    ) -> Result<String, String> {
        run_network(preview::open(channel, protocol)).await
    }

    /// 释放本次预览的监听器和媒体连接。
    pub fn close_preview(local_url: String) {
        preview::close(&local_url);
    }

    /// 读取指定频道源下的关注频道。
    ///
    /// 数据库路径与历史桥共用本次进程已固定的 rLive 数据库；旧记录的
    /// `protocol` 为空时按频道地址推断。只返回 User-Agent 与 Referer 请求头。
    pub async fn list_favorites(source_id: String) -> Result<Vec<IptvChannel>, String> {
        run_database(move || {
            read_database(|connection| {
                rlive_iptv::favorites::list(connection, &source_id)
                    .map(|favorites| favorites.into_iter().map(IptvChannel::from).collect())
                    .map_err(|error| error.to_string())
            })
        })
        .await
    }

    /// 关注一个频道，保留名称、分组、台标与受支持的播放请求头。
    ///
    /// 同一频道源内以频道地址去重；更新时间由共享收藏存储生成。重复关注
    /// 不会清除已有的分组归属，分组由 `saveFavoriteGroup` 与
    /// `setFavoriteGroup` 管理。
    pub async fn add_favorite(source_id: String, channel: IptvChannel) -> Result<(), String> {
        run_database(move || {
            let favorite = favorite_record(source_id, channel);
            write_database(|connection| {
                rlive_iptv::favorites::add(connection, favorite)
                    .map(|_| ())
                    .map_err(|error| error.to_string())
            })
        })
        .await
    }

    /// 取消关注指定频道源下的一条频道。
    pub async fn remove_favorite(source_id: String, channel_url: String) -> Result<(), String> {
        run_database(move || {
            write_database(|connection| {
                rlive_iptv::favorites::remove(connection, &source_id, &channel_url)
                    .map_err(|error| error.to_string())
            })
        })
        .await
    }

    /// 读取全部频道源的关注与收藏分组。
    ///
    /// 关注与分组在同一个只读事务中读取，避免两次查询之间出现不一致的
    /// 组合。关注按更新时间从新到旧排列，分组按名称升序排列。
    pub async fn list_favorite_library() -> Result<IptvFavoriteLibrary, String> {
        run_database(move || {
            read_database(|connection| {
                let transaction = connection
                    .unchecked_transaction()
                    .map_err(|error| error.to_string())?;
                let favorites = rlive_iptv::favorites::list_all(&transaction)
                    .map(|favorites| favorites.into_iter().map(IptvFavoriteEntry::from).collect())
                    .map_err(|error| error.to_string())?;
                let groups = rlive_iptv::favorites::list_groups(&transaction)
                    .map(|groups| groups.into_iter().map(IptvFavoriteGroup::from).collect())
                    .map_err(|error| error.to_string())?;
                transaction.commit().map_err(|error| error.to_string())?;
                Ok(IptvFavoriteLibrary { favorites, groups })
            })
        })
        .await
    }

    /// 新建或重命名收藏分组，返回规范化后的分组。
    ///
    /// 未提供 `id`（或为空）时生成 UUID；提供已有 `id` 时更新名称。名称会
    /// 去除首尾空白，且不能超过 32 个字符。
    pub async fn save_favorite_group(
        name: String,
        id: Option<String>,
    ) -> Result<IptvFavoriteGroup, String> {
        run_database(move || {
            let id = id
                .map(|id| id.trim().to_string())
                .filter(|id| !id.is_empty())
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            write_database(|connection| {
                rlive_iptv::favorites::upsert_group(
                    connection,
                    rlive_iptv::favorites::IptvFavoriteGroupRecord { id, name },
                )
                .map(IptvFavoriteGroup::from)
                .map_err(|error| error.to_string())
            })
        })
        .await
    }

    /// 删除收藏分组，并把原本属于它的关注保留为未分组。
    pub async fn remove_favorite_group(id: String) -> Result<(), String> {
        run_database(move || {
            write_database(|connection| {
                rlive_iptv::favorites::remove_group(connection, &id)
                    .map_err(|error| error.to_string())
            })
        })
        .await
    }

    /// 把一条关注移动到指定收藏分组；`groupId` 为空时移回未分组。
    pub async fn set_favorite_group(
        source_id: String,
        channel_url: String,
        group_id: Option<String>,
    ) -> Result<(), String> {
        run_database(move || {
            write_database(|connection| {
                rlive_iptv::favorites::set_group(
                    connection,
                    &source_id,
                    &channel_url,
                    group_id.as_deref(),
                )
                .map_err(|error| error.to_string())
            })
        })
        .await
    }

    /// 下载并解析 M3U 播放列表，返回可播放的 HTTP(S) 频道。
    ///
    /// `sourceUrl` 只接受 HTTP(S)。来源最多 8 MB，结果最多 4000 个频道；
    /// 列表条目内的 User-Agent / Referer 会原样保留。传入 `forceRefresh`
    /// 为 true 时跳过缓存，直接请求并忽略旧缓存兜底。
    pub async fn load_playlist(
        source_url: String,
        force_refresh: Option<bool>,
    ) -> Result<Vec<IptvChannel>, String> {
        run_network(async move {
            let route = configured_proxy_route().map_err(|error| error.to_string())?;
            let route_key = playlist_cache::route_key(&route);
            let target = playlist_cache::target(
                crate::native_cache_directory("cache", "nsh-cache").ok(),
                &route_key,
                &source_url,
            );
            let fetch = async move {
                let client = client_for_route(&route).map_err(|error| error.to_string())?;
                rlive_iptv::load_playlist(&client, &source_url)
                    .await
                    .map_err(iptv_error)
            };
            let channels =
                playlist_cache::load_or_fetch(target, force_refresh.unwrap_or(false), fetch)
                    .await?;
            Ok(channels.into_iter().map(IptvChannel::from).collect())
        })
        .await
    }

    /// 在有界批次内检测频道，不挂载播放器，也不占用应用级媒体代理。
    ///
    /// 每批最多 32 个不同的播放配置；重复的 URL + User-Agent + Referer 会
    /// 沿用 `rlive-iptv` 的规则合并。请求保留条目的 User-Agent / Referer，
    /// 并等待媒体字节，只有成功返回可识别清单或媒体数据才算可用。
    pub async fn check_channels(
        checks: Vec<IptvChannelCheck>,
    ) -> Result<Vec<IptvChannelAvailability>, String> {
        run_network(async move {
            let checks = checks.into_iter().map(Into::into).collect();
            let client = http_client()?;
            let results = rlive_iptv::check_channels(&client, checks)
                .await
                .map_err(iptv_error)?;
            Ok(results
                .into_iter()
                .map(IptvChannelAvailability::from)
                .collect())
        })
        .await
    }
}

async fn run_database<T, F>(task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    blocking(task)
        .await
        .map_err(|error| format!("iptv_database_error: 数据库任务异常结束: {error}"))?
}

fn http_client() -> Result<reqwest::Client, String> {
    let route = configured_proxy_route().map_err(|error| error.to_string())?;
    client_for_route(&route).map_err(|error| error.to_string())
}

fn iptv_error(error: rlive_iptv::IptvError) -> String {
    error.to_string()
}
