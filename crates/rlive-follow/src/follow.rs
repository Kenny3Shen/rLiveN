//! 主播关注、标签与直播状态共用的 SQLite 存储。
//!
//! 桌面应用与 NSH 宿主使用同一套业务 SQL。数据库初始化、迁移和连接设置由
//! 主应用负责；本模块不创建数据库，也不在打开连接时修复表结构。

use std::collections::HashSet;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{FollowError, Result};

/// 主应用首次建库与测试 fixture 共用的旧版 follows DDL。
///
/// NSH 桥不会执行这份 DDL，只把它当作表结构来源；验收 fixture 可以直接复用
/// 同一文件构造隔离数据库。
pub const SCHEMA: &str = include_str!("follows.sql");

/// 关注分组标签名称允许的最大字符数。
pub const TAG_NAME_MAX_CHARS: usize = 32;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct FollowRecord {
    pub site_id: String,
    pub room_id: String,
    pub user_name: String,
    pub face: String,
    pub tag_ids: Vec<String>,
    pub auto_record: bool,
    pub live_status: Option<i32>,
    pub live_started_at: Option<i64>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct TagRecord {
    pub id: String,
    pub name: String,
}

/// 一轮关注刷新要落库的单条直播状态。
///
/// 只带探测产出的字段：刷新不拥有 `user_name` / `face` / `tag_ids` /
/// `auto_record`，把它们一并写回只会把网络等待期间的用户修改覆盖掉。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FollowLiveStatusUpdate {
    pub site_id: String,
    pub room_id: String,
    pub live_status: Option<i32>,
    pub live_started_at: Option<i64>,
    pub updated_at: i64,
}

/// 一条带读取快照版本的状态更新。
///
/// `expected_updated_at` 是开始探测时看到的 `follows.updated_at`。只有该行
/// 在探测期间没有被别的刷新、删除后重加或配置导入改写时，状态才允许落库。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FollowLiveStatusGuardedUpdate {
    pub update: FollowLiveStatusUpdate,
    pub expected_updated_at: i64,
}

fn encode_tag_ids(tag_ids: &[String]) -> Result<String> {
    serde_json::to_string(tag_ids)
        .map_err(|error| FollowError::new("db_encode_error", format!("tag_ids: {error}")))
}

fn decode_tag_ids(raw: &str) -> Result<Vec<String>> {
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str(raw)
        .map_err(|error| FollowError::new("db_decode_error", format!("tag_ids: {error}")))
}

fn deduplicate_tag_ids(tag_ids: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut unique = Vec::with_capacity(tag_ids.len());
    for tag_id in tag_ids {
        if seen.insert(tag_id.clone()) {
            unique.push(tag_id.clone());
        }
    }
    unique
}

/// 去掉标签名称首尾空白并执行 legacy 标签规则。
///
/// 名称不能为空，且最多 [`TAG_NAME_MAX_CHARS`] 个字符。
pub fn normalize_tag_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(FollowError::new("invalid_tag", "tag name is empty"));
    }
    if name.chars().count() > TAG_NAME_MAX_CHARS {
        return Err(FollowError::new("invalid_tag", "tag name is too long"));
    }
    Ok(name.to_string())
}

const FOLLOW_COLUMNS: &str = "site_id, room_id, user_name, face, tag_ids, auto_record, live_status, live_started_at, updated_at";

/// 按可选的 WHERE 子句读关注。子句是本模块内的字面量，不接受调用方输入。
fn query_follows(connection: &Connection, filter: &str) -> Result<Vec<FollowRecord>> {
    let sql = format!("SELECT {FOLLOW_COLUMNS} FROM follows {filter} ORDER BY updated_at DESC");
    let mut statement = connection.prepare(&sql)?;
    let rows = statement.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, bool>(5)?,
            row.get::<_, Option<i32>>(6)?,
            row.get::<_, Option<i64>>(7)?,
            row.get::<_, i64>(8)?,
        ))
    })?;

    let mut follows = Vec::new();
    for row in rows {
        let (
            site_id,
            room_id,
            user_name,
            face,
            tag_ids_raw,
            auto_record,
            live_status,
            live_started_at,
            updated_at,
        ) = row?;
        follows.push(FollowRecord {
            site_id,
            room_id,
            user_name,
            face,
            tag_ids: decode_tag_ids(&tag_ids_raw)?,
            auto_record,
            live_status,
            live_started_at,
            updated_at,
        });
    }
    Ok(follows)
}

