use std::collections::HashSet;

use percent_encoding::percent_decode_str;
use rusqlite::{Connection, OptionalExtension, params};

use rlive_live::models::live::{DanmakuEvent, DanmakuKind, SiteId};

use crate::error::{AppError, AppResult};

const MAX_ACCOUNT_NAME_CHARS: usize = 128;
const MAX_ACCOUNT_ID_CHARS: usize = 128;

fn map_db_err(_: rusqlite::Error) -> AppError {
    AppError::new("db_error", "无法读写本机账号，请检查数据库")
}

/// 读取某站点的 cookie。未设置时返回 `None`。
/// 绝不记录完整的 cookie 值。
pub fn get_cookie(conn: &Connection, site_id: &SiteId) -> AppResult<Option<String>> {
    let site = site_id.as_str();
    let mut stmt = conn
        .prepare("SELECT cookie FROM cookies WHERE site_id = ?1")
        .map_err(map_db_err)?;
    let cookie = stmt
        .query_row(params![site], |row| row.get::<_, String>(0))
        .optional()
        .map_err(map_db_err)?;
    Ok(cookie)
}

/// 保存某站点的 cookie（upsert）。空字符串按原样存储；调用方可改为清除。
pub fn set_cookie(conn: &Connection, site_id: &SiteId, cookie: &str) -> AppResult<()> {
    let site = site_id.as_str();
    let now = chrono::Utc::now().timestamp();
    conn.execute(
        "INSERT INTO cookies (site_id, cookie, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(site_id) DO UPDATE SET
           cookie = excluded.cookie,
           updated_at = excluded.updated_at",
        params![site, cookie, now],
    )
    .map_err(map_db_err)?;
    Ok(())
}

/// 删除某站点的 cookie 记录行。
pub fn clear_cookie(conn: &Connection, site_id: &SiteId) -> AppResult<()> {
    let site = site_id.as_str();
    conn.execute("DELETE FROM cookies WHERE site_id = ?1", params![site])
        .map_err(map_db_err)?;
    Ok(())
}

/// 返回某平台浏览器 Cookie 中携带的显示名（若该平台提供）。
/// 这里刻意只接受已知的名称字段，
/// 而不尝试从不透明的会话值中推断身份。
///
/// 结果仅适用于账号设置页的摘要展示，
/// 并不校验该会话当前是否仍被上游平台接受。
pub fn display_name_from_cookie(site_id: &SiteId, cookie: &str) -> Option<String> {
    let name_keys: &[&str] = match site_id {
        // Bilibili 通常需要额外请求个人资料，因为扫码登录回调的 Cookie 不包含
        // 这个可选字段。这里保留它，作为确实包含该字段的浏览器导出的兜底。
        SiteId::Bilibili => &["DedeUserName"],
        SiteId::Douyu => &["acf_username"],
        SiteId::Huya => &["username"],
        // 部分手动导出的抖音 Cookie 会携带其中某个字段；
        // 不要把数字型的登录/会话 token 误当成显示名。
        SiteId::Douyin => &["nickname", "user_name", "username"],
        _ => &[],
    };

    name_keys.iter().find_map(|key| cookie_value(cookie, key))
}

/// 从本机 Cookie 派生只读的弹幕身份信号：平台账号 ID 与可读昵称。
///
/// 不透明的会话 token 不参与匹配；事件携带 ID 时 ID 优先，避免同名用户被误判。
#[derive(Default)]
pub struct DanmakuIdentity {
    user_ids: HashSet<String>,
    user_names: HashSet<String>,
}

