//! Android 系统亮度与媒体音量。
//!
//! 亮度写入 `Settings.System`，需要用户在系统设置页授予修改系统设置权限；
//! 本模块不会改亮度模式。音量直接修改媒体流，不改变铃声、闹钟或通知音量。

use nsh_core::prelude::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, JsObject)]
pub struct SystemLevelsSnapshot {
    /// 系统亮度百分比。
    pub brightness: u32,
    /// 媒体音量百分比。
    pub volume: u32,
    /// 当前应用是否有权修改系统亮度。
    pub brightness_writable: bool,
}

#[cfg(any(target_os = "android", test))]
fn percent_to_index(percent: u32, min: u32, max: u32) -> u32 {
    if max <= min {
        return min;
    }
    min + (percent.min(100) * (max - min) + 50) / 100
}

#[cfg(any(target_os = "android", test))]
fn index_to_percent(index: u32, min: u32, max: u32) -> u32 {
    if max <= min {
        return 0;
    }
    ((index.clamp(min, max) - min) * 100 + (max - min) / 2) / (max - min)
}

#[cfg(not(target_os = "android"))]
mod platform {
    use nsh_core::prelude::*;

    use super::SystemLevelsSnapshot;

    const UNAVAILABLE: &str = "当前平台不支持修改系统亮度与音量。";

    pub(super) fn read() -> Result<SystemLevelsSnapshot, String> {
        Err(UNAVAILABLE.into())
    }

    pub(super) fn set_brightness(_percent: u32) -> Result<u32, String> {
        Err(UNAVAILABLE.into())
    }

    pub(super) fn set_volume(_percent: u32) -> Result<u32, String> {
        Err(UNAVAILABLE.into())
    }

    pub(super) fn request_brightness_access(_cx: &mut ModuleCx) -> bool {
        false
    }
}

#[cfg(target_os = "android")]
mod platform {
    use nsh::jni::JNIEnv;
    use nsh::jni::errors;
    use nsh::jni::objects::{JObject, JValue};
    use nsh_core::prelude::*;

    use super::{SystemLevelsSnapshot, index_to_percent, percent_to_index};

    const STREAM_MUSIC: i32 = 3;
    const READ_ERROR: &str = "无法读取系统亮度或媒体音量，请重试。";
    const WRITE_VOLUME_ERROR: &str = "系统拒绝了音量修改，请检查系统音量设置后重试。";
    const WRITE_BRIGHTNESS_ERROR: &str = "系统拒绝了亮度修改，请重新授予修改系统设置权限。";

    fn with_application_context<T>(
        f: impl FnOnce(&mut JNIEnv<'_>, &JObject<'_>) -> errors::Result<T>,
    ) -> Result<T, String> {
        nsh::with_env(|env| {
            let raw = ndk_context::android_context().context();
            // SAFETY: NSH owns this process-wide global reference to the Android
            // application Context, so it stays valid for every JNI call here.
            let context = unsafe { JObject::from_raw(raw.cast()) };
            f(env, &context)
        })
        .map_err(|_| READ_ERROR.to_owned())
    }

    fn can_write_brightness(env: &mut JNIEnv<'_>, context: &JObject<'_>) -> errors::Result<bool> {
        Ok(env
            .call_static_method(
                "android/provider/Settings$System",
                "canWrite",
                "(Landroid/content/Context;)Z",
                &[JValue::Object(context)],
            )?
            .z()?)
    }

    fn read_brightness(env: &mut JNIEnv<'_>, activity: &JObject<'_>) -> errors::Result<u32> {
        let resolver = env
            .call_method(
                activity,
                "getContentResolver",
                "()Landroid/content/ContentResolver;",
                &[],
            )?
            .l()?;
        let key = env.new_string("screen_brightness")?;
        let value = env
            .call_static_method(
                "android/provider/Settings$System",
                "getInt",
                "(Landroid/content/ContentResolver;Ljava/lang/String;I)I",
                &[
                    JValue::Object(&resolver),
                    JValue::Object(&key),
                    JValue::Int(128),
                ],
            )?
            .i()?;
        Ok(index_to_percent(value.clamp(0, 255) as u32, 0, 255))
    }