/// 列出全部关注，按更新时间从新到旧排列。
pub fn list(connection: &Connection) -> Result<Vec<FollowRecord>> {
    query_follows(connection, "")
}

/// 原样写入或更新一条关注。
///
/// 该入口用于配置导入、元数据刷新等需要覆盖已有快照的场景。面向用户的新增
/// 入口应使用 [`add`]，避免重复添加时改掉已有配置。
pub fn upsert(connection: &Connection, record: FollowRecord) -> Result<()> {
    let tag_ids = encode_tag_ids(&record.tag_ids)?;
    connection.execute(
        "INSERT INTO follows (site_id, room_id, user_name, face, tag_ids, auto_record, live_status, live_started_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(site_id, room_id) DO UPDATE SET
           user_name = excluded.user_name,
           face = excluded.face,
           tag_ids = excluded.tag_ids,
           auto_record = excluded.auto_record,
           live_status = excluded.live_status,
           live_started_at = excluded.live_started_at,
           updated_at = excluded.updated_at",
        params![
            record.site_id,
            record.room_id,
            record.user_name,
            record.face,
            tag_ids,
            record.auto_record,
            record.live_status,
            record.live_started_at,
            record.updated_at,
        ],
    )?;
    Ok(())
}

/// 新增一条关注；已存在时保持原记录不变。
///
/// 返回是否真正插入。标签、自动录制、开播状态与更新时间都属于用户或刷新
/// 流程已经持有的配置，重复添加不能覆盖。
pub fn add(connection: &Connection, record: FollowRecord) -> Result<bool> {
    let tag_ids = encode_tag_ids(&record.tag_ids)?;
    insert_if_absent(connection, &record, &tag_ids)
}

fn insert_if_absent(connection: &Connection, record: &FollowRecord, tag_ids: &str) -> Result<bool> {
    let inserted = connection.execute(
        "INSERT INTO follows (site_id, room_id, user_name, face, tag_ids, auto_record, live_status, live_started_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(site_id, room_id) DO NOTHING",
        params![
            record.site_id,
            record.room_id,
            record.user_name,
            record.face,
            tag_ids,
            record.auto_record,
            record.live_status,
            record.live_started_at,
            record.updated_at,
        ],
    )?;
    Ok(inserted != 0)
}

/// 新增一条带分组标签的关注，标签校验与插入在同一个事务内。
///
/// 未选择分组时调用方传入空 `tag_ids`，行为与 [`add`] 相同。任何一个标签
/// 不存在都会让整次写入回滚，不会先留下一条未分组的关注；已存在的关注仍
/// 保持原记录不变。
pub fn add_with_tags(connection: &Connection, record: FollowRecord) -> Result<bool> {
    let tag_ids = deduplicate_tag_ids(&record.tag_ids);
    let encoded = encode_tag_ids(&tag_ids)?;
    let transaction = connection.unchecked_transaction()?;
    validate_tag_ids(&transaction, &tag_ids)?;
    let inserted = insert_if_absent(&transaction, &record, &encoded)?;
    transaction.commit()?;
    Ok(inserted)
}

/// 列出开启自动录制的关注。
pub fn list_auto_record(connection: &Connection) -> Result<Vec<FollowRecord>> {
    // 筛选下推 SQL：自动录制通常只占少数，不必把整表解码到内存再过滤。
    query_follows(connection, "WHERE auto_record = 1")
}

const LIVE_STATUS_UPDATE_SQL: &str = "UPDATE follows
        SET live_status = ?1, live_started_at = ?2, updated_at = ?3
      WHERE site_id = ?4 AND room_id = ?5
        AND (?6 IS NULL OR updated_at = ?6)";

