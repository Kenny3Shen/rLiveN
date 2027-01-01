use libloading::os::windows::{LOAD_LIBRARY_SEARCH_SYSTEM32, Library};
use std::{
    ffi::{c_char, c_void},
    path::PathBuf,
    sync::OnceLock,
};

#[repr(C)]
pub(super) struct RenderParam {
    pub type_: i32,
    pub data: *mut c_void,
}

pub(super) const MPV_RENDER_PARAM_INVALID: i32 = 0;
pub(super) const MPV_RENDER_PARAM_API_TYPE: i32 = 1;
pub(super) const MPV_RENDER_PARAM_NEXT_FRAME_INFO: i32 = 11;
pub(super) const MPV_RENDER_PARAM_SKIP_RENDERING: i32 = 13;
pub(super) const MPV_RENDER_PARAM_D3D11_INIT_PARAMS: i32 = 21;
pub(super) const MPV_RENDER_PARAM_D3D11_FBO: i32 = 22;
pub(super) const MPV_RENDER_UPDATE_FRAME: u64 = 1;
pub(super) const MPV_RENDER_FRAME_INFO_PRESENT: u64 = 1;
pub(super) const MPV_RENDER_FRAME_INFO_REDRAW: u64 = 2;
pub(super) const MPV_RENDER_FRAME_INFO_REPEAT: u64 = 4;

type Handle = *mut c_void;
type UpdateCallback = unsafe extern "C" fn(*mut c_void);

macro_rules! mpv_api {
    ($($name:ident: fn($($arg:ty),*) $(-> $ret:ty)?;)+) => {
        pub(super) struct Api {
            $(pub $name: unsafe extern "C" fn($($arg),*) $(-> $ret)?,)+
            _library: Library,
        }

        impl Api {
            fn load(path: PathBuf) -> Result<Self, String> {
                let library = unsafe { Library::load_with_flags(path, LOAD_LIBRARY_SEARCH_SYSTEM32) }
                    .map_err(|err| format!("无法加载 libmpv：{err}"))?;
                let api = Self {
                    $($name: *unsafe { library.get(concat!("mpv_", stringify!($name), "\0").as_bytes()) }
                        .map_err(|_| concat!("缺少 libmpv 接口：", stringify!($name)))?,)+
                    _library: library,
                };
                let version = unsafe { (api.client_api_version)() };
                if version >> 16 != 2 || version & 0xffff < 6 {
                    return Err("libmpv 不支持 D3D11 渲染接口".into());
                }
                Ok(api)
            }
        }
    };
}

mpv_api! {
    client_api_version: fn() -> u32;
    create: fn() -> Handle;
    set_option_string: fn(Handle, *const c_char, *const c_char) -> i32;
    initialize: fn(Handle) -> i32;
    terminate_destroy: fn(Handle);
    command: fn(Handle, *const *const c_char) -> i32;
    set_property_string: fn(Handle, *const c_char, *const c_char) -> i32;
    get_property: fn(Handle, *const c_char, i32, *mut c_void) -> i32;
    observe_property: fn(Handle, u64, *const c_char, i32) -> i32;
    wait_event: fn(Handle, f64) -> *mut c_void;
    wakeup: fn(Handle);
    render_context_create: fn(*mut Handle, Handle, *mut RenderParam) -> i32;
    render_context_render: fn(Handle, *mut RenderParam) -> i32;
    render_context_get_info: fn(Handle, RenderParam) -> i32;
    render_context_update: fn(Handle) -> u64;
    render_context_set_update_callback: fn(Handle, Option<UpdateCallback>, *mut c_void);
    render_context_free: fn(Handle);
}

fn library_path() -> Option<PathBuf> {
    let directory = if cfg!(debug_assertions) {
        PathBuf::from(std::env::var_os("LOCALAPPDATA")?)
            .join("rLiveN")
            .join("build")
            .join("libmpv-0.42.0")
    } else {
        std::env::current_exe().ok()?.parent()?.to_owned()
    };
    directory
        .is_absolute()
        .then(|| directory.join("libmpv-2.dll"))
}

pub(super) fn api() -> Result<&'static Api, String> {
    static API: OnceLock<Result<Api, String>> = OnceLock::new();
    API.get_or_init(|| {
        if std::env::var_os("RLIVE_WINDOWS_PLAYER").as_deref() == Some("nsh".as_ref()) {
            return Err("已选择 NSH Video".to_owned());
        }
        Api::load(library_path().ok_or("无法定位 libmpv 目录")?)
    })
    .as_ref()
    .map_err(Clone::clone)
}

pub(super) fn check(code: i32) -> Result<(), String> {
    if code < 0 {
        Err(format!("libmpv 操作失败（{code}）"))
    } else {
        Ok(())
    }
}
