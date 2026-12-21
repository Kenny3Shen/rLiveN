use std::io::Cursor;

use rlive_live::models::live::SiteId;
use rlive_profile::{MAX_PROFILE_BYTES, ProfileImportResult, ProfilePackage};
use rlive_settings::site::LIVE_SITE_IDS;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::douyu_checkin;

const QR_PACKAGE_VERSION: u32 = 1;
const MAX_QR_PACKAGE_BYTES: u64 = MAX_PROFILE_BYTES + 1024 * 1024;
const ALLOWED_COOKIE_SITES: [SiteId; 4] = [
    SiteId::Bilibili,
    SiteId::Douyu,
    SiteId::Huya,
    SiteId::Douyin,
];

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct QrPackage {
    version: u32,
    profile: serde_json::Value,
    cookies: Vec<QrCookie>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct QrCookie {
    site_id: String,
    cookie: String,
}

pub(crate) struct Pending {
    profile: ProfilePackage,
    cookies: Vec<(SiteId, String)>,
}

impl Pending {
    pub(crate) fn cookie_sites(&self) -> Vec<String> {
        ALLOWED_COOKIE_SITES
            .iter()
            .filter(|site| self.cookies.iter().any(|(saved, _)| saved == *site))
            .map(|site| site.as_str().to_owned())
            .collect()
    }

    pub(crate) fn apply(
        self,
        connection: &mut Connection,
        include_cookies: bool,
    ) -> Result<ProfileImportResult, String> {
        if include_cookies {
            for (site, cookie) in &self.cookies {
                validate_cookie(site, cookie)?;
                rlive_account::cancel_all_web_qr(site)
                    .map_err(|_| "无法更新本机账号状态，未改动本机配置。".to_owned())?;
            }
        }

        let transaction = connection
            .transaction()
            .map_err(|_| "无法开始导入迁移数据，未改动本机配置。".to_owned())?;
        let result =
            rlive_profile::merge_into_transaction(&transaction, &self.profile, &LIVE_SITE_IDS)
                .map_err(|_| "无法合并迁移数据，未改动本机配置。".to_owned())?;

        if include_cookies {
            let mut has_douyu = false;
            for (site, cookie) in &self.cookies {
                rlive_account::set_cookie(&transaction, site, cookie)
                    .map_err(|_| "无法保存账号凭据，未改动本机配置。".to_owned())?;
                has_douyu |= *site == SiteId::Douyu;
            }
            if has_douyu {
                douyu_checkin::account_signed_in(&transaction);
            }
        }

        transaction
            .commit()
            .map_err(|_| "无法提交迁移数据，未改动本机配置。".to_owned())?;
        Ok(result)
    }
}

pub(crate) fn snapshot(connection: &Connection, include_cookies: bool) -> Result<Vec<u8>, String> {
    let transaction = connection
        .unchecked_transaction()
        .map_err(|_| "无法读取本机配置与账号信息。".to_owned())?;
    let package = rlive_profile::export_package(&transaction, &LIVE_SITE_IDS)
        .map_err(|_| "无法生成可迁移的本机配置。".to_owned())?;
    let profile_json = rlive_profile::encode_package(&package)
        .map_err(|_| "无法生成可迁移的本机配置。".to_owned())?;
    if profile_json.len() as u64 > MAX_PROFILE_BYTES {
        return Err("配置档案超过 16 MiB，无法导出为迁移数据。".to_owned());
    }
    let profile =
        serde_json::from_str(&profile_json).map_err(|_| "无法生成可迁移的本机配置。".to_owned())?;

    let cookies = if include_cookies {
        let mut cookies = Vec::new();
        for site in ALLOWED_COOKIE_SITES {
            let Some(cookie) = rlive_account::get_cookie(&transaction, &site)
                .map_err(|_| "无法读取本机账号信息。".to_owned())?
            else {
                continue;
            };
            let Ok(cookie) = rlive_account::validate_manual_cookie(&cookie) else {
                continue;
            };
            cookies.push(QrCookie {
                site_id: site.as_str().to_owned(),
                cookie: cookie.to_owned(),
            });
        }
        cookies
    } else {
        Vec::new()
    };

    let encoded = serde_json::to_vec(&QrPackage {
        version: QR_PACKAGE_VERSION,
        profile,
        cookies,
    })
    .map_err(|_| "无法生成迁移数据。".to_owned())?;
    if encoded.len() as u64 > MAX_QR_PACKAGE_BYTES {
        return Err("迁移数据超过大小限制。".to_owned());
    }
    transaction
        .commit()
        .map_err(|_| "无法读取本机配置与账号信息。".to_owned())?;
    Ok(encoded)
}

pub(crate) fn decode(bytes: &[u8]) -> Result<Pending, String> {
    if bytes.len() as u64 > MAX_QR_PACKAGE_BYTES {
        return Err("迁移数据超过大小限制。".to_owned());
    }
    let raw: QrPackage =
        serde_json::from_slice(bytes).map_err(|_| "迁移数据无效或版本不受支持。".to_owned())?;
    if raw.version != QR_PACKAGE_VERSION {
        return Err("迁移数据无效或版本不受支持。".to_owned());
    }
    let profile_json =
        serde_json::to_vec(&raw.profile).map_err(|_| "迁移数据中的配置档案无效。".to_owned())?;
    if profile_json.len() as u64 > MAX_PROFILE_BYTES {
        return Err("配置档案超过 16 MiB。".to_owned());
    }
    let profile = rlive_profile::decode_package_reader(Cursor::new(profile_json))
        .map_err(|_| "迁移数据中的配置档案无效。".to_owned())?;

    let mut cookies: Vec<(SiteId, String)> = Vec::with_capacity(raw.cookies.len());
    for entry in raw.cookies {
        let site = SiteId::from_str_loose(&entry.site_id)
            .filter(|site| ALLOWED_COOKIE_SITES.contains(site))
            .ok_or_else(invalid_cookie)?;
        if cookies.iter().any(|(saved, _)| *saved == site) {
            return Err("迁移数据包含重复的账号凭据。".to_owned());
        }
        validate_cookie(&site, &entry.cookie)?;
        cookies.push((site, entry.cookie));
    }

    Ok(Pending { profile, cookies })
}

fn validate_cookie(site: &SiteId, cookie: &str) -> Result<(), String> {
    if !ALLOWED_COOKIE_SITES.contains(site) {
        return Err(invalid_cookie());
    }
    let canonical = rlive_account::validate_manual_cookie(cookie).map_err(|_| invalid_cookie())?;
    if canonical != cookie {
        return Err(invalid_cookie());
    }
    Ok(())
}

fn invalid_cookie() -> String {
    "迁移数据包含不受支持的账号凭据。".to_owned()
}

#[cfg(test)]
mod tests {
    use rlive_db_schema::open_in_memory;

    use super::*;

    fn source_database() -> Connection {
        let connection = open_in_memory().unwrap();
        connection
            .execute_batch(
                "INSERT INTO history (site_id, room_id, title, user_name, watched_at)
                 VALUES ('bilibili', '100', '迁移测试', '主播', 10);",
            )
            .unwrap();
        connection
    }

    fn history_count(connection: &Connection) -> i64 {
        connection
            .query_row("SELECT COUNT(*) FROM history", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn snapshot_excludes_cookies_by_default_and_only_keeps_supported_ones_on_request() {
        let source = source_database();
        rlive_account::set_cookie(&source, &SiteId::Bilibili, "SESSDATA=fake-secret").unwrap();
        rlive_account::set_cookie(&source, &SiteId::Douyu, "acf_uid=1; acf_stk=fake").unwrap();
        rlive_account::set_cookie(&source, &SiteId::Acfun, "session=fake").unwrap();

        let without_cookies = snapshot(&source, false).unwrap();
        assert!(
            !String::from_utf8(without_cookies.clone())
                .unwrap()
                .contains("fake-secret")
        );
        assert!(decode(&without_cookies).unwrap().cookie_sites().is_empty());

        let with_cookies = snapshot(&source, true).unwrap();
        let pending = decode(&with_cookies).unwrap();
        assert_eq!(pending.cookie_sites(), vec!["bilibili", "douyu"]);
        let raw: QrPackage = serde_json::from_slice(&with_cookies).unwrap();
        assert_eq!(raw.cookies.len(), 2);
        assert!(raw.cookies.iter().all(|cookie| cookie.site_id != "acfun"));
    }

    #[test]
    fn apply_respects_receiver_choice_and_merges_profile_in_the_same_result() {
        let source = source_database();
        rlive_account::set_cookie(&source, &SiteId::Bilibili, "SESSDATA=imported").unwrap();
        let pending = decode(&snapshot(&source, true).unwrap()).unwrap();

        let mut target_without_cookies = open_in_memory().unwrap();
        rlive_account::set_cookie(&target_without_cookies, &SiteId::Bilibili, "SESSDATA=local")
            .unwrap();
        let result = pending.apply(&mut target_without_cookies, false).unwrap();
        assert_eq!(result.history, 1);
        assert_eq!(history_count(&target_without_cookies), 1);
        assert_eq!(
            rlive_account::get_cookie(&target_without_cookies, &SiteId::Bilibili)
                .unwrap()
                .as_deref(),
            Some("SESSDATA=local")
        );

        let pending = decode(&snapshot(&source, true).unwrap()).unwrap();
        let mut target_with_cookies = open_in_memory().unwrap();
        pending.apply(&mut target_with_cookies, true).unwrap();
        assert_eq!(history_count(&target_with_cookies), 1);
        assert_eq!(
            rlive_account::get_cookie(&target_with_cookies, &SiteId::Bilibili)
                .unwrap()
                .as_deref(),
            Some("SESSDATA=imported")
        );
    }

    #[test]
    fn cookie_write_failure_rolls_back_profile_changes() {
        let source = source_database();
        rlive_account::set_cookie(&source, &SiteId::Bilibili, "SESSDATA=fake").unwrap();
        let pending = decode(&snapshot(&source, true).unwrap()).unwrap();
        let mut target = open_in_memory().unwrap();
        target
            .execute_batch(
                "CREATE TRIGGER reject_cookie BEFORE INSERT ON cookies
                 BEGIN SELECT RAISE(ABORT, 'reject test cookie'); END;",
            )
            .unwrap();

        assert!(pending.apply(&mut target, true).is_err());
        assert_eq!(history_count(&target), 0);
        assert!(
            rlive_account::get_cookie(&target, &SiteId::Bilibili)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn decode_rejects_unknown_fields_versions_sites_duplicates_and_invalid_cookies() {
        let source = source_database();
        let original: serde_json::Value =
            serde_json::from_slice(&snapshot(&source, true).unwrap()).unwrap();
        let mut invalid = Vec::new();

        let mut value = original.clone();
        value["unexpected"] = serde_json::json!(true);
        invalid.push(value);

        let mut value = original.clone();
        value["version"] = serde_json::json!(2);
        invalid.push(value);

        let mut value = original.clone();
        value["cookies"] = serde_json::json!([{ "site_id": "acfun", "cookie": "a=b" }]);
        invalid.push(value);

        let mut value = original.clone();
        value["cookies"] = serde_json::json!([
            { "site_id": "bilibili", "cookie": "a=b" },
            { "site_id": "bilibili", "cookie": "c=d" }
        ]);
        invalid.push(value);

        let mut value = original.clone();
        value["cookies"] = serde_json::json!([{ "site_id": "bilibili", "cookie": "bad cookie" }]);
        invalid.push(value);

        let mut value = original;
        value["profile"]["settings"]["unknown"] = serde_json::json!(true);
        invalid.push(value);

        for value in invalid {
            let bytes = serde_json::to_vec(&value).unwrap();
            assert!(decode(&bytes).is_err());
        }
        assert!(decode(&vec![b' '; MAX_QR_PACKAGE_BYTES as usize + 1]).is_err());
    }
}
