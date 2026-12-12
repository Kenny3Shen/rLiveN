//! 播放期间的进程级亮屏和调度请求。
//!
//! 使用 `PowerCreateRequest` 与 `PowerSetRequest` 持有显示器和系统请求，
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

    pub(super) fn set_awake(_awake: bool) -> bool {
        true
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
    pub fn set_awake(awake: bool) -> bool {
        platform::set_awake(awake)
    }

    /// 播放视频时关闭进程的执行和计时节流，结束后交还 Windows 管理。
    pub fn set_playback_performance(active: bool) -> bool {
        platform::set_playback_performance(active)
    }
}
