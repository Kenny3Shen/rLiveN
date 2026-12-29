//! B 站本地视频关注、分组、视频观看历史与视频收藏的 NSH 桥。
//!
//! 关注和分组复用 `rlive_follow::video_follow`，收藏复用
//! `rlive_follow::video_favorite`，历史写入与续播查询复用
//! `rlive_history::video`。数据库仍由现有 crate store 打开和校验；本模块不创建
//! 表，也不替代 `History` 已有的视频历史查询、删除与清空入口。首次收藏时可在
//! 没有数据库的位置按标准 schema 新建库。

use nsh_core::prelude::*;
use rlive_follow::video_favorite;
use rlive_follow::video_follow::{
    self, BILIBILI_SITE_ID, VideoFollowGroupRecord, VideoFollowRecord,
};
use rlive_history::video::{self, VideoHistoryRecord};
use rusqlite::Connection;

use crate::{VideoFavoriteGroup, VideoFavoriteItem, VideoHistoryItem, run, store};

/// 一条本地保存的 B 站视频关注。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct VideoFollowItem {
    /// 平台标识，固定为 `bilibili`。
    pub site_id: String,
    /// UP 主 UID。
    pub mid: String,
    /// UP 主名称。
    pub name: String,
    /// UP 主头像；上游没有公开头像时为空。
    pub face: Option<String>,
    /// 所属视频关注分组；未分组时为空。
    pub group_id: Option<String>,
    /// 最后更新关注信息的时间，Unix 毫秒。
    pub updated_at: i64,
}

impl From<VideoFollowRecord> for VideoFollowItem {
    fn from(record: VideoFollowRecord) -> Self {
        Self {
            site_id: record.site_id,
            mid: record.mid,
            name: record.name,
            face: record.face,
            group_id: record.group_id,
            updated_at: record.updated_at,
        }
    }
}

/// 一个视频关注专用分组。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct VideoFollowGroupItem {
    /// 分组标识。
    pub id: String,
    /// 分组名称。
    pub name: String,
}

impl From<VideoFollowGroupRecord> for VideoFollowGroupItem {
    fn from(record: VideoFollowGroupRecord) -> Self {
        Self {
            id: record.id,
            name: record.name,
        }
    }
}

fn follow_error(error: rlive_follow::FollowError) -> rlive_history::HistoryError {
    rlive_history::HistoryError::new(error.code(), error.message())
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(i64::MAX as u128) as i64)
        .unwrap_or_default()
}

fn list_favorites(connection: &Connection) -> rlive_history::Result<Vec<VideoFavoriteItem>> {
    Ok(video_favorite::list(connection)
        .map_err(follow_error)?
        .into_iter()
        .map(VideoFavoriteItem::from)
        .collect())
}

fn list_favorite_groups(connection: &Connection) -> rlive_history::Result<Vec<VideoFavoriteGroup>> {
    Ok(video_favorite::list_groups(connection)
        .map_err(follow_error)?
        .into_iter()
        .map(VideoFavoriteGroup::from)
        .collect())
}

fn set_favorite(
    connection: &Connection,
    item: &VideoFavoriteItem,
    favorite: bool,
    now: i64,
) -> rlive_history::Result<()> {
    video_favorite::set(connection, item.clone().into(), favorite, now).map_err(follow_error)
}

fn list_follows(connection: &Connection) -> rlive_history::Result<Vec<VideoFollowItem>> {
    Ok(video_follow::list(connection)
        .map_err(follow_error)?
        .into_iter()
        .map(VideoFollowItem::from)
        .collect())
}

fn upsert_follow(
    connection: &Connection,
    mid: String,
    name: String,
    face: Option<String>,
    group_id: Option<String>,
    updated_at: i64,
) -> rlive_history::Result<VideoFollowItem> {
    let updated_at = if updated_at > 0 {
        updated_at
    } else {
        now_millis()
    };
    video_follow::upsert(
        connection,
        VideoFollowRecord {
            site_id: BILIBILI_SITE_ID.to_owned(),
            mid,
            name,
            face,
            group_id,
            updated_at,
        },
    )
    .map(VideoFollowItem::from)
    .map_err(follow_error)
}

fn list_groups(connection: &Connection) -> rlive_history::Result<Vec<VideoFollowGroupItem>> {
    Ok(video_follow::list_groups(connection)
        .map_err(follow_error)?
        .into_iter()
        .map(VideoFollowGroupItem::from)
        .collect())
}

fn new_group_id(connection: &Connection) -> rlive_history::Result<String> {
    connection
        .query_row("SELECT lower(hex(randomblob(16)))", [], |row| row.get(0))
        .map_err(Into::into)
}

