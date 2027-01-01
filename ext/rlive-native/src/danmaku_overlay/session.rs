use super::{OverlayMessage, OverlayUpdate, pending};
use nsh_core::JsonValue;
use rlive_danmaku_engine::{
    DanmakuConfig, DanmakuContent, DanmakuEngine, DanmakuItem, DanmakuMode, PlaybackAnchor, Rect,
};

#[derive(Default)]
pub(super) struct Session {
    pub engine: DanmakuEngine,
    #[cfg(all(debug_assertions, target_os = "android"))]
    pub oldest_live_ms: Option<u64>,
    pub stroke: f32,
    pub shadow: u32,
    pub outline: u32,
    id: Option<u32>,
    font_size: f32,
    lanes: Vec<u32>,
}

impl Session {
    pub fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) -> bool {
        name != "config" || value.is_none_or(|value| self.drain(value))
    }

    pub fn command(&mut self, name: &str, args: &JsonValue) -> bool {
        name == "drain" && self.drain(args)
    }

    fn drain(&mut self, value: &JsonValue) -> bool {
        let Some(id) = value
            .as_f64()
            .filter(|id| id.fract() == 0. && (1.0..=u32::MAX as f64).contains(id))
        else {
            return false;
        };
        let id = id as u32;
        if *self.id.get_or_insert(id) != id {
            return false;
        }
        let Some(updates) = pending().get_mut(&id).map(std::mem::take) else {
            return false;
        };
        for (now_ms, update) in updates {
            self.apply(now_ms, update);
        }
        true
    }

    fn apply(&mut self, now_ms: u64, update: OverlayUpdate) {
        let refresh = update.style.is_some() || update.reserved_lanes.is_some();
        if let Some(style) = update.style {
            let appearance = style.appearance;
            self.font_size = appearance.font_size as f32;
            self.stroke = appearance.font_stroke;
            self.outline = style.outline;
            self.shadow = style.shadow;
            self.engine.configure(DanmakuConfig {
                font_size: self.font_size,
                opacity: appearance.opacity,
                area: appearance.area,
                speed: appearance.speed as f32,
                duration_ms: if style.video { 16000 } else { 30000 },
                fixed_ms: if style.video && style.reduced_motion {
                    2000
                } else {
                    4000
                },
                merge: style.merge_window_ms > 0,
                merge_window_ms: style.merge_window_ms,
                reduced_motion: style.reduced_motion,
                max_extrapolation_ms: 750,
                max_fps: style.max_fps,
                horizontal_gap: if style.video { 16. } else { 4. },
                ..Default::default()
            });
        }
        if let Some(lanes) = update.reserved_lanes {
            self.lanes = lanes;
        }
        if refresh {
            let height = (self.font_size * 1.4).round().max(16.);
            self.engine.set_reserved_regions(
                self.lanes
                    .iter()
                    .map(|lane| Rect {
                        x: 0.,
                        y: *lane as f32 * height,
                        width: 65536.,
                        height,
                    })
                    .collect(),
            );
        }
        if let Some(clock) = update.clock {
            let anchor = PlaybackAnchor {
                position_ms: clock.position_ms,
                now_ms,
                playing: clock.playing,
                rate: clock.rate,
            };
            if clock.seek {
                self.engine.seek(anchor);
            } else {
                self.engine.sync_clock(anchor);
            }
        }
        if let Some(batch) = update.batch {
            #[cfg(all(debug_assertions, target_os = "android"))]
            if batch.live && !batch.items.is_empty() {
                self.oldest_live_ms.get_or_insert(now_ms);
            }
            let items = batch
                .items
                .into_iter()
                .map(|entry| entry.into_item(self.font_size))
                .collect();
            if batch.live {
                self.engine.append_batch(items);
            } else if let (Some(start), Some(end)) = (batch.start_ms, batch.end_ms) {
                self.engine.replace_segment(start, end, items);
            } else {
                self.engine.load_timeline(items);
            }
        }
    }
}

impl OverlayMessage {
    fn into_item(self, font_size: f32) -> DanmakuItem {
        let mode = match self.mode {
            4 => DanmakuMode::Bottom,
            5 => DanmakuMode::Top,
            6 => DanmakuMode::Right,
            _ => DanmakuMode::Left,
        };
        let size = font_size * 1.35;
        let mut content = Vec::new();
        for part in self.spans.unwrap_or_default() {
            if let Some(text) = part.text {
                content.push(DanmakuContent::Text(text));
            } else if let Some(url) = part
                .image
                .and_then(|source| crate::images::safe_image_url(&source))
            {
                content.push(DanmakuContent::Image {
                    source: url.into(),
                    width: size + 2.,
                    height: size,
                });
            } else {
                content.clear();
                break;
            }
        }
        if content.is_empty() {
            content.push(DanmakuContent::Text(self.text));
        }
        DanmakuItem {
            id: self.id,
            time_ms: self.time_ms,
            content,
            color: self.color,
            mode,
            own: self.own,
            mergeable: self.mergeable,
        }
    }
}

#[cfg(debug_assertions)]
impl Drop for Session {
    fn drop(&mut self) {
        #[cfg(target_os = "android")]
        log::info!("弹幕统计 {:?}", self.engine.stats());
        #[cfg(not(target_os = "android"))]
        eprintln!("弹幕统计 {:?}", self.engine.stats());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::danmaku_overlay::{DanmakuDisplay, OverlayClock, OverlaySpan};

    #[test]
    fn closed_or_foreign_queue_never_reaches_current_view() {
        let id = u32::MAX;
        pending().insert(id, Vec::new());
        let update = OverlayUpdate {
            style: None,
            clock: Some(OverlayClock {
                position_ms: 1000,
                playing: true,
                rate: 1.,
                seek: false,
            }),
            batch: None,
            reserved_lanes: Some(vec![2]),
        };
        assert!(DanmakuDisplay::submit(id, update.clone()));
        let mut view = Session::default();
        assert!(view.set_prop("config", Some(&id.into())));
        assert_eq!(view.lanes, [2]);
        assert!(!view.command("drain", &1.into()));
        for _ in 0..64 {
            assert!(DanmakuDisplay::submit(id, update.clone()));
        }
        assert!(!DanmakuDisplay::submit(id, update.clone()));
        DanmakuDisplay::close(id);
        assert!(!DanmakuDisplay::submit(id, update));
        assert!(!view.command("drain", &id.into()));
        assert!(!Session::default().set_prop("config", Some(&id.into())));
    }

    #[test]
    fn modes_and_emotes_use_validated_sources() {
        let message = OverlayMessage {
            id: 1,
            time_ms: 0,
            text: "[表情]".into(),
            color: 0,
            mode: 6,
            own: false,
            mergeable: false,
            spans: Some(vec![OverlaySpan {
                text: None,
                image: Some("https://i0.hdslb.com/emote.png".into()),
            }]),
        };
        let item = message.clone().into_item(20.);
        assert_eq!(item.mode, DanmakuMode::Right);
        assert!(matches!(
            item.content[0],
            DanmakuContent::Image {
                width: 29.,
                height: 27.,
                ..
            }
        ));
        let invalid = OverlayMessage {
            spans: Some(vec![OverlaySpan {
                text: None,
                image: Some("file:///example".into()),
            }]),
            ..message
        };
        assert_eq!(
            invalid.into_item(20.).content,
            [DanmakuContent::Text("[表情]".into())]
        );
    }
}