fn apply_live_status_batch_inner<'a>(
    connection: &mut Connection,
    updates: impl Iterator<Item = (&'a FollowLiveStatusUpdate, Option<i64>)>,
) -> Result<Vec<usize>> {
    let mut updates = updates.peekable();
    if updates.peek().is_none() {
        return Ok(Vec::new());
    }
    let transaction = connection.transaction()?;
    let mut committed = Vec::new();
    {
        let mut statement = transaction.prepare(LIVE_STATUS_UPDATE_SQL)?;
        for (index, (update, expected_updated_at)) in updates.enumerate() {
            if statement.execute(params![
                update.live_status,
                update.live_started_at,
                update.updated_at,
                update.site_id,
                update.room_id,
                expected_updated_at,
            ])? == 1
            {
                committed.push(index);
            }
        }
    }
    transaction.commit()?;
    Ok(committed)
}

/// 把一轮刷新的直播状态用**一个事务**写回，并复用同一条 prepared statement。
///
/// 两条不变量：
///
/// 1. **只写状态字段**。网络等待期间用户可能改了标签或自动录制，
///    整行 `upsert` 会把读取时的旧值写回去。
/// 2. **`UPDATE` 而不是 `INSERT ... ON CONFLICT`**。刷新中途被删除的关注
///    匹配不到行，因此不会被复活；这种“少写一行”不是错误。
///
/// 返回实际更新的行数，供调用方区分“已落库”与“已不存在”。该入口不校验
/// 读取快照；需要防止旧探测覆盖较新写入时使用
/// [`apply_live_status_batch_if_current`]。
pub fn apply_live_status_batch(
    connection: &mut Connection,
    updates: &[FollowLiveStatusUpdate],
) -> Result<usize> {
    apply_live_status_batch_inner(connection, updates.iter().map(|update| (update, None)))
        .map(|committed| committed.len())
}

/// 与 [`apply_live_status_batch`] 相同，但每条更新必须匹配读取时的
/// `follows.updated_at`。
///
/// 该条件让探测期间被旧宿主刷新、删除后重加或其他流程改写的行保持现状，
/// 避免慢请求把新状态覆盖回旧值。匹配不到的行不是错误。
///
/// 返回按传入 `updates` 顺序排列的实际提交索引。调用方据此只对已落库的
/// 探测结果推进开播通知，旧快照拒绝的行不会触发提示。
pub fn apply_live_status_batch_if_current(
    connection: &mut Connection,
    updates: &[FollowLiveStatusGuardedUpdate],
) -> Result<Vec<usize>> {
    apply_live_status_batch_inner(
        connection,
        updates
            .iter()
            .map(|guarded| (&guarded.update, Some(guarded.expected_updated_at))),
    )
}

/// 删除指定平台和房间号的关注。
pub fn remove(connection: &Connection, site_id: &str, room_id: &str) -> Result<()> {
    connection.execute(
        "DELETE FROM follows WHERE site_id = ?1 AND room_id = ?2",
        params![site_id, room_id],
    )?;
    Ok(())
}

/// 设置一条关注的分组标签。
///
/// 标签 id 会去重并保留首次出现的顺序；任何一个标签不存在都会让整次写入
/// 回滚。该操作只更新 `tag_ids`，不改动关注的其他字段。
pub fn set_tags(
    connection: &Connection,
    site_id: &str,
    room_id: &str,
    tag_ids: &[String],
) -> Result<()> {
    let tag_ids = deduplicate_tag_ids(tag_ids);
    let encoded = encode_tag_ids(&tag_ids)?;
    let transaction = connection.unchecked_transaction()?;
    validate_tag_ids(&transaction, &tag_ids)?;
    let updated = transaction.execute(
        "UPDATE follows SET tag_ids = ?1 WHERE site_id = ?2 AND room_id = ?3",
        params![encoded, site_id, room_id],
    )?;
    if updated == 0 {
        return Err(FollowError::new(
            "not_found",
            format!("follow {site_id}/{room_id} not found"),
        ));
    }
    transaction.commit()?;
    Ok(())
}

fn validate_tag_ids(connection: &Connection, tag_ids: &[String]) -> Result<()> {
    let mut statement = connection.prepare("SELECT EXISTS(SELECT 1 FROM tags WHERE id = ?1)")?;
    for tag_id in tag_ids {
        let exists: bool = statement.query_row([tag_id], |row| row.get(0))?;
        if !exists {
            return Err(FollowError::new(
                "not_found",
                format!("tag {tag_id} not found"),
            ));
        }
    }
    Ok(())
}

