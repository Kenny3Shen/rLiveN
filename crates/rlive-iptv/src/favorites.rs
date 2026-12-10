//! IPTV 收藏与收藏分组的共享 SQLite 存储。
//!
//! 桌面应用与 NSH 宿主都使用主应用已经创建的完整数据库结构；本模块只负责
//! 读写收藏表，不创建表或迁移数据库。`upsert` 保留给配置导入等需要原样恢复
//! 记录的场景，面向用户的新增入口应使用 [`add`]。

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

use crate::{IptvError, PlaybackProtocol, Result};

/// 主应用首次建库与兼容迁移共用的收藏表 DDL。
///
/// Windows 验收脚本也从同一文件创建隔离测试库，避免另维护一份表结构。
pub const SCHEMA: &str = include_str!("favorites.sql");

/// IPTV 收藏的持久化快照。
///
/// 字段名与配置档案、NSH 扩展的序列化结构保持一致。频道地址以
/// `source_id + url` 标识同一条收藏，因此重新收藏时不会产生重复记录。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct IptvFavoriteRecord {
    pub source_id: String,
    pub id: String,
    pub name: String,
    pub group: String,
    pub favorite_group_id: Option<String>,
    pub logo: Option<String>,
    pub url: String,
    pub protocol: Option<PlaybackProtocol>,
    pub headers: HashMap<String, String>,
    pub updated_at: i64,
}

/// 用户创建的 IPTV 收藏分组。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct IptvFavoriteGroupRecord {
    pub id: String,
    pub name: String,
}

fn protocol_name(protocol: PlaybackProtocol) -> &'static str {
    match protocol {
        PlaybackProtocol::Flv => "flv",
        PlaybackProtocol::Hls => "hls",
        PlaybackProtocol::MpegTs => "mpeg_ts",
        PlaybackProtocol::Native => "native",
        PlaybackProtocol::Unknown => "unknown",
    }
}

fn parse_protocol(value: Option<String>) -> Option<PlaybackProtocol> {
    match value.as_deref() {
        Some("flv") => Some(PlaybackProtocol::Flv),
        Some("hls") => Some(PlaybackProtocol::Hls),
        Some("mpeg_ts") => Some(PlaybackProtocol::MpegTs),
        Some("native") => Some(PlaybackProtocol::Native),
        Some("unknown") => Some(PlaybackProtocol::Unknown),
        _ => None,
    }
}

fn decode_headers(raw: String) -> Result<HashMap<String, String>> {
    serde_json::from_str(&raw)
        .map_err(|error| IptvError::new("db_decode_error", format!("IPTV headers: {error}")))
}

fn list_with_filter(
    connection: &Connection,
    source_id: Option<&str>,
) -> Result<Vec<IptvFavoriteRecord>> {
    let sql = if source_id.is_some() {
        "SELECT source_id, channel_id, name, group_name, favorite_group_id, logo, channel_url, protocol, headers, updated_at
         FROM iptv_favorites WHERE source_id = ?1 ORDER BY updated_at DESC"
    } else {
        "SELECT source_id, channel_id, name, group_name, favorite_group_id, logo, channel_url, protocol, headers, updated_at
         FROM iptv_favorites ORDER BY updated_at DESC"
    };
    let mut statement = connection.prepare(sql).map_err(db_error)?;
    let mut rows = match source_id {
        Some(source_id) => statement.query([source_id]).map_err(db_error)?,
        None => statement.query([]).map_err(db_error)?,
    };
    let mut favorites = Vec::new();
    while let Some(row) = rows.next().map_err(db_error)? {
        favorites.push(IptvFavoriteRecord {
            source_id: row.get(0).map_err(db_error)?,
            id: row.get(1).map_err(db_error)?,
            name: row.get(2).map_err(db_error)?,
            group: row.get(3).map_err(db_error)?,
            favorite_group_id: row.get(4).map_err(db_error)?,
            logo: row.get(5).map_err(db_error)?,
            url: row.get(6).map_err(db_error)?,
            protocol: parse_protocol(row.get(7).map_err(db_error)?),
            headers: decode_headers(row.get(8).map_err(db_error)?)?,
            updated_at: row.get(9).map_err(db_error)?,
        });
    }
    Ok(favorites)
}

/// 列出指定频道源下的收藏，按更新时间从新到旧排列。
pub fn list(connection: &Connection, source_id: &str) -> Result<Vec<IptvFavoriteRecord>> {
    list_with_filter(connection, Some(source_id.trim()))
}

/// 列出全部收藏，按更新时间从新到旧排列。
pub fn list_all(connection: &Connection) -> Result<Vec<IptvFavoriteRecord>> {
    list_with_filter(connection, None)
}

