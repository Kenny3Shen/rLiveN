use super::{Session, image};
use base64::{Engine, engine::general_purpose::STANDARD};
use hashlink::LinkedHashMap;
use rlive_danmaku_engine::{DanmakuContent, DanmakuItem, DrawItem, Size, TextMeasurer};
use std::{ptr, rc::Rc};
use windows::{
    Win32::{
        Graphics::{
            Direct2D::{
                Common::{D2D_RECT_F, D2D1_COLOR_F},
                D2D1_DRAW_TEXT_OPTIONS_ENABLE_COLOR_FONT, D2D1_DRAW_TEXT_OPTIONS_NO_SNAP,
                D2D1_INTERPOLATION_MODE_LINEAR, ID2D1Bitmap1, ID2D1DeviceContext,
                ID2D1SolidColorBrush,
            },
            DirectWrite::{
                DWRITE_FACTORY_TYPE_SHARED, DWRITE_FONT_STRETCH_NORMAL, DWRITE_FONT_STYLE_NORMAL,
                DWRITE_FONT_WEIGHT_BOLD, DWRITE_TEXT_METRICS, DWRITE_WORD_WRAPPING_NO_WRAP,
                DWriteCreateFactory, IDWriteFactory, IDWriteTextFormat, IDWriteTextLayout,
            },
            Imaging::{
                CLSID_WICImagingFactory, GUID_WICPixelFormat32bppPBGRA, IWICImagingFactory,
                WICBitmapInterpolationModeLinear, WICConvertBitmapSource,
                WICDecodeMetadataCacheOnLoad,
            },
        },
        System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
        UI::Shell::SHCreateMemStream,
    },
    core::{Error, Result, w},
};
use windows_numerics::Vector2;

struct Layout {
    text: IDWriteTextLayout,
    size: Size,
}

struct Font {
    format: IDWriteTextFormat,
    layouts: LinkedHashMap<String, Rc<Layout>>,
}

impl Font {
    fn new(factory: &IDWriteFactory, size: f32) -> Result<Self> {
        unsafe {
            let format = factory.CreateTextFormat(
                w!("Segoe UI"),
                None,
                DWRITE_FONT_WEIGHT_BOLD,
                DWRITE_FONT_STYLE_NORMAL,
                DWRITE_FONT_STRETCH_NORMAL,
                size,
                w!("zh-CN"),
            )?;
            format.SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP)?;
            Ok(Self {
                format,
                layouts: LinkedHashMap::new(),
            })
        }
    }

    fn layout(&mut self, factory: &IDWriteFactory, value: &str) -> Result<Rc<Layout>> {
        if let Some(layout) = self.layouts.to_back(value) {
            return Ok(layout.clone());
        }
        let mut metrics = DWRITE_TEXT_METRICS::default();
        let utf16: Vec<u16> = value.encode_utf16().collect();
        let text = unsafe {
            let layout = factory.CreateTextLayout(&utf16, &self.format, 65536., 4096.)?;
            layout.GetMetrics(&mut metrics)?;
            layout
        };
        let size = Size {
            width: metrics.widthIncludingTrailingWhitespace,
            height: metrics.height,
        };
        let layout = Rc::new(Layout { text, size });
        if self.layouts.len() >= 512 {
            self.layouts.pop_front();
        }
        self.layouts.insert(value.to_owned(), layout.clone());
        Ok(layout)
    }
}

fn color(argb: u32) -> D2D1_COLOR_F {
    let [alpha, red, green, blue] = argb.to_be_bytes();
    D2D1_COLOR_F {
        r: red as f32 / 255.,
        g: green as f32 / 255.,
        b: blue as f32 / 255.,
        a: alpha as f32 / 255.,
    }
}

fn suffix(count: u32) -> String {
    if count > 9999 {
        " ×9999+".into()
    } else {
        format!(" ×{count}")
    }
}

pub(super) struct Text {
    dc: ID2D1DeviceContext,
    factory: IDWriteFactory,
    wic: IWICImagingFactory,
    fonts: LinkedHashMap<u32, Font>,
    images: LinkedHashMap<String, Option<ID2D1Bitmap1>>,
    foreground: ID2D1SolidColorBrush,
    shadow: ID2D1SolidColorBrush,
    outline: ID2D1SolidColorBrush,
    stroke: f32,
    error: Option<Error>,
}

impl Text {
    pub fn new(dc: &ID2D1DeviceContext) -> Result<Self> {
        unsafe {
            let brush = || dc.CreateSolidColorBrush(&D2D1_COLOR_F::default(), None);
            Ok(Self {
                dc: dc.clone(),
                factory: DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?,
                wic: CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?,
                fonts: LinkedHashMap::new(),
                images: LinkedHashMap::new(),
                foreground: brush()?,
                shadow: brush()?,
                outline: brush()?,
                stroke: 0.,
                error: None,
            })
        }
    }

    pub fn style(&mut self, session: &Session) {
        self.stroke = session.stroke;
        unsafe {
            self.shadow.SetColor(&color(session.shadow));
            self.outline.SetColor(&color(session.outline));
        }
    }

    fn decode(&self, data: &str) -> Option<ID2D1Bitmap1> {
        let bytes = STANDARD.decode(data.split_once(";base64,")?.1).ok()?;
        unsafe {
            let stream = SHCreateMemStream(Some(&bytes))?;
            let decoder = self
                .wic
                .CreateDecoderFromStream(&stream, ptr::null(), WICDecodeMetadataCacheOnLoad)
                .ok()?;
            let frame = decoder.GetFrame(0).ok()?;
            let (mut width, mut height) = (0, 0);
            frame.GetSize(&mut width, &mut height).ok()?;
            if width == 0 || height == 0 || width.max(height) > 2048 {
                return None;
            }
            let scaler = self.wic.CreateBitmapScaler().ok()?;
            scaler
                .Initialize(
                    &frame,
                    width.min(128),
                    height.min(128),
                    WICBitmapInterpolationModeLinear,
                )
                .ok()?;
            let converted = WICConvertBitmapSource(&GUID_WICPixelFormat32bppPBGRA, &scaler).ok()?;
            self.dc.CreateBitmapFromWicBitmap(&converted, None).ok()
        }
    }

