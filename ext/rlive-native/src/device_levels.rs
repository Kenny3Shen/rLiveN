//! Android 系统亮度与媒体音量。
//!
//! 自动亮度下只覆盖播放窗口；手动亮度写入 `Settings.System`，需要修改系统设置权限。
//! 不改变亮度模式。音量直接修改媒体流，不改变铃声、闹钟或通知音量。

use nsh_core::prelude::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, JsObject)]
pub struct SystemLevelsSnapshot {
    /// 系统亮度百分比。
    pub brightness: u32,
    /// 系统是否正在自动调整亮度。
    pub automatic_brightness: bool,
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
    use nsh::jni::objects::JValue;
    use nsh_core::prelude::*;

    use super::{SystemLevelsSnapshot, index_to_percent, percent_to_index};
    use crate::android_device::{with_activity, with_device};

    const READ_ERROR: &str = "无法读取系统亮度或媒体音量，请重试。";
    const WRITE_VOLUME_ERROR: &str = "系统拒绝了音量修改，请检查系统音量设置后重试。";
    const WRITE_BRIGHTNESS_ERROR: &str = "系统拒绝了亮度修改，请重新授予修改系统设置权限。";

    pub(super) fn read() -> Result<SystemLevelsSnapshot, String> {
        with_device(|env, device| {
            let mut read_index = |name: &str| {
                env.call_method(device, name, "()I", &[])?
                    .i()
                    .map(|index| index.max(0) as u32)
            };
            Ok(SystemLevelsSnapshot {
                brightness: index_to_percent(read_index("brightness")?, 0, 255),
                volume: index_to_percent(read_index("volume")?, 0, read_index("maxVolume")?),
                automatic_brightness: env
                    .call_method(device, "automaticBrightness", "()Z", &[])?
                    .z()?,
                brightness_writable: env
                    .call_method(device, "canWriteBrightness", "()Z", &[])?
                    .z()?,
            })
        })
        .map_err(|_| READ_ERROR.to_owned())
    }

    pub(super) fn set_brightness(percent: u32) -> Result<u32, String> {
        let index = percent_to_index(percent, 0, 255);
        let written = with_device(|env, device| {
            let value = JValue::Int(index as i32);
            env.call_method(device, "setBrightness", "(I)Z", &[value])?
                .z()
        });
        if matches!(written, Ok(true)) {
            Ok(index_to_percent(index, 0, 255))
        } else {
            Err(WRITE_BRIGHTNESS_ERROR.to_owned())
        }
    }

    pub(super) fn set_window_brightness(percent: Option<u32>) {
        let brightness = percent.map_or(-1.0, |value| value.clamp(1, 100) as f32 / 100.0);
        with_activity(|env, device, activity| {
            env.call_method(
                device,
                "setWindowBrightness",
                "(Landroid/app/Activity;F)V",
                &[JValue::Object(activity), JValue::Float(brightness)],
            )?;
            Ok(true)
        });
    }

    pub(super) fn set_volume(percent: u32) -> Result<u32, String> {
        with_device(|env, device| {
            let max = env
                .call_method(device, "maxVolume", "()I", &[])?
                .i()?
                .max(0) as u32;
            let index = percent_to_index(percent, 0, max);
            env.call_method(device, "setVolume", "(I)V", &[JValue::Int(index as i32)])?;
            Ok(index_to_percent(index, 0, max))
        })
        .map_err(|_| WRITE_VOLUME_ERROR.to_owned())
    }

    pub(super) fn request_brightness_access(cx: &mut ModuleCx) -> bool {
        drop(cx.run_on_main_thread(|| {
            with_activity(|env, device, activity| {
                env.call_method(
                    device,
                    "requestBrightnessAccess",
                    "(Landroid/app/Activity;)V",
                    &[JValue::Object(activity)],
                )?;
                Ok(true)
            })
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

    /// 设置当前播放窗口的亮度百分比，传 null 恢复跟随系统。
    pub fn set_window_brightness(percent: Option<u32>, cx: &mut ModuleCx) {
        #[cfg(target_os = "android")]
        drop(cx.run_on_main_thread(move || platform::set_window_brightness(percent)));
        #[cfg(not(target_os = "android"))]
        let _ = (percent, cx);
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