/// 原样写入一条收藏。
///
/// 该入口用于配置导入等需要保留已有快照的场景，不校验用户输入，也不补
/// 时间戳。新增收藏应调用 [`add`]。
pub fn upsert(connection: &Connection, favorite: IptvFavoriteRecord) -> Result<()> {
    let protocol = favorite.protocol.map(protocol_name);
    let headers = serde_json::to_string(&favorite.headers)
        .map_err(|error| IptvError::new("db_encode_error", format!("IPTV headers: {error}")))?;
    connection
        .execute(
            "INSERT INTO iptv_favorites
               (source_id, channel_url, channel_id, name, group_name, favorite_group_id, logo, protocol, headers, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(source_id, channel_url) DO UPDATE SET
               channel_id = excluded.channel_id,
               name = excluded.name,
               group_name = excluded.group_name,
               favorite_group_id = COALESCE(excluded.favorite_group_id, iptv_favorites.favorite_group_id),
               logo = excluded.logo,
               protocol = excluded.protocol,
               headers = excluded.headers,
               updated_at = excluded.updated_at",
            params![
                favorite.source_id,
                favorite.url,
                favorite.id,
                favorite.name,
                favorite.group,
                favorite.favorite_group_id,
                favorite.logo,
                protocol,
                headers,
                favorite.updated_at,
            ],
        )
        .map_err(db_error)?;
    Ok(())
}

/// 校验并写入一条新增收藏，返回已保存的规范化记录。
///
/// `source_id` 会去除首尾空白并限制为 64 个字符；`url` 必须是 HTTP(S) 地址；
/// 时间戳为 `0` 时使用当前 Unix 毫秒，负数视为无效。记录已存在时沿用
/// `upsert` 的更新规则，并保留原收藏分组。
pub fn add(connection: &Connection, favorite: IptvFavoriteRecord) -> Result<IptvFavoriteRecord> {
    let favorite = normalize_favorite(favorite, now_millis())?;
    upsert(connection, favorite.clone())?;
    Ok(favorite)
}

/// 删除指定频道源下的一条收藏。
pub fn remove(connection: &Connection, source_id: &str, channel_url: &str) -> Result<()> {
    connection
        .execute(
            "DELETE FROM iptv_favorites WHERE source_id = ?1 AND channel_url = ?2",
            params![source_id.trim(), channel_url.trim()],
        )
        .map_err(db_error)?;
    Ok(())
}

/// 列出收藏分组，按名称升序排列。
pub fn list_groups(connection: &Connection) -> Result<Vec<IptvFavoriteGroupRecord>> {
    let mut statement = connection
        .prepare("SELECT id, name FROM iptv_favorite_groups ORDER BY name ASC")
        .map_err(db_error)?;
    let rows = statement
        .query_map([], |row| {
            Ok(IptvFavoriteGroupRecord {
                id: row.get(0)?,
                name: row.get(1)?,
            })
        })
        .map_err(db_error)?;

    let mut groups = Vec::new();
    for row in rows {
        groups.push(row.map_err(db_error)?);
    }
    Ok(groups)
}

/// 校验并写入一个收藏分组，返回去除首尾空白后的记录。
///
/// 分组名称不能为空，且最多 32 个字符。
pub fn upsert_group(
    connection: &Connection,
    group: IptvFavoriteGroupRecord,
) -> Result<IptvFavoriteGroupRecord> {
    let group = normalize_group(group)?;
    connection
        .execute(
            "INSERT INTO iptv_favorite_groups (id, name) VALUES (?1, ?2)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name",
            params![group.id, group.name],
        )
        .map_err(db_error)?;
    Ok(group)
}

/// 删除收藏分组，并把原本属于它的收藏移回未分组。
pub fn remove_group(connection: &mut Connection, id: &str) -> Result<()> {
    let id = id.trim();
    let transaction = connection.transaction().map_err(db_error)?;
    transaction
        .execute(
            "UPDATE iptv_favorites SET favorite_group_id = NULL WHERE favorite_group_id = ?1",
            [id],
        )
        .map_err(db_error)?;
    transaction
        .execute("DELETE FROM iptv_favorite_groups WHERE id = ?1", [id])
        .map_err(db_error)?;
    transaction.commit().map_err(db_error)?;
    Ok(())
}

/// 把一条收藏移动到指定分组；`group_id` 为 `None` 时移回未分组。
pub fn set_group(
    connection: &Connection,
    source_id: &str,
    channel_url: &str,
    group_id: Option<&str>,
) -> Result<()> {
    let group_id = group_id.map(str::trim).filter(|id| !id.is_empty());
    let updated = connection
        .execute(
            "UPDATE iptv_favorites SET favorite_group_id = ?1
             WHERE source_id = ?2 AND channel_url = ?3
               AND (?1 IS NULL OR EXISTS(SELECT 1 FROM iptv_favorite_groups WHERE id = ?1))",
            params![group_id, source_id.trim(), channel_url.trim()],
        )
        .map_err(db_error)?;
    if updated != 0 {
        return Ok(());
    }

    if let Some(group_id) = group_id {
        let exists = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM iptv_favorite_groups WHERE id = ?1)",
                [group_id],
                |row| row.get::<_, bool>(0),
            )
            .map_err(db_error)?;
        if !exists {
            return Err(IptvError::new("not_found", "IPTV favorite group not found"));
        }
    }

    Err(IptvError::new("not_found", "IPTV favorite not found"))
}

