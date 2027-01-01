use super::{Bounds, Session, text::Text};
use rlive_danmaku_engine::{Frame, Renderer};
use windows::{
    Win32::{
        Foundation::{E_FAIL, HANDLE, WAIT_OBJECT_0},
        Graphics::{
            Direct2D::{
                Common::{D2D1_ALPHA_MODE_PREMULTIPLIED, D2D1_PIXEL_FORMAT},
                D2D1_BITMAP_OPTIONS_CANNOT_DRAW, D2D1_BITMAP_OPTIONS_TARGET,
                D2D1_BITMAP_PROPERTIES1, D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE, D2D1CreateDevice,
                ID2D1DeviceContext,
            },
            Direct3D::D3D_DRIVER_TYPE_HARDWARE,
            Direct3D11::{
                D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_SDK_VERSION, D3D11CreateDevice,
                ID3D11Device,
            },
            Dxgi::{
                Common::{
                    DXGI_ALPHA_MODE_PREMULTIPLIED, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_UNKNOWN,
                    DXGI_SAMPLE_DESC,
                },
                CreateDXGIFactory2, DXGI_SCALING_STRETCH, DXGI_SWAP_CHAIN_DESC1,
                DXGI_SWAP_CHAIN_FLAG_FRAME_LATENCY_WAITABLE_OBJECT,
                DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL, DXGI_USAGE_RENDER_TARGET_OUTPUT, IDXGIDevice,
                IDXGIFactory2, IDXGISurface, IDXGISwapChain1, IDXGISwapChain2,
            },
        },
        System::Threading::WaitForSingleObject,
    },
    core::{Error, Interface, Owned, Result},
};

pub(super) struct Graphics {
    pub chain: IDXGISwapChain1,
    pub text: Text,
    dc: ID2D1DeviceContext,
    bounds: Bounds,
    latency: Owned<HANDLE>,
    pending_present: bool,
    empty: bool,
}

impl Graphics {
    pub fn new(bounds: Bounds) -> Result<Self> {
        unsafe {
            let mut device: Option<ID3D11Device> = None;
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_HARDWARE,
                Default::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                None,
            )?;
            let device = device.ok_or_else(|| Error::from(E_FAIL))?;
            let dxgi = device.cast::<IDXGIDevice>()?;
            let dc = D2D1CreateDevice(&dxgi, None)?.CreateDeviceContext(Default::default())?;
            dc.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
            let factory: IDXGIFactory2 = CreateDXGIFactory2(Default::default())?;
            let desc = DXGI_SWAP_CHAIN_DESC1 {
                Width: bounds.pixels.0,
                Height: bounds.pixels.1,
                BufferCount: 2,
                BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC {
                    Count: 1,
                    Quality: 0,
                },
                AlphaMode: DXGI_ALPHA_MODE_PREMULTIPLIED,
                Scaling: DXGI_SCALING_STRETCH,
                SwapEffect: DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL,
                Flags: DXGI_SWAP_CHAIN_FLAG_FRAME_LATENCY_WAITABLE_OBJECT.0 as u32,
                ..Default::default()
            };
            let chain = factory.CreateSwapChainForComposition(&device, &desc, None)?;
            let queue = chain.cast::<IDXGISwapChain2>()?;
            queue.SetMaximumFrameLatency(1)?;
            let latency = Owned::new(queue.GetFrameLatencyWaitableObject());
            if latency.is_invalid() {
                return Err(E_FAIL.into());
            }
            let text = Text::new(&dc)?;
            Ok(Self {
                chain,
                text,
                dc,
                bounds: Bounds {
                    density: 0.0,
                    ..bounds
                },
                latency,
                pending_present: true,
                empty: false,
            })
        }
    }

    pub fn prepare(&mut self, bounds: Bounds, session: &Session) -> Result<()> {
        if self.pending_present {
            if unsafe { WaitForSingleObject(*self.latency, 500) } != WAIT_OBJECT_0 {
                return Err(E_FAIL.into());
            }
            self.pending_present = false;
        }
        if self.bounds != bounds {
            unsafe {
                self.dc.SetTarget(None);
                if self.bounds.pixels != bounds.pixels {
                    self.chain.ResizeBuffers(
                        0,
                        bounds.pixels.0,
                        bounds.pixels.1,
                        DXGI_FORMAT_UNKNOWN,
                        DXGI_SWAP_CHAIN_FLAG_FRAME_LATENCY_WAITABLE_OBJECT,
                    )?;
                }
                let surface: IDXGISurface = self.chain.GetBuffer(0)?;
                let dpi = 96.0 * bounds.density;
                let properties = D2D1_BITMAP_PROPERTIES1 {
                    pixelFormat: D2D1_PIXEL_FORMAT {
                        format: DXGI_FORMAT_B8G8R8A8_UNORM,
                        alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED,
                    },
                    dpiX: dpi,
                    dpiY: dpi,
                    bitmapOptions: D2D1_BITMAP_OPTIONS_TARGET | D2D1_BITMAP_OPTIONS_CANNOT_DRAW,
                    ..Default::default()
                };
                let bitmap = self
                    .dc
                    .CreateBitmapFromDxgiSurface(&surface, Some(&properties))?;
                self.dc.SetTarget(&bitmap);
                self.dc.SetDpi(dpi, dpi);
            }
            self.bounds = bounds;
            self.empty = false;
        }
        self.text.style(session);
        Ok(())
    }
}

impl Renderer for Graphics {
    type Error = Error;

    fn render(&mut self, frame: &Frame) -> Result<()> {
        self.text.check_measurement()?;
        if self.empty && frame.items.is_empty() {
            return Ok(());
        }
        unsafe {
            self.dc.BeginDraw();
            self.dc.Clear(None);
            let drawn = frame.items.iter().try_for_each(|item| self.text.draw(item));
            self.dc.EndDraw(None, None)?;
            drawn?;
            self.chain.Present(1, Default::default()).ok()?;
        }
        self.pending_present = true;
        self.empty = frame.items.is_empty();
        Ok(())
    }
}
