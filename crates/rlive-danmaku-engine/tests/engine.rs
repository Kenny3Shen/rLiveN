use rlive_danmaku_engine::{DanmakuMode::*, *};
use std::{sync::Arc, time::Duration};

#[derive(Default)]
struct Measure {
    calls: usize,
    prepared: usize,
}

impl TextMeasurer for Measure {
    fn prepare(&mut self, items: &[Arc<DanmakuItem>], _: f32, _: bool) {
        assert!(items.len() <= 128);
        self.prepared += 1;
    }
    fn measure(&mut self, item: &DanmakuItem, font_size: f32, count: u32) -> Size {
        self.calls += 1;
        let mut size = Size {
            width: if count == 10_000 { 70. } else { 0. },
            height: font_size,
        };
        for part in &item.content {
            match part {
                DanmakuContent::Text(_) => size.width += 40.,
                DanmakuContent::Image { width, height, .. } => {
                    size.width += *width;
                    size.height = size.height.max(*height);
                }
            }
        }
        size
    }
}

fn item(id: u64, time_ms: u64, mode: DanmakuMode) -> DanmakuItem {
    DanmakuItem {
        id,
        time_ms,
        mode,
        content: vec![DanmakuContent::Text(id.to_string())],
        color: 0xffffff,
        own: false,
        mergeable: true,
    }
}

fn sample(position_ms: u64, now_ms: u64) -> PlaybackAnchor {
    PlaybackAnchor {
        position_ms,
        now_ms,
        rate: 1.,
        playing: true,
    }
}
fn config() -> DanmakuConfig {
    DanmakuConfig {
        area: 1.,
        duration_ms: 1_000,
        fixed_ms: 1_000,
        ..Default::default()
    }
}
fn viewport(height: f32) -> Viewport {
    Viewport {
        width: 400.,
        height,
        ..Default::default()
    }
}
fn engine(height: f32) -> DanmakuEngine {
    let mut engine = DanmakuEngine::new();
    engine.set_viewport(viewport(height));
    engine.configure(config());
    engine.sync_clock(sample(0, 0));
    engine
}
fn ids(frame: &Frame) -> Vec<u64> {
    frame.items.iter().map(|entry| entry.item.id).collect()
}

#[test]
fn overtaking_and_opposing_traffic_need_a_clear_track() {
    for mode in [Left, Right] {
        let mut engine = engine(20.);
        let mut measure = Measure::default();
        let mut wide = item(2, 150, mode);
        wide.content.push(DanmakuContent::Image {
            source: "image".into(),
            width: 200.,
            height: 20.,
        });
        let opposite = if mode == Left { Right } else { Left };
        engine.load_timeline(vec![
            item(1, 0, mode),
            wide,
            item(3, 151, opposite),
            item(4, 152, mode),
        ]);
        let result = engine.frame(152, &mut measure);
        assert_eq!(ids(&result), [1, 4]);
        assert_eq!(engine.stats().dropped_collision, 2);
        for time in [500, 999] {
            let frame = engine.frame(time, &mut measure);
            assert!((frame.items[0].x - frame.items[1].x).abs() >= 52.);
        }
        assert_eq!(measure.calls, 4);
    }
}

#[test]
fn self_echo_uses_free_rows_below_reserved_chat_outside_scrolling_area() {
    let mut engine = engine(100.);
    engine.configure(DanmakuConfig {
        area: 0.2,
        ..config()
    });
    engine.set_reserved_regions(vec![Rect {
        x: 0.,
        y: 0.,
        width: 400.,
        height: 20.,
    }]);
    let mut echo = item(2, 0, Top);
    echo.own = true;
    engine.append_batch(vec![item(1, 0, Left), echo]);
    let frame = engine.frame(0, &mut Measure::default());
    assert_eq!(ids(&frame), [2]);
    assert!(frame.items[0].y >= 20.);
}

