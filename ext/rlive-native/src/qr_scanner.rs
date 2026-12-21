//! 应用内相机扫码。
//!
//! Android 上的取景与逐帧识别在隔离的扫码 Activity 中完成，Rust 只接收最终文本。
//! 相机画面、识别失败和配置内容都不写入日志或磁盘。

/// 打开应用内扫码页并等待结果；用户取消时返回 `Ok(None)`。
pub(crate) async fn scan() -> Result<Option<String>, String> {
    #[cfg(target_os = "android")]
    {
        android::scan().await
    }
    #[cfg(not(target_os = "android"))]
    {
        Err("当前平台不支持应用内相机扫码。".into())
    }
}

#[cfg(target_os = "android")]
mod android {
    use nsh::activity;
    use nsh::jni::objects::{JObject, JString, JValue};

    const RESULT_SCAN_ERROR: i32 = -2;

    pub(super) async fn scan() -> Result<Option<String>, String> {
        let package = application_id()?;
        let runtime = crate::network::runtime()?;
        let started = nsh::with_env(|env| {
            let intent = env.new_object("android/content/Intent", "()V", &[])?;
            let package = env.new_string(package)?;
            let activity = env.new_string("com.shenss.rliven.QrScannerActivity")?;
            env.call_method(
                &intent,
                "setClassName",
                "(Ljava/lang/String;Ljava/lang/String;)Landroid/content/Intent;",
                &[JValue::Object(&package), JValue::Object(&activity)],
            )?;
            Ok(runtime.spawn(activity::start_for_result(env, &intent)))
        })
        .map_err(|_| "无法打开应用内扫码页，请重试。".to_owned())?;
        let result = started
            .await
            .map_err(|_| "扫码任务意外结束，请重试。".to_owned())?
            .map_err(|_| "扫码页未能返回结果，请重试。".to_owned())?;
        match result.code {
            activity::RESULT_OK => {
                let data = result
                    .data
                    .ok_or_else(|| "扫码页没有返回二维码内容。".to_owned())?;
                let text = nsh::with_env(|env| string_extra(env, data.as_obj(), "scan_result"))
                    .map_err(|_| "无法读取二维码内容，请重试。".to_owned())?
                    .ok_or_else(|| "扫码页没有返回二维码内容。".to_owned())?;
                Ok(Some(text))
            }
            activity::RESULT_CANCELED => Ok(None),
            RESULT_SCAN_ERROR => {
                let message = result.data.and_then(|data| {
                    nsh::with_env(|env| string_extra(env, data.as_obj(), "scan_error"))
                        .ok()
                        .flatten()
                });
                Err(message.unwrap_or_else(|| "无法完成扫码，请重试。".into()))
            }
            _ => Err("扫码页返回了无法识别的结果，请重试。".into()),
        }
    }

    fn application_id() -> Result<String, String> {
        serde_json::from_str::<serde_json::Value>(include_str!("../../../nsh.json"))
            .ok()
            .and_then(|config| config.get("id")?.as_str().map(str::to_owned))
            .ok_or_else(|| "无法读取应用标识，不能打开扫码页。".into())
    }

    fn string_extra(
        env: &mut nsh::jni::JNIEnv<'_>,
        intent: &JObject<'_>,
        name: &str,
    ) -> nsh::jni::errors::Result<Option<String>> {
        let key = env.new_string(name)?;
        let value = env
            .call_method(
                intent,
                "getStringExtra",
                "(Ljava/lang/String;)Ljava/lang/String;",
                &[JValue::Object(&key)],
            )?
            .l()?;
        if value.is_null() {
            return Ok(None);
        }
        Ok(Some(env.get_string(&JString::from(value))?.into()))
    }
}
