use std::sync::OnceLock;

use nsh::jni::objects::{GlobalRef, JClass, JObject, JValue};
use nsh::jni::{JNIEnv, errors};

pub(crate) fn application_context<'local>(env: &JNIEnv<'local>) -> errors::Result<JObject<'local>> {
    let global = ndk_context::android_context().context();
    let raw = env.get_native_interface();
    unsafe {
        let new_local = (**raw)
            .NewLocalRef
            .ok_or(errors::Error::JNIEnvMethodNotFound("NewLocalRef"))?;
        let local = new_local(raw, global.cast());
        if local.is_null() {
            return Err(errors::Error::NullPtr("application context"));
        }
        Ok(JObject::from_raw(local))
    }
}

fn device(env: &mut JNIEnv<'_>) -> errors::Result<&'static JObject<'static>> {
    static DEVICE: OnceLock<GlobalRef> = OnceLock::new();
    if let Some(device) = DEVICE.get() {
        return Ok(device.as_obj());
    }
    let context = application_context(env)?;
    let loader = env
        .call_method(&context, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?
        .l()?;
    let name = env.new_string("com.shenss.rliven.AndroidDevice")?;
    let class = env
        .call_method(
            loader,
            "loadClass",
            "(Ljava/lang/String;)Ljava/lang/Class;",
            &[JValue::Object(&name)],
        )?
        .l()?;
    let instance = env.new_object(
        JClass::from(class),
        "(Landroid/content/Context;)V",
        &[JValue::Object(&context)],
    )?;
    let global = env.new_global_ref(instance)?;
    Ok(DEVICE.get_or_init(|| global).as_obj())
}

pub(crate) fn with_device<T>(
    call: impl FnOnce(&mut JNIEnv<'_>, &JObject<'_>) -> errors::Result<T>,
) -> errors::Result<T> {
    nsh::with_env(|env| {
        let device = device(env)?;
        call(env, device)
    })
}

pub(crate) fn with_activity(
    call: impl FnOnce(&mut JNIEnv<'_>, &JObject<'_>, &JObject<'_>) -> errors::Result<bool>,
) -> bool {
    with_device(|env, device| {
        let Some(activity) = nsh::presenting_activity(env)? else {
            return Ok(false);
        };
        call(env, device, activity.as_obj())
    })
    .unwrap_or(false)
}
