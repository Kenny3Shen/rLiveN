use std::{
    ffi::c_void,
    ptr,
    rc::Rc,
    sync::{Arc, Mutex, mpsc},
    thread,
    time::Duration,
};

use nsh_platform_windows::{ComponentContext, Components, NativeComponent, Placement};
use serde_json::{Value, json};
use windows::{
    Win32::Graphics::{
        Direct3D::D3D_DRIVER_TYPE_HARDWARE,
        Direct3D11::{
            D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_CREATE_DEVICE_VIDEO_SUPPORT, D3D11_SDK_VERSION,
            D3D11CreateDevice, ID3D11Device, ID3D11Multithread, ID3D11Texture2D,
        },
        DirectComposition::{
            IDCompositionDesktopDevice, IDCompositionRectangleClip, IDCompositionVisual2,
            IDCompositionVisual3,
        },
        Dxgi::{
            Common::{
                DXGI_ALPHA_MODE_IGNORE, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_UNKNOWN,
                DXGI_SAMPLE_DESC,
            },
            CreateDXGIFactory2, DXGI_SCALING_STRETCH, DXGI_SWAP_CHAIN_DESC1,
            DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL, DXGI_USAGE_RENDER_TARGET_OUTPUT, IDXGIFactory2,
            IDXGISwapChain1,
        },
    },
    core::{Interface, Result as WinResult},
};

use super::{
    ffi::{self, Api, RenderParam},
    session::{Message, Player},
};

pub(super) fn register(components: &Components) {
    components.register("rlive/MpvVideo", Rc::new(|ctx| Box::new(Surface::new(ctx))));
}

