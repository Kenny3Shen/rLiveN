use std::collections::HashSet;

/// 首次启动与默认站点失效时优先恢复的平台。
pub const DEFAULT_SITE_ID: &str = "bilibili";

/// 随应用打包平台的稳定展示与兜底顺序。
///
/// 必须与前端 `src/shared/siteId.ts` 的 `LIVE_SITE_IDS` 保持一致：
/// 停用列表、默认站点修复和平台选择都依赖这份顺序。
pub const LIVE_SITE_IDS: [&str; 7] = [
    "bilibili", "douyu", "huya", "douyin", "twitch", "youtube", "acfun",
];

/// 平台 id 是否属于当前版本内置的直播平台。
pub fn is_known_site_id(site_id: &str) -> bool {
    LIVE_SITE_IDS.contains(&site_id)
}

/// 只保留已知平台，去重并按稳定顺序排列。
///
/// 全部平台都被停用时重新启用默认平台，避免持久化记录让应用失去
/// 可恢复的入口。与前端 `normalizeDisabledSiteIds` 的语义一致。
pub fn normalize_disabled_site_ids<I, S>(site_ids: I) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let requested: HashSet<String> = site_ids
        .into_iter()
        .map(|site_id| site_id.as_ref().to_owned())
        .collect();
    let mut disabled: Vec<String> = LIVE_SITE_IDS
        .iter()
        .filter(|site_id| requested.contains(**site_id))
        .map(|site_id| (*site_id).to_owned())
        .collect();
    if disabled.len() == LIVE_SITE_IDS.len() {
        disabled.retain(|site_id| site_id != DEFAULT_SITE_ID);
    }
    disabled
}

/// 当前启用的平台，按稳定顺序排列。
pub fn enabled_site_ids<I, S>(disabled_site_ids: I) -> Vec<&'static str>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let disabled: HashSet<String> = normalize_disabled_site_ids(disabled_site_ids)
        .into_iter()
        .collect();
    LIVE_SITE_IDS
        .iter()
        .copied()
        .filter(|site_id| !disabled.contains(*site_id))
        .collect()
}

/// 把请求的平台解析为已启用的平台。
///
/// 未知或已停用的默认站点回退到稳定顺序中的第一个启用平台，
/// 与前端 `resolveEnabledSiteId` 一致。
pub fn resolve_enabled_site_id<I, S>(value: &str, disabled_site_ids: I) -> String
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let enabled = enabled_site_ids(disabled_site_ids);
    let requested = if is_known_site_id(value) {
        value
    } else {
        DEFAULT_SITE_ID
    };
    if enabled.contains(&requested) {
        requested.to_owned()
    } else {
        enabled
            .first()
            .copied()
            .unwrap_or(DEFAULT_SITE_ID)
            .to_owned()
    }
}

/// 切换单个平台开关，同时保持至少一个平台启用。
///
/// 关闭最后一个可见平台会返回错误，调用方不得写入非法状态。
pub fn update_disabled_site_ids<I, S>(
    disabled_site_ids: I,
    site_id: &str,
    enabled: bool,
) -> Result<Vec<String>, SitePreferenceError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    if !is_known_site_id(site_id) {
        return Err(SitePreferenceError::UnknownSite(site_id.to_owned()));
    }

    let current = normalize_disabled_site_ids(disabled_site_ids);
    let mut disabled: HashSet<String> = current.iter().cloned().collect();
    if enabled {
        disabled.remove(site_id);
    } else if !disabled.contains(site_id) {
        if enabled_site_ids(&current).len() <= 1 {
            return Err(SitePreferenceError::LastEnabledSite(site_id.to_owned()));
        }
        disabled.insert(site_id.to_owned());
    }
    Ok(normalize_disabled_site_ids(disabled))
}

/// 已持久化的平台可见性字段。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SitePreferences {
    pub default_site: String,
    pub disabled_site_ids: Vec<String>,
}

/// 平台可见性设置无法读取或切换。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SitePreferenceError {
    UnknownSite(String),
    LastEnabledSite(String),
}

/// 按当前偏好切换平台开关，并修复失效的默认站点。
pub fn update_site_preferences(
    preferences: &mut SitePreferences,
    site_id: &str,
    enabled: bool,
) -> Result<(), SitePreferenceError> {
    let disabled_site_ids =
        update_disabled_site_ids(&preferences.disabled_site_ids, site_id, enabled)?;
    preferences.default_site =
        resolve_enabled_site_id(&preferences.default_site, &disabled_site_ids);
    preferences.disabled_site_ids = disabled_site_ids;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalization_matches_the_frontend_order_and_filtering() {
        assert_eq!(
            normalize_disabled_site_ids(["youtube", "douyu", "unknown", "douyu"]),
            ["douyu", "youtube"]
        );
        assert_eq!(
            normalize_disabled_site_ids(LIVE_SITE_IDS),
            LIVE_SITE_IDS
                .iter()
                .copied()
                .filter(|site_id| *site_id != DEFAULT_SITE_ID)
                .collect::<Vec<_>>()
        );
        assert_eq!(enabled_site_ids(LIVE_SITE_IDS), [DEFAULT_SITE_ID]);
    }

    #[test]
    fn toggling_keeps_one_site_enabled_and_repairs_the_default() {
        let mut preferences = SitePreferences {
            default_site: DEFAULT_SITE_ID.into(),
            disabled_site_ids: Vec::new(),
        };

        update_site_preferences(&mut preferences, DEFAULT_SITE_ID, false).unwrap();
        assert_eq!(preferences.disabled_site_ids, [DEFAULT_SITE_ID]);
        assert_eq!(preferences.default_site, "douyu");

        update_site_preferences(&mut preferences, "douyu", false).unwrap();
        update_site_preferences(&mut preferences, "huya", false).unwrap();
        update_site_preferences(&mut preferences, "douyin", false).unwrap();
        update_site_preferences(&mut preferences, "twitch", false).unwrap();
        update_site_preferences(&mut preferences, "youtube", false).unwrap();
        assert_eq!(preferences.disabled_site_ids.len(), 6);
        assert_eq!(preferences.default_site, "acfun");

        let error = update_site_preferences(&mut preferences, "acfun", false).unwrap_err();
        assert_eq!(error, SitePreferenceError::LastEnabledSite("acfun".into()));
        assert_eq!(preferences.default_site, "acfun");
        assert!(
            !preferences
                .disabled_site_ids
                .iter()
                .any(|site| site == "acfun")
        );

        update_site_preferences(&mut preferences, "douyu", true).unwrap();
        assert!(
            !preferences
                .disabled_site_ids
                .iter()
                .any(|site| site == "douyu")
        );
        assert_eq!(preferences.default_site, "acfun");
    }

    #[test]
    fn unknown_sites_are_rejected_without_touching_preferences() {
        let mut preferences = SitePreferences {
            default_site: "huya".into(),
            disabled_site_ids: vec!["douyu".into()],
        };
        let original = preferences.clone();

        let error = update_site_preferences(&mut preferences, "kuaishou", false).unwrap_err();
        assert_eq!(error, SitePreferenceError::UnknownSite("kuaishou".into()));
        assert_eq!(preferences, original);
    }
}
