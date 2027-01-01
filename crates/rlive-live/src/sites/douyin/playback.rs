//! 抖音房间播清晰度与线路解析。

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::models::live::{LivePlayQuality, LiveRoomDetail, PlayUrl, PlaybackProtocol};
use crate::sites::json::json_i64;

#[derive(Clone, Copy, PartialEq, Eq)]
enum PlaybackMode {
    Legacy,
    Hls,
}

impl PlaybackMode {
    fn url_key(self) -> &'static str {
        match self {
            Self::Legacy => "urls",
            Self::Hls => "hls_urls",
        }
    }
}

/// 从房间详情提取可播放清晰度。
///
/// 未开播时保持旧的 `douyin_not_live` 错误；其余数据问题保留解析错误语义。
pub fn play_qualities(detail: &LiveRoomDetail) -> AppResult<Vec<LivePlayQuality>> {
    if !detail.status {
        return Err(not_live());
    }
    parse_play_qualities(stream_detail_stream_url(detail))
}

fn stream_detail_stream_url(detail: &LiveRoomDetail) -> &Value {
    detail
        .raw
        .get("stream_url")
        .or_else(|| detail.raw.get("streamUrl"))
        .unwrap_or(&Value::Null)
}

/// 解析一个清晰度下的线路，保持 FLV 优先于 HLS，并沿用旧请求头。
pub fn play_urls(
    detail: &LiveRoomDetail,
    quality: &LivePlayQuality,
    user_agent: &str,
) -> AppResult<Vec<PlayUrl>> {
    let Some(values) = quality.data.get("urls").and_then(Value::as_array) else {
        return Err(parse_err("播放清晰度缺少 URL 数据"));
    };
    play_urls_from_values(detail, values, user_agent, false)
}

/// 解析一个 HLS 画质。来源字段已确认是 HLS，因此无扩展名地址也显式标记协议。
pub fn play_hls_urls(
    detail: &LiveRoomDetail,
    quality: &LivePlayQuality,
    user_agent: &str,
) -> AppResult<Vec<PlayUrl>> {
    let Some(values) = quality.data.get("hls_urls").and_then(Value::as_array) else {
        return Err(parse_err("播放清晰度缺少 HLS URL 数据"));
    };
    play_urls_from_values(detail, values, user_agent, true)
}

impl super::DouyinSite {
    pub fn direct_flv_urls(
        &self,
        detail: &LiveRoomDetail,
        quality: &LivePlayQuality,
    ) -> Vec<PlayUrl> {
        let Some(key) = quality.data.get("sdk_key").and_then(Value::as_str) else {
            return Vec::new();
        };
        let Some(hls) = quality.data.get("hls_urls").and_then(Value::as_array) else {
            return Vec::new();
        };
        if !detail.status || key.is_empty() || key == "hls" || hls.is_empty() {
            return Vec::new();
        }
        let stream = stream_detail_stream_url(detail);
        let (data, qualities) = stream_url_parts(stream);
        let main = &data["data"][key]["main"];
        let level = json_i64(&quality.data["level"]);
        let matches_hls = |urls: &[String]| {
            urls.iter()
                .map(String::as_str)
                .eq(hls.iter().filter_map(Value::as_str))
        };
        let sdk_quality = qualities.iter().any(|item| {
            json_text(&item["sdk_key"]) == key
                && json_i64(&item["level"]) == level
                && json_i64(&item["disable"]) == 0
        });
        let candidates = if sdk_quality {
            resolution_candidates(key, level)
        } else {
            vec![key]
        };
        let resolution = candidates
            .into_iter()
            .find(|name| matches_hls(&urls_for_resolution(stream, name, PlaybackMode::Hls)));
        if resolution.is_none()
            && (!sdk_quality || !matches_hls(&dedupe_urls([main.get("hls"), main.get("hls_url")])))
        {
            return Vec::new();
        }
        let mapped = resolution.and_then(|name| stream.get("flv_pull_url")?.get(name));
        let sdk = main.get("flv").filter(|_| sdk_quality);
        let urls = dedupe_urls([sdk, mapped]);
        let values: Vec<_> = urls.into_iter().map(Value::String).collect();
        play_urls_from_values(detail, &values, super::DEFAULT_USER_AGENT, false)
            .unwrap_or_default()
            .into_iter()
            .filter(|line| {
                matches!(
                    line.protocol,
                    PlaybackProtocol::Flv | PlaybackProtocol::Unknown
                ) && !hls
                    .iter()
                    .any(|url| url.as_str() == Some(line.url.as_str()))
            })
            .map(|line| line.with_protocol(PlaybackProtocol::Flv))
            .collect()
    }
}

