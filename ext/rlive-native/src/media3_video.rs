#![cfg(target_os = "android")]

use std::collections::HashMap;
use std::rc::Rc;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};

use crate::live::direct;
use nsh::jni::JNIEnv;
use nsh::jni::objects::{GlobalRef, JClass, JObject, JString, JValue};
use nsh::jni::sys::{jlong, jobject};
use nsh::{ComponentContext, Components, NativeComponent};
use nsh_core::JsonValue;

fn contexts() -> MutexGuard<'static, HashMap<jlong, ComponentContext>> {
    static CONTEXTS: LazyLock<Mutex<HashMap<jlong, ComponentContext>>> =
        LazyLock::new(Mutex::default);
    CONTEXTS.lock().unwrap_or_else(|error| error.into_inner())
}

pub(crate) fn register(components: &Components) {
    components.register(
        "rlive/Media3Video",
        Rc::new(|context| Box::new(Media3Video::new(context))),
    );
}

struct Media3Video {
    handle: jlong,
    view: Arc<GlobalRef>,
}

impl Media3Video {
    fn new(context: ComponentContext) -> Self {
        static NEXT_HANDLE: AtomicI64 = AtomicI64::new(1);
        let handle = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
        let view = context
            .with_env(|env| {
                let object = env.new_object(
                    "com/shenss/rliven/Media3Video",
                    "(Landroid/content/Context;J)V",
                    &[
                        JValue::Object(context.android_context().as_obj()),
                        JValue::Long(handle),
                    ],
                )?;
                env.new_global_ref(object)
            })
            .unwrap_or_else(|error| panic!("无法创建 Android Media3 播放器：{error}"));
        contexts().insert(handle, context);
        Self {
            handle,
            view: Arc::new(view),
        }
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
            self.view.as_ref(),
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
        if let Some(source) = crate::video::direct::resolve(&token, &mode) {
            return direct_source(
                &mut env,
                &source.network,
                source.url.as_str(),
                source.audio.as_ref().map(url::Url::as_str),
                source.hls,
                0,
            );
        }
        let Some(source) = direct::resolve(&token, &mode) else {
            return Ok(JObject::null());
        };
        let live_segments = match source.format {
            direct::Format::HlsTs => 2,
            direct::Format::HlsFmp4 => 3,
            _ => 0,
        };
        direct_source(
            &mut env,
            &source.network,
            source.url.as_str(),
            None,
            source.format.is_hls(),
            live_segments,
        )
    };
    resolve()
        .map(JObject::into_raw)
        .unwrap_or(std::ptr::null_mut())
}

fn direct_source<'local>(
    env: &mut JNIEnv<'local>,
    network: &direct::Network,
    url: &str,
    audio: Option<&str>,
    hls: bool,
    live_segments: i32,
) -> nsh::jni::errors::Result<JObject<'local>> {
    let url = env.new_string(url)?;
    let audio = match audio {
        Some(audio) => env.new_string(audio)?.into(),
        None => JObject::null(),
    };
    let user_agent = env.new_string(&network.user_agent)?;
    let referrer = env.new_string(&network.referrer)?;
    let origin = match network.origin {
        Some(origin) => env.new_string(origin)?.into(),
        None => JObject::null(),
    };
    env.new_object(
        "com/shenss/rliven/Media3Video$DirectSource",
        "(Ljava/lang/String;Ljava/lang/String;ZILjava/lang/String;Ljava/lang/String;Ljava/lang/String;)V",
        &[
            JValue::Object(&url),
            JValue::Object(&audio),
            JValue::Bool(hls.into()),
            JValue::Int(live_segments),
            JValue::Object(&user_agent),
            JValue::Object(&referrer),
            JValue::Object(&origin),
        ],
    )
}

impl NativeComponent for Media3Video {
    fn view(&self) -> &GlobalRef {
        &self.view
    }

    fn set_prop(&mut self, env: &mut JNIEnv<'_>, name: &str, value: Option<&JsonValue>) {
        if name == "playerId" {
            if let Some(id) = value.and_then(JsonValue::as_f64) {
                let view = Arc::downgrade(&self.view);
                crate::video::bind_player(id as u32, move || {
                    let Some(view) = view.upgrade() else { return };
                    let _ = nsh::with_env(|env| {
                        env.call_method(view.as_ref(), "stopPlayback", "()V", &[])?;
                        Ok(())
                    });
                });
            }
            return;
        }
        let _ = self.call_with_value(env, "setProp", name, value);
    }

    fn command(&mut self, env: &mut JNIEnv<'_>, name: &str, args: &JsonValue) {
        let _ = self.call_with_value(env, "command", name, Some(args));
    }

    fn destroy(&mut self, env: &mut JNIEnv<'_>) {
        let _ = env.call_method(self.view.as_ref(), "destroy", "()V", &[]);
        contexts().remove(&self.handle);
    }
}

fn java_value<'local>(
    env: &mut JNIEnv<'local>,
    value: Option<&JsonValue>,
) -> nsh::jni::errors::Result<JObject<'local>> {
    match value {
        Some(JsonValue::Bool(value)) => env
            .call_static_method(
                "java/lang/Boolean",
                "valueOf",
                "(Z)Ljava/lang/Boolean;",
                &[JValue::Bool((*value).into())],
            )?
            .l(),
        Some(JsonValue::Number(value)) => env
            .call_static_method(
                "java/lang/Double",
                "valueOf",
                "(D)Ljava/lang/Double;",
                &[JValue::Double(value.as_f64().unwrap_or_default())],
            )?
            .l(),
        Some(JsonValue::String(value)) => Ok(env.new_string(value)?.into()),
        _ => Ok(JObject::null()),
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
    let context = contexts().get(&handle).cloned();
    if let Some(context) = context {
        context.emit(&event, data);
    }
}
