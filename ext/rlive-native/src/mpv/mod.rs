mod ffi;
mod session;
mod surface;

fn report(ctx: &nsh_platform_windows::ComponentContext, error: impl std::fmt::Display) {
    ctx.emit(
        "error",
        serde_json::json!({"code": "MPV_BACKEND", "message": error.to_string()}),
    );
}

pub(super) fn register(components: &nsh_platform_windows::Components) {
    surface::register(components);
}