fn upsert_group(
    connection: &Connection,
    name: String,
    id: Option<String>,
) -> rlive_history::Result<VideoFollowGroupItem> {
    let id = match id {
        Some(id) => id,
        None => new_group_id(connection)?,
    };
    video_follow::upsert_group(connection, VideoFollowGroupRecord { id, name })
        .map(VideoFollowGroupItem::from)
        .map_err(follow_error)
}

fn get_history(
    connection: &Connection,
    kind: &str,
    oid: &str,
) -> rlive_history::Result<Option<VideoHistoryItem>> {
    Ok(video::find(connection, kind, oid)?.map(VideoHistoryItem::from))
}

fn set_history(connection: &Connection, mut item: VideoHistoryItem) -> rlive_history::Result<()> {
    if item.watched_at <= 0 {
        item.watched_at = now_millis();
    }
    video::upsert(
        connection,
        VideoHistoryRecord {
            kind: item.kind,
            oid: item.oid,
            title: item.title,
            cover: item.cover,
            author: item.author,
            part_title: item.part_title,
            bvid: item.bvid,
            cid: item.cid,
            ep_id: item.ep_id,
            aid: item.aid,
            part_id: item.part_id,
            progress: item.progress,
            duration: item.duration,
            watched_at: item.watched_at,
        },
    )
}

/// 视频关注、分组、观看历史与收藏写入。
#[module]
pub struct VideoLibrary;

#[module]
impl VideoLibrary {
    /// 返回全部 B 站视频关注，按最近更新时间倒序。
    pub async fn video_follow_list() -> Result<Vec<VideoFollowItem>, String> {
        run(|| store::read(None, list_follows)).await
    }

    /// 新增或刷新一位 UP 主关注；`face` 为空时按无头像保存。
    pub async fn video_follow_upsert(
        mid: String,
        name: String,
        face: Option<String>,
        group_id: Option<String>,
    ) -> Result<VideoFollowItem, String> {
        run(move || {
            store::write(None, move |connection| {
                upsert_follow(connection, mid, name, face, group_id, 0)
            })
        })
        .await
    }

    /// 取消一位 UP 主的视频关注。
    pub async fn video_follow_remove(mid: String) -> Result<(), String> {
        run(move || {
            store::write(None, move |connection| {
                video_follow::remove(connection, BILIBILI_SITE_ID, &mid).map_err(follow_error)
            })
        })
        .await
    }

    /// 将一位 UP 主移入视频关注分组；`groupId` 为空表示未分组。
    pub async fn video_follow_set_group(
        mid: String,
        group_id: Option<String>,
    ) -> Result<(), String> {
        run(move || {
            store::write(None, move |connection| {
                video_follow::set_group(connection, BILIBILI_SITE_ID, &mid, group_id.as_deref())
                    .map_err(follow_error)
            })
        })
        .await
    }

    /// 返回视频关注专用分组，按名称排序。
    pub async fn video_follow_group_list() -> Result<Vec<VideoFollowGroupItem>, String> {
        run(|| store::read(None, list_groups)).await
    }

    /// 新建或重命名视频关注分组；省略 `id` 时创建，返回保存后的分组。
    pub async fn video_follow_group_upsert(
        name: String,
        id: Option<String>,
    ) -> Result<VideoFollowGroupItem, String> {
        run(move || store::write(None, move |connection| upsert_group(connection, name, id))).await
    }

    /// 删除视频关注分组；组内 UP 主移回未分组，关注本身保留。
    pub async fn video_follow_group_remove(id: String) -> Result<(), String> {
        run_database(move || {
            store::write_database(move |connection| {
                video_follow::remove_group(connection, &id).map_err(|error| error.to_string())
            })
        })
        .await
    }

    /// 按作品身份读取续播记录；从未看过时返回 `null`。
    pub async fn video_history_get(
        kind: String,
        oid: String,
    ) -> Result<Option<VideoHistoryItem>, String> {
        run(move || store::read(None, move |connection| get_history(connection, &kind, &oid))).await
    }

    /// 写入一集视频的观看进度；同一作品换分集时就地更新原记录。
    pub async fn video_history_set(item: VideoHistoryItem) -> Result<(), String> {
        run(move || store::write(None, move |connection| set_history(connection, item))).await
    }

    /// 返回本机保存的视频收藏，最近收藏的在前；没有数据库时返回空列表。
    pub async fn video_favorite_list() -> Result<Vec<VideoFavoriteItem>, String> {
        run(|| match store::read(None, list_favorites) {
            Err(error) if error.code() == "history_database_missing" => Ok(Vec::new()),
            result => result,
        })
        .await
    }

