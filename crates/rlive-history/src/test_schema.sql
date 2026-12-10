CREATE TABLE history (
  site_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  title TEXT NOT NULL,
  user_name TEXT NOT NULL,
  cover TEXT NOT NULL DEFAULT '',
  watched_at INTEGER NOT NULL,
  PRIMARY KEY (site_id, room_id)
);
CREATE INDEX idx_history_recent_order
  ON history (watched_at DESC, site_id ASC, room_id ASC);

CREATE TABLE video_history (
  kind TEXT NOT NULL,
  oid TEXT NOT NULL,
  title TEXT NOT NULL,
  cover TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  part_title TEXT NOT NULL DEFAULT '',
  bvid TEXT NOT NULL DEFAULT '',
  cid INTEGER NOT NULL DEFAULT 0,
  ep_id TEXT NOT NULL DEFAULT '',
  aid TEXT NOT NULL DEFAULT '',
  part_id TEXT NOT NULL DEFAULT '',
  progress REAL NOT NULL DEFAULT 0,
  duration REAL NOT NULL DEFAULT 0,
  watched_at INTEGER NOT NULL,
  PRIMARY KEY (kind, oid)
);
CREATE INDEX idx_video_history_recent_order
  ON video_history (watched_at DESC, kind ASC, oid ASC);

CREATE TABLE danmaku_send_history (
  site_id TEXT NOT NULL,
  content TEXT NOT NULL,
  room_id TEXT NOT NULL DEFAULT '',
  room_title TEXT NOT NULL DEFAULT '',
  room_user_name TEXT NOT NULL DEFAULT '',
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (site_id, content)
);

CREATE TABLE danmaku_favorites (
  site_id TEXT NOT NULL,
  content TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (site_id, content)
);
CREATE INDEX idx_danmaku_favorites_recent
  ON danmaku_favorites (site_id, added_at DESC);

CREATE TRIGGER history_prune_after_insert
AFTER INSERT ON history
BEGIN
  DELETE FROM history
  WHERE rowid = (
    SELECT rowid
    FROM history INDEXED BY idx_history_recent_order
    ORDER BY watched_at DESC, site_id ASC, room_id ASC
    LIMIT 1 OFFSET 2000
  );
END;

CREATE TRIGGER video_history_prune_after_insert
AFTER INSERT ON video_history
BEGIN
  DELETE FROM video_history
  WHERE rowid = (
    SELECT rowid
    FROM video_history INDEXED BY idx_video_history_recent_order
    ORDER BY watched_at DESC, kind ASC, oid ASC
    LIMIT 1 OFFSET 500
  );
END;
