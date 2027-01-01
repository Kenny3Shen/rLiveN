mod ffi;
mod session;
mod surface;

pub(crate) fn available() -> bool {
    ffi::api().is_ok()
}

pub(super) fn register(components: &nsh_platform_windows::Components) {
    surface::register(components);
}
