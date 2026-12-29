//! 视频收藏：在 `settings_kv` 的独立键空间里保存每个作品的元数据。
//!
//! 不新增表、不改数据库版本：一个作品一行 `video_favorite:<kind>:<id>`，
//! 值为 JSON。读取按首次收藏时间倒序，同一时间按插入顺序的倒序（rowid）。
//! 自定义收藏栏使用独立的 `video_favorite_group:<id>` 键，空栏也单独保存。
//! 收藏与直播关注、视频关注和观看历史彼此独立，也不写 `app_settings`。

use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::collections::HashSet;

use crate::{FollowError, Result};

/// 收藏键前缀；只有带这个前缀的 `settings_kv` 行才是收藏数据。
pub const KEY_PREFIX: &str = "video_favorite:";

const GROUP_KEY_PREFIX: &str = "video_favorite_group:";
const RESERVED_GROUP_NAMES: [&str; 2] = ["全部收藏", "默认收藏栏"];

const MAX_ID_CHARS: usize = 64;
const MAX_TITLE_CHARS: usize = 512;
const MAX_URL_CHARS: usize = 2_048;
const MAX_AUTHOR_CHARS: usize = 256;
const MAX_AUTHOR_ID_CHARS: usize = 64;

/// 一个收藏作品的元数据与首次收藏时间。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct VideoFavoriteRecord {
    /// 作品类型：`ugc`、`pgc` 或 `acfun`。
    pub kind: String,
    /// 作品标识：UGC 为 bvid，PGC 为 season_id，AcFun 为 dougaId。
    pub id: String,
    /// 作品标题。
    pub title: String,
    /// 作品封面。
    #[serde(default)]
    pub cover: String,
    /// UGC 的作者名；PGC 为空。
    #[serde(default)]
    pub author: String,
    /// 作者 UID；没有时为空。
    #[serde(default)]
    pub author_id: Option<String>,
    /// 作品时长，秒；未知为 0。
    #[serde(default)]
    pub duration: f64,
    /// 首次收藏时间，Unix 毫秒；更新元数据时不改变。
    #[serde(default)]
    pub saved_at: i64,
    /// 所属自定义收藏栏；没有时为默认收藏栏。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
}

/// 一个自定义视频收藏栏。收藏栏独立保存，空栏也会保留。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VideoFavoriteGroupRecord {
    /// 稳定标识。
    pub id: String,
    /// 收藏栏名称。
    pub name: String,
}

/// 拼出一个作品的收藏键。
pub fn favorite_key(kind: &str, id: &str) -> String {
    format!("{KEY_PREFIX}{kind}:{id}")
}

fn group_key(id: &str) -> String {
    format!("{GROUP_KEY_PREFIX}{id}")
}

fn parse_key(key: &str) -> Option<(&str, &str)> {
    key.strip_prefix(KEY_PREFIX)?.split_once(':')
}

fn parse_group_key(key: &str) -> Option<&str> {
    key.strip_prefix(GROUP_KEY_PREFIX)
        .filter(|id| !id.is_empty())
}

fn invalid_favorite(message: impl Into<String>) -> FollowError {
    FollowError::new("invalid_video_favorite", message)
}

fn invalid_group(message: impl Into<String>) -> FollowError {
    FollowError::new("invalid_video_favorite_group", message)
}