/// 设置一条关注是否在开播时自动录制。
pub fn set_auto_record(
    connection: &Connection,
    site_id: &str,
    room_id: &str,
    auto_record: bool,
) -> Result<()> {
    let updated = connection.execute(
        "UPDATE follows SET auto_record = ?1 WHERE site_id = ?2 AND room_id = ?3",
        params![auto_record, site_id, room_id],
    )?;
    if updated == 0 {
        return Err(FollowError::new(
            "not_found",
            format!("follow {site_id}/{room_id} not found"),
        ));
    }
    Ok(())
}

/// 列出关注分组标签，按名称升序排列。
pub fn list_tags(connection: &Connection) -> Result<Vec<TagRecord>> {
    let mut statement = connection.prepare("SELECT id, name FROM tags ORDER BY name ASC")?;
    let rows = statement.query_map([], |row| {
        Ok(TagRecord {
            id: row.get(0)?,
            name: row.get(1)?,
        })
    })?;

    let mut tags = Vec::new();
    for row in rows {
        tags.push(row?);
    }
    Ok(tags)
}

/// 新建或重命名一个关注分组标签。
pub fn upsert_tag(connection: &Connection, tag: TagRecord) -> Result<()> {
    connection.execute(
        "INSERT INTO tags (id, name) VALUES (?1, ?2)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name",
        params![tag.id, tag.name],
    )?;
    Ok(())
}

/// 保存用户输入的标签名称。
///
/// 未提供 `id` 时生成 UUID；提供 `id` 时只更新已存在的标签。标签被删除后
/// 再用旧 id 重命名会被拒绝，不会重新插入一条记录。
pub fn save_tag(connection: &Connection, name: &str, id: Option<&str>) -> Result<TagRecord> {
    let name = normalize_tag_name(name)?;
    match id.map(str::trim).filter(|id| !id.is_empty()) {
        Some(id) => {
            let updated =
                connection.execute("UPDATE tags SET name = ?1 WHERE id = ?2", params![name, id])?;
            if updated == 0 {
                return Err(FollowError::new("not_found", format!("tag {id} not found")));
            }
            Ok(TagRecord {
                id: id.to_string(),
                name,
            })
        }
        None => {
            let id = Uuid::new_v4().to_string();
            connection.execute(
                "INSERT INTO tags (id, name) VALUES (?1, ?2)",
                params![id, name],
            )?;
            Ok(TagRecord { id, name })
        }
    }
}

