use super::ffi::{Api, check};
use crate::live::direct::{self, Format};
use crate::video::direct as vod;
use nsh_platform_windows::ComponentContext;
use rlive_settings::proxy::DIRECT_FFMPEG_PROXY;
use serde_json::{Value, json};
use std::{
    ffi::{CStr, CString, c_char, c_void},
    ptr,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, TryRecvError},
    },
    time::{Duration, Instant},
};

const MPV_EVENT_SHUTDOWN: i32 = 1;
const MPV_EVENT_END_FILE: i32 = 7;
const MPV_EVENT_FILE_LOADED: i32 = 8;
const MPV_EVENT_VIDEO_RECONFIG: i32 = 17;
const MPV_EVENT_SEEK: i32 = 20;
const MPV_EVENT_PLAYBACK_RESTART: i32 = 21;
const MPV_EVENT_PROPERTY_CHANGE: i32 = 22;
const MPV_EVENT_QUEUE_OVERFLOW: i32 = 24;
const MPV_END_FILE_REASON_EOF: i32 = 0;
const MPV_ERROR_OPTION_NOT_FOUND: i32 = -5;
const MPV_ERROR_AO_INIT_FAILED: i32 = -14;
const MPV_ERROR_VO_INIT_FAILED: i32 = -15;
const MPV_FORMAT_FLAG: i32 = 3;
const MPV_FORMAT_DOUBLE: i32 = 5;
const POSITION: u64 = 1;
const BUFFERING: u64 = 2;
const EOF: u64 = 3;
const DURATION: u64 = 4;
const SEEKABLE: u64 = 5;

#[repr(C)]
struct Event {
    event_id: i32,
    error: i32,
    reply_userdata: u64,
    data: *mut c_void,
}

#[repr(C)]
struct Property {
    name: *const c_char,
    format: i32,
    data: *mut c_void,
}

#[repr(C)]
struct EndFile {
    reason: i32,
    error: i32,
    playlist_entry_id: i64,
    playlist_insert_id: i64,
    playlist_insert_num_entries: i32,
}

pub(super) enum Message {
    Prop(String, Value),
    Command(String, Value),
}

pub(super) struct Player {
    api: &'static Api,
    handle: *mut c_void,
    stopped: AtomicBool,
}

unsafe impl Sync for Player {}

impl Drop for Player {
    fn drop(&mut self) {
        unsafe { (self.api.terminate_destroy)(self.handle) };
    }
}

impl Player {
    pub(super) fn new(api: &'static Api) -> Result<Self, String> {
        let handle = unsafe { (api.create)() };
        if handle.is_null() {
            return Err("无法创建 libmpv 实例".into());
        }
        let player = Self {
            api,
            handle,
            stopped: AtomicBool::new(false),
        };
        for (name, value) in [
            (c"vo", c"libmpv"),
            (c"hwdec", c"d3d11va,d3d11va-copy"),
            (c"config", c"no"),
            (c"load-scripts", c"no"),
            (c"autoload-files", c"no"),
            (c"input-default-bindings", c"no"),
            (c"input-vo-keyboard", c"no"),
            (c"media-controls", c"no"),
            (c"terminal", c"no"),
            (c"osd-level", c"0"),
            (c"keep-open-pause", c"no"),
        ] {
            check(unsafe { (api.set_option_string)(handle, name.as_ptr(), value.as_ptr()) })
                .map_err(|error| format!("{}：{error}", name.to_string_lossy()))?;
        }
        for name in [c"ytdl", c"osc", c"load-stats-overlay", c"load-osd-console"] {
            player.disable_optional(name)?;
        }
        check(unsafe { (api.initialize)(handle) })?;
        for (id, name, format) in [
            (POSITION, c"time-pos", MPV_FORMAT_DOUBLE),
            (BUFFERING, c"paused-for-cache", MPV_FORMAT_FLAG),
            (EOF, c"eof-reached", MPV_FORMAT_FLAG),
        ] {
            check(unsafe { (api.observe_property)(handle, id, name.as_ptr(), format) })?;
        }
        Ok(player)
    }

    pub(super) fn handle(&self) -> *mut c_void {
        self.handle
    }

    pub(super) fn stopped(&self) -> bool {
        self.stopped.load(Ordering::Acquire)
    }

    pub(super) fn stop(&self) {
        self.stopped.store(true, Ordering::Release);
        unsafe { (self.api.wakeup)(self.handle) };
    }