    /// 收藏或取消收藏一个视频；首次收藏允许在没有数据库时新建标准库。
    pub async fn video_favorite_set(item: VideoFavoriteItem, favorite: bool) -> Result<(), String> {
        let now = now_millis();
        run(move || {
            if favorite {
                return store::write_or_create(|connection| {
                    set_favorite(connection, &item, true, now)
                });
            }
            match store::write(None, |connection| {
                set_favorite(connection, &item, false, now)
            }) {
                Err(error) if error.code() == "history_database_missing" => Ok(()),
                result => result,
            }
        })
        .await
    }

    /// 返回自定义视频收藏栏，按创建顺序排列；没有数据库时返回空列表。
    pub async fn video_favorite_groups() -> Result<Vec<VideoFavoriteGroup>, String> {
        run(|| match store::read(None, list_favorite_groups) {
            Err(error) if error.code() == "history_database_missing" => Ok(Vec::new()),
            result => result,
        })
        .await
    }

    /// 新建自定义视频收藏栏；显式创建允许在没有数据库时新建标准库。
    pub async fn video_favorite_group_create(name: String) -> Result<VideoFavoriteGroup, String> {
        run(move || {
            store::write_or_create(|connection| {
                video_favorite::create_group(connection, &name)
                    .map(VideoFavoriteGroup::from)
                    .map_err(follow_error)
            })
        })
        .await
    }

    /// 重命名自定义视频收藏栏，不影响栏内作品。
    pub async fn video_favorite_group_rename(id: String, name: String) -> Result<(), String> {
        run(move || {
            store::write(None, |connection| {
                video_favorite::rename_group(connection, &id, &name).map_err(follow_error)
            })
        })
        .await
    }

    /// 删除自定义视频收藏栏；栏内作品移回默认收藏栏并保留收藏时间。
    pub async fn video_favorite_group_delete(id: String) -> Result<(), String> {
        run(move || {
            match store::write(None, |connection| {
                video_favorite::remove_group(connection, &id).map_err(follow_error)
            }) {
                Err(error) if error.code() == "history_database_missing" => Ok(()),
                result => result,
            }
        })
        .await
    }