fn in_transaction<T>(
    connection: &Connection,
    operation: impl FnOnce(&Transaction<'_>) -> Result<T>,
) -> Result<T> {
    let transaction = connection
        .unchecked_transaction()
        .map_err(FollowError::from)?;
    let value = operation(&transaction)?;
    transaction.commit().map_err(FollowError::from)?;
    Ok(value)
}

fn encode<T: Serialize>(value: &T, code: &str, label: &str) -> Result<String> {
    serde_json::to_string(value)
        .map_err(|error| FollowError::new(code, format!("{label}无法序列化：{error}")))
}

fn insert_setting(connection: &Connection, key: &str, value: &str) -> Result<()> {
    connection
        .execute(
            "INSERT INTO settings_kv (key, value) VALUES (?1, ?2)",
            params![key, value],
        )
        .map(|_| ())
        .map_err(FollowError::from)
}

fn upsert_setting(connection: &Connection, key: &str, value: &str) -> Result<()> {
    connection
        .execute(
            "INSERT INTO settings_kv (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map(|_| ())
        .map_err(FollowError::from)
}

fn update_setting(connection: &Connection, key: &str, value: &str) -> Result<()> {
    connection
        .execute(
            "UPDATE settings_kv SET value = ?2 WHERE key = ?1",
            params![key, value],
        )
        .map(|_| ())
        .map_err(FollowError::from)
}

fn decoded_settings<T>(
    connection: &Connection,
    pattern: &str,
    decode: impl Fn(&str, &str) -> Option<T>,
) -> Result<Vec<T>> {
    let mut statement = connection
        .prepare("SELECT key, value FROM settings_kv WHERE key GLOB ?1 ORDER BY rowid ASC")
        .map_err(FollowError::from)?;
    let rows = statement
        .query_map([pattern], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(FollowError::from)?;
    let mut decoded = Vec::new();
    for row in rows {
        let (key, value): (String, String) = row.map_err(FollowError::from)?;
        if let Some(value) = decode(&key, &value) {
            decoded.push(value);
        }
    }
    Ok(decoded)
}

fn decode_row<T: DeserializeOwned>(value: &str, matches: impl FnOnce(&T) -> bool) -> Option<T> {
    serde_json::from_str::<T>(value)
        .ok()
        .filter(|record| matches(record))
}

fn decode_group(key: &str, value: &str) -> Option<VideoFavoriteGroupRecord> {
    let id = parse_group_key(key)?;
    let mut group = decode_row(value, |group: &VideoFavoriteGroupRecord| group.id == id)?;
    group.name = clean_group_name(&group.name).ok()?;
    Some(group)
}

fn decode_favorite(key: &str, value: &str) -> Option<VideoFavoriteRecord> {
    let (kind, id) = parse_key(key)?;
    decode_row(value, |record: &VideoFavoriteRecord| {
        record.kind == kind && record.id == id
    })
}

fn stored_decoded<T>(
    connection: &Connection,
    key: &str,
    decode: impl FnOnce(&str, &str) -> Option<T>,
) -> Result<Option<T>> {
    let value = connection
        .query_row(
            "SELECT value FROM settings_kv WHERE key = ?1",
            [key],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(FollowError::from)?;
    Ok(value.and_then(|value| decode(key, &value)))
}

fn normalize_group_id(group_id: Option<&str>) -> Result<Option<String>> {
    let group_id = group_id
        .map(str::trim)
        .filter(|group_id| !group_id.is_empty())
        .map(str::to_owned);
    if group_id
        .as_deref()
        .is_some_and(|group_id| group_id.chars().count() > 64)
    {
        return Err(invalid_group("视频收藏栏标识过长"));
    }
    Ok(group_id)
}

fn required_group_id(raw: &str) -> Result<String> {
    normalize_group_id(Some(raw))?.ok_or_else(|| invalid_group("收藏栏标识无效"))
}

fn clean_group_name(raw: &str) -> Result<String> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(invalid_group("收藏栏名称不能为空"));
    }
    if name.chars().count() > 32 {
        return Err(invalid_group("收藏栏名称不能超过 32 个字符"));
    }
    Ok(name.to_owned())
}

fn normalize_group_name(raw: &str) -> Result<String> {
    let name = clean_group_name(raw)?;
    if RESERVED_GROUP_NAMES
        .iter()
        .any(|reserved| name.to_lowercase() == reserved.to_lowercase())
    {
        return Err(FollowError::new(
            "video_favorite_group_reserved",
            "该名称为保留名称，请换一个收藏栏名称",
        ));
    }
    Ok(name)
}

fn stored_group(connection: &Connection, id: &str) -> Result<Option<VideoFavoriteGroupRecord>> {
    let key = group_key(id);
    stored_decoded(connection, &key, decode_group)
}

fn group_exists(connection: &Connection, id: &str) -> Result<bool> {
    Ok(stored_group(connection, id)?.is_some())
}

fn require_group(connection: &Connection, id: &str) -> Result<()> {
    if group_exists(connection, id)? {
        Ok(())
    } else {
        Err(FollowError::new("not_found", "收藏栏不存在"))
    }
}

fn ensure_group_name_available(
    connection: &Connection,
    name: &str,
    excluded: Option<&str>,
) -> Result<()> {
    let key = name.to_lowercase();
    if list_groups(connection)?
        .iter()
        .any(|group| Some(group.id.as_str()) != excluded && group.name.to_lowercase() == key)
    {
        return Err(FollowError::new(
            "video_favorite_group_conflict",
            "收藏栏名称已存在",
        ));
    }
    Ok(())
}

fn normalize_work(kind: &str, id: &str) -> Result<(String, String)> {
    let kind = kind.trim().to_owned();
    if !matches!(kind.as_str(), "ugc" | "pgc" | "acfun") {
        return Err(invalid_favorite(
            "视频收藏仅支持 B 站视频、番剧与 AcFun 视频",
        ));
    }
    let id = id.trim().to_owned();
    if id.is_empty() || id.chars().count() > MAX_ID_CHARS || id.contains(':') {
        return Err(invalid_favorite("视频收藏的作品标识无效"));
    }
    Ok((kind, id))
}

/// 校验并整理待保存的收藏元数据；保存时间由调用方提供。
pub fn normalize_record(mut record: VideoFavoriteRecord) -> Result<VideoFavoriteRecord> {
    (record.kind, record.id) = normalize_work(&record.kind, &record.id)?;
    record.title = record.title.trim().to_owned();
    if record.title.is_empty() {
        return Err(invalid_favorite("视频收藏缺少作品标题"));
    }
    if record.title.chars().count() > MAX_TITLE_CHARS {
        return Err(invalid_favorite("视频收藏标题过长"));
    }
    record.cover = record.cover.trim().to_owned();
    if record.cover.chars().count() > MAX_URL_CHARS {
        return Err(invalid_favorite("视频收藏封面地址过长"));
    }
    record.author = record.author.trim().to_owned();
    if record.author.chars().count() > MAX_AUTHOR_CHARS {
        return Err(invalid_favorite("视频收藏作者名过长"));
    }
    record.author_id = record
        .author_id
        .map(|author_id| author_id.trim().to_owned())
        .filter(|author_id| !author_id.is_empty());
    if record
        .author_id
        .as_deref()
        .is_some_and(|author_id| author_id.chars().count() > MAX_AUTHOR_ID_CHARS)
    {
        return Err(invalid_favorite("视频收藏作者标识过长"));
    }
    if !record.duration.is_finite() || record.duration < 0.0 {
        record.duration = 0.0;
    }
    record.group_id = normalize_group_id(record.group_id.as_deref())?;
    Ok(record)
}

/// 返回全部自定义收藏栏，按创建顺序排列；损坏或键不一致的记录会被跳过。
pub fn list_groups(connection: &Connection) -> Result<Vec<VideoFavoriteGroupRecord>> {
    decoded_settings(connection, &format!("{GROUP_KEY_PREFIX}*"), decode_group)
}

/// 新建一个自定义收藏栏；名称去除首尾空白后不可与保留名或其他收藏栏重名。
pub fn create_group(connection: &Connection, name: &str) -> Result<VideoFavoriteGroupRecord> {
    let name = normalize_group_name(name)?;
    in_transaction(connection, |transaction| {
        ensure_group_name_available(transaction, &name, None)?;
        let group = VideoFavoriteGroupRecord {
            id: uuid::Uuid::new_v4().simple().to_string(),
            name,
        };
        let value = encode(&group, "invalid_video_favorite_group", "视频收藏栏")?;
        insert_setting(transaction, &group_key(&group.id), &value)?;
        Ok(group)
    })
}

/// 重命名一个自定义收藏栏，不改动栏内作品或首次收藏时间。
pub fn rename_group(connection: &Connection, id: &str, name: &str) -> Result<()> {
    let id = required_group_id(id)?;
    let name = normalize_group_name(name)?;
    in_transaction(connection, |transaction| {
        require_group(transaction, &id)?;
        ensure_group_name_available(transaction, &name, Some(&id))?;
        let group = VideoFavoriteGroupRecord { id, name };
        let value = encode(&group, "invalid_video_favorite_group", "视频收藏栏")?;
        update_setting(transaction, &group_key(&group.id), &value)
    })
}

/// 删除一个自定义收藏栏；栏内作品原子地移回默认收藏栏并保留收藏时间。
pub fn remove_group(connection: &Connection, id: &str) -> Result<()> {
    let id = required_group_id(id)?;
    in_transaction(connection, |transaction| {
        for mut record in list(transaction)? {
            if record.group_id.as_deref() == Some(id.as_str()) {
                let key = favorite_key(&record.kind, &record.id);
                record.group_id = None;
                let value = encode(&record, "invalid_video_favorite", "视频收藏")?;
                update_setting(transaction, &key, &value)?;
            }
        }
        transaction
            .execute("DELETE FROM settings_kv WHERE key = ?1", [group_key(&id)])
            .map_err(FollowError::from)?;
        Ok(())
    })
}

/// 返回全部收藏，最近收藏的在前；同一毫秒收藏时后写入的在前。
///
/// 键与 JSON 内容不一致、或 JSON 已损坏的行会被跳过，不影响其余收藏。
pub fn list(connection: &Connection) -> Result<Vec<VideoFavoriteRecord>> {
    let group_ids = list_groups(connection)?
        .into_iter()
        .map(|group| group.id)
        .collect::<HashSet<_>>();
    let mut favorites = decoded_settings(connection, &format!("{KEY_PREFIX}*"), decode_favorite)?;
    favorites.reverse();
    for record in &mut favorites {
        record.group_id = record
            .group_id
            .take()
            .filter(|group_id| group_ids.contains(group_id));
    }
    favorites.sort_by(|left, right| right.saved_at.cmp(&left.saved_at));
    Ok(favorites)
}

/// 收藏或取消收藏一个作品。
///
/// 首次收藏用 `now` 作为保存时间；已有记录只更新展示信息，保留原保存时间。
/// 取消收藏只删除该作品自己的键。
pub fn set(
    connection: &Connection,
    record: VideoFavoriteRecord,
    favorite: bool,
    now: i64,
) -> Result<()> {
    let mut record = normalize_record(record)?;
    let key = favorite_key(&record.kind, &record.id);
    if !favorite {
        return in_transaction(connection, |transaction| {
            transaction
                .execute("DELETE FROM settings_kv WHERE key = ?1", params![key])
                .map_err(FollowError::from)?;
            Ok(())
        });
    }

    in_transaction(connection, |transaction| {
        let existing = favorite_at(transaction, &key)?;
        let saved_at = existing
            .as_ref()
            .map(|record| record.saved_at)
            .filter(|saved_at| *saved_at > 0)
            .unwrap_or(now.max(0));
        let group_id = match record.group_id.take() {
            Some(group_id) => {
                require_group(transaction, &group_id)?;
                Some(group_id)
            }
            None => match existing.and_then(|record| record.group_id) {
                Some(group_id) if group_exists(transaction, &group_id)? => Some(group_id),
                _ => None,
            },
        };
        record.saved_at = saved_at;
        record.group_id = group_id;
        let value = encode(&record, "invalid_video_favorite", "视频收藏")?;
        upsert_setting(transaction, &key, &value)
    })
}

/// 将已有收藏移入自定义收藏栏；`group_id` 为 `None` 或空串时移回默认收藏栏。
/// 只改所属栏，不改首次收藏时间和展示信息。
pub fn set_group(
    connection: &Connection,
    kind: &str,
    id: &str,
    group_id: Option<&str>,
) -> Result<()> {
    let (kind, id) = normalize_work(kind, id)?;
    let group_id = normalize_group_id(group_id)?;
    let key = favorite_key(&kind, &id);
    in_transaction(connection, |transaction| {
        if let Some(group_id) = group_id.as_deref() {
            require_group(transaction, group_id)?;
        }
        let mut record = favorite_at(transaction, &key)?
            .ok_or_else(|| FollowError::new("not_found", "视频收藏不存在"))?;
        record.group_id = group_id;
        let value = encode(&record, "invalid_video_favorite", "视频收藏")?;
        update_setting(transaction, &key, &value)
    })
}

fn favorite_at(connection: &Connection, key: &str) -> Result<Option<VideoFavoriteRecord>> {
    stored_decoded(connection, key, decode_favorite)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connection() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch("CREATE TABLE settings_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);")
            .unwrap();
        connection
    }

    fn record(kind: &str, id: &str) -> VideoFavoriteRecord {
        VideoFavoriteRecord {
            kind: kind.into(),
            id: id.into(),
            title: format!("标题 {id}"),
            cover: "https://example.test/cover.jpg".into(),
            author: "作者".into(),
            author_id: Some("42".into()),
            duration: 120.0,
            saved_at: 0,
            group_id: None,
        }
    }

    #[test]
    fn favorites_keep_first_saved_time_and_order_by_time_then_rowid() {
        let connection = connection();
        set(&connection, record("ugc", "BV1"), true, 100).unwrap();
        set(&connection, record("pgc", "ss1"), true, 200).unwrap();
        set(&connection, record("acfun", "49004803"), true, 300).unwrap();

        let mut refreshed = record("ugc", "BV1");
        refreshed.title = "新标题".into();
        set(&connection, refreshed, true, 400).unwrap();

        let favorites = list(&connection).unwrap();
        assert_eq!(
            favorites
                .iter()
                .map(|favorite| favorite.id.as_str())
                .collect::<Vec<_>>(),
            ["49004803", "ss1", "BV1"]
        );
        assert_eq!(favorites[2].title, "新标题");
        assert_eq!(favorites[2].saved_at, 100);
        assert_eq!(favorite_key("ugc", "BV1"), "video_favorite:ugc:BV1");
    }

    #[test]
    fn favorites_with_the_same_saved_time_put_the_newest_row_first() {
        let connection = connection();
        set(&connection, record("ugc", "BV1"), true, 50).unwrap();
        set(&connection, record("ugc", "BV2"), true, 50).unwrap();
        assert_eq!(
            list(&connection)
                .unwrap()
                .iter()
                .map(|favorite| favorite.id.as_str())
                .collect::<Vec<_>>(),
            ["BV2", "BV1"]
        );
    }

    #[test]
    fn unfavorite_removes_only_its_own_key() {
        let connection = connection();
        connection
            .execute(
                "INSERT INTO settings_kv (key, value) VALUES (?1, ?2)",
                params!["app_settings", r#"{"keep":true}"#],
            )
            .unwrap();
        set(&connection, record("ugc", "BV1"), true, 10).unwrap();
        set(&connection, record("ugc", "BV1"), false, 20).unwrap();

        assert!(list(&connection).unwrap().is_empty());
        let value: String = connection
            .query_row(
                "SELECT value FROM settings_kv WHERE key = 'app_settings'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(value, r#"{"keep":true}"#);
    }

    #[test]
    fn invalid_records_are_rejected_before_writing() {
        let connection = connection();
        for invalid in [
            record("acfun-article", "42"),
            record("ugc", ""),
            record("ugc", "BV:1"),
            record("other", "BV1"),
        ] {
            assert_eq!(
                set(&connection, invalid, true, 10).unwrap_err().code(),
                "invalid_video_favorite"
            );
        }
        let mut blank = record("ugc", "BV1");
        blank.title = "   ".into();
        assert_eq!(
            set(&connection, blank, true, 10).unwrap_err().code(),
            "invalid_video_favorite"
        );
        assert!(list(&connection).unwrap().is_empty());

        let mut negative = record("ugc", "BV2");
        negative.duration = -5.0;
        set(&connection, negative, true, 10).unwrap();
        assert_eq!(list(&connection).unwrap()[0].duration, 0.0);
    }

    #[test]
    fn corrupted_or_mismatched_rows_are_skipped() {
        let connection = connection();
        set(&connection, record("ugc", "BV1"), true, 10).unwrap();
        connection
            .execute(
                "INSERT INTO settings_kv (key, value) VALUES ('video_favorite:ugc:BV2', '{oops')",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO settings_kv (key, value) VALUES ('video_favorite:ugc:BV3', ?1)",
                params![serde_json::to_string(&record("ugc", "BV9")).unwrap()],
            )
            .unwrap();

        let favorites = list(&connection).unwrap();
        assert_eq!(favorites.len(), 1);
        assert_eq!(favorites[0].id, "BV1");
    }

    #[test]
    fn groups_keep_creation_order_and_names_are_validated() {
        let connection = connection();
        let first = create_group(&connection, " 稍后观看 ").unwrap();
        let empty = create_group(&connection, "学习").unwrap();
        assert_eq!(first.name, "稍后观看");
        assert_eq!(first.id.len(), 32);
        assert_eq!(
            list_groups(&connection).unwrap(),
            [first.clone(), empty.clone()]
        );

        rename_group(&connection, &first.id, "重复使用").unwrap();
        assert_eq!(list_groups(&connection).unwrap()[0].name, "重复使用");
        assert_eq!(
            list_groups(&connection).unwrap()[1],
            empty,
            "空收藏栏独立保存"
        );

        for (name, code) in [
            ("   ".to_owned(), "invalid_video_favorite_group"),
            ("一".repeat(33), "invalid_video_favorite_group"),
            ("全部收藏".to_owned(), "video_favorite_group_reserved"),
            ("默认收藏栏".to_owned(), "video_favorite_group_reserved"),
            ("重复使用".to_owned(), "video_favorite_group_conflict"),
        ] {
            assert_eq!(create_group(&connection, &name).unwrap_err().code(), code);
        }
        assert_eq!(
            rename_group(&connection, &first.id, "学习")
                .unwrap_err()
                .code(),
            "video_favorite_group_conflict"
        );
        assert_eq!(
            rename_group(&connection, "missing", "新名称")
                .unwrap_err()
                .code(),
            "not_found"
        );
    }

    #[test]
    fn moving_between_groups_preserves_saved_time_and_order() {
        let connection = connection();
        let group = create_group(&connection, "学习").unwrap();
        set(&connection, record("ugc", "BV1"), true, 100).unwrap();
        set(&connection, record("acfun", "49004803"), true, 200).unwrap();

        set_group(&connection, "ugc", "BV1", Some(&group.id)).unwrap();
        let favorites = list(&connection).unwrap();
        assert_eq!(favorites[1].id, "BV1");
        assert_eq!(favorites[1].saved_at, 100);
        assert_eq!(favorites[1].group_id.as_deref(), Some(group.id.as_str()));

        let mut refreshed = record("ugc", "BV1");
        refreshed.title = "更新后的标题".into();
        set(&connection, refreshed, true, 400).unwrap();
        let favorites = list(&connection).unwrap();
        assert_eq!(favorites[1].title, "更新后的标题");
        assert_eq!(favorites[1].saved_at, 100);
        assert_eq!(favorites[1].group_id.as_deref(), Some(group.id.as_str()));

        set_group(&connection, "ugc", "BV1", Some("  ")).unwrap();
        assert_eq!(list(&connection).unwrap()[1].group_id, None);
        assert_eq!(
            set_group(&connection, "ugc", "missing", None)
                .unwrap_err()
                .code(),
            "not_found"
        );
        assert_eq!(
            set_group(&connection, "ugc", "BV1", Some("missing"))
                .unwrap_err()
                .code(),
            "not_found"
        );
    }

    #[test]
    fn removing_a_group_moves_its_items_to_default_without_deleting_them() {
        let connection = connection();
        let learning = create_group(&connection, "学习").unwrap();
        let later = create_group(&connection, "稍后看").unwrap();
        let mut first = record("ugc", "BV1");
        first.group_id = Some(learning.id.clone());
        set(&connection, first, true, 100).unwrap();
        set(&connection, record("acfun", "49004803"), true, 200).unwrap();
        set_group(&connection, "acfun", "49004803", Some(&later.id)).unwrap();

        remove_group(&connection, &learning.id).unwrap();
        let favorites = list(&connection).unwrap();
        assert_eq!(favorites.len(), 2);
        assert_eq!(favorites[1].id, "BV1");
        assert_eq!(favorites[1].saved_at, 100);
        assert_eq!(favorites[1].group_id, None);
        assert_eq!(list_groups(&connection).unwrap(), [later.clone()]);
        assert_eq!(favorites[0].group_id.as_deref(), Some(later.id.as_str()));
    }

    #[test]
    fn legacy_records_without_group_load_in_default_and_dangling_groups_are_ignored() {
        let connection = connection();
        connection
            .execute(
                "INSERT INTO settings_kv (key, value) VALUES (?1, ?2)",
                params![
                    "video_favorite:ugc:legacy",
                    r#"{"kind":"ugc","id":"legacy","title":"旧收藏","cover":"","author":"","author_id":null,"duration":0,"saved_at":10}"#
                ],
            )
            .unwrap();
        let mut dangling = record("ugc", "BV2");
        dangling.group_id = Some("missing".into());
        set(&connection, dangling, true, 20).unwrap_err();
        connection
            .execute(
                "INSERT INTO settings_kv (key, value) VALUES (?1, ?2)",
                params![
                    "video_favorite:ugc:BV3",
                    serde_json::to_string(&VideoFavoriteRecord {
                        group_id: Some("missing".into()),
                        ..record("ugc", "BV3")
                    })
                    .unwrap()
                ],
            )
            .unwrap();

        let favorites = list(&connection).unwrap();
        assert_eq!(favorites.len(), 2);
        assert_eq!(favorites[0].id, "legacy");
        assert_eq!(favorites[0].group_id, None);
        assert_eq!(favorites[1].group_id, None);
    }
}