    fn set(&self, name: &CStr, value: &str) -> Result<(), String> {
        let value = CString::new(value).map_err(|_| "无效的播放参数")?;
        check(unsafe { (self.api.set_property_string)(self.handle, name.as_ptr(), value.as_ptr()) })
            .map_err(|error| format!("{}：{error}", name.to_string_lossy()))
    }

    fn disable_optional(&self, name: &CStr) -> Result<(), String> {
        let result =
            unsafe { (self.api.set_option_string)(self.handle, name.as_ptr(), c"no".as_ptr()) };
        if result != MPV_ERROR_OPTION_NOT_FOUND {
            check(result)?;
        }
        Ok(())
    }

    fn configure_network(&self, network: &direct::Network, hls: bool) -> Result<(), String> {
        if hls || network.proxy == DIRECT_FFMPEG_PROXY {
            self.disable_optional(c"curl-enabled")?;
        }
        self.set(c"http-proxy", &network.proxy)?;
        self.set(c"user-agent", &network.user_agent)?;
        self.set(c"referrer", &network.referrer)?;
        if let Some(origin) = network.origin {
            self.set(c"http-header-fields", &format!("Origin: {origin}"))?;
        }
        self.set(c"tls-verify", "yes")?;
        self.set(c"demuxer", "lavf")?;
        if hls {
            self.set(c"demuxer-lavf-format", "hls")?;
            self.set(
                c"stream-lavf-o",
                r#"protocol_whitelist="http,https,tcp,tls,httpproxy""#,
            )?;
        }
        Ok(())
    }

    fn configure_live(&self, source: &direct::Source) -> Result<(), String> {
        self.configure_network(&source.network, source.format.is_hls())?;
        match source.format {
            Format::Flv => self.set(c"demuxer-lavf-format", "flv"),
            Format::Hls => Ok(()),
            Format::HlsTs => self.set(c"demuxer-lavf-o", "prefer_x_start=0,live_start_index=-2"),
            Format::HlsFmp4 => self.set(c"demuxer-lavf-o", "prefer_x_start=0"),
        }
    }

    fn configure_vod(&self, source: &vod::Source) -> Result<(), String> {
        self.configure_network(&source.network, source.hls)?;
        if !source.hls {
            self.set(c"demuxer-lavf-format", "mov")?;
        }
        if let Some(audio) = &source.audio {
            let url = CString::new(audio.as_str()).map_err(|_| "无效的音轨地址")?;
            let args = [
                c"change-list".as_ptr(),
                c"audio-files".as_ptr(),
                c"append".as_ptr(),
                url.as_ptr(),
                ptr::null(),
            ];
            check(unsafe { (self.api.command)(self.handle, args.as_ptr()) })?;
            self.set(c"aid", "1")?;
        }
        Ok(())
    }

    fn number(&self, name: &CStr) -> Option<f64> {
        let mut number = 0.0_f64;
        let result = unsafe {
            (self.api.get_property)(
                self.handle,
                name.as_ptr(),
                MPV_FORMAT_DOUBLE,
                ptr::from_mut(&mut number).cast(),
            )
        };
        (result >= 0 && number.is_finite() && number >= 0.0).then_some(number)
    }

    fn flag(&self, name: &CStr) -> bool {
        let mut flag = 0_i32;
        let result = unsafe {
            (self.api.get_property)(
                self.handle,
                name.as_ptr(),
                MPV_FORMAT_FLAG,
                ptr::from_mut(&mut flag).cast(),
            )
        };
        result >= 0 && flag != 0
    }

    fn command(&self, name: &CStr, value: &CStr, flags: &CStr) -> Result<(), String> {
        let args = [name.as_ptr(), value.as_ptr(), flags.as_ptr(), ptr::null()];
        check(unsafe { (self.api.command)(self.handle, args.as_ptr()) })
    }

    pub(super) fn run(&self, ctx: &ComponentContext, rx: Receiver<Message>) {
        let mut session = Session::new(self, ctx);
        let result = session.listen(rx);
        if session.started && !self.stopped() {
            let _ = self.set(c"mute", "yes");
            let args = [c"stop".as_ptr(), ptr::null()];
            unsafe { (self.api.command)(self.handle, args.as_ptr()) };
        }
        if let Err(message) = result
            && !session.cancelled()
        {
            super::report(ctx, message);
        }
    }
}