fn play_urls_from_values(
    detail: &LiveRoomDetail,
    values: &[Value],
    user_agent: &str,
    explicit_hls: bool,
) -> AppResult<Vec<PlayUrl>> {
    let mut headers = HashMap::new();
    headers.insert("user-agent".into(), user_agent.to_owned());
    headers.insert(
        "referer".into(),
        format!("https://live.douyin.com/{}", detail.room_id),
    );

    let mut urls = Vec::new();
    for (index, value) in values.iter().enumerate() {
        let url = json_text(value);
        if !is_http_url(&url) || urls.iter().any(|item: &PlayUrl| item.url == url) {
            continue;
        }
        let play_url = PlayUrl::inferred(
            format!("douyin:{}", index + 1),
            format!("线路{}", index + 1),
            index as u32,
            url,
            headers.clone(),
        );
        urls.push(if explicit_hls {
            play_url.with_protocol(PlaybackProtocol::Hls)
        } else {
            play_url
        });
    }
    if urls.is_empty() {
        return Err(api_err("抖音播放地址为空或已失效，请刷新直播间后重试"));
    }
    Ok(urls)
}

/// 房间详情是否含有至少一个可解析的播放清晰度。
pub fn has_playable_stream(detail: &LiveRoomDetail) -> bool {
    detail
        .raw
        .get("stream_url")
        .or_else(|| detail.raw.get("streamUrl"))
        .is_some_and(|stream_url| parse_play_qualities(stream_url).is_ok())
}

/// 房间详情是否含有至少一个原生可播放的 HLS 清晰度。
pub fn has_hls_stream(detail: &LiveRoomDetail) -> bool {
    hls_play_qualities(detail).is_ok_and(|qualities| !qualities.is_empty())
}

/// 从房间详情提取 HLS 清晰度。
///
/// 与 [`play_qualities`] 保留相同的画质名称和等级，但只接受明确来自 HLS
/// 字段的地址。没有 HLS 时返回空列表，让调用方保留房间元数据并展示无流状态。
pub fn hls_play_qualities(detail: &LiveRoomDetail) -> AppResult<Vec<LivePlayQuality>> {
    if !detail.status {
        return Err(not_live());
    }
    parse_play_qualities_mode(stream_detail_stream_url(detail), PlaybackMode::Hls)
}

pub fn parse_play_qualities(stream_url: &Value) -> AppResult<Vec<LivePlayQuality>> {
    parse_play_qualities_mode(stream_url, PlaybackMode::Legacy)
}