impl DanmakuIdentity {
    pub fn from_cookie(site_id: &SiteId, cookie: &str) -> Self {
        let (id_keys, name_keys): (&[&str], &[&str]) = match site_id {
            SiteId::Bilibili => (&["DedeUserID"], &["DedeUserName"]),
            SiteId::Douyu => (&["acf_uid", "uid"], &["acf_username"]),
            SiteId::Huya => (&["yyuid", "udb_uid"], &["udb_n"]),
            // 抖音、AcFun、Twitch 和 YouTube 的会话值不透明，
            // 只接受能明确识别的昵称字段。
            SiteId::Douyin | SiteId::Acfun | SiteId::Twitch | SiteId::Youtube => (&[], &[]),
        };
        const GENERIC_NAME_KEYS: &[&str] =
            &["username", "user_name", "nickname", "nick", "display_name"];

        let mut identity = Self::default();
        for value in cookie_values(cookie, id_keys) {
            if let Some(user_id) = normalize_identity_id(&value) {
                identity.user_ids.insert(user_id);
            }
        }
        for value in cookie_values(cookie, name_keys)
            .into_iter()
            .chain(cookie_values(cookie, GENERIC_NAME_KEYS))
        {
            if let Some(user_name) = normalize_identity_name(&value) {
                identity.user_names.insert(user_name);
            }
        }
        identity
    }

    /// 只把匹配结果写入布尔标记；已经由平台确认的自发消息保持 `true`。
    pub fn mark(&self, event: &mut DanmakuEvent) {
        if self.matches(event) {
            event.is_self = true;
        }
    }

    fn matches(&self, event: &DanmakuEvent) -> bool {
        if matches!(&event.kind, DanmakuKind::System) {
            return false;
        }
        if let Some(user_id) = event.user_id.as_deref().and_then(normalize_identity_id)
            && !self.user_ids.is_empty()
        {
            return self.user_ids.contains(&user_id);
        }
        normalize_identity_name(&event.user)
            .is_some_and(|user_name| self.user_names.contains(&user_name))
    }
}

fn cookie_values(cookie: &str, names: &[&str]) -> Vec<String> {
    if names.is_empty() {
        return Vec::new();
    }
    let cookie = cookie.trim();
    let cookie = cookie
        .strip_prefix("Cookie:")
        .or_else(|| cookie.strip_prefix("cookie:"))
        .unwrap_or(cookie);

    cookie
        .split(';')
        .filter_map(|pair| pair.trim().split_once('='))
        .filter(|(name, _)| {
            names
                .iter()
                .any(|expected| name.trim().eq_ignore_ascii_case(expected))
        })
        .filter_map(|(_, value)| {
            let value = value.trim().trim_matches('"');
            (value.len() <= MAX_ACCOUNT_NAME_CHARS * 4).then(|| percent_decode_cookie_value(value))
        })
        .collect()
}

pub(crate) fn bilibili_cookie_uid(cookie: &str) -> Option<String> {
    let mut values = cookie_values(cookie, &["DedeUserID"]);
    let first = normalize_identity_id(&values.pop()?)?;
    values
        .iter()
        .all(|value| normalize_identity_id(value).as_deref() == Some(&first))
        .then_some(first)
}

fn normalize_identity_id(value: &str) -> Option<String> {
    let value = value.trim();
    (!value.is_empty() && value != "0" && value.chars().count() <= MAX_ACCOUNT_ID_CHARS)
        .then(|| value.to_owned())
}

fn normalize_identity_name(value: &str) -> Option<String> {
    normalize_display_name(value.to_owned()).map(|name| name.to_lowercase())
}

fn cookie_value(cookie: &str, expected_key: &str) -> Option<String> {
    let cookie = cookie.trim();
    let cookie = cookie
        .strip_prefix("Cookie:")
        .or_else(|| cookie.strip_prefix("cookie:"))
        .unwrap_or(cookie);

    cookie
        .split(';')
        .filter_map(|part| part.trim().split_once('='))
        .find(|(key, _)| key.trim().eq_ignore_ascii_case(expected_key))
        .and_then(|(_, value)| normalize_display_name(percent_decode_cookie_value(value.trim())))
}

/// 在把复制来的 Cookie header 交给 reqwest 之前，先限制其长度并剔除控制字节。
/// 手动填写的 Cookie 可能带有字面的 `Cookie:` 前缀，
/// 它不能成为第一个 cookie 名称的一部分。
pub fn cookie_header_value(value: &str) -> Option<&str> {
    const MAX_COOKIE_BYTES: usize = 16 * 1024;

    let value = value.trim();
    let value = value
        .get(..7)
        .filter(|prefix| prefix.eq_ignore_ascii_case("cookie:"))
        .map(|_| &value[7..])
        .unwrap_or(value)
        .trim();
    (!value.is_empty()
        && value.len() <= MAX_COOKIE_BYTES
        && value.is_ascii()
        && !value.bytes().any(|byte| byte.is_ascii_control()))
    .then_some(value)
}