enum Direct {
    Live(Arc<direct::Source>),
    Vod(Arc<vod::Source>),
}

struct Session<'a> {
    player: &'a Player,
    detached: Arc<AtomicBool>,
    ctx: &'a ComponentContext,
    direct: Option<Direct>,
    source: Option<String>,
    mode: String,
    paused: bool,
    muted: bool,
    repeat: bool,
    started: bool,
    loaded: bool,
    playing: bool,
    buffering: bool,
    ended: bool,
    duration: f64,
    size: (u32, u32),
    pending_seek: Option<f64>,
    interval: Duration,
    last_progress: Option<Instant>,
}

impl<'a> Session<'a> {
    fn new(player: &'a Player, ctx: &'a ComponentContext) -> Self {
        Self {
            player,
            detached: Arc::new(AtomicBool::new(false)),
            ctx,
            direct: None,
            source: None,
            mode: String::new(),
            paused: false,
            muted: false,
            repeat: false,
            started: false,
            loaded: false,
            playing: false,
            buffering: false,
            ended: false,
            duration: 0.0,
            size: (0, 0),
            pending_seek: None,
            interval: Duration::from_millis(250),
            last_progress: None,
        }
    }

    fn cancelled(&self) -> bool {
        self.player.stopped()
            || self.detached.load(Ordering::Acquire)
            || match &self.direct {
                Some(Direct::Live(stream)) => stream.closed() || self.mode != "live",
                Some(Direct::Vod(stream)) => {
                    stream.closed() || !matches!(self.mode.as_str(), "vod" | "short")
                }
                None => false,
            }
    }

    fn listen(&mut self, rx: Receiver<Message>) -> Result<(), String> {
        loop {
            loop {
                if self.cancelled() {
                    return Ok(());
                }
                match rx.try_recv() {
                    Ok(Message::Prop(name, value)) => self.prop(&name, value)?,
                    Ok(Message::Command(name, value)) => {
                        if name == "seek"
                            && let Some(seconds) = value.as_f64().filter(|time| *time >= 0.0)
                        {
                            self.seek(seconds);
                        }
                    }
                    Err(TryRecvError::Disconnected) => return Ok(()),
                    Err(TryRecvError::Empty) => break,
                }
            }
            if !self.mode.is_empty()
                && let Some(source) = self.source.take()
            {
                if let Some(stream) = direct::resolve(&source, &self.mode) {
                    self.direct = Some(Direct::Live(Arc::clone(&stream)));
                    if self.load(stream.url.as_str()).is_err() {
                        if !self.cancelled() {
                            self.ctx
                                .emit("error", json!({"message": "无法打开直播线路。"}));
                        }
                        return Ok(());
                    }
                } else if let Some(stream) = vod::resolve(&source, &self.mode) {
                    self.direct = Some(Direct::Vod(Arc::clone(&stream)));
                    if self.load(stream.url.as_str()).is_err() {
                        if !self.cancelled() {
                            self.vod_error("无法打开点播源。");
                        }
                        return Ok(());
                    }
                } else if url::Url::parse(&source).is_ok_and(|url| {
                    url.scheme() == "http"
                        && url.host_str() == Some("127.0.0.1")
                        && url.port().is_some()
                        && url.username().is_empty()
                        && url.password().is_none()
                }) {
                    self.player.disable_optional(c"curl-enabled")?;
                    self.player.set(c"http-proxy", DIRECT_FFMPEG_PROXY)?;
                    self.load(&source)?;
                } else {
                    self.ctx.emit(
                        "error",
                        json!({"message": "播放地址无效或播放会话已关闭。"}),
                    );
                    return Ok(());
                }
            }
            if self.cancelled() {
                return Ok(());
            }
            let event = unsafe {
                (self.player.api.wait_event)(self.player.handle, 0.016)
                    .cast::<Event>()
                    .as_ref()
            };
            if let Some(event) = event
                && !self.cancelled()
            {
                match event.event_id {
                    MPV_EVENT_SHUTDOWN | MPV_EVENT_QUEUE_OVERFLOW => {
                        return Err("播放器会话异常中止".into());
                    }
                    MPV_EVENT_FILE_LOADED => {
                        if let Some(Direct::Vod(stream)) = &self.direct
                            && stream.audio.is_some()
                            && (!self.player.flag(c"current-tracks/audio/external")
                                || self.player.number(c"current-tracks/video/id").is_none())
                        {
                            self.vod_error("DASH 音视频轨道未能同时加载。");
                            return Ok(());
                        }
                        self.metadata();
                    }
                    MPV_EVENT_VIDEO_RECONFIG if self.loaded => self.metadata(),
                    MPV_EVENT_SEEK => self.playing = false,
                    MPV_EVENT_PLAYBACK_RESTART => {
                        if self.loaded && self.duration == 0.0 && self.can_seek() {
                            self.metadata();
                        }
                        self.playing = true;
                        self.buffer(false);
                        self.last_progress = None;
                        if let Some(time) = self.player.number(c"time-pos") {
                            self.progress(time);
                        }
                    }
                    MPV_EVENT_PROPERTY_CHANGE => self.property(event),
                    MPV_EVENT_END_FILE => {
                        let end = unsafe { &*event.data.cast::<EndFile>() };
                        self.buffer(false);
                        if end.reason == MPV_END_FILE_REASON_EOF {
                            self.end();
                        } else if matches!(
                            end.error,
                            MPV_ERROR_AO_INIT_FAILED | MPV_ERROR_VO_INIT_FAILED
                        ) {
                            return Err("播放器无法初始化音视频输出".into());
                        } else if matches!(&self.direct, Some(Direct::Vod(_))) {
                            self.vod_error("播放器无法打开或解码此媒体。");
                        } else {
                            self.ctx.emit("error", json!({"code": format!("MPV_{}", end.error), "message": "播放器无法打开或解码此媒体。"}));
                        }
                        return Ok(());
                    }
                    _ => {}
                }
            }
        }
    }

