//! 播放期间的进程级亮屏和调度请求。
//!
//! Android 按前台播放状态保持窗口亮屏。Windows 使用 `PowerCreateRequest` 与 `PowerSetRequest` 持有显示器和系统请求，
//! 不修改电源计划，也不依赖带线程亲和性的 `SetThreadExecutionState`。

use nsh_core::prelude::*;

#[cfg(windows)]
mod platform {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::sync::{Mutex, MutexGuard};

    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::System::Power::{
        PowerClearRequest, PowerCreateRequest, PowerRequestDisplayRequired,
        PowerRequestSystemRequired, PowerSetRequest,
    };
    use windows_sys::Win32::System::SystemServices::POWER_REQUEST_CONTEXT_VERSION;
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, POWER_REQUEST_CONTEXT_SIMPLE_STRING,
        PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION, PROCESS_POWER_THROTTLING_STATE,
        ProcessPowerThrottling, REASON_CONTEXT, REASON_CONTEXT_0, SetProcessInformation,
    };

    static ACTIVE: Mutex<Option<OwnedHandle>> = Mutex::new(None);

    fn active() -> MutexGuard<'static, Option<OwnedHandle>> {
        ACTIVE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn set_throttling_control(control_mask: u32) -> bool {
        let state = PROCESS_POWER_THROTTLING_STATE {
            Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            ControlMask: control_mask,
            StateMask: 0,
        };
        unsafe {
            SetProcessInformation(
                GetCurrentProcess(),
                ProcessPowerThrottling,
                &state as *const _ as *const _,
                std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
            ) != 0
        }
    }

    pub(super) fn set_playback_performance(active: bool) -> bool {
        if !active {
            return set_throttling_control(0);
        }
        set_throttling_control(
            PROCESS_POWER_THROTTLING_EXECUTION_SPEED
                | PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION,
        ) || set_throttling_control(PROCESS_POWER_THROTTLING_EXECUTION_SPEED)
    }

    pub(super) fn set_awake(awake: bool) -> bool {
        let mut active = active();
        if awake {
            if active.is_some() {
                return true;
            }
            let mut reason: Vec<u16> = "rLive 正在播放"
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect();
            let context = REASON_CONTEXT {
                Version: POWER_REQUEST_CONTEXT_VERSION,
                Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
                Reason: REASON_CONTEXT_0 {
                    SimpleReasonString: reason.as_mut_ptr(),
                },
            };
            let raw = unsafe { PowerCreateRequest(&context) };
            if raw.is_null() || raw == INVALID_HANDLE_VALUE {
                return false;
            }
            let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
            if unsafe { PowerSetRequest(handle.as_raw_handle(), PowerRequestDisplayRequired) } == 0
            {
                return false;
            }
            if unsafe { PowerSetRequest(handle.as_raw_handle(), PowerRequestSystemRequired) } == 0 {
                unsafe { PowerClearRequest(handle.as_raw_handle(), PowerRequestDisplayRequired) };
                return false;
            }
            *active = Some(handle);
            true
        } else {
            let Some(handle) = active.take() else {
                return true;
            };
            let system = unsafe {
                PowerClearRequest(handle.as_raw_handle(), PowerRequestSystemRequired) != 0
            };
            let display = unsafe {
                PowerClearRequest(handle.as_raw_handle(), PowerRequestDisplayRequired) != 0
            };
            system && display
        }
    }
}

#[cfg(not(windows))]
mod platform {
    pub(super) fn set_playback_performance(_active: bool) -> bool {
        true
    }

    #[cfg(not(target_os = "android"))]
    pub(super) fn set_awake(_awake: bool) -> bool {
        true
    }
}

#[cfg(target_os = "android")]
mod android_window {
    use std::sync::Mutex;

    use nsh::jni::JNIEnv;
    use nsh::jni::objects::{JObject, JValue};

    // android.content.pm.ActivityInfo constants
    const SCREEN_ORIENTATION_UNSPECIFIED: i32 = -1;
    const SCREEN_ORIENTATION_PORTRAIT: i32 = 1;
    const SCREEN_ORIENTATION_USER_LANDSCAPE: i32 = 11;