fn parse_play_qualities_mode(
    stream_url: &Value,
    mode: PlaybackMode,
) -> AppResult<Vec<LivePlayQuality>> {
    if !stream_url.is_object() {
        return match mode {
            PlaybackMode::Legacy => Err(parse_err("抖音房间未提供直播流数据")),
            PlaybackMode::Hls => Ok(Vec::new()),
        };
    }
    let (stream_data, qualities) = stream_url_parts(stream_url);

    let mut result = Vec::new();
    for quality in qualities {
        if json_i64(quality.get("disable").unwrap_or(&Value::Null)) != 0 {
            continue;
        }
        let key = json_text(quality.get("sdk_key").unwrap_or(&Value::Null));
        let level = json_i64(quality.get("level").unwrap_or(&Value::Null));
        let urls = urls_for_sdk_key(stream_url, &stream_data, &key, level, mode);
        if urls.is_empty() {
            continue;
        }
        let name = json_text(quality.get("name").unwrap_or(&Value::Null));
        result.push((
            level,
            quality_from_urls(
                if name.is_empty() {
                    quality_name(&key)
                } else {
                    name
                },
                key,
                level,
                urls,
                mode,
            ),
        ));
    }

    if result.is_empty() {
        result = fallback_qualities(stream_url, mode);
    }
    if result.is_empty()
        && mode == PlaybackMode::Hls
        && let Some(quality) = scalar_hls_quality(stream_url)
    {
        result.push(quality);
    }
    result.sort_by(|(left, _), (right, _)| right.cmp(left));
    let mut seen_urls = HashSet::new();
    let result = result
        .into_iter()
        .filter_map(|(_, quality)| {
            let signature = quality
                .data
                .get(mode.url_key())
                .and_then(Value::as_array)
                .map(|urls| {
                    urls.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default();
            (signature.is_empty() || seen_urls.insert(signature)).then_some(quality)
        })
        .collect::<Vec<_>>();
    if result.is_empty() && mode == PlaybackMode::Legacy {
        return Err(api_err("抖音直播流中未找到可播放的清晰度"));
    }
    Ok(result)
}

fn stream_url_parts(stream_url: &Value) -> (Value, Vec<Value>) {
    let stream_data = stream_url
        .pointer("/live_core_sdk_data/pull_data/stream_data")
        .and_then(Value::as_str)
        .and_then(|data| serde_json::from_str::<Value>(data).ok())
        .unwrap_or(Value::Null);
    let qualities = stream_url
        .pointer("/live_core_sdk_data/pull_data/options/qualities")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    (stream_data, qualities)
}

fn urls_for_sdk_key(
    stream_url: &Value,
    stream_data: &Value,
    key: &str,
    level: i64,
    mode: PlaybackMode,
) -> Vec<String> {
    if key.is_empty() {
        return Vec::new();
    }
    let main = stream_data
        .pointer(&format!("/data/{key}/main"))
        .unwrap_or(&Value::Null);
    let urls = match mode {
        PlaybackMode::Legacy => {
            dedupe_urls([main.get("flv"), main.get("hls"), main.get("hls_url")])
        }
        PlaybackMode::Hls => dedupe_urls([main.get("hls"), main.get("hls_url")]),
    };
    if !urls.is_empty() {
        return urls;
    }
    for candidate in resolution_candidates(key, level) {
        let urls = urls_for_resolution(stream_url, candidate, mode);
        if !urls.is_empty() {
            return urls;
        }
    }
    Vec::new()
}

fn resolution_candidates<'a>(key: &'a str, level: i64) -> Vec<&'a str> {
    let mut candidates = match key {
        "origin" => vec!["FULL_HD1", "ORIGIN"],
        "hd" => vec!["HD1", "HD"],
        "sd" => vec!["SD2", "SD"],
        "ld" => vec!["SD1", "LD"],
        "md" => vec!["MD", "LD"],
        _ => vec![key],
    };
    if candidates.is_empty() && level > 0 {
        candidates.push("HD1");
    }
    candidates
}

fn urls_for_resolution(stream_url: &Value, resolution: &str, mode: PlaybackMode) -> Vec<String> {
    match mode {
        PlaybackMode::Legacy => dedupe_urls([
            stream_url.pointer(&format!("/flv_pull_url/{resolution}")),
            stream_url.pointer(&format!("/hls_pull_url_map/{resolution}")),
            stream_url.pointer(&format!("/hls_pull_url/{resolution}")),
        ]),
        PlaybackMode::Hls => dedupe_urls([
            stream_url.pointer(&format!("/hls_pull_url_map/{resolution}")),
            stream_url.pointer(&format!("/hls_pull_url/{resolution}")),
        ]),
    }
}

fn dedupe_urls<'a>(values: impl IntoIterator<Item = Option<&'a Value>>) -> Vec<String> {
    let mut output = Vec::new();
    for value in values.into_iter().flatten() {
        collect_urls(value, &mut output);
    }
    output
}

fn collect_urls(value: &Value, output: &mut Vec<String>) {
    match value {
        Value::String(value) if is_http_url(value) => {
            if !output.iter().any(|candidate| candidate == value) {
                output.push(value.to_string());
            }
        }
        Value::Array(values) => {
            for value in values {
                collect_urls(value, output);
            }
        }
        Value::Object(values) => {
            for key in ["url", "url_list", "main"] {
                if let Some(value) = values.get(key) {
                    collect_urls(value, output);
                }
            }
        }
        _ => {}
    }
}