    /// 将已有收藏移入自定义收藏栏；`groupId` 为空时移回默认收藏栏。
    pub async fn video_favorite_move(
        kind: String,
        id: String,
        group_id: String,
    ) -> Result<(), String> {
        run(move || {
            store::write(None, |connection| {
                video_favorite::set_group(connection, &kind, &id, Some(group_id.as_str()))
                    .map_err(follow_error)
            })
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
        .map_err(|error| format!("video_library_database_error: 数据库任务异常结束: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connection() -> Connection {
        let connection = rlive_history::test_support::open_in_memory().unwrap();
        connection.execute_batch(video_follow::SCHEMA).unwrap();
        connection
            .execute_batch("CREATE TABLE IF NOT EXISTS settings_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);")
            .unwrap();
        connection
    }

    fn favorite_item(kind: &str, id: &str) -> VideoFavoriteItem {
        VideoFavoriteItem {
            kind: kind.into(),
            id: id.into(),
            title: format!("favorite-{id}"),
            cover: "https://example.test/cover.jpg".into(),
            author: "UP".into(),
            author_id: Some("42".into()),
            duration: 300.0,
            group_id: None,
        }
    }

    #[test]
    fn favorites_round_trip_and_keep_first_saved_order() {
        let connection = connection();
        set_favorite(&connection, &favorite_item("ugc", "BV1"), true, 100).unwrap();
        set_favorite(&connection, &favorite_item("acfun", "49004803"), true, 200).unwrap();

        let favorites = list_favorites(&connection).unwrap();
        assert_eq!(
            favorites
                .iter()
                .map(|favorite| favorite.id.as_str())
                .collect::<Vec<_>>(),
            ["49004803", "BV1"]
        );
        assert_eq!(favorites[1].author_id.as_deref(), Some("42"));

        set_favorite(&connection, &favorite_item("ugc", "BV1"), false, 300).unwrap();
        let favorites = list_favorites(&connection).unwrap();
        assert_eq!(favorites.len(), 1);
        assert_eq!(favorites[0].kind, "acfun");
    }

    #[test]
    fn favorite_groups_and_membership_round_trip_through_bridge_types() {
        let connection = connection();
        let group = video_favorite::create_group(&connection, "学习").unwrap();
        let mut item = favorite_item("ugc", "BV1");
        item.group_id = Some(group.id.clone());
        set_favorite(&connection, &item, true, 100).unwrap();

        assert_eq!(
            list_favorite_groups(&connection).unwrap(),
            [VideoFavoriteGroup {
                id: group.id.clone(),
                name: "学习".into(),
            }]
        );
        assert_eq!(
            list_favorites(&connection).unwrap()[0].group_id,
            Some(group.id.clone())
        );

        video_favorite::remove_group(&connection, &group.id).unwrap();
        assert!(list_favorite_groups(&connection).unwrap().is_empty());
        let item = &list_favorites(&connection).unwrap()[0];
        assert_eq!(item.group_id, None);
        assert_eq!(video_favorite::list(&connection).unwrap()[0].saved_at, 100);
    }

    fn history_item(kind: &str, oid: &str) -> VideoHistoryItem {
        VideoHistoryItem {
            kind: kind.into(),
            oid: oid.into(),
            title: format!("title-{oid}"),
            cover: String::new(),
            author: "UP".into(),
            part_title: "P1".into(),
            bvid: oid.into(),
            cid: 11,
            ep_id: String::new(),
            aid: "42".into(),
            part_id: String::new(),
            progress: 12.0,
            duration: 100.0,
            watched_at: 50,
        }
    }

    #[test]
    fn follows_and_groups_round_trip_through_the_shared_store() {
        let connection = connection();
        let group = upsert_group(&connection, "科技".into(), None).unwrap();
        let follow = upsert_follow(
            &connection,
            " 00042 ".into(),
            "测试 UP".into(),
            Some("  ".into()),
            Some(group.id.clone()),
            10,
        )
        .unwrap();

        assert_eq!(follow.site_id, "bilibili");
        assert_eq!(follow.mid, "42");
        assert_eq!(follow.face, None);
        assert_eq!(follow.group_id.as_deref(), Some(group.id.as_str()));
        assert_eq!(list_follows(&connection).unwrap(), vec![follow]);
        assert_eq!(list_groups(&connection).unwrap(), vec![group]);

        let moved =
            upsert_follow(&connection, "42".into(), "测试 UP".into(), None, None, 20).unwrap();
        assert_eq!(moved.group_id, None);
        assert_eq!(list_follows(&connection).unwrap().len(), 1);
    }

    #[test]
    fn history_keeps_bilibili_and_acfun_playback_keys() {
        let connection = connection();

        let mut ugc = history_item("ugc", "BV1");
        ugc.bvid = "BV1".into();
        ugc.cid = 123;
        ugc.ep_id = String::new();
        ugc.part_id = String::new();
        set_history(&connection, ugc).unwrap();

        let mut pgc = history_item("pgc", "ss1");
        pgc.bvid = "BV2".into();
        pgc.cid = 456;
        pgc.ep_id = "ep9".into();
        set_history(&connection, pgc).unwrap();

        let mut acfun = history_item("acfun", "49004803");
        acfun.bvid = String::new();
        acfun.cid = 0;
        acfun.ep_id = String::new();
        acfun.part_id = "987654".into();
        set_history(&connection, acfun).unwrap();

        let ugc = get_history(&connection, "ugc", "BV1").unwrap().unwrap();
        assert_eq!(
            (ugc.bvid.as_str(), ugc.cid, ugc.aid.as_str()),
            ("BV1", 123, "42")
        );
        assert_eq!(ugc.part_id, "");

        let pgc = get_history(&connection, "pgc", "ss1").unwrap().unwrap();
        assert_eq!(
            (pgc.bvid.as_str(), pgc.cid, pgc.ep_id.as_str()),
            ("BV2", 456, "ep9")
        );

        let acfun = get_history(&connection, "acfun", "49004803")
            .unwrap()
            .unwrap();
        assert_eq!((acfun.bvid.as_str(), acfun.cid), ("", 0));
        assert_eq!(acfun.part_id, "987654");
    }

    #[test]
    fn history_write_stamps_missing_watch_time_and_updates_progress_in_place() {
        let connection = connection();
        let mut item = history_item("ugc", "BV1");
        item.watched_at = 0;
        set_history(&connection, item).unwrap();

        let stored = get_history(&connection, "ugc", "BV1").unwrap().unwrap();
        assert!(stored.watched_at > 0);

        let mut heartbeat = stored.clone();
        heartbeat.progress = 66.0;
        heartbeat.duration = 0.0;
        heartbeat.watched_at = stored.watched_at + 10;
        set_history(&connection, heartbeat).unwrap();

        let stored = get_history(&connection, "ugc", "BV1").unwrap().unwrap();
        assert_eq!(stored.progress, 66.0);
        assert_eq!(stored.duration, 100.0);
        assert!(stored.watched_at > 0);
    }
}