    // android.view.WindowInsets$Type constants (API 30+)
    const INSETS_STATUS_BARS: i32 = 1;
    const INSETS_NAVIGATION_BARS: i32 = 2;
    const INSETS_SYSTEM_BARS: i32 = INSETS_STATUS_BARS | INSETS_NAVIGATION_BARS;

    // android.view.WindowInsetsController constants (API 30+)
    const BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE: i32 = 2;

    // Legacy android.view.View.SYSTEM_UI_FLAG_* constants (API < 30)
    const SYSTEM_UI_FLAG_HIDE_NAVIGATION: i32 = 0x0000_0002;
    const SYSTEM_UI_FLAG_FULLSCREEN: i32 = 0x0000_0004;
    const SYSTEM_UI_FLAG_LAYOUT_STABLE: i32 = 0x0000_0100;
    const SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION: i32 = 0x0000_0200;
    const SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN: i32 = 0x0000_0400;
    const SYSTEM_UI_FLAG_IMMERSIVE_STICKY: i32 = 0x0000_1000;
    const LEGACY_FULLSCREEN_FLAGS: i32 = SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        | SYSTEM_UI_FLAG_FULLSCREEN
        | SYSTEM_UI_FLAG_HIDE_NAVIGATION
        | SYSTEM_UI_FLAG_LAYOUT_STABLE
        | SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
        | SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN;

    struct SavedState {
        orientation: i32,
        legacy_ui_visibility: Option<i32>,
    }

    static SAVED: Mutex<Option<SavedState>> = Mutex::new(None);

    pub(super) fn set_awake(awake: bool) -> bool {
        const FLAG_KEEP_SCREEN_ON: i32 = 0x0000_0080;
        nsh::with_env(|env| {
            let Some(activity) = nsh::presenting_activity(env)? else {
                return Ok(false);
            };
            let Some(window) = get_window(env, activity.as_obj())? else {
                return Ok(false);
            };
            let method = if awake { "addFlags" } else { "clearFlags" };
            env.call_method(&window, method, "(I)V", &[JValue::Int(FLAG_KEEP_SCREEN_ON)])?;
            Ok(true)
        })
        .unwrap_or(false)
    }

    pub(super) fn apply(mode: &str) {
        let _ = nsh::with_env(|env| apply_inner(env, mode));
    }

    fn apply_inner(env: &mut JNIEnv<'_>, mode: &str) -> nsh::jni::errors::Result<()> {
        let Some(activity_ref) = nsh::presenting_activity(env)? else {
            return Ok(());
        };
        let activity = activity_ref.as_obj();
        let sdk = env
            .get_static_field("android/os/Build$VERSION", "SDK_INT", "I")?
            .i()?;

        let mut saved = SAVED
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        match mode {
            "landscape" | "portrait" => {
                if saved.is_none() {
                    let current = env
                        .call_method(activity, "getRequestedOrientation", "()I", &[])?
                        .i()?;
                    let legacy_ui_visibility = if sdk < 30 {
                        get_decor_view(env, activity)?.map(|decor| {
                            env.call_method(&decor, "getSystemUiVisibility", "()I", &[])
                                .and_then(|v| v.i())
                                .unwrap_or(0)
                        })
                    } else {
                        None
                    };
                    *saved = Some(SavedState {
                        orientation: current,
                        legacy_ui_visibility,
                    });
                }
                let requested = if mode == "portrait" {
                    SCREEN_ORIENTATION_PORTRAIT
                } else {
                    SCREEN_ORIENTATION_USER_LANDSCAPE
                };
                env.call_method(
                    activity,
                    "setRequestedOrientation",
                    "(I)V",
                    &[JValue::Int(requested)],
                )?;
                set_immersive_bars(env, activity, sdk, true, None)?;
            }
            _ => {
                let restore = saved.take();
                let orientation = restore
                    .as_ref()
                    .map(|state| state.orientation)
                    .unwrap_or(SCREEN_ORIENTATION_UNSPECIFIED);
                env.call_method(
                    activity,
                    "setRequestedOrientation",
                    "(I)V",
                    &[JValue::Int(orientation)],
                )?;
                set_immersive_bars(
                    env,
                    activity,
                    sdk,
                    false,
                    restore.and_then(|state| state.legacy_ui_visibility),
                )?;
            }
        }
        Ok(())
    }