fn fallback_qualities(stream_url: &Value, mode: PlaybackMode) -> Vec<(i64, LivePlayQuality)> {
    let mut resolutions = Vec::new();
    match mode {
        PlaybackMode::Legacy => {
            resolutions.extend(
                stream_url
                    .get("flv_pull_url")
                    .and_then(Value::as_object)
                    .map(|values| values.keys().cloned().collect::<Vec<_>>())
                    .unwrap_or_default(),
            );
            if resolutions.is_empty() {
                resolutions.extend(
                    stream_url
                        .get("hls_pull_url_map")
                        .and_then(Value::as_object)
                        .map(|values| values.keys().cloned().collect::<Vec<_>>())
                        .unwrap_or_default(),
                );
            }
        }
        PlaybackMode::Hls => {
            for field in ["hls_pull_url_map", "hls_pull_url"] {
                if let Some(values) = stream_url.get(field).and_then(Value::as_object) {
                    for resolution in values.keys() {
                        if !resolutions.iter().any(|existing| existing == resolution) {
                            resolutions.push(resolution.clone());
                        }
                    }
                }
            }
        }
    }
    resolutions
        .into_iter()
        .filter_map(|resolution| {
            let urls = urls_for_resolution(stream_url, &resolution, mode);
            if urls.is_empty() {
                return None;
            }
            let level = resolution_rank(&resolution);
            Some((
                level,
                quality_from_urls(quality_name(&resolution), resolution, level, urls, mode),
            ))
        })
        .collect()
}

