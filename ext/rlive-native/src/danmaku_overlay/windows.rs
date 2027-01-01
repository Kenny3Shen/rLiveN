mod graphics;
mod text;
mod worker;

use nsh_platform_windows::{ComponentContext, Components, NativeComponent, Placement};
use serde_json::{Value, json};
use std::{
    rc::Rc,
    sync::mpsc::{self, Receiver, SyncSender},
    thread,
};
use windows::{
    Win32::Graphics::{
        DirectComposition::{
            IDCompositionDesktopDevice, IDCompositionRectangleClip, IDCompositionVisual2,
            IDCompositionVisual3,
        },
        Dxgi::IDXGISwapChain1,
    },
    core::{Interface, Result as WinResult},
};

use super::{Session, image, now_ms};

pub(crate) fn register(components: &Components) {
    components.register(
        "rlive/DanmakuOverlay",
        Rc::new(|ctx| Box::new(Overlay::new(ctx))),
    );
}

struct Layers {
    viewport: IDCompositionVisual2,
    content: IDCompositionVisual2,
    crop: IDCompositionRectangleClip,
    last: Option<Placement>,
}

impl Layers {
    fn create(device: &IDCompositionDesktopDevice) -> WinResult<Self> {
        unsafe {
            let viewport = device.CreateVisual()?;
            let content = device.CreateVisual()?;
            let crop = device.CreateRectangleClip()?;
            content.SetClip(&crop)?;
            viewport.AddVisual(&content, false, None)?;
            Ok(Self {
                viewport,
                content,
                crop,
                last: None,
            })
        }
    }

    fn place(&mut self, at: Placement) -> WinResult<()> {
        if self.last == Some(at) {
            return Ok(());
        }
        unsafe {
            self.viewport.SetClip2(&at.clip)?;
            if let Ok(layer) = self.viewport.cast::<IDCompositionVisual3>() {
                layer.SetOpacity2(at.alpha.clamp(0.0, 1.0))?;
            }
            self.content.SetTransform2(&at.matrix)?;
            self.crop.SetRight2(at.size.0.max(0) as f32)?;
            self.crop.SetBottom2(at.size.1.max(0) as f32)?;
            let [top_left, top_right, bottom_right, bottom_left] = at.radii;
            self.crop.SetTopLeftRadiusX2(top_left)?;
            self.crop.SetTopLeftRadiusY2(top_left)?;
            self.crop.SetTopRightRadiusX2(top_right)?;
            self.crop.SetTopRightRadiusY2(top_right)?;
            self.crop.SetBottomRightRadiusX2(bottom_right)?;
            self.crop.SetBottomRightRadiusY2(bottom_right)?;
            self.crop.SetBottomLeftRadiusX2(bottom_left)?;
            self.crop.SetBottomLeftRadiusY2(bottom_left)?;
        }
        self.last = Some(at);
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq)]
struct Bounds {
    pixels: (u32, u32),
    density: f32,
}

impl Default for Bounds {
    fn default() -> Self {
        Self {
            pixels: (0, 0),
            density: 1.0,
        }
    }
}

enum Message {
    Bounds(Bounds),
    Prop(String, Option<Value>),
    Command(String, Value),
}

struct Overlay {
    ctx: ComponentContext,
    layers: Option<Layers>,
    chain: Option<IDXGISwapChain1>,
    chains: Receiver<IDXGISwapChain1>,
    input: Option<SyncSender<Message>>,
    bounds: Bounds,
}

impl Overlay {
    fn new(ctx: ComponentContext) -> Self {
        let (input, messages) = mpsc::sync_channel(128);
        let (output, chains) = mpsc::channel();
        let events = ctx.clone();
        let worker = thread::Builder::new()
            .name("rlive-danmaku".into())
            .spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    worker::run(&events, messages, output)
                }));
                if !matches!(result, Ok(Ok(()))) {
                    events.emit("error", json!({}));
                }
            });
        if worker.is_err() {
            ctx.emit("error", json!({}));
        }
        Self {
            ctx,
            layers: None,
            chain: None,
            chains,
            input: worker.ok().map(|_| input),
            bounds: Bounds::default(),
        }
    }

    fn fail(&mut self) {
        if self.input.take().is_some() {
            self.ctx.emit("error", json!({}));
        }
    }

    fn send(&mut self, message: Message) {
        if let Some(input) = &self.input
            && input.try_send(message).is_err()
        {
            self.fail();
        }
    }

    fn attach(&mut self, device: &IDCompositionDesktopDevice) -> WinResult<IDCompositionVisual2> {
        let layers = Layers::create(device)?;
        if let Some(chain) = &self.chain {
            unsafe { layers.content.SetContent(chain)? };
        }
        let root = layers.viewport.clone();
        self.layers = Some(layers);
        Ok(root)
    }

    fn place(&mut self, at: Option<Placement>) -> WinResult<()> {
        let mut pixels = (0, 0);
        if let (Some(at), Some(layers)) = (at, self.layers.as_mut()) {
            layers.place(at)?;
            if let Some(chain) = self.chains.try_iter().last() {
                unsafe { layers.content.SetContent(&chain)? };
                if self.chain.is_none() {
                    self.ctx.emit("ready", json!({}));
                }
                self.chain = Some(chain);
            }
            if at.alpha > 0.0 && at.size.0 > 0 && at.size.1 > 0 {
                pixels = (at.size.0 as u32, at.size.1 as u32);
            }
        }
        if pixels != self.bounds.pixels {
            self.bounds.pixels = pixels;
            self.send(Message::Bounds(self.bounds));
        }
        Ok(())
    }
}

impl NativeComponent for Overlay {
    fn composed(&self) -> bool {
        true
    }

    fn visual(&mut self, device: &IDCompositionDesktopDevice) -> Option<IDCompositionVisual2> {
        self.attach(device).map_err(|_| self.fail()).ok()
    }

    fn placed(&mut self, at: Option<Placement>) {
        if self.place(at).is_err() {
            self.fail();
        }
    }

    fn set_prop(&mut self, name: &str, value: Option<&Value>) {
        if name == "density" {
            self.bounds.density = value
                .and_then(Value::as_f64)
                .unwrap_or(1.0)
                .clamp(0.25, 8.0) as f32;
            self.send(Message::Bounds(self.bounds));
        } else {
            self.send(Message::Prop(name.to_owned(), value.cloned()));
        }
    }

    fn command(&mut self, name: &str, args: &Value) {
        self.send(Message::Command(name.to_owned(), args.clone()));
    }
}