/// 删除一个分组标签，并从所有关注中移除该标签引用。
pub fn remove_tag(connection: &mut Connection, id: &str) -> Result<()> {
    let transaction = connection.transaction()?;
    let mut follows = list(&transaction)?;
    for follow in &mut follows {
        if !follow.tag_ids.iter().any(|tag_id| tag_id == id) {
            continue;
        }
        follow.tag_ids.retain(|tag_id| tag_id != id);
        let encoded = encode_tag_ids(&follow.tag_ids)?;
        transaction.execute(
            "UPDATE follows SET tag_ids = ?1 WHERE site_id = ?2 AND room_id = ?3",
            params![encoded, follow.site_id, follow.room_id],
        )?;
    }
    transaction.execute("DELETE FROM tags WHERE id = ?1", params![id])?;
    transaction.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch(SCHEMA).unwrap();
        connection
    }

    fn follow(room_id: &str, auto_record: bool) -> FollowRecord {
        FollowRecord {
            site_id: "bilibili".into(),
            room_id: room_id.into(),
            user_name: format!("主播{room_id}"),
            face: "face".into(),
            tag_ids: vec!["keep".into()],
            auto_record,
            live_status: Some(0),
            live_started_at: None,
            updated_at: 1,
        }
    }

    fn status_update(room_id: &str) -> FollowLiveStatusUpdate {
        FollowLiveStatusUpdate {
            site_id: "bilibili".into(),
            room_id: room_id.into(),
            live_status: Some(1),
            live_started_at: Some(1_704_067_200_000),
            updated_at: 42,
        }
    }

    fn guarded_status(room_id: &str, expected_updated_at: i64) -> FollowLiveStatusGuardedUpdate {
        FollowLiveStatusGuardedUpdate {
            update: status_update(room_id),
            expected_updated_at,
        }
    }

    fn fetch(connection: &Connection, room_id: &str) -> Option<FollowRecord> {
        list(connection)
            .unwrap()
            .into_iter()
            .find(|record| record.room_id == room_id)
    }

    #[test]
    fn add_keeps_an_existing_follow_and_its_configuration_untouched() {
        let connection = database();
        upsert(&connection, follow("1", true)).unwrap();

        let inserted = add(
            &connection,
            FollowRecord {
                user_name: "新名字".into(),
                face: "new-face".into(),
                tag_ids: vec!["replacement".into()],
                auto_record: false,
                live_status: Some(1),
                live_started_at: Some(42),
                updated_at: 99,
                ..follow("1", false)
            },
        )
        .unwrap();

        assert!(!inserted);
        assert_eq!(list(&connection).unwrap(), [follow("1", true)]);
    }

    #[test]
    fn add_inserts_a_new_follow_once() {
        let connection = database();
        assert!(add(&connection, follow("1", false)).unwrap());
        assert_eq!(list(&connection).unwrap(), [follow("1", false)]);
        assert!(!add(&connection, follow("1", true)).unwrap());
        assert_eq!(list(&connection).unwrap(), [follow("1", false)]);
    }

    #[test]
    fn add_with_tags_validates_before_inserting_and_keeps_existing_follows() {
        let connection = database();
        upsert_tag(
            &connection,
            TagRecord {
                id: "keep".into(),
                name: "保留".into(),
            },
        )
        .unwrap();
        let record = follow("1", false);

        assert!(add_with_tags(&connection, record.clone()).unwrap());
        assert_eq!(fetch(&connection, "1"), Some(record.clone()));

        let mut duplicate = follow("1", true);
        duplicate.user_name = "新名字".into();
        duplicate.face = "new-face".into();
        assert!(!add_with_tags(&connection, duplicate).unwrap());
        assert_eq!(fetch(&connection, "1"), Some(record));

        let mut orphan = follow("2", false);
        orphan.tag_ids = vec!["missing".into()];
        assert_eq!(
            add_with_tags(&connection, orphan).unwrap_err().code(),
            "not_found"
        );
        assert!(fetch(&connection, "2").is_none());
        assert_eq!(list(&connection).unwrap().len(), 1);
    }

    #[test]
    fn live_status_batch_writes_only_status_fields() {
        let mut connection = database();
        upsert(&connection, follow("1", false)).unwrap();

        let applied = apply_live_status_batch(&mut connection, &[status_update("1")]).unwrap();

        assert_eq!(applied, 1);
        let stored = list(&connection).unwrap().remove(0);
        assert_eq!(stored.live_status, Some(1));
        assert_eq!(stored.live_started_at, Some(1_704_067_200_000));
        assert_eq!(stored.updated_at, 42);
        assert_eq!(stored.user_name, "主播1");
        assert_eq!(stored.face, "face");
        assert_eq!(stored.tag_ids, ["keep"]);
        assert!(!stored.auto_record);
    }

    #[test]
    fn live_status_batch_keeps_user_edits_made_during_the_network_wait() {
        let mut connection = database();
        upsert(&connection, follow("1", false)).unwrap();
        upsert_tag(
            &connection,
            TagRecord {
                id: "changed".into(),
                name: "changed".into(),
            },
        )
        .unwrap();
        set_tags(&connection, "bilibili", "1", &["changed".to_string()]).unwrap();
        set_auto_record(&connection, "bilibili", "1", true).unwrap();

        apply_live_status_batch(&mut connection, &[status_update("1")]).unwrap();

        let stored = fetch(&connection, "1").unwrap();
        assert_eq!(stored.tag_ids, ["changed"]);
        assert!(stored.auto_record);
        assert_eq!(stored.live_status, Some(1));
    }

    #[test]
    fn live_status_batch_never_resurrects_a_deleted_follow() {
        let mut connection = database();
        upsert(&connection, follow("1", false)).unwrap();
        upsert(&connection, follow("2", false)).unwrap();
        remove(&connection, "bilibili", "1").unwrap();

        let applied =
            apply_live_status_batch(&mut connection, &[status_update("1"), status_update("2")])
                .unwrap();

        assert_eq!(applied, 1);
        assert!(fetch(&connection, "1").is_none());
        assert_eq!(fetch(&connection, "2").unwrap().live_status, Some(1));
        assert_eq!(list(&connection).unwrap().len(), 1);
    }

    #[test]
    fn live_status_batch_if_current_returns_only_committed_indices() {
        let mut connection = database();
        upsert(&connection, follow("1", false)).unwrap();
        upsert(&connection, follow("2", false)).unwrap();
        upsert(&connection, follow("3", false)).unwrap();

        // 模拟旧宿主在本轮探测开始后刷新了第一条关注。
        apply_live_status_batch(
            &mut connection,
            &[FollowLiveStatusUpdate {
                live_status: Some(0),
                live_started_at: None,
                updated_at: 99,
                ..status_update("1")
            }],
        )
        .unwrap();

        let applied = apply_live_status_batch_if_current(
            &mut connection,
            &[
                guarded_status("1", 1),
                guarded_status("2", 1),
                guarded_status("3", 1),
                guarded_status("missing", 1),
            ],
        )
        .unwrap();

        // 第一条被旧快照拒绝，最后一条已不存在；只返回按入参顺序提交的索引。
        assert_eq!(applied, [1, 2]);
        let first = fetch(&connection, "1").unwrap();
        assert_eq!(first.live_status, Some(0));
        assert_eq!(first.live_started_at, None);
        assert_eq!(first.updated_at, 99);
        let second = fetch(&connection, "2").unwrap();
        assert_eq!(second.live_status, Some(1));
        assert_eq!(second.updated_at, 42);
        let third = fetch(&connection, "3").unwrap();
        assert_eq!(third.live_status, Some(1));
        assert_eq!(third.updated_at, 42);
    }

    #[test]
    fn live_status_batch_is_atomic_and_tolerates_an_empty_round() {
        let mut connection = database();
        upsert(&connection, follow("1", false)).unwrap();

        assert_eq!(apply_live_status_batch(&mut connection, &[]).unwrap(), 0);
        assert!(
            apply_live_status_batch_if_current(&mut connection, &[])
                .unwrap()
                .is_empty()
        );
        assert_eq!(fetch(&connection, "1").unwrap().updated_at, 1);

        let mut readonly = database();
        upsert(&readonly, follow("1", false)).unwrap();
        readonly.pragma_update(None, "query_only", "ON").unwrap();
        let failure = apply_live_status_batch(&mut readonly, &[status_update("1")]);
        assert!(failure.is_err(), "不可写连接应该上报错误");
        readonly.pragma_update(None, "query_only", "OFF").unwrap();
        assert_eq!(fetch(&readonly, "1").unwrap().updated_at, 1);
    }

    #[test]
    fn upsert_and_preferences_roundtrip_without_duplicates() {
        let mut connection = database();
        upsert(&connection, follow("1", false)).unwrap();
        upsert(&connection, follow("2", false)).unwrap();
        let mut edited = follow("1", true);
        edited.user_name = "新名字".into();
        edited.face = "new-face".into();
        upsert(&connection, edited.clone()).unwrap();
        assert_eq!(list(&connection).unwrap().len(), 2);
        assert_eq!(fetch(&connection, "1"), Some(edited.clone()));
        assert_eq!(list_auto_record(&connection).unwrap(), [edited]);
        set_auto_record(&connection, "bilibili", "1", false).unwrap();
        assert!(list_auto_record(&connection).unwrap().is_empty());
        upsert_tag(
            &connection,
            TagRecord {
                id: "t1".into(),
                name: "收藏".into(),
            },
        )
        .unwrap();
        set_tags(&connection, "bilibili", "1", &["t1".into()]).unwrap();
        assert_eq!(fetch(&connection, "1").unwrap().tag_ids, ["t1"]);
        assert_eq!(list_tags(&connection).unwrap()[0].name, "收藏");
        remove_tag(&mut connection, "t1").unwrap();
        assert!(list_tags(&connection).unwrap().is_empty());
        assert!(fetch(&connection, "1").unwrap().tag_ids.is_empty());
        assert_eq!(fetch(&connection, "2").unwrap().tag_ids, ["keep"]);
        remove(&connection, "bilibili", "1").unwrap();
        assert!(fetch(&connection, "1").is_none());
        assert_eq!(
            set_tags(&connection, "bilibili", "1", &[])
                .unwrap_err()
                .code(),
            "not_found"
        );
        assert_eq!(
            set_auto_record(&connection, "bilibili", "1", true)
                .unwrap_err()
                .code(),
            "not_found"
        );
    }

    #[test]
    fn save_tag_normalizes_names_and_never_resurrects_a_deleted_id() {
        let mut connection = database();

        let created = save_tag(&connection, "  收藏  ", None).unwrap();
        assert_eq!(created.name, "收藏");
        assert!(Uuid::parse_str(&created.id).is_ok());
        assert_eq!(list_tags(&connection).unwrap(), [created.clone()]);

        let renamed = save_tag(&connection, "稍后看", Some(&created.id)).unwrap();
        assert_eq!(
            renamed,
            TagRecord {
                id: created.id.clone(),
                name: "稍后看".into(),
            }
        );
        assert_eq!(list_tags(&connection).unwrap(), [renamed]);

        remove_tag(&mut connection, &created.id).unwrap();
        let error = save_tag(&connection, "复活", Some(&created.id)).unwrap_err();
        assert_eq!(error.code(), "not_found");
        assert!(list_tags(&connection).unwrap().is_empty());
    }

    #[test]
    fn save_tag_enforces_trimmed_length_and_unique_names() {
        let connection = database();

        assert_eq!(
            save_tag(&connection, "   ", None).unwrap_err().code(),
            "invalid_tag"
        );
        assert_eq!(
            save_tag(&connection, &"字".repeat(TAG_NAME_MAX_CHARS + 1), None)
                .unwrap_err()
                .code(),
            "invalid_tag"
        );
        assert!(save_tag(&connection, &"字".repeat(TAG_NAME_MAX_CHARS), None).is_ok());
        assert!(save_tag(&connection, "新标签", None).is_ok());
        assert!(save_tag(&connection, "新标签", None).is_err());
        assert_eq!(list_tags(&connection).unwrap().len(), 2);
    }

    #[test]
    fn set_tags_deduplicates_and_rejects_unknown_tags_without_partial_writes() {
        let connection = database();
        upsert(&connection, follow("1", false)).unwrap();
        let first = save_tag(&connection, "收藏", None).unwrap();
        let second = save_tag(&connection, "稍后看", None).unwrap();

        set_tags(
            &connection,
            "bilibili",
            "1",
            &[
                first.id.clone(),
                second.id.clone(),
                first.id.clone(),
                second.id.clone(),
            ],
        )
        .unwrap();

        let stored = fetch(&connection, "1").unwrap();
        assert_eq!(stored.tag_ids, [first.id.clone(), second.id.clone()]);
        assert_eq!(stored.user_name, "主播1");
        assert_eq!(stored.face, "face");
        assert!(!stored.auto_record);
        assert_eq!(stored.live_status, Some(0));
        assert_eq!(stored.updated_at, 1);

        let error = set_tags(
            &connection,
            "bilibili",
            "1",
            &[first.id.clone(), "missing".into()],
        )
        .unwrap_err();
        assert_eq!(error.code(), "not_found");
        let stored = fetch(&connection, "1").unwrap();
        assert_eq!(stored.tag_ids, [first.id, second.id]);
        assert_eq!(stored.updated_at, 1);
    }

    #[test]
    fn remove_tag_cleans_every_reference_and_keeps_other_tags() {
        let mut connection = database();
        upsert(&connection, follow("1", false)).unwrap();
        upsert(&connection, follow("2", false)).unwrap();
        let removed = save_tag(&connection, "待删", None).unwrap();
        let kept = save_tag(&connection, "保留", None).unwrap();
        set_tags(
            &connection,
            "bilibili",
            "1",
            &[removed.id.clone(), kept.id.clone()],
        )
        .unwrap();
        set_tags(&connection, "bilibili", "2", &[removed.id.clone()]).unwrap();

        remove_tag(&mut connection, &removed.id).unwrap();

        assert_eq!(list_tags(&connection).unwrap(), [kept.clone()]);
        assert_eq!(fetch(&connection, "1").unwrap().tag_ids, [kept.id]);
        assert!(fetch(&connection, "2").unwrap().tag_ids.is_empty());
    }
}