#[test]
fn reserved_rows_safe_insets_fixed_modes_and_priority() {
    let mut engine = engine(76.);
    engine.set_viewport(Viewport {
        inset_top: 3.,
        inset_bottom: 7.,
        ..viewport(76.)
    });
    engine.set_reserved_regions(vec![Rect {
        x: 180.,
        y: 3.,
        width: 50.,
        height: 10.,
    }]);
    let mut measure = Measure::default();
    engine.append_batch(vec![item(1, 0, Left), item(2, 0, Left)]);
    let first = engine.frame(0, &mut measure);
    assert_eq!(first.items[0].y, 26.);
    engine.append_batch(vec![item(3, 10, Bottom), item(4, 10, Top)]);
    let fixed = engine.frame(10, &mut measure);
    assert_eq!(ids(&fixed), [3, 4]);
    assert_eq!((fixed.items[0].y, fixed.items[1].y), (49., 26.));
    engine.append_batch(vec![DanmakuItem {
        own: true,
        ..item(5, 20, Top)
    }]);
    assert_eq!(ids(&engine.frame(20, &mut measure)), [3, 5]);
    assert_eq!(ids(&engine.frame(15_019, &mut measure)), [5]);
    assert_eq!(engine.frame(15_020, &mut measure).next_wake, None);
}

#[test]
fn live_merges_only_eligible_messages_and_reserves_dynamic_count() {
    let mut engine = engine(240.);
    let mut measure = Measure::default();
    engine.configure(DanmakuConfig {
        merge: true,
        merge_window_ms: 100,
        ..config()
    });
    let mut first = item(1, 0, Left);
    first.content.push(DanmakuContent::Image {
        source: "emote".into(),
        width: 25.,
        height: 29.,
    });
    let second = DanmakuItem {
        id: 2,
        time_ms: 50,
        ..first.clone()
    };
    engine.append_batch(vec![second, first.clone()]);
    let frame = engine.frame(0, &mut measure);
    assert_eq!(frame.items[0].count, 1);
    assert_eq!((frame.items[0].width, frame.items[0].height), (135., 29.));
    engine.append_batch(vec![
        DanmakuItem {
            own: true,
            id: 3,
            time_ms: 55,
            ..first.clone()
        },
        DanmakuItem {
            mergeable: false,
            id: 4,
            time_ms: 55,
            ..first.clone()
        },
        DanmakuItem {
            id: 5,
            time_ms: 160,
            ..first
        },
    ]);
    let result = engine.frame(160, &mut measure);
    assert_eq!(ids(&result), [1, 3, 4, 5]);
    assert_eq!(result.items[0].count, 2);
    assert_eq!(result.items[2].width, 65.);
    assert_eq!(engine.stats().merged, 1);
    engine.set_viewport(Viewport {
        width: 800.,
        ..viewport(240.)
    });
    assert_eq!(engine.frame(170, &mut measure).items[0].count, 2);
    assert_eq!(engine.stats().cache_hits, 4);
}

#[test]
fn recording_does_not_reveal_future_counts_or_advance_while_paused() {
    let mut engine = engine(140.);
    let mut measure = Measure::default();
    engine.configure(DanmakuConfig {
        merge: true,
        ..config()
    });
    let first = item(1, 10, Left);
    engine.load_timeline(vec![
        first.clone(),
        DanmakuItem {
            id: 2,
            time_ms: 100,
            ..first
        },
    ]);
    assert_eq!(engine.frame(15, &mut measure).items[0].count, 1);
    engine.sync_clock(PlaybackAnchor {
        playing: false,
        ..sample(15, 15)
    });
    let paused = engine.frame(300, &mut measure);
    assert_eq!(paused.next_wake, None);
    assert_eq!(paused.position_ms, 15);
    engine.sync_clock(PlaybackAnchor {
        rate: 2.,
        ..sample(15, 300)
    });
    let resumed = engine.frame(350, &mut measure);
    assert_eq!(resumed.position_ms, 115);
    assert_eq!(resumed.items[0].count, 2);
    engine.seek(sample(90, 380));
    assert_eq!(engine.frame(380, &mut measure).items[0].count, 1);
}

