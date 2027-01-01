#![cfg(target_os = "android")]

use std::collections::HashMap;
use std::rc::Rc;
use std::sync::{Mutex, OnceLock};

use crate::live::direct;
use nsh::jni::JNIEnv;
use nsh::jni::objects::{GlobalRef, JClass, JObject, JString, JValue};
use nsh::jni::sys::{jlong, jobject};
use nsh::{ComponentContext, Components, NativeComponent};
use nsh_core::JsonValue;

static CONTEXTS: OnceLock<Mutex<HashMap<u64, ComponentContext>>> = OnceLock::new();

fn contexts() -> &'static Mutex<HashMap<u64, ComponentContext>> {
    CONTEXTS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn register(components: &Components) {
    components.register(
        "rlive/Media3Video",
        Rc::new(|context| Box::new(Media3Video::new(context))),
    );
}

struct Media3Video {
    handle: u64,
    view: GlobalRef,
}

impl Media3Video {
    fn new(context: ComponentContext) -> Self {
        static NEXT_HANDLE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let handle = loop {
            let candidate = NEXT_HANDLE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let mut all = contexts().lock().unwrap_or_else(|error| error.into_inner());
            if let std::collections::hash_map::Entry::Vacant(entry) = all.entry(candidate) {
                entry.insert(context.clone());
                break candidate;
            }
        };
        let view = context
            .with_env(|env| {
                let class = env.find_class("com/shenss/rliven/Media3Video")?;
                let object = env.new_object(
                    class,
                    "(Landroid/content/Context;J)V",
                    &[
                        JValue::Object(context.android_context().as_obj()),
                        JValue::Long(handle as jlong),
                    ],
                )?;
                env.new_global_ref(object)
            })
            .unwrap_or_else(|error| panic!("无法创建 Android Media3 播放器：{error}"));
        Self { handle, view }
    }

    fn call_with_value(
        &self,
        env: &mut JNIEnv<'_>,
        method: &str,
        name: &str,
        value: Option<&JsonValue>,
    ) -> nsh::jni::errors::Result<()> {
        let name = env.new_string(name)?;
        let value = java_value(env, value)?;
        env.call_method(
            &self.view,
            method,
            "(Ljava/lang/String;Ljava/lang/Object;)V",
            &[JValue::Object(&name), JValue::Object(&value)],
        )?;
        Ok(())
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_shenss_rliven_Media3Video_resolveDirect(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    token: JString<'_>,
    mode: JString<'_>,
) -> jobject {
    let mut resolve = || -> nsh::jni::errors::Result<_> {
        let token = String::from(env.get_string(&token)?);
        let mode = String::from(env.get_string(&mode)?);
        let Some(source) = direct::resolve(&token, &mode) else {
            return Ok(JObject::null());
        };
        let network = &source.network;
        let url = env.new_string(source.url.as_str())?;
        let user_agent = env.new_string(&network.user_agent)?;
        let referrer = env.new_string(&network.referrer)?;
        let origin = match network.origin {
            Some(origin) => env.new_string(origin)?.into(),
            None => JObject::null(),
        };
        let live_segments = match source.format {
            direct::Format::HlsTs => 2,
            direct::Format::HlsFmp4 => 3,
            _ => 0,
        };
        env.new_object(
            "com/shenss/rliven/Media3Video$DirectSource",
            "(Ljava/lang/String;ZILjava/lang/String;Ljava/lang/String;Ljava/lang/String;)V",
            &[
                JValue::Object(&url),
                JValue::Bool(source.format.is_hls().into()),
                JValue::Int(live_segments),
                JValue::Object(&user_agent),
                JValue::Object(&referrer),
                JValue::Object(&origin),
            ],
        )
    };
    resolve()
        .map(JObject::into_raw)
        .unwrap_or(std::ptr::null_mut())
}

impl NativeComponent for Media3Video {
    fn view(&self) -> &GlobalRef {
        &self.view
    }

    fn set_prop(&mut self, env: &mut JNIEnv<'_>, name: &str, value: Option<&JsonValue>) {
        let _ = self.call_with_value(env, "setProp", name, value);
    }

    fn command(&mut self, env: &mut JNIEnv<'_>, name: &str, args: &JsonValue) {
        let _ = self.call_with_value(env, "command", name, Some(args));
    }

    fn destroy(&mut self, env: &mut JNIEnv<'_>) {
        let _ = env.call_method(&self.view, "destroy", "()V", &[]);
        contexts()
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(&self.handle);
    }
}

fn java_value<'local>(
    env: &mut JNIEnv<'local>,
    value: Option<&JsonValue>,
) -> nsh::jni::errors::Result<JObject<'local>> {
    let Some(value) = value else {
        return Ok(JObject::null());
    };
    match value {
        JsonValue::Null => Ok(JObject::null()),
        JsonValue::Bool(value) => {
            let value = env.call_static_method(
                "java/lang/Boolean",
                "valueOf",
                "(Z)Ljava/lang/Boolean;",
                &[JValue::Bool((*value).into())],
            )?;
            value.l()
        }
        JsonValue::Number(value) => {
            let value = value.as_f64().unwrap_or_default();
            let value = env.call_static_method(
                "java/lang/Double",
                "valueOf",
                "(D)Ljava/lang/Double;",
                &[JValue::Double(value)],
            )?;
            value.l()
        }
        JsonValue::String(value) => Ok(env.new_string(value)?.into()),
        _ => Ok(env.new_string(value.to_string())?.into()),
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_shenss_rliven_Media3Video_emit(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    event: JString<'_>,
    data: JString<'_>,
) {
    let Ok(event) = env.get_string(&event).map(String::from) else {
        return;
    };
    let Ok(data) = env.get_string(&data).map(String::from) else {
        return;
    };
    let Ok(data) = serde_json::from_str::<JsonValue>(&data) else {
        return;
    };
    let context = contexts()
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .get(&(handle as u64))
        .cloned();
    if let Some(context) = context {
        context.emit(&event, data);
    }
}