fn report(ctx: &ComponentContext, error: impl std::fmt::Display) {
    ctx.emit("backendError", json!({"message": error.to_string()}));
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

type Size = (u32, u32);

struct Surface {
    ctx: ComponentContext,
    input: mpsc::Sender<Message>,
    ready: mpsc::Receiver<IDXGISwapChain1>,
    chain: Option<IDXGISwapChain1>,
    layers: Option<Layers>,
    size: Arc<Mutex<Size>>,
    wake: mpsc::SyncSender<()>,
}

impl Surface {
    fn new(ctx: ComponentContext) -> Self {
        let (input, messages) = mpsc::channel();
        let (output, ready) = mpsc::channel();
        let (wake, updates) = mpsc::sync_channel(1);
        let size = Arc::new(Mutex::new((0, 0)));
        let worker = Worker {
            ctx: ctx.clone(),
            size: size.clone(),
            wake: wake.clone(),
            updates,
        };
        if let Err(err) = thread::Builder::new()
            .name("rlive-mpv-render".into())
            .spawn(move || {
                if let Err(err) = worker.play(output, messages) {
                    report(&worker.ctx, err);
                }
            })
        {
            report(&ctx, err);
        }
        Self {
            ctx,
            input,
            ready,
            chain: None,
            layers: None,
            size,
            wake,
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

    fn update(&mut self, at: Option<Placement>) -> WinResult<()> {
        let mut size = (0, 0);
        if let (Some(at), Some(layers)) = (at, self.layers.as_mut()) {
            if self.chain.is_none()
                && let Ok(chain) = self.ready.try_recv()
            {
                unsafe { layers.content.SetContent(&chain)? };
                self.chain = Some(chain);
            }
            layers.place(at)?;
            if self.chain.is_some() && at.alpha > 0.0 && at.size.0 > 0 && at.size.1 > 0 {
                size = (at.size.0 as u32, at.size.1 as u32);
            }
        }
        let mut previous = self.size.lock().unwrap_or_else(|err| err.into_inner());
        if size != *previous {
            *previous = size;
            let _ = self.wake.try_send(());
        }
        Ok(())
    }
}

impl NativeComponent for Surface {
    fn composed(&self) -> bool {
        true
    }

    fn visual(&mut self, device: &IDCompositionDesktopDevice) -> Option<IDCompositionVisual2> {
        self.attach(device)
            .map_err(|err| report(&self.ctx, err))
            .ok()
    }

    fn placed(&mut self, at: Option<Placement>) {
        if let Err(err) = self.update(at) {
            report(&self.ctx, err);
        }
    }

    fn set_prop(&mut self, name: &str, value: Option<&Value>) {
        let _ = self.input.send(Message::Prop(
            name.into(),
            value.cloned().unwrap_or_default(),
        ));
    }

    fn command(&mut self, name: &str, args: &Value) {
        let _ = self.input.send(Message::Command(name.into(), args.clone()));
    }
}

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn graphics() -> Result<(ID3D11Device, IDXGISwapChain1)> {
    let mut device = None;
    unsafe {
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            Default::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            None,
        )?;
        let device = device.ok_or("无法创建 D3D11 视频设备")?;
        if let Ok(guard) = device.cast::<ID3D11Multithread>() {
            let _ = guard.SetMultithreadProtected(true);
        }
        let factory: IDXGIFactory2 = CreateDXGIFactory2(Default::default())?;
        let desc = DXGI_SWAP_CHAIN_DESC1 {
            Width: 1,
            Height: 1,
            BufferCount: 2,
            BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            AlphaMode: DXGI_ALPHA_MODE_IGNORE,
            Scaling: DXGI_SCALING_STRETCH,
            SwapEffect: DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL,
            ..Default::default()
        };
        let chain = factory.CreateSwapChainForComposition(&device, &desc, None)?;
        Ok((device, chain))
    }
}

struct Worker {
    ctx: ComponentContext,
    size: Arc<Mutex<Size>>,
    wake: mpsc::SyncSender<()>,
    updates: mpsc::Receiver<()>,
}

impl Worker {
    fn play(
        &self,
        output: mpsc::Sender<IDXGISwapChain1>,
        messages: mpsc::Receiver<Message>,
    ) -> Result<()> {
        let api = ffi::api()?;
        let (device, chain) = graphics()?;
        if output.send(chain.clone()).is_err() {
            return Ok(());
        }
        self.ctx.redraw();
        let player = Player::new(api)?;
        let renderer = Renderer::create(api, &player, &device, self.wake.clone())?;
        thread::scope(|scope| {
            let ctx = &self.ctx;
            let session = &player;
            let wake = self.wake.clone();
            thread::Builder::new()
                .name("rlive-mpv-session".into())
                .spawn_scoped(scope, move || {
                    session.run(ctx, messages);
                    session.stop();
                    let _ = wake.try_send(());
                })?;
            let outcome = self.render(&player, &renderer, &chain);
            player.stop();
            drop(renderer);
            outcome
        })
    }

    fn render(&self, player: &Player, renderer: &Renderer, chain: &IDXGISwapChain1) -> Result<()> {
        let mut previous = (0, 0);
        let mut pending = false;
        let mut presented = false;
        while !player.stopped() {
            let size = *self.size.lock().unwrap_or_else(|err| err.into_inner());
            let visible = size != (0, 0);
            let changed = size != previous;
            previous = size;
            let update = renderer.update();
            if update && !presented && !pending && renderer.has_new_frame()? {
                pending = true;
            }
            if visible && (update || changed || pending) {
                if changed {
                    unsafe {
                        chain.ResizeBuffers(
                            0,
                            size.0,
                            size.1,
                            DXGI_FORMAT_UNKNOWN,
                            Default::default(),
                        )?
                    };
                }
                if renderer.present(chain)? && pending && !player.stopped() {
                    self.ctx.emit("firstFrame", json!({}));
                    presented = true;
                    pending = false;
                }
            } else if update {
                renderer.skip()?;
            }
            if visible && pending {
                let _ = self.updates.recv_timeout(Duration::from_millis(200));
            } else {
                self.updates.recv()?;
            }
        }
        Ok(())
    }
}

#[repr(C)]
struct D3DParam(*mut c_void);

#[repr(C)]
#[derive(Default)]
struct FrameInfo {
    flags: u64,
    target_time: i64,
}

fn param<T>(type_: i32, value: &mut T) -> RenderParam {
    RenderParam {
        type_,
        data: ptr::from_mut(value).cast(),
    }
}

fn end() -> RenderParam {
    RenderParam {
        type_: ffi::MPV_RENDER_PARAM_INVALID,
        data: ptr::null_mut(),
    }
}

unsafe extern "C" fn request_frame(data: *mut c_void) {
    let wake = unsafe { &*data.cast::<mpsc::SyncSender<()>>() };
    let _ = wake.try_send(());
}

struct Renderer {
    api: &'static Api,
    raw: *mut c_void,
    wake: Box<mpsc::SyncSender<()>>,
}

impl Renderer {
    fn create(
        api: &'static Api,
        player: &Player,
        device: &ID3D11Device,
        wake: mpsc::SyncSender<()>,
    ) -> Result<Self> {
        let mut init = D3DParam(device.as_raw());
        let mut params = [
            RenderParam {
                type_: ffi::MPV_RENDER_PARAM_API_TYPE,
                data: c"d3d11".as_ptr().cast_mut().cast(),
            },
            param(ffi::MPV_RENDER_PARAM_D3D11_INIT_PARAMS, &mut init),
            end(),
        ];
        let mut raw = ptr::null_mut();
        unsafe {
            ffi::check((api.render_context_create)(
                &mut raw,
                player.handle(),
                params.as_mut_ptr(),
            ))?;
            let mut renderer = Self {
                api,
                raw,
                wake: Box::new(wake),
            };
            (api.render_context_set_update_callback)(
                raw,
                Some(request_frame),
                ptr::from_mut(&mut *renderer.wake).cast(),
            );
            Ok(renderer)
        }
    }

    fn update(&self) -> bool {
        let changes = unsafe { (self.api.render_context_update)(self.raw) };
        changes & ffi::MPV_RENDER_UPDATE_FRAME != 0
    }

    fn has_new_frame(&self) -> Result<bool> {
        let mut info = FrameInfo::default();
        let query = param(ffi::MPV_RENDER_PARAM_NEXT_FRAME_INFO, &mut info);
        ffi::check(unsafe { (self.api.render_context_get_info)(self.raw, query) })?;
        let redraw = ffi::MPV_RENDER_FRAME_INFO_REDRAW | ffi::MPV_RENDER_FRAME_INFO_REPEAT;
        Ok(info.flags & ffi::MPV_RENDER_FRAME_INFO_PRESENT != 0 && info.flags & redraw == 0)
    }

    fn skip(&self) -> Result<()> {
        let mut skip = 1i32;
        let mut params = [
            param(ffi::MPV_RENDER_PARAM_SKIP_RENDERING, &mut skip),
            end(),
        ];
        ffi::check(unsafe { (self.api.render_context_render)(self.raw, params.as_mut_ptr()) })?;
        Ok(())
    }

    fn present(&self, chain: &IDXGISwapChain1) -> Result<bool> {
        unsafe {
            let texture: ID3D11Texture2D = chain.GetBuffer(0)?;
            let mut target = D3DParam(texture.as_raw());
            let mut params = [param(ffi::MPV_RENDER_PARAM_D3D11_FBO, &mut target), end()];
            ffi::check((self.api.render_context_render)(
                self.raw,
                params.as_mut_ptr(),
            ))?;
            let result = chain.Present(0, Default::default());
            result.ok()?;
            Ok(result.0 == 0)
        }
    }
}

impl Drop for Renderer {
    fn drop(&mut self) {
        unsafe {
            (self.api.render_context_set_update_callback)(self.raw, None, ptr::null_mut());
            (self.api.render_context_free)(self.raw);
        }
    }
}