#[test]
fn vod_refresh_preserves_unrelated_items_and_seek_only_measures_visible_window() {
    let mut engine = engine(200.);
    let mut measure = Measure::default();
    engine.load_timeline((0..10_000).map(|id| item(id, id * 1000, Right)).collect());
    engine.seek(sample(360_250, 100));
    let before = engine.frame(100, &mut measure);
    assert_eq!(ids(&before), [360]);
    engine.replace_segment(
        360_100,
        361_000,
        vec![item(6, 360_100, Top), item(7, 361_000, Top)],
    );
    let refreshed = engine.frame(100, &mut measure);
    assert_eq!(ids(&refreshed), [360, 6]);
    assert!(Arc::ptr_eq(&before.items[0].item, &refreshed.items[0].item));
    assert_eq!(before.items[0].x, refreshed.items[0].x);
    engine.replace_segment(360_100, 361_000, vec![]);
    assert_eq!(ids(&engine.frame(100, &mut measure)), [360]);
    engine.seek(sample(361_250, 800));
    assert_eq!(ids(&engine.frame(800, &mut measure)), [361]);
    assert_eq!(measure.calls, 3);
}

#[test]
fn short_video_switch_clears_resources_and_waits_for_actual_playback() {
    let mut engine = engine(100.);
    let mut measure = Measure::default();
    engine.append_batch(vec![item(1, 0, Left)]);
    let weak = Arc::downgrade(&engine.frame(0, &mut measure).items[0].item);
    engine.clear();
    assert!(weak.upgrade().is_none());
    engine.load_timeline(vec![item(2, 0, Right)]);
    engine.sync_clock(PlaybackAnchor {
        playing: false,
        ..sample(0, 50)
    });
    assert!(engine.frame(60, &mut measure).items.is_empty());
    engine.sync_clock(sample(10, 80));
    assert_eq!(ids(&engine.frame(80, &mut measure)), [2]);
    let weak = Arc::downgrade(&engine.frame(90, &mut measure).items[0].item);
    drop(engine);
    assert!(weak.upgrade().is_none());
}

#[test]
fn zero_viewport_density_change_device_recovery_and_reduce_motion() {
    let mut engine = engine(80.);
    let mut measure = Measure::default();
    engine.append_batch(vec![item(1, 0, Right)]);
    let before = engine.frame(0, &mut measure);
    assert_eq!(before.next_wake, Some(Duration::from_secs_f64(1. / 240.)));
    engine.set_viewport(Viewport::default());
    assert_eq!(engine.frame(80, &mut measure).next_wake, None);
    engine.set_viewport(Viewport {
        density: 2.,
        ..viewport(120.)
    });
    assert!(engine.frame(100, &mut measure).items[0].x > before.items[0].x);
    engine.record_render_error();
    engine.invalidate_layout();
    engine.frame(200, &mut measure);
    assert_eq!(measure.calls, 3);
    assert_eq!(engine.stats().render_errors, 1);
    engine.configure(DanmakuConfig {
        reduced_motion: true,
        ..config()
    });
    let frozen = engine.frame(250, &mut measure);
    assert_eq!(frozen.next_wake, Some(Duration::from_millis(750)));
    assert_eq!(frozen.items, engine.frame(700, &mut measure).items);
    assert_eq!(engine.frame(1_000, &mut measure).next_wake, None);
}