    fn vod_error(&self, message: &str) {
        self.ctx.emit(
            "error",
            json!({"code": "DIRECT_UNAVAILABLE", "message": message}),
        );
    }

    fn load(&mut self, source: &str) -> Result<(), String> {
        let source = CString::new(source).map_err(|_| "无效的媒体地址")?;
        let (cache, bytes, back) = match self.mode.as_str() {
            "preview" => ("3", "8MiB", "1MiB"),
            "live" | "multi" => ("8", "32MiB", "2MiB"),
            "iptv" => ("12", "32MiB", "4MiB"),
            _ => ("20", "64MiB", "16MiB"),
        };
        self.player.set(c"cache-secs", cache)?;
        self.player.set(c"demuxer-max-bytes", bytes)?;
        self.player.set(c"demuxer-max-back-bytes", back)?;
        if self.mode == "preview" {
            self.player.set(c"panscan", "1")?;
        }
        if let Some(Direct::Live(stream)) = &self.direct {
            self.player.configure_live(stream)?;
        } else if self.can_seek() {
            if let Some(Direct::Vod(stream)) = &self.direct {
                self.player.configure_vod(stream)?;
            }
            self.player.set(c"keep-open", "yes")?;
            for (id, name, format) in [
                (DURATION, c"duration", MPV_FORMAT_DOUBLE),
                (SEEKABLE, c"seekable", MPV_FORMAT_FLAG),
            ] {
                check(unsafe {
                    (self.player.api.observe_property)(
                        self.player.handle,
                        id,
                        name.as_ptr(),
                        format,
                    )
                })?;
            }
        } else {
            self.player.set(c"demuxer-lavf-o", "prefer_x_start=1")?;
        }
        self.apply_mute()?;
        if self.cancelled() {
            return Err("播放会话已关闭".into());
        }
        self.ctx.emit("loadStart", json!({}));
        self.buffer(true);
        self.started = true;
        self.player.command(c"loadfile", &source, c"replace")
    }

    fn apply_mute(&self) -> Result<(), String> {
        self.player.set(
            c"mute",
            if self.muted || self.mode == "preview" {
                "yes"
            } else {
                "no"
            },
        )
    }