    fn audio_service<'a>(
        env: &mut JNIEnv<'a>,
        activity: &JObject<'_>,
    ) -> errors::Result<JObject<'a>> {
        let service = env.new_string("audio")?;
        env.call_method(
            activity,
            "getSystemService",
            "(Ljava/lang/String;)Ljava/lang/Object;",
            &[JValue::Object(&service)],
        )?
        .l()
    }

    fn volume_range<'a>(
        env: &mut JNIEnv<'a>,
        activity: &JObject<'_>,
    ) -> errors::Result<(JObject<'a>, u32, u32)> {
        let audio = audio_service(env, activity)?;
        let maximum = env
            .call_method(
                &audio,
                "getStreamMaxVolume",
                "(I)I",
                &[JValue::Int(STREAM_MUSIC)],
            )?
            .i()?;
        Ok((audio, 0, maximum.max(0) as u32))
    }

    fn read_volume(env: &mut JNIEnv<'_>, activity: &JObject<'_>) -> errors::Result<u32> {
        let (audio, minimum, maximum) = volume_range(env, activity)?;
        let index = env
            .call_method(
                &audio,
                "getStreamVolume",
                "(I)I",
                &[JValue::Int(STREAM_MUSIC)],
            )?
            .i()?;
        Ok(index_to_percent(index.max(0) as u32, minimum, maximum))
    }

    pub(super) fn read() -> Result<SystemLevelsSnapshot, String> {
        with_application_context(|env, context| {
            Ok(SystemLevelsSnapshot {
                brightness: read_brightness(env, context)?,
                volume: read_volume(env, context)?,
                brightness_writable: can_write_brightness(env, context)?,
            })
        })
    }

    pub(super) fn set_brightness(percent: u32) -> Result<u32, String> {
        let percent = percent.min(100);
        with_application_context(|env, context| {
            if !can_write_brightness(env, context)? {
                return Ok(Err(WRITE_BRIGHTNESS_ERROR.to_owned()));
            }
            let resolver = env
                .call_method(
                    context,
                    "getContentResolver",
                    "()Landroid/content/ContentResolver;",
                    &[],
                )?
                .l()?;
            let key = env.new_string("screen_brightness")?;
            let applied = percent_to_index(percent, 0, 255);
            let written = env
                .call_static_method(
                    "android/provider/Settings$System",
                    "putInt",
                    "(Landroid/content/ContentResolver;Ljava/lang/String;I)Z",
                    &[
                        JValue::Object(&resolver),
                        JValue::Object(&key),
                        JValue::Int(applied as i32),
                    ],
                )?
                .z()?;
            Ok(if written {
                Ok(index_to_percent(applied, 0, 255))
            } else {
                Err(WRITE_BRIGHTNESS_ERROR.to_owned())
            })
        })
        .map_err(|_| WRITE_BRIGHTNESS_ERROR.to_owned())?
    }

    pub(super) fn set_volume(percent: u32) -> Result<u32, String> {
        let percent = percent.min(100);
        with_application_context(|env, context| {
            let (audio, minimum, maximum) = volume_range(env, context)?;
            let index = percent_to_index(percent, minimum, maximum);
            env.call_method(
                &audio,
                "setStreamVolume",
                "(III)V",
                &[
                    JValue::Int(STREAM_MUSIC),
                    JValue::Int(index as i32),
                    JValue::Int(0),
                ],
            )?;
            Ok(index_to_percent(index, minimum, maximum))
        })
        .map_err(|_| WRITE_VOLUME_ERROR.to_owned())
    }

    pub(super) fn request_brightness_access(cx: &mut ModuleCx) -> bool {
        drop(cx.run_on_main_thread(|| {
            let _ = nsh::with_env(|env| {
                let Some(activity) = nsh::presenting_activity(env)? else {
                    return Ok(());
                };
                let package = env
                    .call_method(
                        activity.as_obj(),
                        "getPackageName",
                        "()Ljava/lang/String;",
                        &[],
                    )?
                    .l()?;
                let package_key: JObject<'_> = env.new_string("package")?.into();
                let uri = env
                    .call_static_method(
                        "android/net/Uri",
                        "fromParts",
                        "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)Landroid/net/Uri;",
                        &[
                            JValue::Object(&package_key),
                            JValue::Object(&package),
                            JValue::Object(&JObject::null()),
                        ],
                    )?
                    .l()?;
                let action: JObject<'_> = env
                    .new_string("android.settings.action.MANAGE_WRITE_SETTINGS")?
                    .into();
                let intent = env.new_object(
                    "android/content/Intent",
                    "(Ljava/lang/String;)V",
                    &[JValue::Object(&action)],
                )?;
                env.call_method(
                    &intent,
                    "setData",
                    "(Landroid/net/Uri;)Landroid/content/Intent;",
                    &[JValue::Object(&uri)],
                )?;
                env.call_method(
                    activity.as_obj(),
                    "startActivity",
                    "(Landroid/content/Intent;)V",
                    &[JValue::Object(&intent)],
                )?;
                Ok(())
            });
        }));
        true
    }
}

/// 读取和修改当前 Android 设备的系统亮度与媒体音量。
#[module]
pub struct DeviceLevels;

#[module]
impl DeviceLevels {
    /// 读取当前系统亮度、媒体音量，以及应用是否有权修改系统亮度。
    pub fn read() -> Result<SystemLevelsSnapshot, String> {
        platform::read()
    }

    /// 将系统亮度设为百分比；未授予修改系统设置权限时返回错误且不改变亮度模式。
    pub fn set_brightness(percent: u32) -> Result<u32, String> {
        platform::set_brightness(percent)
    }

    /// 将媒体音量设为百分比，返回硬件档位取整后的音量。
    pub fn set_volume(percent: u32) -> Result<u32, String> {
        platform::set_volume(percent)
    }

    /// 打开当前应用的系统修改设置授权页；返回是否已把请求交给界面线程，不代表用户已授权。
    pub fn request_brightness_access(cx: &mut ModuleCx) -> bool {
        platform::request_brightness_access(cx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_volume_percent_to_hardware_steps() {
        assert_eq!(percent_to_index(0, 0, 15), 0);
        assert_eq!(percent_to_index(50, 0, 15), 8);
        assert_eq!(percent_to_index(100, 0, 15), 15);
        assert_eq!(percent_to_index(100, 2, 12), 12);
        assert_eq!(percent_to_index(50, 2, 2), 2);
    }

    #[test]
    fn converts_hardware_steps_back_to_percent() {
        assert_eq!(index_to_percent(8, 0, 15), 53);
        assert_eq!(index_to_percent(15, 0, 15), 100);
        assert_eq!(index_to_percent(99, 2, 12), 100);
        assert_eq!(index_to_percent(0, 2, 2), 0);
    }
}