pub fn validate_manual_cookie(input: &str) -> AppResult<&str> {
    let invalid = || AppError::new("account_invalid_cookie", "请粘贴单行的完整 Cookie");
    let cookie = cookie_header_value(input).ok_or_else(invalid)?;
    let mut pairs = cookie
        .split(';')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .peekable();
    if pairs.peek().is_none()
        || !pairs.all(|part| {
            let Some((name, _)) = part.split_once('=') else {
                return false;
            };
            let name = name.trim();
            !name.is_empty()
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte))
        })
    {
        return Err(invalid());
    }
    Ok(cookie)
}

pub(crate) fn normalize_display_name(value: String) -> Option<String> {
    if value.chars().any(char::is_control) {
        return None;
    }
    let value = value.trim().trim_matches('"').trim();
    (!value.is_empty() && value.chars().count() <= MAX_ACCOUNT_NAME_CHARS).then(|| value.to_owned())
}

/// 解码百分号转义，但不套用 URL 表单中 `+` → 空格的规则。
/// 浏览器 Cookie 值使用的是字面加号，且多个平台会用百分号转义
/// 编码中文账号名。
pub fn percent_decode_cookie_value(value: &str) -> String {
    match percent_decode_str(value).decode_utf8() {
        Ok(decoded) => decoded.into_owned(),
        // 解码结果不是合法 UTF-8 时回退到原始值。
        Err(_) => value.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rlive_db_schema::open_in_memory;

    /// 等价性锚点：Cookie 值解码不把 `+` 当空格；解码出非法 UTF-8 时回退原值。
    #[test]
    fn cookie_percent_decode_semantics() {
        assert_eq!(percent_decode_cookie_value("a+b"), "a+b");
        assert_eq!(percent_decode_cookie_value("%E5%B0%8F%E6%98%8E"), "小明");
        assert_eq!(percent_decode_cookie_value("%FF"), "%FF");
        assert_eq!(percent_decode_cookie_value("50%"), "50%");
    }

    #[test]
    fn cookie_set_get_clear() {
        let conn = open_in_memory().unwrap();
        let site = SiteId::Bilibili;
        assert!(get_cookie(&conn, &site).unwrap().is_none());

        set_cookie(&conn, &site, "SESSDATA=abc; bili_jct=xyz").unwrap();
        let got = get_cookie(&conn, &site).unwrap().unwrap();
        assert_eq!(got, "SESSDATA=abc; bili_jct=xyz");

        clear_cookie(&conn, &site).unwrap();
        assert!(get_cookie(&conn, &site).unwrap().is_none());
    }

    #[test]
    fn cookie_upsert_overwrites() {
        let conn = open_in_memory().unwrap();
        let site = SiteId::Bilibili;
        set_cookie(&conn, &site, "first").unwrap();
        set_cookie(&conn, &site, "second").unwrap();
        assert_eq!(get_cookie(&conn, &site).unwrap().as_deref(), Some("second"));
    }

    #[test]
    fn extracts_only_the_known_platform_display_name_fields() {
        assert_eq!(
            display_name_from_cookie(
                &SiteId::Douyu,
                "Cookie: acf_username=%E5%B0%8F%E6%98%8E; acf_stk=secret",
            )
            .as_deref(),
            Some("小明")
        );
        assert_eq!(
            display_name_from_cookie(&SiteId::Huya, "udb_n=credential"),
            None
        );
        assert_eq!(
            display_name_from_cookie(&SiteId::Huya, "username=%E5%B0%8F%E8%99%8E; yyuid=42")
                .as_deref(),
            Some("小虎")
        );
        assert_eq!(
            display_name_from_cookie(
                &SiteId::Huya,
                "udb_n=%E8%99%8E%E7%89%99; username=%E5%B0%8F%E8%99%8E",
            )
            .as_deref(),
            Some("小虎")
        );
        assert_eq!(
            display_name_from_cookie(&SiteId::Bilibili, "SESSDATA=secret; DedeUserID=42"),
            None
        );
    }

    #[test]
    fn rejects_blank_or_control_character_cookie_names() {
        assert_eq!(
            display_name_from_cookie(&SiteId::Douyu, "acf_username=%0Ainvalid"),
            None
        );
        assert_eq!(
            display_name_from_cookie(&SiteId::Douyu, "acf_username=   "),
            None
        );
    }

    #[test]
    fn accepts_only_a_single_cookie_header_for_manual_storage() {
        assert_eq!(
            validate_manual_cookie("cookie: session=a=b; test=; ").unwrap(),
            "session=a=b; test=;"
        );
        for invalid in [
            ";",
            "not a cookie",
            "=value",
            "bad key=value",
            "a=b\r\nCookie: c=d",
        ] {
            assert!(validate_manual_cookie(invalid).is_err());
        }
    }

    fn chat_event(user: &str, user_id: Option<&str>) -> DanmakuEvent {
        DanmakuEvent {
            kind: DanmakuKind::Chat,
            user: user.into(),
            is_self: false,
            user_id: user_id.map(str::to_owned),
            content: "hello".into(),
            color: None,
            spans: None,
            super_chat: None,
            ts: 0,
        }
    }

    #[test]
    fn danmaku_identity_prefers_platform_user_id_and_uses_name_as_fallback() {
        for (site_id, cookie) in [
            (
                SiteId::Bilibili,
                "Cookie: DedeUserID=42; DedeUserName=%E5%B0%8F%E6%98%8E; SESSDATA=opaque",
            ),
            (
                SiteId::Douyu,
                "Cookie: acf_uid=42; acf_username=%E5%B0%8F%E6%98%8E; sessionid=opaque",
            ),
            (
                SiteId::Douyu,
                "Cookie: uid=42; acf_username=%E5%B0%8F%E6%98%8E",
            ),
            (SiteId::Huya, "Cookie: yyuid=42; udb_n=%E5%B0%8F%E6%98%8E"),
            (SiteId::Huya, "Cookie: udb_uid=42; udb_n=%E5%B0%8F%E6%98%8E"),
        ] {
            let identity = DanmakuIdentity::from_cookie(&site_id, cookie);

            let mut by_id = chat_event("别人", Some("42"));
            identity.mark(&mut by_id);
            assert!(by_id.is_self, "{site_id:?} 应优先按 UID 匹配");

            let mut id_conflict = chat_event("小明", Some("99"));
            identity.mark(&mut id_conflict);
            assert!(
                !id_conflict.is_self,
                "{site_id:?} 的 UID 冲突不能被同名昵称覆盖"
            );

            let mut by_name = chat_event("小明", None);
            identity.mark(&mut by_name);
            assert!(by_name.is_self, "{site_id:?} 缺少 UID 时应回退到昵称");
        }
    }

    #[test]
    fn danmaku_identity_uses_explicit_douyin_name_but_not_session_tokens() {
        let identity = DanmakuIdentity::from_cookie(
            &SiteId::Douyin,
            "sessionid=opaque; nickname=%E5%B0%8F%E6%98%8E",
        );

        let mut by_name = chat_event("小明", Some("unrelated-id"));
        identity.mark(&mut by_name);
        assert!(by_name.is_self);

        let mut token = chat_event("opaque", Some("opaque"));
        identity.mark(&mut token);
        assert!(!token.is_self);
    }

    #[test]
    fn danmaku_identity_does_not_clear_confirmed_self_or_mark_system_messages() {
        let identity = DanmakuIdentity::from_cookie(&SiteId::Bilibili, "DedeUserID=42");

        let mut confirmed = chat_event("别人", Some("99"));
        confirmed.is_self = true;
        identity.mark(&mut confirmed);
        assert!(confirmed.is_self);

        let mut system = chat_event("system", None);
        system.kind = DanmakuKind::System;
        identity.mark(&mut system);
        assert!(!system.is_self);
    }
}