#[test]
fn sparse_samples_slew_without_rewinding_and_stall_when_the_clock_stops() {
    let mut engine = engine(100.);
    let mut measure = Measure::default();
    engine.configure(DanmakuConfig {
        max_extrapolation_ms: 500,
        ..config()
    });
    engine.append_batch(vec![item(1, 0, Left)]);
    let before = engine.frame(280, &mut measure);
    engine.sync_clock(sample(240, 280));
    assert_eq!(engine.frame(280, &mut measure), before);
    engine.sync_clock(sample(240, 540));
    assert_eq!(engine.frame(780, &mut measure).position_ms, 740);
    assert_eq!(engine.frame(800, &mut measure).next_wake, None);
    engine.sync_clock(sample(3000, 900));
    assert_eq!(engine.frame(900, &mut measure).position_ms, 3000);
}

#[test]
fn stalled_rate_change_does_not_restart_extrapolation_or_release_future_messages() {
    let mut engine = engine(100.);
    let mut measure = Measure::default();
    engine.configure(DanmakuConfig {
        max_extrapolation_ms: 750,
        ..config()
    });
    engine.append_batch(vec![item(1, 0, Left), item(2, 800, Left)]);
    let stalled = engine.frame(750, &mut measure);
    assert_eq!(stalled.next_wake, None);
    let faster = PlaybackAnchor {
        rate: 2.,
        ..sample(0, 900)
    };
    engine.sync_clock(faster);
    assert_eq!(engine.frame(1500, &mut measure), stalled);
    engine.sync_clock(PlaybackAnchor {
        position_ms: 750,
        now_ms: 1600,
        ..faster
    });
    assert_eq!(ids(&engine.frame(1625, &mut measure)), [1, 2]);
    assert_eq!(ids(&engine.frame(1650, &mut measure)), [1, 2]);
    assert_eq!(engine.stats().pending_live, 0);
}

#[test]
fn discontinuity_discards_queued_live_items_but_not_the_first_batch_before_start() {
    for seek in [false, true] {
        let mut engine = DanmakuEngine::new();
        let mut measure = Measure::default();
        engine.set_viewport(viewport(100.));
        engine.configure(config());
        engine.append_batch(vec![item(1, 0, Left), item(2, 3300, Left)]);
        assert!(engine.frame(0, &mut measure).items.is_empty());
        engine.sync_clock(sample(0, 1));
        assert_eq!(ids(&engine.frame(1, &mut measure)), [1]);
        if seek {
            engine.seek(sample(3000, 2));
        } else {
            engine.sync_clock(sample(3000, 2));
        }
        assert_eq!(engine.stats().pending_live, 0);
        engine.append_batch(vec![item(3, 3300, Left)]);
        assert_eq!(ids(&engine.frame(302, &mut measure)), [3]);
    }
}

#[test]
fn bounded_queue_drops_expired_or_low_priority_messages() {
    let mut engine = engine(100.);
    engine.configure(DanmakuConfig {
        max_visible: 1,
        ..config()
    });
    let mut measure = Measure::default();
    engine.append_batch((0..3001).map(|id| item(id, 0, Left)).collect());
    assert_eq!(engine.stats().pending_live, 3000);
    assert_eq!(engine.stats().dropped_overflow, 1);
    engine.frame(0, &mut measure);
    assert_eq!(engine.stats().dropped_capacity, 2999);
    assert_eq!(measure.calls, 1);
    assert_eq!(measure.prepared, 1);
    engine.append_batch(vec![DanmakuItem {
        own: true,
        ..item(3002, 20, Left)
    }]);
    assert_eq!(ids(&engine.frame(20, &mut measure)), [3002]);
    engine.append_batch(vec![item(3003, 1, Left)]);
    assert!(engine.frame(20_000, &mut measure).items.is_empty());
    assert_eq!(engine.stats().pending_live, 0);
    assert_eq!(engine.stats().dropped_expired, 1);
}

#[test]
fn overflow_prioritizes_old_self_messages_over_new_ordinary_messages() {
    let mut engine = engine(20.);
    engine.append_batch(vec![DanmakuItem {
        own: true,
        ..item(0, 0, Top)
    }]);
    engine.append_batch((1..3500).map(|id| item(id, 1, Left)).collect());
    assert_eq!(ids(&engine.frame(0, &mut Measure::default())), [0]);
    assert_eq!(engine.stats().pending_live, 2999);
}