    fn prop(&mut self, name: &str, value: Value) -> Result<(), String> {
        match name {
            "playerId" => {
                if let Some(id) = value.as_f64() {
                    let detached = self.detached.clone();
                    crate::video::bind_player(id as u32, move || {
                        detached.store(true, Ordering::Release);
                    });
                }
            }
            "src" if !self.started => {
                self.source = value
                    .as_str()
                    .filter(|source| !source.is_empty())
                    .map(str::to_owned);
            }
            "mode" => self.mode = value.as_str().unwrap_or("vod").to_owned(),
            "paused" => {
                self.paused = value.as_bool().unwrap_or_default();
                if !self.paused && self.ended {
                    self.seek(0.0);
                }
                self.player
                    .set(c"pause", if self.paused { "yes" } else { "no" })?;
            }
            "muted" => {
                self.muted = value.as_bool().unwrap_or_default();
                self.apply_mute()?;
            }
            "volume" => {
                let percent = value.as_f64().unwrap_or(1.0).clamp(0.0, 1.0) * 100.0;
                self.player.set(c"volume", &percent.to_string())?;
            }
            "rate" => {
                let speed = value.as_f64().filter(|speed| *speed > 0.0).unwrap_or(1.0);
                self.player.set(c"speed", &speed.to_string())?;
            }
            "repeat" => {
                self.repeat = value.as_bool().unwrap_or_default();
                self.player
                    .set(c"loop-file", if self.repeat { "inf" } else { "no" })?;
            }
            "progressUpdateInterval" => {
                self.interval =
                    Duration::from_millis(value.as_f64().unwrap_or(250.0).max(16.0) as u64)
            }
            _ => {}
        }
        Ok(())
    }

    fn metadata(&mut self) {
        let dimension = |name, fallback| {
            self.player
                .number(name)
                .or_else(|| self.player.number(fallback))
                .unwrap_or_default() as u32
        };
        let width = dimension(c"dwidth", c"width");
        let height = dimension(c"dheight", c"height");
        let duration = if self.can_seek() && self.player.flag(c"seekable") {
            self.player
                .number(c"duration")
                .filter(|time| *time > 0.0)
                .unwrap_or(self.duration)
        } else {
            self.duration
        };
        if !self.loaded
            || (width != 0 && height != 0 && self.size != (width, height))
            || (duration > 0.0 && self.duration == 0.0)
        {
            self.loaded = true;
            self.size = (width, height);
            self.duration = duration;
            self.ctx.emit(
                "load",
                json!({"duration": duration, "size": {"width": width, "height": height}}),
            );
        }
        if self.duration > 0.0
            && let Some(seconds) = self.pending_seek.take()
        {
            self.seek(seconds);
        }
    }

    fn can_seek(&self) -> bool {
        matches!(self.mode.as_str(), "vod" | "short" | "iptv")
    }

    fn seek(&mut self, seconds: f64) {
        if !self.loaded || self.duration == 0.0 {
            self.pending_seek = Some(seconds);
        } else if let Ok(target) = CString::new(seconds.min(self.duration).to_string())
            && self
                .player
                .command(c"seek", &target, c"absolute+exact")
                .is_ok()
        {
            self.ended = false;
        }
    }

    fn property(&mut self, event: &Event) {
        let value = unsafe { &*event.data.cast::<Property>() };
        if !self.loaded || value.data.is_null() {
            return;
        }
        match (event.reply_userdata, value.format) {
            (POSITION, MPV_FORMAT_DOUBLE) if !self.paused => {
                self.progress(unsafe { *value.data.cast::<f64>() })
            }
            (BUFFERING, MPV_FORMAT_FLAG) => self.buffer(unsafe { *value.data.cast::<i32>() != 0 }),
            (DURATION | SEEKABLE, _) if self.duration == 0.0 => self.metadata(),
            (EOF, MPV_FORMAT_FLAG) if !self.repeat && unsafe { *value.data.cast::<i32>() != 0 } => {
                self.end()
            }
            _ => {}
        }
    }

    fn progress(&mut self, current: f64) {
        if !self.playing
            || self.ended
            || !current.is_finite()
            || current < 0.0
            || self
                .last_progress
                .is_some_and(|last| last.elapsed() < self.interval)
        {
            return;
        }
        self.last_progress = Some(Instant::now());
        let mut progress = json!({"currentTime": current, "duration": self.duration});
        if let Some(Direct::Live(source)) = &self.direct
            && source.format == Format::HlsTs
            && let Some(ahead) = self.player.number(c"demuxer-cache-duration")
        {
            progress["cacheAheadSeconds"] = json!(ahead);
        }
        self.ctx.emit("progress", progress);
    }

    fn buffer(&mut self, buffering: bool) {
        if self.buffering != buffering {
            self.buffering = buffering;
            self.ctx.emit("buffer", json!({"isBuffering": buffering}));
        }
    }

    fn end(&mut self) {
        if !self.ended {
            self.ended = true;
            self.buffer(false);
            self.ctx.emit("end", json!({}));
        }
    }
}
