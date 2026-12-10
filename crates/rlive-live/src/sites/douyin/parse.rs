//! 抖音公开页面与接口的纯解析。
//!
//! 这里只处理已取得的 JSON/HTML，不发起网络请求，也不读取账号、Cookie、
//! 签名或弹幕状态。旧宿主与共享匿名站点共用这些实现。

use percent_encoding::percent_decode_str;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::models::live::{
    LiveRoomDetail, LiveRoomItem, LiveRoomStatus, RoomListPage, SiteId, parse_live_started_at,
};
use crate::sites::json::json_i64;

pub const MAX_WEB_RID_LENGTH: usize = 16;

pub fn parse_render_data_web_id(html: &str) -> Option<String> {
    const MARKER: &str = r#"<script id="RENDER_DATA" type="application/json">"#;
    let (_, body) = html.split_once(MARKER)?;
    let (encoded, _) = body.split_once("</script>")?;
    let value: Value =
        serde_json::from_str(&percent_decode_str(encoded).decode_utf8_lossy()).ok()?;
    match value.pointer("/app/odin/user_unique_id")? {
        Value::String(id) if !id.is_empty() => Some(id.clone()),
        Value::Number(id) => Some(id.to_string()),
        _ => None,
    }
}

fn parse_err(message: impl Into<String>) -> AppError {
    AppError::new("douyin_parse_error", message).with_site("douyin")
}

pub fn numeric_id<'a>(value: &'a str, label: &str) -> AppResult<&'a str> {
    if value.is_empty() || value.len() > 32 || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(
            AppError::new("douyin_invalid_id", format!("无效的抖音{label}")).with_site("douyin"),
        );
    }
    Ok(value)
}

pub fn normalize_room_id(room_id: &str) -> AppResult<String> {
    let room_id = room_id.trim();
    let room_id = room_id
        .strip_prefix("https://live.douyin.com/")
        .or_else(|| room_id.strip_prefix("http://live.douyin.com/"))
        .unwrap_or(room_id);
    let room_id = room_id
        .split(['?', '#', '/'])
        .next()
        .unwrap_or_default()
        .trim();
    Ok(numeric_id(room_id, "房间号")?.to_string())
}

/// 只有首屏的短数字公开房间号或 `live.douyin.com/{room_id}` 才启用精确查询。
pub fn search_exact_web_rid(keyword: &str, page: u32) -> Option<String> {
    if page > 1 {
        return None;
    }
    let value = keyword.trim();
    let candidate = if let Some(rest) = value
        .strip_prefix("https://live.douyin.com/")
        .or_else(|| value.strip_prefix("http://live.douyin.com/"))
    {
        // 只接受直接指向房间号的链接；附带 query 或 fragment 时，
        // 路径仍必须恰好是一段数字。
        let path = rest.split(['?', '#']).next().unwrap_or_default();
        if path.contains('/') || path.is_empty() {
            return None;
        }
        path
    } else {
        if value.contains(['?', '#', '/', ':']) {
            return None;
        }
        value
    }
    .trim();
    (candidate.len() <= MAX_WEB_RID_LENGTH
        && !candidate.is_empty()
        && candidate.bytes().any(|byte| byte != b'0')
        && candidate.bytes().all(|byte| byte.is_ascii_digit()))
    .then(|| candidate.to_owned())
}

pub fn matches_requested_web_rid(reported_id: &str, requested_web_rid: &str) -> bool {
    let reported_id = reported_id.trim();
    reported_id.is_empty()
        || reported_id == requested_web_rid
        || (reported_id.len() > MAX_WEB_RID_LENGTH
            && reported_id.len() <= 32
            && reported_id.bytes().all(|byte| byte.is_ascii_digit())
            && reported_id.bytes().any(|byte| byte != b'0'))
}

pub fn exact_room_item(detail: LiveRoomDetail, requested_web_rid: &str) -> Option<LiveRoomItem> {
    if !matches_requested_web_rid(&detail.room_id, requested_web_rid) {
        return None;
    }
    if detail.user_name.trim().is_empty() && detail.title.trim().is_empty() {
        return None;
    }
    Some(LiveRoomItem {
        site_id: SiteId::Douyin,
        room_id: requested_web_rid.to_owned(),
        title: detail.title,
        cover: detail.cover,
        user_name: detail.user_name,
        online: detail.online,
        live_status: Some(detail.status),
    })
}