    fn bitmap(&mut self, source: &str) -> Option<ID2D1Bitmap1> {
        if let Some(bitmap) = self.images.to_back(source) {
            return bitmap.clone();
        }
        let bitmap = self.decode(&image(source)?);
        if self.images.len() >= 128 {
            self.images.pop_front();
        }
        self.images.insert(source.to_owned(), bitmap.clone());
        bitmap
    }

    fn layout(&mut self, value: &str, size: f32) -> Result<Rc<Layout>> {
        let key = size.to_bits();
        if !self.fonts.contains_key(&key) {
            if self.fonts.len() >= 4 {
                self.fonts.pop_front();
            }
            self.fonts.insert(key, Font::new(&self.factory, size)?);
        }
        self.fonts
            .to_back(&key)
            .unwrap()
            .layout(&self.factory, value)
    }

    fn measure_runs(&mut self, item: &DanmakuItem, font_size: f32, count: u32) -> Result<Size> {
        let side = font_size * 1.35;
        let mut size = Size {
            width: 4.,
            height: side,
        };
        for part in &item.content {
            match part {
                DanmakuContent::Text(value) => {
                    let layout = self.layout(value, font_size)?;
                    size.width += layout.size.width;
                    size.height = size.height.max(layout.size.height);
                }
                DanmakuContent::Image { .. } => size.width += side + 2.,
            }
        }
        if count > 1 {
            size.width += self.layout(&suffix(count), font_size)?.size.width;
        }
        Ok(size)
    }

    pub fn check_measurement(&mut self) -> Result<()> {
        self.error.take().map_or(Ok(()), Err)
    }

    fn paint(&self, layout: &Layout, left: f32, center: f32) {
        let origin = Vector2::new(left, center - layout.size.height * 0.5);
        let options = D2D1_DRAW_TEXT_OPTIONS_NO_SNAP;
        unsafe {
            self.dc.DrawTextLayout(
                origin + Vector2::unit_y(),
                &layout.text,
                &self.shadow,
                options,
            );
            if self.stroke > 0. {
                let radius = self.stroke;
                let diagonal = radius * std::f32::consts::FRAC_1_SQRT_2;
                for (dx, dy) in [
                    (-radius, 0.),
                    (radius, 0.),
                    (0., -radius),
                    (0., radius),
                    (-diagonal, -diagonal),
                    (diagonal, diagonal),
                    (-diagonal, diagonal),
                    (diagonal, -diagonal),
                ] {
                    self.dc.DrawTextLayout(
                        origin + Vector2::new(dx, dy),
                        &layout.text,
                        &self.outline,
                        options,
                    );
                }
            }
            self.dc.DrawTextLayout(
                origin,
                &layout.text,
                &self.foreground,
                options | D2D1_DRAW_TEXT_OPTIONS_ENABLE_COLOR_FONT,
            );
        }
    }

    pub fn draw(&mut self, draw: &DrawItem) -> Result<()> {
        let item = &draw.item;
        let center = draw.y + draw.height * 0.5;
        let side = draw.font_size * 1.35;
        let mut left = draw.x + 2.;
        unsafe {
            self.foreground.SetColor(&color(item.color | (255 << 24)));
            self.foreground.SetOpacity(draw.opacity);
            self.shadow.SetOpacity(draw.opacity);
            self.outline.SetOpacity(draw.opacity);
            if item.own {
                let border = D2D_RECT_F {
                    left: draw.x,
                    top: draw.y,
                    right: draw.x + draw.width,
                    bottom: draw.y + draw.height,
                };
                self.dc.DrawRectangle(&border, &self.foreground, 1., None);
            }
        }
        for part in &item.content {
            match part {
                DanmakuContent::Text(value) => {
                    let layout = self.layout(value, draw.font_size)?;
                    self.paint(&layout, left, center);
                    left += layout.size.width;
                }
                DanmakuContent::Image { source, .. } => {
                    if let Some(bitmap) = self.bitmap(source) {
                        let rect = D2D_RECT_F {
                            left: left + 1.,
                            top: center - side * 0.5,
                            right: left + 1. + side,
                            bottom: center + side * 0.5,
                        };
                        unsafe {
                            self.dc.DrawBitmap(
                                &bitmap,
                                Some(&rect),
                                draw.opacity,
                                D2D1_INTERPOLATION_MODE_LINEAR,
                                None,
                                None,
                            );
                        }
                    } else {
                        let fallback = self.layout("[表情]", side * 0.32)?;
                        self.paint(
                            &fallback,
                            left + 1. + (side - fallback.size.width) * 0.5,
                            center,
                        );
                    }
                    left += side + 2.;
                }
            }
        }
        if draw.count > 1 {
            let counter = self.layout(&suffix(draw.count), draw.font_size)?;
            self.paint(&counter, left, center);
        }
        Ok(())
    }
}

impl TextMeasurer for Text {
    fn measure(&mut self, item: &DanmakuItem, font_size: f32, count: u32) -> Size {
        self.measure_runs(item, font_size, count)
            .unwrap_or_else(|error| {
                self.error = Some(error);
                Size::default()
            })
    }
}