fn normalize_favorite(
    mut favorite: IptvFavoriteRecord,
    now_millis: i64,
) -> Result<IptvFavoriteRecord> {
    favorite.source_id = favorite.source_id.trim().to_string();
    favorite.url = favorite.url.trim().to_string();
    if favorite.source_id.is_empty() || favorite.source_id.chars().count() > 64 {
        return Err(IptvError::new("invalid_iptv_favorite", "频道源标识无效"));
    }
    let valid_url = reqwest::Url::parse(&favorite.url)
        .ok()
        .is_some_and(|url| matches!(url.scheme(), "http" | "https"));
    if !valid_url {
        return Err(IptvError::new("invalid_iptv_favorite", "频道地址无效"));
    }
    if favorite.updated_at < 0 {
        return Err(IptvError::new("invalid_iptv_favorite", "更新时间无效"));
    }
    if favorite.updated_at == 0 {
        favorite.updated_at = now_millis;
    }
    Ok(favorite)
}

fn normalize_group(mut group: IptvFavoriteGroupRecord) -> Result<IptvFavoriteGroupRecord> {
    group.name = group.name.trim().to_string();
    if group.name.is_empty() {
        return Err(IptvError::new(
            "invalid_iptv_favorite_group",
            "分组名称不能为空",
        ));
    }
    if group.name.chars().count() > 32 {
        return Err(IptvError::new(
            "invalid_iptv_favorite_group",
            "分组名称不能超过 32 个字符",
        ));
    }
    Ok(group)
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(i64::MAX as u128) as i64)
        .unwrap_or_default()
}

fn db_error(error: rusqlite::Error) -> IptvError {
    IptvError::new("db_error", error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn favorite(source_id: &str, url: &str, updated_at: i64) -> IptvFavoriteRecord {
        IptvFavoriteRecord {
            source_id: source_id.into(),
            id: "cctv-news".into(),
            name: "CCTV 新闻".into(),
            group: "新闻".into(),
            favorite_group_id: None,
            logo: None,
            url: url.into(),
            protocol: Some(PlaybackProtocol::Hls),
            headers: HashMap::new(),
            updated_at,
        }
    }

    #[test]
    fn add_normalization_trims_identifiers_and_fills_zero_timestamp() {
        let normalized = normalize_favorite(
            favorite(" chinese ", " https://example.test/live.m3u8 ", 0),
            1_234,
        )
        .unwrap();

        assert_eq!(normalized.source_id, "chinese");
        assert_eq!(normalized.url, "https://example.test/live.m3u8");
        assert_eq!(normalized.updated_at, 1_234);
    }

    #[test]
    fn add_normalization_rejects_invalid_source_url_and_timestamp() {
        for (favorite, expected_message) in [
            (
                favorite("", "https://example.test/live.m3u8", 1),
                "频道源标识无效",
            ),
            (
                favorite("chinese", "file:///tmp/live.m3u8", 1),
                "频道地址无效",
            ),
            (
                favorite("chinese", "https://example.test/live.m3u8", -1),
                "更新时间无效",
            ),
        ] {
            let error = normalize_favorite(favorite, 1_234).unwrap_err();
            assert_eq!(error.code, "invalid_iptv_favorite");
            assert_eq!(error.message, expected_message);
        }
    }

    #[test]
    fn group_normalization_trims_and_enforces_the_legacy_limits() {
        let group = normalize_group(IptvFavoriteGroupRecord {
            id: "news".into(),
            name: " 新闻 ".into(),
        })
        .unwrap();
        assert_eq!(group.name, "新闻");

        let empty = normalize_group(IptvFavoriteGroupRecord {
            id: "news".into(),
            name: "   ".into(),
        })
        .unwrap_err();
        assert_eq!(empty.code, "invalid_iptv_favorite_group");

        let too_long = normalize_group(IptvFavoriteGroupRecord {
            id: "news".into(),
            name: "频".repeat(33),
        })
        .unwrap_err();
        assert_eq!(too_long.code, "invalid_iptv_favorite_group");
    }

    #[test]
    fn moving_to_a_deleted_group_does_not_create_a_dangling_assignment() {
        let mut connection = Connection::open_in_memory().unwrap();
        connection.execute_batch(SCHEMA).unwrap();
        let url = "https://example.test/live.m3u8";
        upsert(&connection, favorite("chinese", url, 10)).unwrap();
        let group = upsert_group(
            &connection,
            IptvFavoriteGroupRecord {
                id: "news".into(),
                name: "新闻".into(),
            },
        )
        .unwrap();
        set_group(&connection, "chinese", url, Some(&group.id)).unwrap();
        remove_group(&mut connection, &group.id).unwrap();

        let error = set_group(&connection, "chinese", url, Some(&group.id)).unwrap_err();
        assert_eq!(error.code, "not_found");
        assert_eq!(error.message, "IPTV favorite group not found");
        assert_eq!(
            list(&connection, "chinese").unwrap()[0].favorite_group_id,
            None
        );
    }
}