pub fn json_str(value: &Value) -> String {
    match value {
        Value::String(value) => value.trim().to_string(),
        Value::Number(value) => value.to_string(),
        Value::Bool(value) => value.to_string(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

pub fn first_non_empty(values: impl IntoIterator<Item = String>) -> String {
    values
        .into_iter()
        .find(|value| !value.trim().is_empty())
        .unwrap_or_default()
}

pub fn first_image_url(value: &Value) -> String {
    match value {
        Value::String(value) => normalize_image_url(value),
        Value::Array(values) => values
            .iter()
            .map(first_image_url)
            .find(|value| !value.is_empty())
            .unwrap_or_default(),
        Value::Object(object) => {
            for key in [
                "url_list",
                "url",
                "uri",
                "icon",
                "icons",
                "cover",
                "background",
                "avatar_thumb",
                "image",
                "image_url",
                "static_icon",
            ] {
                if let Some(candidate) = object.get(key) {
                    let url = first_image_url(candidate);
                    if !url.is_empty() {
                        return url;
                    }
                }
            }
            String::new()
        }
        _ => String::new(),
    }
}

fn normalize_image_url(value: &str) -> String {
    let value = value.trim();
    let normalized = match value.strip_prefix("//") {
        Some(rest) => format!("https://{rest}"),
        None => value.to_string(),
    };
    if is_http_url(&normalized) {
        normalized
    } else {
        String::new()
    }
}

fn is_http_url(value: &str) -> bool {
    value.starts_with("https://") || value.starts_with("http://")
}

pub fn decode_embedded_json_value(source: &str, opening: char) -> AppResult<String> {
    let closing = match opening {
        '{' => '}',
        '[' => ']',
        _ => {
            return Err(
                AppError::new("douyin_parse_error", "unsupported embedded JSON delimiter")
                    .with_site("douyin"),
            );
        }
    };

    let mut output = String::new();
    let mut chars = source.chars();
    let mut depth = 0i32;
    let mut in_string = false;
    let mut json_escape = false;

    while let Some(character) = chars.next() {
        let decoded = if character == '\\' {
            let escaped = chars.next().ok_or_else(|| {
                AppError::new("douyin_parse_error", "truncated embedded JSON escape")
                    .with_site("douyin")
            })?;
            match escaped {
                '"' => '"',
                '\\' => '\\',
                '/' => '/',
                'b' => '\u{0008}',
                'f' => '\u{000C}',
                'n' => '\n',
                'r' => '\r',
                't' => '\t',
                'u' => {
                    let hex = chars.by_ref().take(4).collect::<String>();
                    if hex.len() != 4 {
                        return Err(AppError::new(
                            "douyin_parse_error",
                            "truncated embedded unicode escape",
                        )
                        .with_site("douyin"));
                    }
                    let code = u32::from_str_radix(&hex, 16).map_err(|_| {
                        AppError::new("douyin_parse_error", "invalid embedded unicode escape")
                            .with_site("douyin")
                    })?;
                    if let Some(character) = char::from_u32(code) {
                        character
                    } else {
                        output.push_str("\\u");
                        output.push_str(&hex);
                        continue;
                    }
                }
                other => other,
            }
        } else {
            character
        };

        output.push(decoded);
        if in_string {
            if json_escape {
                json_escape = false;
            } else if decoded == '\\' {
                json_escape = true;
            } else if decoded == '"' {
                in_string = false;
            }
            continue;
        }

        if decoded == '"' {
            in_string = true;
        } else if decoded == opening {
            depth += 1;
        } else if decoded == closing {
            depth -= 1;
            if depth == 0 {
                return Ok(output);
            }
        }
    }

    Err(AppError::new("douyin_parse_error", "embedded JSON is not balanced").with_site("douyin"))
}

pub fn extract_embedded_json(source: &str, key: &str, opening: char) -> AppResult<String> {
    for (index, _) in source.match_indices(key) {
        let tail = &source[index + key.len()..];
        let Some(start) = tail.find(opening) else {
            continue;
        };
        if start > 96 {
            continue;
        }
        if let Ok(value) = decode_embedded_json_value(&tail[start..], opening) {
            return Ok(value);
        }
    }
    Err(AppError::new(
        "douyin_parse_error",
        format!("Douyin SSR payload missing {key}"),
    )
    .with_site("douyin"))
}

pub fn parse_ssr_rooms(html: &str) -> AppResult<RoomListPage> {
    let raw = extract_embedded_json(html, "roomsData", '{')?;
    let value: Value = serde_json::from_str(&raw)
        .map_err(|error| parse_err(format!("房间列表 SSR JSON 解析失败: {error}")))?;
    parse_room_list_data(&value)
}

fn parse_room_list_data(value: &Value) -> AppResult<RoomListPage> {
    let data = value
        .get("data")
        .and_then(Value::as_array)
        .ok_or_else(|| parse_err("抖音房间列表缺少 data 数组"))?;
    let items = data
        .iter()
        .filter_map(|item| room_item_from_value(item.get("room").unwrap_or(item)))
        .collect::<Vec<_>>();
    Ok(RoomListPage {
        has_more: false,
        items,
    })
}

pub fn room_item_from_value(room: &Value) -> Option<LiveRoomItem> {
    let owner = room.get("owner").unwrap_or(&Value::Null);
    let room_id = first_non_empty([
        json_str(owner.get("web_rid").unwrap_or(&Value::Null)),
        json_str(room.get("web_rid").unwrap_or(&Value::Null)),
        json_str(room.get("id_str").unwrap_or(&Value::Null)),
        json_str(room.get("id").unwrap_or(&Value::Null)),
    ]);
    if room_id.is_empty() {
        return None;
    }
    Some(LiveRoomItem {
        site_id: SiteId::Douyin,
        room_id,
        title: json_str(room.get("title").unwrap_or(&Value::Null)),
        cover: first_image_url(room.get("cover").unwrap_or(&Value::Null)),
        user_name: first_non_empty([
            json_str(owner.get("nickname").unwrap_or(&Value::Null)),
            json_str(room.pointer("/user/nickname").unwrap_or(&Value::Null)),
        ]),
        online: first_non_empty_i64([
            room.pointer("/room_view_stats/display_value"),
            room.pointer("/stats/total_user"),
            room.get("user_count"),
            room.get("user_count_str"),
        ]),
        live_status: None,
    })
}

fn first_non_empty_i64<'a>(values: impl IntoIterator<Item = Option<&'a Value>>) -> i64 {
    values
        .into_iter()
        .flatten()
        .map(json_i64)
        .find(|value| *value != 0)
        .unwrap_or(0)
}

pub fn parse_reflow_room_detail(
    root: &Value,
    requested_room_id: &str,
) -> AppResult<LiveRoomDetail> {
    let data = root
        .get("data")
        .ok_or_else(|| parse_err("抖音 reflow 接口缺少 data"))?;
    let room = data
        .get("room")
        .ok_or_else(|| parse_err("抖音 reflow 接口未返回房间数据"))?;
    parse_room_detail(room, data.get("user"), requested_room_id)
}

pub fn parse_reflow_room_live_status(root: &Value) -> AppResult<LiveRoomStatus> {
    let data = root
        .get("data")
        .ok_or_else(|| parse_err("抖音 reflow 接口缺少 data"))?;
    let room = data
        .get("room")
        .ok_or_else(|| parse_err("抖音 reflow 接口未返回房间数据"))?;
    parse_room_live_status(room)
}

pub fn parse_room_live_status_html(html: &str) -> AppResult<LiveRoomStatus> {
    for (index, _) in html.match_indices("roomInfo") {
        let tail = &html[index + "roomInfo".len()..];
        let Some(start) = tail.find('{') else {
            continue;
        };
        if start > 96 {
            continue;
        }
        let Ok(raw) = decode_embedded_json_value(&tail[start..], '{') else {
            continue;
        };
        let Ok(info) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        if let Some(room) = info.get("room") {
            return parse_room_live_status(room);
        }
    }
    Err(parse_err(
        "抖音直播页未包含可用房间状态，可能已下播或页面结构发生变化",
    ))
}

fn parse_room_live_status(room: &Value) -> AppResult<LiveRoomStatus> {
    if !room.is_object() {
        return Err(parse_err("抖音房间状态数据格式异常"));
    }
    let status = json_i64(
        room.get("status")
            .or_else(|| room.get("live_status"))
            .or_else(|| room.get("room_status"))
            .unwrap_or(&Value::Null),
    ) == 2;
    Ok(LiveRoomStatus {
        status,
        live_started_at: status
            .then(|| {
                parse_live_started_at(
                    room.get("live_start_time")
                        .or_else(|| room.get("start_time"))
                        .or_else(|| room.get("room_start_time")),
                )
            })
            .flatten(),
    })
}

pub fn parse_room_detail_html(html: &str, requested_web_rid: &str) -> AppResult<LiveRoomDetail> {
    for (index, _) in html.match_indices("roomInfo") {
        let tail = &html[index + "roomInfo".len()..];
        let Some(start) = tail.find('{') else {
            continue;
        };
        if start > 96 {
            continue;
        }
        let Ok(raw) = decode_embedded_json_value(&tail[start..], '{') else {
            continue;
        };
        let Ok(info) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        if let Some(room) = info.get("room") {
            return parse_room_detail(room, info.get("anchor"), requested_web_rid);
        }
    }
    Err(parse_err(
        "抖音直播页未包含可用房间数据，可能已下播或页面结构发生变化",
    ))
}

fn parse_room_detail(
    room: &Value,
    fallback_user: Option<&Value>,
    requested_id: &str,
) -> AppResult<LiveRoomDetail> {
    if !room.is_object() {
        return Err(parse_err("抖音房间数据格式异常"));
    }
    let owner = room.get("owner").unwrap_or(&Value::Null);
    let fallback_user = fallback_user.unwrap_or(&Value::Null);
    let room_id = first_non_empty([
        json_str(owner.get("web_rid").unwrap_or(&Value::Null)),
        json_str(room.get("web_rid").unwrap_or(&Value::Null)),
        requested_id.to_string(),
    ]);
    let actual_room_id = first_non_empty([
        json_str(room.get("id_str").unwrap_or(&Value::Null)),
        json_str(room.get("id").unwrap_or(&Value::Null)),
        requested_id.to_string(),
    ]);
    let owner_name = first_non_empty([
        json_str(owner.get("nickname").unwrap_or(&Value::Null)),
        json_str(fallback_user.get("nickname").unwrap_or(&Value::Null)),
    ]);
    let avatar = first_non_empty([
        first_image_url(owner.get("avatar_thumb").unwrap_or(&Value::Null)),
        first_image_url(fallback_user.get("avatar_thumb").unwrap_or(&Value::Null)),
    ]);
    let status = json_i64(
        room.get("status")
            .or_else(|| room.get("live_status"))
            .or_else(|| room.get("room_status"))
            .unwrap_or(&Value::Null),
    ) == 2;
    let stream_url = room.get("stream_url").cloned().unwrap_or(Value::Null);

    Ok(LiveRoomDetail {
        site_id: SiteId::Douyin,
        room_id: room_id.clone(),
        title: json_str(room.get("title").unwrap_or(&Value::Null)),
        cover: if status {
            first_image_url(room.get("cover").unwrap_or(&Value::Null))
        } else {
            String::new()
        },
        user_name: owner_name,
        user_avatar: avatar,
        online: if status {
            first_non_empty_i64([
                room.pointer("/room_view_stats/display_value"),
                room.pointer("/stats/total_user"),
                room.get("user_count"),
                room.get("user_count_str"),
            ])
        } else {
            0
        },
        status,
        live_started_at: parse_live_started_at(
            room.get("live_start_time")
                .or_else(|| room.get("start_time"))
                .or_else(|| room.get("room_start_time")),
        ),
        notice: first_non_empty([
            json_str(owner.get("signature").unwrap_or(&Value::Null)),
            json_str(fallback_user.get("signature").unwrap_or(&Value::Null)),
        ]),
        url: format!("https://live.douyin.com/{room_id}"),
        raw: serde_json::json!({
            "room_id": actual_room_id,
            "web_rid": room_id,
            "stream_url": stream_url,
        }),
    })
}

pub fn reflow_room_id(detail: &LiveRoomDetail) -> AppResult<String> {
    let room_id = detail.raw.get("room_id").map(json_str).unwrap_or_default();
    let room_id = numeric_id(&room_id, "内部房间号")?;
    if room_id.len() <= MAX_WEB_RID_LENGTH {
        return Err(parse_err("抖音房间接口未返回内部房间号"));
    }
    Ok(room_id.to_string())
}