#[test]
fn identical_batches_resume_search_only_within_one_layout_pass() {
    let mut engine = engine(66.);
    let mut measure = Measure::default();
    engine.append_batch((1..=150).map(|id| item(id, 0, Left)).collect());
    let first = engine.frame(0, &mut measure);
    assert_eq!(ids(&first), [1, 2, 3]);
    assert_eq!(first.items[2].y, 46.);
    assert_eq!(engine.stats().dropped_collision, 147);
    engine.append_batch(vec![item(151, 0, Left), item(152, 150, Left)]);
    let next = engine.frame(150, &mut measure);
    assert_eq!(ids(&next), [1, 2, 3, 152]);
    assert_eq!(next.items[3].y, 0.);
    engine.set_viewport(viewport(89.));
    engine.append_batch(vec![item(153, 150, Left)]);
    let expanded = engine.frame(150, &mut measure);
    assert_eq!(ids(&expanded), [1, 2, 3, 152, 153]);
    assert_eq!(expanded.items[4].y, 23.);
}

#[test]
fn large_live_batch_fills_tracks_then_merges_relayouts_and_reuses_them() {
    let mut engine = engine(274.);
    let mut measure = Measure::default();
    engine.configure(DanmakuConfig {
        merge: true,
        ..config()
    });
    engine.append_batch((1..=600).map(|id| item(id, 0, Left)).collect());
    let full = engine.frame(0, &mut measure);
    assert_eq!(measure.prepared, 5);
    assert_eq!(full.items.len(), 12);
    assert_eq!(engine.stats().admitted, 12);
    assert_eq!(engine.stats().dropped_collision, 588);
    engine.append_batch(vec![DanmakuItem {
        id: 601,
        ..item(1, 1, Left)
    }]);
    let merged = engine.frame(1, &mut measure);
    assert_eq!(merged.items[0].width, full.items[0].width);
    assert_eq!(merged.items[0].count, 2);
    engine.invalidate_layout();
    assert_eq!(engine.frame(1, &mut measure), merged);
    assert_eq!(engine.stats().admitted, 12);
    assert_eq!(engine.stats().merged, 1);
    engine.append_batch(vec![item(602, 1000, Left)]);
    assert_eq!(ids(&engine.frame(1000, &mut measure)), [602]);
    assert_eq!(engine.stats().admitted, 13);
    let cleared = engine.frame(2000, &mut measure);
    assert!(cleared.items.is_empty());
    assert_eq!(cleared.next_wake, None);
}

#[test]
fn synthetic_load_keeps_frames_bounded_without_dropping_normal_traffic() {
    for rate in [10, 50, 100, 300] {
        let mut engine = engine(1080.);
        engine.set_viewport(Viewport {
            width: 1920.,
            ..viewport(1080.)
        });
        engine.configure(DanmakuConfig {
            duration_ms: 10_000,
            max_visible: 256,
            ..config()
        });
        let mut measure = Measure::default();
        for second in 0..20 {
            engine.append_batch(
                (0..rate)
                    .map(|index| {
                        item(
                            second * rate + index,
                            second * 1000 + index * 1000 / rate,
                            Left,
                        )
                    })
                    .collect(),
            );
            for frame in 0..60 {
                let output = engine.frame(second * 1000 + frame * 1000 / 60, &mut measure);
                assert!(output.items.len() <= 256);
                assert!(engine.stats().pending_live <= rate as usize + 5);
            }
        }
        let stats = engine.stats();
        if rate == 10 {
            assert_eq!(stats.visible, 100);
            assert_eq!(stats.dropped_collision + stats.dropped_capacity, 0);
        } else {
            assert_eq!(stats.visible, 256);
        }
    }
}