fn scalar_hls_quality(stream_url: &Value) -> Option<(i64, LivePlayQuality)> {
    let url = stream_url
        .get("hls_pull_url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|url| is_http_url(url))?;
    Some((
        0,
        quality_from_urls(
            "默认".into(),
            "hls".into(),
            0,
            vec![url.to_owned()],
            PlaybackMode::Hls,
        ),
    ))
}

fn quality_from_urls(
    name: String,
    key: String,
    level: i64,
    urls: Vec<String>,
    mode: PlaybackMode,
) -> LivePlayQuality {
    let mut data = serde_json::Map::new();
    data.insert(
        mode.url_key().into(),
        Value::Array(urls.into_iter().map(Value::String).collect()),
    );
    data.insert("level".into(), Value::from(level));
    data.insert("sdk_key".into(), Value::String(key));
    LivePlayQuality {
        quality: name,
        data: Value::Object(data),
    }
}

fn resolution_rank(value: &str) -> i64 {
    let value = value.to_ascii_uppercase();
    if value.contains("FULL") || value.contains("ORIGIN") {
        100
    } else if value.starts_with("HD") {
        80
    } else if value == "SD2" || value == "SD" {
        60
    } else if value == "SD1" || value == "LD" {
        40
    } else if value == "MD" {
        20
    } else {
        0
    }
}

fn quality_name(value: &str) -> String {
    let value = value.to_ascii_lowercase();
    if value.contains("origin") || value.contains("full") {
        "原画".into()
    } else if value.starts_with("hd") {
        "高清".into()
    } else if value == "sd" || value == "sd2" {
        "标清".into()
    } else if value == "ld" || value == "sd1" || value == "md" {
        "流畅".into()
    } else if value == "ao" {
        "纯音频".into()
    } else {
        value
    }
}

fn json_text(value: &Value) -> String {
    match value {
        Value::String(value) => value.trim().to_string(),
        Value::Number(value) => value.to_string(),
        Value::Bool(value) => value.to_string(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn is_http_url(value: &str) -> bool {
    value.starts_with("https://") || value.starts_with("http://")
}

fn not_live() -> AppError {
    AppError::new(
        "douyin_not_live",
        "该抖音直播间当前未开播，无法获取播放地址",
    )
    .with_site("douyin")
}

fn parse_err(message: impl Into<String>) -> AppError {
    AppError::new("douyin_parse_error", message).with_site("douyin")
}

fn api_err(message: impl Into<String>) -> AppError {
    AppError::new("douyin_api_error", message)
        .with_site("douyin")
        .retryable()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::live::{PlaybackProtocol, SiteId};

    fn stream_url(qualities: Value, stream_data: Value) -> Value {
        serde_json::json!({
            "live_core_sdk_data": {
                "pull_data": {
                    "stream_data": stream_data.to_string(),
                    "options": {"qualities": qualities}
                }
            }
        })
    }

    fn detail(stream_url: Value) -> LiveRoomDetail {
        LiveRoomDetail {
            site_id: SiteId::Douyin,
            room_id: "522864404974".into(),
            title: "测试直播".into(),
            cover: String::new(),
            user_name: "主播".into(),
            user_avatar: String::new(),
            online: 42,
            status: true,
            live_started_at: None,
            notice: String::new(),
            url: String::new(),
            raw: serde_json::json!({ "stream_url": stream_url }),
        }
    }

    #[test]
    fn sdk_qualities_keep_level_order_and_flv_before_hls() {
        let stream = stream_url(
            serde_json::json!([
                {"name": "流畅", "sdk_key": "ld", "level": 1},
                {"name": "蓝光", "sdk_key": "origin", "level": 4}
            ]),
            serde_json::json!({
                "data": {
                    "origin": {"main": {
                        "flv": "https://cdn.example/origin.flv",
                        "hls": "https://cdn.example/origin.m3u8"
                    }},
                    "ld": {"main": {
                        "flv": "https://cdn.example/ld.flv",
                        "hls": "https://cdn.example/ld.m3u8"
                    }}
                }
            }),
        );
        let detail = detail(stream);

        let qualities = play_qualities(&detail).expect("qualities");
        assert_eq!(
            qualities
                .iter()
                .map(|quality| quality.quality.as_str())
                .collect::<Vec<_>>(),
            ["蓝光", "流畅"]
        );

        let urls = play_urls(&detail, &qualities[0], "test-agent").expect("urls");
        assert_eq!(urls[0].url, "https://cdn.example/origin.flv");
        assert_eq!(urls[1].url, "https://cdn.example/origin.m3u8");
        assert_eq!(urls[0].protocol, PlaybackProtocol::Flv);
        assert_eq!(urls[1].protocol, PlaybackProtocol::Hls);
        assert_eq!(urls[0].headers.get("user-agent").unwrap(), "test-agent");
        assert_eq!(
            urls[0].headers.get("referer").unwrap(),
            "https://live.douyin.com/522864404974"
        );
    }

    #[test]
    fn hls_only_sdk_stream_uses_hls_protocol() {
        let stream = stream_url(
            serde_json::json!([{"name": "原画", "sdk_key": "origin", "level": 4}]),
            serde_json::json!({
                "data": {
                    "origin": {"main": {"hls": "https://cdn.example/origin.m3u8"}}
                }
            }),
        );
        let detail = detail(stream);

        let qualities = play_qualities(&detail).expect("HLS qualities");
        let urls = play_urls(&detail, &qualities[0], "test-agent").expect("HLS urls");
        assert_eq!(urls.len(), 1);
        assert_eq!(urls[0].protocol, PlaybackProtocol::Hls);
    }

    #[test]
    fn flv_only_sdk_stream_uses_flv_protocol() {
        let stream = stream_url(
            serde_json::json!([{"name": "原画", "sdk_key": "origin", "level": 4}]),
            serde_json::json!({
                "data": {
                    "origin": {"main": {"flv": "https://cdn.example/origin.flv"}}
                }
            }),
        );
        let detail = detail(stream);

        let qualities = play_qualities(&detail).expect("FLV qualities");
        let urls = play_urls(&detail, &qualities[0], "test-agent").expect("FLV urls");
        assert_eq!(urls.len(), 1);
        assert_eq!(urls[0].protocol, PlaybackProtocol::Flv);
    }

    #[test]
    fn fallback_resolution_maps_support_hls_and_flv_sources() {
        let flv = parse_play_qualities(&serde_json::json!({
            "flv_pull_url": {"FULL_HD1": "https://cdn.example/full.flv"}
        }))
        .expect("FLV fallback");
        assert_eq!(flv[0].quality, "原画");
        assert_eq!(
            flv[0].data.pointer("/urls/0").and_then(Value::as_str),
            Some("https://cdn.example/full.flv")
        );

        let hls = parse_play_qualities(&serde_json::json!({
            "hls_pull_url_map": {"HD1": "https://cdn.example/hd.m3u8"}
        }))
        .expect("HLS fallback");
        assert_eq!(hls[0].quality, "高清");
        assert_eq!(
            hls[0].data.pointer("/urls/0").and_then(Value::as_str),
            Some("https://cdn.example/hd.m3u8")
        );
    }

    #[test]
    fn sdk_quality_falls_back_to_a_single_hls_pull_url_map() {
        let stream = stream_url(
            serde_json::json!([{"name": "原画", "sdk_key": "origin", "level": 4}]),
            serde_json::json!({"data": {}}),
        );
        let mut stream = stream;
        stream["hls_pull_url"] =
            serde_json::json!({"FULL_HD1": "https://cdn.example/single-hls.m3u8"});
        let detail = detail(stream);

        let qualities = play_qualities(&detail).expect("single HLS fallback");
        let urls = play_urls(&detail, &qualities[0], "test-agent").expect("single HLS url");
        assert_eq!(urls[0].url, "https://cdn.example/single-hls.m3u8");
        assert_eq!(urls[0].protocol, PlaybackProtocol::Hls);
    }

    #[test]
    fn one_hls_url_is_not_fabricated_into_multiple_qualities() {
        let mut stream = stream_url(
            serde_json::json!([
                {"name": "流畅", "sdk_key": "ld", "level": 1},
                {"name": "标清", "sdk_key": "md", "level": 2}
            ]),
            serde_json::json!({"data": {}}),
        );
        stream["hls_pull_url"] = serde_json::json!({"LD": "https://cdn.example/only.m3u8"});
        let detail = detail(stream);

        let qualities = play_qualities(&detail).expect("single quality");
        assert_eq!(qualities.len(), 1);
        assert_eq!(qualities[0].quality, "标清");
    }

    #[test]
    fn four_qualities_with_distinct_hls_urls_remain_four() {
        let stream = stream_url(
            serde_json::json!([
                {"name": "流畅", "sdk_key": "ld", "level": 1},
                {"name": "标清", "sdk_key": "sd", "level": 2},
                {"name": "高清", "sdk_key": "hd", "level": 3},
                {"name": "原画", "sdk_key": "origin", "level": 4}
            ]),
            serde_json::json!({
                "data": {
                    "origin": {"main": {"hls": "https://cdn.example/origin.m3u8"}},
                    "hd": {"main": {"hls": "https://cdn.example/hd.m3u8"}},
                    "sd": {"main": {"hls": "https://cdn.example/sd.m3u8"}},
                    "ld": {"main": {"hls": "https://cdn.example/ld.m3u8"}}
                }
            }),
        );
        let detail = detail(stream);

        let qualities = play_qualities(&detail).expect("four HLS qualities");
        assert_eq!(
            qualities
                .iter()
                .map(|quality| quality.quality.as_str())
                .collect::<Vec<_>>(),
            ["原画", "高清", "标清", "流畅"]
        );
    }

    #[test]
    fn trims_sdk_key_name_and_quality_url_whitespace() {
        let stream = stream_url(
            serde_json::json!([{"name": " 蓝光 ", "sdk_key": " origin ", "level": 4}]),
            serde_json::json!({
                "data": {
                    "origin": {"main": {"flv": "https://cdn.example/origin.flv"}}
                }
            }),
        );
        let detail = detail(stream);

        let qualities = play_qualities(&detail).expect("trimmed quality");
        assert_eq!(qualities[0].quality, "蓝光");
        assert_eq!(
            qualities[0]
                .data
                .pointer("/sdk_key")
                .and_then(Value::as_str),
            Some("origin")
        );

        let padded_urls = LivePlayQuality {
            quality: qualities[0].quality.clone(),
            data: serde_json::json!({
                "urls": ["  https://cdn.example/padded.m3u8  "],
                "level": 4,
                "sdk_key": "origin"
            }),
        };
        let urls = play_urls(&detail, &padded_urls, "test-agent").expect("trimmed url");
        assert_eq!(urls[0].url, "https://cdn.example/padded.m3u8");
        assert_eq!(urls[0].protocol, PlaybackProtocol::Hls);
    }

    #[test]
    fn hls_qualities_fall_back_to_pull_urls_when_sdk_has_only_flv() {
        for field in ["hls_pull_url_map", "hls_pull_url"] {
            let mut stream = stream_url(
                serde_json::json!([{"name": "原画", "sdk_key": "origin", "level": 4}]),
                serde_json::json!({
                    "data": {
                        "origin": {"main": {"flv": "https://cdn.example/origin.flv"}}
                    }
                }),
            );
            stream[field] = serde_json::json!({"FULL_HD1": "https://cdn.example/origin.m3u8"});
            let detail = detail(stream);

            let qualities = hls_play_qualities(&detail).expect("HLS qualities");
            assert_eq!(qualities.len(), 1, "{field}");
            assert_eq!(qualities[0].quality, "原画");
            assert!(qualities[0].data.get("urls").is_none());
            let urls = play_hls_urls(&detail, &qualities[0], "test-agent").expect("HLS urls");
            assert_eq!(urls[0].url, "https://cdn.example/origin.m3u8");
            assert_eq!(urls[0].protocol, PlaybackProtocol::Hls);

            let legacy = play_qualities(&detail).expect("legacy qualities");
            assert!(legacy[0].data.get("hls_urls").is_none());
            let legacy_urls = play_urls(&detail, &legacy[0], "test-agent").expect("legacy urls");
            assert_eq!(legacy_urls[0].url, "https://cdn.example/origin.flv");
            assert_eq!(legacy_urls[0].protocol, PlaybackProtocol::Flv);
        }
    }

    #[test]
    fn hls_qualities_mark_extensionless_sdk_hls_explicitly() {
        let stream = stream_url(
            serde_json::json!([{"name": "原画", "sdk_key": "origin", "level": 4}]),
            serde_json::json!({
                "data": {
                    "origin": {"main": {"hls": "https://cdn.example/live/stream?token=1"}}
                }
            }),
        );
        let detail = detail(stream);

        let qualities = hls_play_qualities(&detail).expect("HLS qualities");
        let urls = play_hls_urls(&detail, &qualities[0], "test-agent").expect("HLS urls");
        assert_eq!(
            PlaybackProtocol::infer_from_url(&urls[0].url),
            PlaybackProtocol::Unknown
        );
        assert_eq!(urls[0].protocol, PlaybackProtocol::Hls);
    }

    #[test]
    fn scalar_hls_pull_url_is_one_default_quality() {
        let mut stream = stream_url(
            serde_json::json!([{"name": "原画", "sdk_key": "origin", "level": 4}]),
            serde_json::json!({
                "data": {
                    "origin": {"main": {"flv": "https://cdn.example/origin.flv"}}
                }
            }),
        );
        stream["hls_pull_url"] = "https://cdn.example/scalar.m3u8".into();
        let detail = detail(stream);

        let qualities = hls_play_qualities(&detail).expect("scalar HLS quality");
        assert_eq!(qualities.len(), 1);
        assert_eq!(qualities[0].quality, "默认");
        let urls = play_hls_urls(&detail, &qualities[0], "test-agent").expect("scalar HLS url");
        assert_eq!(urls[0].url, "https://cdn.example/scalar.m3u8");
        assert_eq!(urls[0].protocol, PlaybackProtocol::Hls);
    }

    #[test]
    fn flv_only_room_has_no_hls_qualities() {
        let stream = stream_url(
            serde_json::json!([{"name": "原画", "sdk_key": "origin", "level": 4}]),
            serde_json::json!({
                "data": {
                    "origin": {"main": {"flv": "https://cdn.example/origin.flv"}}
                }
            }),
        );
        let detail = detail(stream);

        assert!(!has_hls_stream(&detail));
        assert!(hls_play_qualities(&detail).expect("no HLS").is_empty());
        assert_eq!(play_qualities(&detail).expect("legacy FLV").len(), 1);
    }

    #[test]
    fn hls_map_survives_a_nonempty_flv_fallback_map() {
        let stream = serde_json::json!({
            "flv_pull_url": {"FULL_HD1": "https://cdn.example/full.flv"},
            "hls_pull_url_map": {"HD1": "https://cdn.example/hd.m3u8"}
        });
        let detail = detail(stream);

        let qualities = hls_play_qualities(&detail).expect("HLS fallback");
        assert_eq!(qualities.len(), 1);
        assert_eq!(qualities[0].quality, "高清");
        let urls = play_hls_urls(&detail, &qualities[0], "test-agent").expect("HLS url");
        assert_eq!(urls[0].url, "https://cdn.example/hd.m3u8");
        assert_eq!(urls[0].protocol, PlaybackProtocol::Hls);
    }

    #[test]
    fn direct_flv_uses_matching_sdk_fields_and_keeps_default_hls_separate() {
        let stream = stream_url(
            serde_json::json!([{"name": "高清", "sdk_key": "hd", "level": 3}]),
            serde_json::json!({"data": {
                "hd": {"main": {"hls": "https://cdn.example/hd", "flv": [
                    "https://cdn.example/hd", "https://cdn.example/hd.m3u8",
                    "https://cdn.example/hd.flv", "https://cdn.example/hd.flv",
                    "https://second.example/stream"
                ]}},
                "origin": {"main": {"flv": "https://cdn.example/origin.flv"}}
            }}),
        );
        let mut room = detail(stream);
        let site = super::super::DouyinSite::new(reqwest::Client::new());
        let mut quality = hls_play_qualities(&room).unwrap().remove(0);
        let urls = site.direct_flv_urls(&room, &quality);
        assert_eq!(urls.len(), 2);
        assert_eq!(urls[0].url, "https://cdn.example/hd.flv");
        assert_eq!(urls[1].url, "https://second.example/stream");
        for line in urls {
            assert_eq!(line.protocol, PlaybackProtocol::Flv);
            assert_eq!(line.headers.len(), 2);
            assert_eq!(
                line.headers["referer"],
                format!("https://live.douyin.com/{}", room.room_id)
            );
        }
        assert_eq!(play_hls_urls(&room, &quality, "agent").unwrap().len(), 1);
        room.status = false;
        assert!(site.direct_flv_urls(&room, &quality).is_empty());
        room.status = true;
        quality.data["hls_urls"][0] = "https://stale.example/hd".into();
        assert!(site.direct_flv_urls(&room, &quality).is_empty());
    }

    #[test]
    fn direct_flv_requires_matching_resolution_and_never_maps_scalar_hls() {
        let site = super::super::DouyinSite::new(reqwest::Client::new());
        let mut room = detail(serde_json::json!({
            "flv_pull_url": {"FULL_HD1": "https://cdn.example/origin.flv"},
            "hls_pull_url_map": {"HD1": "https://cdn.example/hd.m3u8"}
        }));
        let quality = hls_play_qualities(&room).unwrap().remove(0);
        assert!(site.direct_flv_urls(&room, &quality).is_empty());
        room.raw["stream_url"]["flv_pull_url"]["HD1"] = "https://cdn.example/hd.flv".into();
        let urls = site.direct_flv_urls(&room, &quality);
        assert_eq!(urls.len(), 1);
        assert_eq!(urls[0].url, "https://cdn.example/hd.flv");
        room.raw["stream_url"]["hls_pull_url_map"] = Value::Null;
        room.raw["stream_url"]["hls_pull_url"] = "https://cdn.example/hd.m3u8".into();
        let scalar = hls_play_qualities(&room).unwrap().remove(0);
        assert!(site.direct_flv_urls(&room, &scalar).is_empty());
    }

    #[test]
    fn offline_room_keeps_not_live_error_semantics() {
        let mut detail = detail(Value::Null);
        detail.status = false;
        let error = play_qualities(&detail).unwrap_err();
        assert_eq!(error.code, "douyin_not_live");
        assert_eq!(error.site.as_deref(), Some("douyin"));
        assert!(!error.retryable);
    }
}