    fn get_window<'a>(
        env: &mut JNIEnv<'a>,
        activity: &JObject<'_>,
    ) -> nsh::jni::errors::Result<Option<JObject<'a>>> {
        let window = env
            .call_method(activity, "getWindow", "()Landroid/view/Window;", &[])?
            .l()?;
        if window.is_null() {
            Ok(None)
        } else {
            Ok(Some(window))
        }
    }

    fn get_decor_view<'a>(
        env: &mut JNIEnv<'a>,
        activity: &JObject<'_>,
    ) -> nsh::jni::errors::Result<Option<JObject<'a>>> {
        let Some(window) = get_window(env, activity)? else {
            return Ok(None);
        };
        let decor = env
            .call_method(&window, "getDecorView", "()Landroid/view/View;", &[])?
            .l()?;
        if decor.is_null() {
            Ok(None)
        } else {
            Ok(Some(decor))
        }
    }

    fn set_immersive_bars(
        env: &mut JNIEnv<'_>,
        activity: &JObject<'_>,
        sdk: i32,
        hidden: bool,
        restore_legacy: Option<i32>,
    ) -> nsh::jni::errors::Result<()> {
        if sdk >= 30 {
            let Some(window) = get_window(env, activity)? else {
                return Ok(());
            };
            let controller = env
                .call_method(
                    &window,
                    "getInsetsController",
                    "()Landroid/view/WindowInsetsController;",
                    &[],
                )?
                .l()?;
            if controller.is_null() {
                return Ok(());
            }
            if hidden {
                env.call_method(
                    &controller,
                    "setSystemBarsBehavior",
                    "(I)V",
                    &[JValue::Int(BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE)],
                )?;
                env.call_method(
                    &controller,
                    "hide",
                    "(I)V",
                    &[JValue::Int(INSETS_SYSTEM_BARS)],
                )?;
            } else {
                env.call_method(
                    &controller,
                    "show",
                    "(I)V",
                    &[JValue::Int(INSETS_SYSTEM_BARS)],
                )?;
            }
        } else if let Some(decor) = get_decor_view(env, activity)? {
            let flags = if hidden {
                let current = env
                    .call_method(&decor, "getSystemUiVisibility", "()I", &[])?
                    .i()?;
                current | LEGACY_FULLSCREEN_FLAGS
            } else {
                restore_legacy.unwrap_or_else(|| {
                    env.call_method(&decor, "getSystemUiVisibility", "()I", &[])
                        .and_then(|v| v.i())
                        .unwrap_or(0)
                        & !(SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | SYSTEM_UI_FLAG_FULLSCREEN
                            | SYSTEM_UI_FLAG_HIDE_NAVIGATION)
                })
            };
            env.call_method(
                &decor,
                "setSystemUiVisibility",
                "(I)V",
                &[JValue::Int(flags)],
            )?;
        }
        Ok(())
    }
}

/// 进程级播放电源请求。
#[module]
pub struct DisplayPower;

#[module]
impl DisplayPower {
    /// 请求或释放播放期间的亮屏与系统唤醒；返回请求是否成功。
    ///
    /// `awake` 为 `false` 时释放已持有的请求，没有活动请求也返回 `true`。
    /// 失败只表示电源请求未建立或未完全清理，调用方仍应继续播放。
    pub async fn set_awake(awake: bool) -> bool {
        #[cfg(target_os = "android")]
        return run_on_main_thread(move || android_window::set_awake(awake))
            .await
            .unwrap_or(false);
        #[cfg(not(target_os = "android"))]
        platform::set_awake(awake)
    }

    /// 播放视频时关闭进程的执行和计时节流，结束后交还 Windows 管理。
    pub fn set_playback_performance(active: bool) -> bool {
        platform::set_playback_performance(active)
    }

    /// 移动端播放器全屏时控制屏幕方向与系统沉浸栏。
    ///
    /// `mode` 为 `"landscape"` 时切到横屏并隐藏状态栏与导航栏；为 `"portrait"` 时
    /// 保持竖屏并隐藏系统栏（适配竖屏视频）；为 `"normal"` 时恢复进入前的方向与系统栏。
    pub fn set_mobile_fullscreen(mode: String, cx: &mut ModuleCx) -> bool {
        #[cfg(target_os = "android")]
        {
            drop(cx.run_on_main_thread(move || android_window::apply(&mode)));
            true
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = (mode, cx);
            true
        }
    }
}
