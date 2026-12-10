pub mod model;
pub mod proxy;
pub mod site;
#[cfg(feature = "store")]
pub mod store;

pub const SETTINGS_KEY: &str = "app_settings";

pub fn decode_saved_settings(json: &str) -> Result<model::AppSettings, String> {
    let invalid = |error| format!("当前设置不是受支持的 rLive 2.0 格式: {error}");
    let mut value: serde_json::Value = serde_json::from_str(json).map_err(invalid)?;
    let object = value.as_object().ok_or("当前设置必须是 JSON object")?;
    let defaults = serde_json::to_value(model::AppSettings::default()).map_err(invalid)?;
    for field in defaults
        .as_object()
        .ok_or("设置定义必须是 JSON object")?
        .keys()
    {
        if !object.contains_key(field)
            && !model::BACKFILLED_SETTINGS_FIELDS.contains(&field.as_str())
        {
            return Err(format!("当前设置缺少必填字段 {field}"));
        }
    }
    model::backfill_proxy_mode(&mut value);
    serde_json::from_value(value).map_err(invalid)
}
