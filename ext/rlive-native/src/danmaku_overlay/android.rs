use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::rc::Rc;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};

use super::{Session, image, now_ms};
use base64::{Engine, engine::general_purpose::STANDARD};
use hashlink::LinkedHashMap;
use nsh::jni::JNIEnv;
use nsh::jni::objects::{GlobalRef, JByteArray, JClass, JFloatArray, JIntArray, JObject, JValue};
use nsh::jni::sys::{jboolean, jbyteArray, jfloat, jint, jlong};
use nsh::{ComponentContext, Components, NativeComponent};
use nsh_core::JsonValue;
use rlive_danmaku_engine::{
    DanmakuContent, DanmakuItem, DanmakuMode, Frame, Renderer, Size, TextMeasurer, Viewport,
};

const LAYOUT_SLOTS: usize = 512;
const CLOSED: jlong = -3;
const FRAME_FAILED: jlong = -2;
const IDLE: jlong = -1;

pub(crate) fn register(components: &Components) {
    components.register(
        "rlive/DanmakuOverlay",
        Rc::new(|context| Box::new(Overlay::new(context))),
    );
}

struct Overlay {
    handle: jlong,
    view: GlobalRef,
}
struct Surface {
    context: ComponentContext,
    session: Session,
    cache: Cache,
    configured: bool,
    #[cfg(debug_assertions)]
    stats: SurfaceStats,
}

#[cfg(debug_assertions)]
#[derive(Default)]
struct SurfaceStats {
    next_report: u64,
    batch_frames: u64,
    total_wait_ms: u64,
    max_wait_ms: u64,
}

fn surfaces() -> MutexGuard<'static, HashMap<jlong, Surface>> {
    static SURFACES: LazyLock<Mutex<HashMap<jlong, Surface>>> = LazyLock::new(Mutex::default);
    SURFACES.lock().unwrap_or_else(|error| error.into_inner())
}

fn fail(handle: jlong) {
    let removed = surfaces().remove(&handle);
    if let Some(mut surface) = removed {
        surface.session.engine.record_render_error();
        surface.context.emit("error", serde_json::json!({}));
    }
}

impl Overlay {
    fn new(context: ComponentContext) -> Self {
        static NEXT: AtomicI64 = AtomicI64::new(1);
        let handle = NEXT.fetch_add(1, Ordering::Relaxed);
        let result = context.with_env(|env| {
            let view = env.new_object(
                "com/shenss/rliven/DanmakuOverlay",
                "(Landroid/content/Context;JI)V",
                &[
                    JValue::Object(context.android_context().as_obj()),
                    JValue::Long(handle),
                    JValue::Int(LAYOUT_SLOTS as i32),
                ],
            )?;
            env.new_global_ref(view)
        });
        let view = match result {
            Ok(view) => {
                surfaces().insert(
                    handle,
                    Surface {
                        context,
                        session: Session::default(),
                        cache: Cache::default(),
                        configured: false,
                        #[cfg(debug_assertions)]
                        stats: SurfaceStats::default(),
                    },
                );
                view
            }
            Err(_) => {
                context.emit("error", serde_json::json!({}));
                context
                    .with_env(|env| {
                        let empty = env.new_object(
                            "android/view/View",
                            "(Landroid/content/Context;)V",
                            &[JValue::Object(context.android_context().as_obj())],
                        )?;
                        env.new_global_ref(empty)
                    })
                    .expect("无法创建空白占位视图")
            }
        };
        Self { handle, view }
    }
    fn update(&self, env: &mut JNIEnv<'_>, apply: impl FnOnce(&mut Session) -> bool) {
        let success = {
            let mut instances = surfaces();
            let Some(surface) = instances.get_mut(&self.handle) else {
                return;
            };
            surface.configured = true;
            apply(&mut surface.session)
        };
        if !success || env.call_method(&self.view, "wake", "()V", &[]).is_err() {
            let _ = env.exception_clear();
            fail(self.handle);
            let _ = env.call_method(&self.view, "destroy", "()V", &[]);
        }
    }
}

impl NativeComponent for Overlay {
    fn view(&self) -> &GlobalRef {
        &self.view
    }
    fn set_prop(&mut self, env: &mut JNIEnv<'_>, name: &str, value: Option<&JsonValue>) {
        if name == "config" && value.is_some() {
            self.update(env, |session| session.set_prop(name, value));
        }
    }
    fn command(&mut self, env: &mut JNIEnv<'_>, name: &str, args: &JsonValue) {
        self.update(env, |session| session.command(name, args));
    }
    fn destroy(&mut self, env: &mut JNIEnv<'_>) {
        if surfaces().remove(&self.handle).is_some() {
            let _ = env.call_method(&self.view, "destroy", "()V", &[]);
        }
    }
}

