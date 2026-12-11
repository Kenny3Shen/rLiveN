//! YouTube 视频/频道目标规范化和房间详情。

use reqwest::Url;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::models::live::{LiveRoomDetail, LiveRoomStatus, SiteId, parse_live_started_at};

use super::YoutubeSite;
use super::parse::{HtmlVideoTarget, best_thumbnail_from_video_details, html_video_target};

const YOUTUBE_HOSTS: [&str; 4] = [
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
];

enum Target {
    Video(String),
    Page(String),
}

fn video_id(value: &str) -> Option<String> {
    let value = value.trim();
    (value.len() == 11
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_')))
    .then(|| value.to_owned())
}

fn parse_target(input: &str) -> Option<Target> {
    if let Some(id) = video_id(input) {
        return Some(Target::Video(id));
    }
    let input = input.trim();
    if input.starts_with('/') {
        return page_target(&format!("https://www.youtube.com{input}"));
    }
    if input.starts_with('@')
        || input.starts_with("channel/")
        || input.starts_with("c/")
        || input.starts_with("user/")
    {
        return page_target(&format!("https://www.youtube.com/{input}"));
    }
    let with_scheme = if input.starts_with("http://") || input.starts_with("https://") {
        input.to_owned()
    } else if input.contains('/') || input.contains('.') {
        format!("https://{input}")
    } else {
        return None;
    };
    page_target(&with_scheme)
}

fn page_target(input: &str) -> Option<Target> {
    let url = Url::parse(input).ok()?;
    if url.scheme() != "https"
        || url.username() != ""
        || url.password().is_some()
        || url.port().is_some()
    {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    if matches!(host.as_str(), "youtu.be" | "www.youtu.be") {
        return video_id(url.path().trim_matches('/')).map(Target::Video);
    }
    if !YOUTUBE_HOSTS.contains(&host.as_str()) {
        return None;
    }
    if url.path() == "/watch" {
        return url
            .query_pairs()
            .find_map(|(key, value)| (key == "v").then(|| video_id(&value)).flatten())
            .map(Target::Video);
    }
    let segments = url
        .path_segments()?
        .filter(|segment| !segment.is_empty())
        .collect::<Vec<_>>();
    if matches!(segments.first().copied(), Some("live" | "embed" | "shorts")) {
        return segments
            .get(1)
            .and_then(|value| video_id(value))
            .map(Target::Video);
    }
    let first = *segments.first()?;
    let channel_path = if matches!(first, "@") || first.starts_with('@') {
        Some(format!("https://www.youtube.com/{first}/live"))
    } else if matches!(first, "channel" | "c" | "user") {
        let name = *segments.get(1)?;
        let valid = name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
        valid.then(|| format!("https://www.youtube.com/{first}/{name}/live"))
    } else {
        None
    };
    channel_path.map(Target::Page)
}

/// 返回可直接进入播放流程的 11 位视频 ID；频道主页应先由后端解析出直播视频。
pub(super) fn canonical_room_id(input: &str) -> Option<String> {
    match parse_target(input)? {
        Target::Video(id) => Some(id),
        Target::Page(_) => None,
    }
}

/// 返回规范化的 YouTube 视频或频道直播页，不保留任意跟踪参数。
pub(super) fn canonical_url(input: &str) -> Option<String> {
    match parse_target(input)? {
        Target::Video(id) => Some(format!("https://www.youtube.com/watch?v={id}")),
        Target::Page(url) => Some(url),
    }
}

impl YoutubeSite {
    async fn resolve_player(&self, input: &str) -> AppResult<Option<(String, Value, bool)>> {
        match parse_target(input) {
            Some(Target::Video(id)) => {
                let player = self.player(&id).await?;
                let is_live = player_is_live(&player, false)?;
                Ok(Some((id, player, is_live)))
            }
            Some(Target::Page(url)) => {
                let html = self.get_text(&url).await?;
                match html_video_target(&html) {
                    HtmlVideoTarget::Video(video_id) => {
                        let player = self.player(&video_id).await?;
                        let is_live = player_is_live(&player, true)?;
                        Ok(is_live.then_some((video_id, player, is_live)))
                    }
                    HtmlVideoTarget::NoLive => Ok(None),
                    HtmlVideoTarget::Unrecognized => Err(YoutubeSite::parse_err(
                        "YouTube 频道页结构无法识别，接口格式可能已变化",
                    )),
                }
            }
            None => Err(AppError::new(
                "youtube_invalid_room_id",
                "请输入 YouTube 直播视频 ID、视频链接或频道直播页",
            )
            .with_site("youtube")),
        }
    }

    fn metadata(
        &self,
        player: &Value,
        video_id: &str,
        status: bool,
        user_avatar: String,
    ) -> AppResult<LiveRoomDetail> {
        let details = player
            .get("videoDetails")
            .filter(|value| value.is_object())
            .ok_or_else(|| {
                YoutubeSite::err("youtube_video_unavailable", "该 YouTube 视频当前不可用")
            })?;
        let video_id = details
            .get("videoId")
            .and_then(Value::as_str)
            .and_then(|value| canonical_room_id(value))
            .unwrap_or_else(|| video_id.to_owned());
        let channel_id = details
            .get("channelId")
            .and_then(Value::as_str)
            .filter(|value| {
                value.len() == 24
                    && value.starts_with("UC")
                    && value[2..]
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
            });
        let room_id = channel_id
            .map(|channel| format!("channel/{channel}"))
            .unwrap_or_else(|| video_id.clone());
        let author = details
            .get("author")
            .and_then(Value::as_str)
            .unwrap_or("YouTube");
        let title = details
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or(author);
        Ok(LiveRoomDetail {
            site_id: SiteId::Youtube,
            room_id,
            title: title.to_owned(),
            cover: best_thumbnail_from_video_details(details),
            user_name: author.to_owned(),
            user_avatar,
            // player 的 viewCount 是累计播放次数，不是同时在线人数。
            // 搜索列表提供明确的 watching 文案；房间接口缺少可靠字段时保持未知。
            online: 0,
            status,
            live_started_at: player_live_started_at(player),
            notice: details
                .get("shortDescription")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
            url: format!("https://www.youtube.com/watch?v={video_id}"),
            raw: serde_json::json!({
                "video_id": video_id,
                "channel_id": channel_id.unwrap_or_default(),
                "hls_manifest": status.then(|| super::playback::live_hls(player)).flatten(),
            }),
        })
    }

    pub(super) async fn room_detail(&self, room_id: &str) -> AppResult<LiveRoomDetail> {
        let known_video_id = match parse_target(room_id) {
            Some(Target::Video(id)) => Some(id),
            _ => None,
        };
        let resolving = self.resolve_player(room_id);
        let avatar = known_video_id
            .as_deref()
            .map(|video_id| self.channel_avatar(video_id));
        let (resolved, avatar) = match avatar {
            Some(avatar) => {
                let (resolved, avatar) = tokio::join!(resolving, avatar);
                (resolved, Some(avatar))
            }
            None => (resolving.await, None),
        };
        let (video_id, player, status) = resolved?.ok_or_else(|| {
            AppError::new("youtube_not_live", "该 YouTube 频道当前没有公开直播")
                .with_site("youtube")
        })?;
        let avatar = match avatar {
            Some(avatar) => avatar,
            None => self.channel_avatar(&video_id).await,
        };
        let user_avatar = avatar.unwrap_or_else(|error| {
            tracing::warn!(
                site = "youtube",
                error = %error,
                "YouTube channel avatar unavailable"
            );
            String::new()
        });
        self.metadata(&player, &video_id, status, user_avatar)
    }

    pub(super) async fn room_live_status(&self, room_id: &str) -> AppResult<LiveRoomStatus> {
        let Some((_video_id, player, status)) = self.resolve_player(room_id).await? else {
            return Ok(LiveRoomStatus {
                status: false,
                live_started_at: None,
            });
        };
        Ok(LiveRoomStatus {
            status,
            live_started_at: player_live_started_at(&player),
        })
    }
}

fn player_live_started_at(player: &Value) -> Option<i64> {
    parse_live_started_at(
        player
            .pointer("/microformat/playerMicroformatRenderer/liveBroadcastDetails/startTimestamp"),
    )
}

pub(super) fn player_is_live(player: &Value, from_channel: bool) -> AppResult<bool> {
    let status = player
        .pointer("/playabilityStatus/status")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let reason = player
        .pointer("/playabilityStatus/reason")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if let Some(error) = playback_refusal(status, reason) {
        return Err(error);
    }
    if status == "LIVE_STREAM_OFFLINE" {
        return Ok(false);
    }
    let is_live = player
        .pointer("/videoDetails/isLive")
        .and_then(Value::as_bool);
    if status == "OK" {
        return ok_live_status(player).ok_or_else(live_status_unknown);
    }
    if is_live == Some(true) {
        return Err(YoutubeSite::err(
            "youtube_playback_unavailable",
            "YouTube 直播暂时无法播放，请稍后重试",
        )
        .retryable());
    }
    if from_channel && status != "LIVE_STREAM_OFFLINE" {
        return Err(YoutubeSite::err(
            "youtube_channel_unavailable",
            "YouTube 频道播放信息暂时不可用，请稍后重试",
        )
        .retryable());
    }
    Err(live_status_unknown())
}

fn ok_live_status(player: &Value) -> Option<bool> {
    if let Some(is_live) = player
        .pointer("/videoDetails/isLive")
        .and_then(Value::as_bool)
    {
        return Some(is_live);
    }
    if parse_live_started_at(
        player.pointer("/microformat/playerMicroformatRenderer/liveBroadcastDetails/endTimestamp"),
    )
    .is_some()
    {
        return Some(false);
    }
    if let Some(is_live_now) = player
        .pointer("/microformat/playerMicroformatRenderer/liveBroadcastDetails/isLiveNow")
        .and_then(Value::as_bool)
    {
        return Some(is_live_now);
    }
    if player
        .pointer("/videoDetails/isLiveContent")
        .and_then(Value::as_bool)
        == Some(false)
    {
        return Some(false);
    }
    None
}

fn live_status_unknown() -> AppError {
    YoutubeSite::err(
        "youtube_live_status_unknown",
        "无法确认该 YouTube 视频当前是否正在直播，请稍后重试",
    )
    .retryable()
}

fn playback_refusal(status: &str, reason: &str) -> Option<AppError> {
    let reason = reason.to_ascii_lowercase();
    if reason.contains("not a bot")
        || reason.contains("bot check")
        || (status == "LOGIN_REQUIRED" && reason.contains("确认你不是聊天机器人"))
    {
        Some(
            YoutubeSite::err(
                "youtube_bot_check",
                "YouTube 要求进行人机验证，当前无法匿名播放。",
            )
            .retryable(),
        )
    } else if reason.contains("age") {
        Some(YoutubeSite::err(
            "youtube_age_restricted",
            "该 YouTube 直播有年龄限制，当前匿名会话无法观看",
        ))
    } else if reason.contains("members") {
        Some(YoutubeSite::err(
            "youtube_members_only",
            "该 YouTube 直播仅限频道会员观看",
        ))
    } else if reason.contains("country") || reason.contains("region") || reason.contains("location")
    {
        Some(YoutubeSite::err(
            "youtube_geo_restricted",
            "该 YouTube 直播在当前网络所在地区不可观看",
        ))
    } else if reason.contains("private") {
        Some(YoutubeSite::err("youtube_private", "该 YouTube 直播未公开"))
    } else if status == "LOGIN_REQUIRED" {
        Some(YoutubeSite::err(
            "youtube_login_required",
            "YouTube 要求登录后才能观看该直播",
        ))
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonicalises_supported_video_urls() {
        for input in [
            "abcdefghijk",
            "https://youtu.be/abcdefghijk?t=8",
            "youtube.com/watch?v=abcdefghijk&feature=share",
            "https://www.youtube.com/live/abcdefghijk",
        ] {
            assert_eq!(canonical_room_id(input).as_deref(), Some("abcdefghijk"));
        }
    }

    #[test]
    fn canonicalises_channel_live_pages() {
        assert_eq!(
            canonical_url("https://www.youtube.com/@Example"),
            Some("https://www.youtube.com/@Example/live".to_owned())
        );
        assert_eq!(
            canonical_url("channel/UC1234567890123456789012"),
            Some("https://www.youtube.com/channel/UC1234567890123456789012/live".to_owned())
        );
        assert_eq!(
            canonical_url("/@Example"),
            Some("https://www.youtube.com/@Example/live".to_owned())
        );
    }

    #[test]
    fn rejects_non_youtube_hosts() {
        assert!(canonical_url("https://youtube.com.evil.test/watch?v=abcdefghijk").is_none());
    }

    #[test]
    fn distinguishes_live_ended_login_and_bot_states() {
        let live = serde_json::json!({
            "playabilityStatus": {"status": "OK"},
            "videoDetails": {"isLive": true}
        });
        assert!(player_is_live(&live, true).unwrap());

        let ended = serde_json::json!({
            "playabilityStatus": {"status": "LIVE_STREAM_OFFLINE"},
            "videoDetails": {"isLive": false}
        });
        assert!(!player_is_live(&ended, true).unwrap());

        let ended_but_flagged_live = serde_json::json!({
            "playabilityStatus": {"status": "LIVE_STREAM_OFFLINE"},
            "videoDetails": {"isLive": true}
        });
        assert!(!player_is_live(&ended_but_flagged_live, true).unwrap());

        let login = serde_json::json!({
            "playabilityStatus": {"status": "LOGIN_REQUIRED", "reason": "Sign in required"},
            "videoDetails": {"isLive": true}
        });
        assert_eq!(
            player_is_live(&login, true).unwrap_err().code,
            "youtube_login_required"
        );

        let bot = serde_json::json!({
            "playabilityStatus": {
                "status": "LOGIN_REQUIRED",
                "reason": "Sign in to confirm you're not a bot"
            },
            "videoDetails": {"isLive": true}
        });
        assert_eq!(
            player_is_live(&bot, true).unwrap_err().code,
            "youtube_bot_check"
        );
    }

    #[test]
    fn channel_playability_error_is_not_reported_as_offline() {
        let player = serde_json::json!({
            "playabilityStatus": {"status": "ERROR", "reason": "Video unavailable"},
            "videoDetails": {"isLive": false}
        });
        assert_eq!(
            player_is_live(&player, true).unwrap_err().code,
            "youtube_channel_unavailable"
        );
    }

    fn assert_unknown_live_status(player: &Value, from_channel: bool) {
        let error = player_is_live(player, from_channel).unwrap_err();
        assert_eq!(error.code, "youtube_live_status_unknown");
        assert!(error.retryable);
        assert_eq!(error.site.as_deref(), Some("youtube"));
    }

    #[test]
    fn ok_prefers_explicit_is_live_over_broadcast_fallbacks() {
        let live = serde_json::json!({
            "playabilityStatus": {"status": "OK"},
            "microformat": {"playerMicroformatRenderer": {"liveBroadcastDetails": {
                "endTimestamp": "2024-07-03T10:46:40Z",
                "isLiveNow": false
            }}},
            "videoDetails": {"isLive": true, "isLiveContent": false}
        });
        assert!(player_is_live(&live, false).unwrap());

        let vod = serde_json::json!({
            "playabilityStatus": {"status": "OK"},
            "microformat": {"playerMicroformatRenderer": {"liveBroadcastDetails": {
                "isLiveNow": true
            }}},
            "videoDetails": {"isLive": false, "isLiveContent": true}
        });
        assert!(!player_is_live(&vod, false).unwrap());
    }

    #[test]
    fn ok_without_is_live_uses_explicit_broadcast_signals() {
        let ended = serde_json::json!({
            "playabilityStatus": {"status": "OK"},
            "microformat": {"playerMicroformatRenderer": {"liveBroadcastDetails": {
                "endTimestamp": "2024-07-03T10:46:40Z"
            }}}
        });
        assert!(!player_is_live(&ended, false).unwrap());

        let live_now = serde_json::json!({
            "playabilityStatus": {"status": "OK"},
            "microformat": {"playerMicroformatRenderer": {"liveBroadcastDetails": {
                "endTimestamp": "not-a-time",
                "isLiveNow": true
            }}}
        });
        assert!(player_is_live(&live_now, false).unwrap());

        let not_live_now = serde_json::json!({
            "playabilityStatus": {"status": "OK"},
            "microformat": {"playerMicroformatRenderer": {"liveBroadcastDetails": {
                "isLiveNow": false
            }}}
        });
        assert!(!player_is_live(&not_live_now, false).unwrap());

        let vod = serde_json::json!({
            "playabilityStatus": {"status": "OK"},
            "videoDetails": {"isLiveContent": false}
        });
        assert!(!player_is_live(&vod, false).unwrap());
    }

    #[test]
    fn ok_without_conclusive_signal_is_retryable_unknown() {
        for player in [
            serde_json::json!({
                "playabilityStatus": {"status": "OK"},
                "videoDetails": {}
            }),
            serde_json::json!({
                "playabilityStatus": {"status": "OK"},
                "microformat": {"playerMicroformatRenderer": {"liveBroadcastDetails": {
                    "endTimestamp": "not-a-time"
                }}}
            }),
            serde_json::json!({
                "playabilityStatus": {"status": "OK"},
                "videoDetails": {"isLiveContent": true}
            }),
            serde_json::json!({
                "playabilityStatus": {"status": "OK"},
                "streamingData": {
                    "hlsManifestUrl": "https://manifest.googlevideo.com/live.m3u8"
                }
            }),
        ] {
            assert_unknown_live_status(&player, false);
        }
    }

    #[test]
    fn direct_video_unknown_non_ok_is_retryable_unknown() {
        let error_player = serde_json::json!({
            "playabilityStatus": {"status": "ERROR", "reason": "Video unavailable"},
            "videoDetails": {"isLive": false, "isLiveContent": false}
        });
        assert_unknown_live_status(&error_player, false);

        let missing_status = serde_json::json!({
            "videoDetails": {}
        });
        assert_unknown_live_status(&missing_status, false);
    }

    #[test]
    fn non_ok_explicit_live_and_channel_errors_keep_priority() {
        let playback = serde_json::json!({
            "playabilityStatus": {"status": "ERROR"},
            "videoDetails": {"isLive": true}
        });
        let error = player_is_live(&playback, false).unwrap_err();
        assert_eq!(error.code, "youtube_playback_unavailable");
        assert!(error.retryable);

        let channel = serde_json::json!({
            "playabilityStatus": {"status": "ERROR"},
            "videoDetails": {"isLive": false}
        });
        assert_eq!(
            player_is_live(&channel, true).unwrap_err().code,
            "youtube_channel_unavailable"
        );
    }

    #[test]
    fn refusal_precedes_offline_and_explicit_live() {
        let player = serde_json::json!({
            "playabilityStatus": {
                "status": "LIVE_STREAM_OFFLINE",
                "reason": "Sign in to confirm you're not a bot"
            },
            "videoDetails": {"isLive": true}
        });
        assert_eq!(
            player_is_live(&player, false).unwrap_err().code,
            "youtube_bot_check"
        );
    }

    #[test]
    fn distinguishes_chinese_bot_check_from_generic_login_requirement() {
        for (reason, expected) in [
            ("请登录，以便我们确认你不是聊天机器人", "youtube_bot_check"),
            ("请登录后观看此视频", "youtube_login_required"),
        ] {
            let player = serde_json::json!({
                "playabilityStatus": {"status": "LOGIN_REQUIRED", "reason": reason}
            });
            assert_eq!(player_is_live(&player, false).unwrap_err().code, expected);
        }
    }

    #[test]
    fn detail_keeps_stable_channel_and_current_video_with_start_time() {
        let site = YoutubeSite::new(
            reqwest::Client::new(),
            rlive_settings::proxy::ProxyRoute::Direct,
        );
        let player = serde_json::json!({
            "playabilityStatus": {"status": "OK"},
            "streamingData": {"hlsManifestUrl": "https://manifest.googlevideo.com/api/manifest/hls_variant/test"},
            "microformat": {"playerMicroformatRenderer": {"liveBroadcastDetails": {
                "startTimestamp": "2024-07-03T09:46:40Z"
            }}},
            "videoDetails": {
                "videoId": "abcdefghijk",
                "channelId": "UC1234567890123456789012",
                "isLive": true,
                "title": "直播标题",
                "author": "频道",
                "viewCount": "2245000",
                "shortDescription": "简介"
            }
        });
        let detail = site
            .metadata(
                &player,
                "abcdefghijk",
                true,
                "https://yt3.ggpht.com/avatar=s176".to_owned(),
            )
            .expect("detail");
        assert_eq!(detail.room_id, "channel/UC1234567890123456789012");
        assert_eq!(detail.raw["video_id"], "abcdefghijk");
        assert_eq!(
            detail.raw["hls_manifest"],
            "https://manifest.googlevideo.com/api/manifest/hls_variant/test"
        );
        assert_eq!(detail.online, 0);
        assert_eq!(detail.live_started_at, Some(1_720_000_000_000));
        assert_eq!(detail.user_avatar, "https://yt3.ggpht.com/avatar=s176");
    }
}
