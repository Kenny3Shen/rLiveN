use nsh_core::prelude::*;

/// 一条直播观看记录。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct HistoryItem {
    /// 平台标识。
    pub site_id: String,
    /// 房间号。
    pub room_id: String,
    /// 房间标题。
    pub title: String,
    /// 主播名。
    pub user_name: String,
    /// 打开房间时捕获的封面；不可得时为空。
    pub cover: String,
    /// 最近观看时间，Unix 毫秒。
    pub watched_at: i64,
}

impl From<rlive_history::live::HistoryRecord> for HistoryItem {
    fn from(record: rlive_history::live::HistoryRecord) -> Self {
        Self {
            site_id: record.site_id,
            room_id: record.room_id,
            title: record.title,
            user_name: record.user_name,
            cover: record.cover,
            watched_at: record.watched_at,
        }
    }
}

impl From<HistoryItem> for rlive_history::live::HistoryRecord {
    fn from(item: HistoryItem) -> Self {
        Self {
            site_id: item.site_id,
            room_id: item.room_id,
            title: item.title,
            user_name: item.user_name,
            cover: item.cover,
            watched_at: item.watched_at,
        }
    }
}

/// 一条视频观看记录。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct VideoHistoryItem {
    /// `ugc`、`pgc` 或 `acfun`。
    pub kind: String,
    /// 作品标识。
    pub oid: String,
    /// 作品标题。
    pub title: String,
    /// 作品封面。
    pub cover: String,
    /// UGC 的 UP 主名；PGC 为空。
    pub author: String,
    /// 最后观看的分 P 或分集标题。
    pub part_title: String,
    /// 续播用 bvid。
    pub bvid: String,
    /// 续播用 cid。
    pub cid: i64,
    /// PGC 的 ep_id。
    pub ep_id: String,
    /// 评论区 aid。
    pub aid: String,
    /// AcFun 分 P 的内部 videoId。
    pub part_id: String,
    /// 已观看位置，秒。
    pub progress: f64,
    /// 该分集总时长，秒；未知为 0。
    pub duration: f64,
    /// 最近观看时间，Unix 毫秒。
    pub watched_at: i64,
}

impl From<rlive_history::video::VideoHistoryRecord> for VideoHistoryItem {
    fn from(record: rlive_history::video::VideoHistoryRecord) -> Self {
        Self {
            kind: record.kind,
            oid: record.oid,
            title: record.title,
            cover: record.cover,
            author: record.author,
            part_title: record.part_title,
            bvid: record.bvid,
            cid: record.cid,
            ep_id: record.ep_id,
            aid: record.aid,
            part_id: record.part_id,
            progress: record.progress,
            duration: record.duration,
            watched_at: record.watched_at,
        }
    }
}

/// 一条已发送弹幕记录。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DanmakuSendHistoryItem {
    /// 平台标识。
    pub site_id: String,
    /// 弹幕正文。
    pub content: String,
    /// 消息发往的房间；不可得时为空。
    pub room_id: String,
    /// 发送时捕获的房间标题。
    pub room_title: String,
    /// 发送时捕获的主播名。
    pub room_user_name: String,
    /// 发送时间，Unix 毫秒。
    pub sent_at: i64,
}

impl From<rlive_history::danmaku::DanmakuSendHistoryRecord> for DanmakuSendHistoryItem {
    fn from(record: rlive_history::danmaku::DanmakuSendHistoryRecord) -> Self {
        Self {
            site_id: record.site_id,
            content: record.content,
            room_id: record.room_id,
            room_title: record.room_title,
            room_user_name: record.room_user_name,
            sent_at: record.sent_at,
        }
    }
}