struct Layout {
    item: Arc<DanmakuItem>,
    slot: usize,
    size: Size,
}
#[derive(Default)]
struct Cache {
    layouts: LinkedHashMap<usize, Layout>,
    packet: Vec<u8>,
    pending: Vec<usize>,
    metrics: Vec<f32>,
    words: Vec<i32>,
    font_size: f32,
    merge: bool,
}
struct Canvas<'env, 'local> {
    env: &'env mut JNIEnv<'local>,
    view: JObject<'local>,
    buffer: JIntArray<'local>,
    cache: &'env mut Cache,
    failed: bool,
}

impl Canvas<'_, '_> {
    fn ensure<'item>(
        &mut self,
        items: impl ExactSizeIterator<Item = &'item Arc<DanmakuItem>>,
    ) -> Result<(), ()> {
        if items.len() > LAYOUT_SLOTS {
            return Err(());
        }
        let cache = &mut self.cache;
        let fresh = cache.layouts.is_empty();
        cache.packet.clear();
        cache.pending.clear();
        for item in items {
            let key = Arc::as_ptr(item) as usize;
            if cache.layouts.to_back(&key).is_some() {
                continue;
            }
            let slot = if cache.layouts.len() == LAYOUT_SLOTS {
                cache.layouts.pop_front().ok_or(())?.1.slot
            } else {
                cache.layouts.len()
            };
            cache.layouts.insert(
                key,
                Layout {
                    item: item.clone(),
                    slot,
                    size: Size::default(),
                },
            );
            cache.pending.push(key);
            let bytes = &mut cache.packet;
            bytes.extend((slot as u32).to_le_bytes());
            let count_slots = if !cache.merge || !item.mergeable {
                0_u32
            } else if item.own && item.mode == DanmakuMode::Top {
                2
            } else {
                1
            };
            bytes.extend(count_slots.to_le_bytes());
            bytes.extend((item.content.len() as u32).to_le_bytes());
            for part in &item.content {
                let (text, image) = match part {
                    DanmakuContent::Text(text) => (text, false),
                    DanmakuContent::Image { source, .. } => (source, true),
                };
                let len = i32::try_from(text.len()).map_err(|_| ())?;
                bytes.extend((if image { -len } else { len }).to_le_bytes());
                bytes.extend_from_slice(text.as_bytes());
            }
        }
        if cache.pending.is_empty() {
            return Ok(());
        }
        let env = &mut self.env;
        let bytes = env.byte_array_from_slice(&cache.packet).map_err(|_| ())?;
        let bytes = env.auto_local(bytes);
        let result = env
            .call_method(
                &self.view,
                "measureBatch",
                "([BFZ)[F",
                &[
                    JValue::Object(&bytes),
                    JValue::Float(cache.font_size),
                    JValue::Bool(fresh.into()),
                ],
            )
            .and_then(|value| value.l())
            .map_err(|_| ())?;
        let result = env.auto_local(JFloatArray::from(result));
        cache.metrics.resize(cache.pending.len() * 2, 0.);
        env.get_float_array_region(&*result, 0, &mut cache.metrics)
            .map_err(|_| ())?;
        for (key, pair) in cache.pending.iter().zip(cache.metrics.chunks_exact(2)) {
            cache.layouts.get_mut(key).ok_or(())?.size = Size {
                width: pair[0],
                height: pair[1],
            };
        }
        Ok(())
    }
}

impl TextMeasurer for Canvas<'_, '_> {
    fn prepare(&mut self, items: &[Arc<DanmakuItem>], font_size: f32, merge: bool) {
        if self.cache.font_size != font_size || self.cache.merge != merge {
            self.cache.layouts.clear();
            self.cache.font_size = font_size;
            self.cache.merge = merge;
        }
        if !self.failed && self.ensure(items.iter()).is_err() {
            self.failed = true;
        }
    }
    fn measure(&mut self, item: &DanmakuItem, _font_size: f32, _count: u32) -> Size {
        let key = std::ptr::from_ref(item) as usize;
        if let Some(layout) = self.cache.layouts.get(&key) {
            return layout.size;
        }
        self.failed = true;
        Size::default()
    }
}

impl Renderer for Canvas<'_, '_> {
    type Error = ();
    fn render(&mut self, frame: &Frame) -> Result<(), ()> {
        if self.failed {
            return Err(());
        }
        self.ensure(frame.items.iter().map(|draw| &draw.item))?;
        let words = &mut self.cache.words;
        for draw in &frame.items {
            let key = Arc::as_ptr(&draw.item) as usize;
            let layout = self.cache.layouts.get(&key).ok_or(())?;
            words.extend([
                layout.slot as i32,
                draw.x.to_bits() as i32,
                draw.y.to_bits() as i32,
                layout.item.color as i32,
                (draw.opacity * 255.).round() as i32,
                draw.count.min(10_000) as i32,
                i32::from(layout.item.own),
            ]);
        }
        self.env
            .set_int_array_region(&self.buffer, 0, words)
            .map_err(|_| ())
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_shenss_rliven_DanmakuOverlay_frame<'local>(
    mut env: JNIEnv<'local>,
    view: JObject<'local>,
    handle: jlong,
    buffer: JIntArray<'local>,
    reset: jboolean,
    width: jint,
    height: jint,
    density: jfloat,
    left: jint,
    top: jint,
    right: jint,
    bottom: jint,
) -> jlong {
    let result = catch_unwind(AssertUnwindSafe(|| {
        let mut instances = surfaces();
        let Some(surface) = instances.get_mut(&handle) else {
            return Ok(CLOSED);
        };
        let session = &mut surface.session;
        if reset != 0 {
            surface.cache = Cache::default();
            session.engine.invalidate_layout();
        }
        session.engine.set_viewport(Viewport {
            width: width as f32 / density,
            height: height as f32 / density,
            density,
            inset_left: left as f32 / density,
            inset_top: top as f32 / density,
            inset_right: right as f32 / density,
            inset_bottom: bottom as f32 / density,
        });
        let mut canvas = Canvas {
            env: &mut env,
            view,
            buffer,
            cache: &mut surface.cache,
            failed: false,
        };
        let now = now_ms();
        let frame = session.engine.frame(now, &mut canvas);
        #[cfg(debug_assertions)]
        let report = !frame.items.is_empty() && now >= surface.stats.next_report;
        #[cfg(not(debug_assertions))]
        let report = false;
        canvas.cache.words.clear();
        canvas.cache.words.extend([
            frame.items.len() as i32,
            session.stroke.to_bits() as i32,
            session.shadow as i32,
            session.outline as i32,
            i32::from(surface.configured),
            i32::from(report),
        ]);
        canvas.render(&frame)?;
        #[cfg(debug_assertions)]
        {
            let stats = &mut surface.stats;
            if let Some(submitted) = session.oldest_live_ms.take() {
                let wait = now_ms().saturating_sub(submitted);
                stats.batch_frames += 1;
                stats.total_wait_ms += wait;
                stats.max_wait_ms = stats.max_wait_ms.max(wait);
            }
            if report {
                stats.next_report = now + 10_000;
                log::info!(
                    "弹幕帧 handle={handle} time={now} {:?} batch_frames={} total_wait_ms={} max_wait_ms={}",
                    session.engine.stats(),
                    stats.batch_frames,
                    stats.total_wait_ms,
                    stats.max_wait_ms,
                );
            }
        }
        Ok::<_, ()>(frame.next_wake.map_or(IDLE, |delay| {
            delay.as_nanos().min(jlong::MAX as u128) as jlong
        }))
    }));
    if let Ok(Ok(delay)) = result {
        delay
    } else {
        let _ = env.exception_clear();
        FRAME_FAILED
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_shenss_rliven_DanmakuOverlay_status(
    _: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    code: jint,
) {
    if code < 0 {
        fail(handle);
        return;
    }
    if let Some(surface) = surfaces().get_mut(&handle) {
        if code == 0 {
            surface.session.engine.record_render_error();
        } else if surface.configured {
            surface.context.emit("ready", serde_json::json!({}));
        }
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_shenss_rliven_DanmakuOverlay_images(
    env: JNIEnv<'_>,
    _: JClass<'_>,
    request: JByteArray<'_>,
) -> jbyteArray {
    catch_unwind(AssertUnwindSafe(|| {
        let input = env.convert_byte_array(request).ok()?;
        let mut result = Vec::new();
        for source in std::str::from_utf8(&input).ok()?.lines().take(8) {
            let bytes = image(source)
                .and_then(|data| {
                    let (_, encoded) = data.split_once(',')?;
                    (encoded.len() <= 1024 * 1024)
                        .then(|| STANDARD.decode(encoded).ok())
                        .flatten()
                })
                .unwrap_or_default();
            result.extend((bytes.len() as u32).to_le_bytes());
            result.extend(bytes);
        }
        Some(env.byte_array_from_slice(&result).ok()?.into_raw())
    }))
    .ok()
    .flatten()
    .unwrap_or(std::ptr::null_mut())
}
