use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use nsh_core::prelude::*;
use rlive_asr::{
    AsrManager, AsrModelState, AsrModelStatus, AsrRuntimeOptions, AsrTranscribeResult,
};
use rlive_settings::proxy::ProxyRoute;
use tokio::io::AsyncReadExt;
use tokio::process::{Child, Command};
use tokio::sync::watch;
use tokio::task::JoinHandle;

use crate::settings::configured_live_caption_preferences;

const SAMPLE_RATE: usize = 16_000;
const SAMPLE_BYTES: usize = std::mem::size_of::<f32>();
const PREFLIGHT_SAMPLES: usize = SAMPLE_RATE / 5;
const PREFLIGHT_TIMEOUT: Duration = Duration::from_secs(25);
const READ_TIMEOUT: Duration = Duration::from_secs(15);
const MODEL_PREPARE_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const PREPARE_POLL_INTERVAL: Duration = Duration::from_millis(250);
const TEXT_RETENTION: Duration = Duration::from_secs(8);
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static CONTROL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static CURRENT: LazyLock<Mutex<Option<ActiveSession>>> = LazyLock::new(|| Mutex::new(None));
static ASR: LazyLock<Result<AsrManager, String>> = LazyLock::new(|| {
    let directory = crate::native_data_directory("asr", "nsh-asr")?;
    let runtime = crate::network::runtime()?;
    Ok(AsrManager::new(&directory, runtime.handle().clone()))
});
static NEXT_SESSION: AtomicU64 = AtomicU64::new(1);

/// 当前直播字幕的短快照。
///
/// `text` 只保留最近一段识别结果，超过短展示窗口后自动清空；`speakerId`
/// 与文本同时过期，避免字幕停下后仍固定显示上一条。
#[derive(Debug, Clone, JsObject)]
pub struct LiveCaptionSnapshot {
    /// `preparing`、`listening` 或 `failed`。
    pub state: String,
    pub text: Option<String>,
    pub message: Option<String>,
    pub speaker_id: Option<u32>,
    pub font_size: u32,
}

/// 当前直播流的本机语音字幕。
#[module]
pub struct LiveCaptions;

#[module]
impl LiveCaptions {
    /// 为当前播放器签发的本机 HLS 会话登记字幕并返回会话标识。
    ///
    /// 登记后由后台先检查音频，成功后才准备或加载语音模型；预检可被
    /// `stop` 取消，也会在播放中继关闭时结束。模型下载和识别都在后台进行，
    /// 调用方通过 `snapshot` 读取准备进度、短字幕或中文失败原因。
    pub async fn start(playback_url: String) -> Result<String, String> {
        crate::network::spawn_network(start_session(playback_url))?
            .await
            .map_err(|_| "字幕任务意外结束".to_owned())?
    }

    /// 读取当前会话快照；会话停止或标识失效时返回错误。
    pub async fn snapshot(session_id: String) -> Result<LiveCaptionSnapshot, String> {
        let session_id = session_id.trim();
        let shared =
            current_session(session_id).ok_or_else(|| "字幕会话已结束，请重新开启".to_owned())?;
        Ok(shared.snapshot())
    }

    /// 停止指定会话，等待 FFmpeg 退出并重置流式识别状态。
    ///
    /// 未知或已经停止的标识静默成功，避免离房与关闭事件重复触发时报错。
    pub async fn stop(session_id: String) -> Result<(), String> {
        crate::network::spawn_network(stop_session(session_id))?
            .await
            .map_err(|_| "字幕停止任务意外结束".to_owned())?
    }
}

async fn start_session(playback_url: String) -> Result<String, String> {
    let playback_url = playback_url.trim().to_owned();
    if playback_url.is_empty() || !crate::network::RELAY.is_active_live_hls(&playback_url) {
        return Err("只能为当前正在播放的本机直播流开启字幕".into());
    }
    let ffmpeg = rlive_stream_proxy::ffmpeg_path().map_err(|_| {
        "语音字幕需要 FFmpeg，请将 ffmpeg.exe 加入 PATH 或设置 RLIVE_FFMPEG_PATH".to_owned()
    })?;

    let (route, preferences) =
        configured_live_caption_preferences().map_err(|error| error.to_string())?;
    let window_samples =
        (f64::from(preferences.window_seconds) * SAMPLE_RATE as f64).round() as usize;
    let font_size = preferences.font_size;
    let options = AsrRuntimeOptions {
        model: preferences.model,
        provider: preferences.provider,
        vad_enabled: preferences.vad_enabled,
        punctuation_enabled: preferences.punctuation_enabled,
        speaker_enabled: preferences.speaker_enabled,
        hotwords: preferences.hotwords,
    };
    let manager = asr_manager()?.clone();

    let _control = CONTROL.lock().await;
    if !crate::network::RELAY.is_active_live_hls(&playback_url) {
        return Err("直播播放已结束，请重新打开直播间".into());
    }
    stop_current().await;

    let session_id = next_session_id();
    let shared = Arc::new(SessionShared {
        font_size,
        state: Mutex::new(CaptionState {
            state: "preparing".into(),
            text: None,
            message: Some("正在准备语音字幕".into()),
            speaker_id: None,
            text_at: None,
        }),
    });
    let (cancel, cancelled) = watch::channel(false);
    let task = crate::network::spawn_network(run_session(
        shared.clone(),
        manager,
        playback_url,
        options,
        route,
        window_samples.max(1) * SAMPLE_BYTES,
        ffmpeg,
        cancelled,
    ))?;
    let session = ActiveSession {
        id: session_id.clone(),
        shared,
        cancel,
        task,
    };
    *lock_current() = Some(session);
    Ok(session_id)
}

async fn stop_session(session_id: String) -> Result<(), String> {
    let session_id = session_id.trim();
    let _control = CONTROL.lock().await;
    let session = {
        let mut current = lock_current();
        if current
            .as_ref()
            .is_some_and(|session| session.id == session_id)
        {
            current.take()
        } else {
            None
        }
    };
    if let Some(session) = session {
        stop_entry(session).await;
    }
    Ok(())
}

async fn stop_current() {
    let session = lock_current().take();
    if let Some(session) = session {
        stop_entry(session).await;
    }
}

async fn stop_entry(session: ActiveSession) {
    let _ = session.cancel.send(true);
    let _ = session.task.await;
    if let Ok(manager) = asr_manager() {
        settle_asr(manager).await;
    }
}

async fn run_session(
    shared: Arc<SessionShared>,
    manager: AsrManager,
    playback_url: String,
    options: AsrRuntimeOptions,
    route: ProxyRoute,
    window_bytes: usize,
    ffmpeg: PathBuf,
    mut cancel: watch::Receiver<bool>,
) {
    let result = run_pipeline(
        &shared,
        &manager,
        &playback_url,
        options,
        route,
        window_bytes,
        &ffmpeg,
        &mut cancel,
    )
    .await;
    if *cancel.borrow() {
        return;
    }
    let message = match result {
        Ok(()) => "直播音频已中断，请重新开启字幕".to_owned(),
        Err(message) => message,
    };
    shared.fail(message);
    settle_asr(&manager).await;
}

async fn run_pipeline(
    shared: &SessionShared,
    manager: &AsrManager,
    playback_url: &str,
    options: AsrRuntimeOptions,
    route: ProxyRoute,
    window_bytes: usize,
    ffmpeg: &Path,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), String> {
    shared.preparing("正在检查直播音频".into());
    preflight_audio(ffmpeg, playback_url, cancel).await?;
    if !crate::network::RELAY.is_active_live_hls(playback_url) {
        return Err("直播播放已结束，请重新打开直播间".into());
    }
    shared.preparing("正在准备语音字幕模型".into());
    manager.streaming_started();
    let _streaming = StreamingGuard(manager.clone());
    if *cancel.borrow() {
        return Err("字幕准备已取消".into());
    }

    let initial = manager
        .enable(route.clone(), options.clone())
        .map_err(|error| error.message)?;
    if terminal_state(initial.state) {
        return Err(model_failure(&initial));
    }
    let mut status = manager
        .load_session(route.clone())
        .map_err(|error| error.message)?;
    wait_for_model(shared, manager, &mut status, cancel).await?;

    if !crate::network::RELAY.is_active_live_hls(playback_url) {
        return Err("直播播放已结束，请重新打开直播间".into());
    }
    let mut child = spawn_decoder(ffmpeg, playback_url, false)?;
    let Some(mut stdout) = child.stdout.take() else {
        terminate(&mut child).await;
        return Err("无法读取 FFmpeg 音频输出".into());
    };
    shared.listen();

    let result = read_and_transcribe(shared, manager, &mut stdout, window_bytes, cancel).await;
    drop(stdout);
    terminate(&mut child).await;
    result
}

async fn wait_for_model(
    shared: &SessionShared,
    manager: &AsrManager,
    initial: &mut AsrModelStatus,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + MODEL_PREPARE_TIMEOUT;
    loop {
        if *cancel.borrow() {
            return Err("字幕准备已取消".into());
        }
        match initial.state {
            AsrModelState::Ready => return Ok(()),
            state if terminal_state(state) => return Err(model_failure(initial)),
            _ => {}
        }
        shared.preparing(model_message(initial));
        if tokio::time::Instant::now() >= deadline {
            return Err("语音字幕模型准备超时，请检查网络后重试".into());
        }
        tokio::select! {
            _ = cancel.changed() => {}
            _ = tokio::time::sleep(PREPARE_POLL_INTERVAL) => {}
        }
        *initial = manager.status().map_err(|error| error.message)?;
    }
}

async fn read_and_transcribe(
    shared: &SessionShared,
    manager: &AsrManager,
    stdout: &mut tokio::process::ChildStdout,
    window_bytes: usize,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), String> {
    let mut bytes = vec![0_u8; window_bytes];
    loop {
        let mut filled = 0;
        while filled < window_bytes {
            if *cancel.borrow() {
                return Ok(());
            }
            let read = tokio::time::timeout(READ_TIMEOUT, stdout.read(&mut bytes[filled..]));
            tokio::select! {
                _ = cancel.changed() => {
                    if *cancel.borrow() {
                        return Ok(());
                    }
                }
                result = read => {
                    let count = result
                        .map_err(|_| "等待直播音频超时，请重新开启字幕".to_owned())?
                        .map_err(|_| "读取直播音频失败".to_owned())?;
                    if count == 0 {
                        return Err("直播音频已中断，请重新开启字幕".into());
                    }
                    filled += count;
                }
            }
        }
        let pcm = bytes
            .chunks_exact(SAMPLE_BYTES)
            .map(|sample| f32::from_le_bytes([sample[0], sample[1], sample[2], sample[3]]))
            .collect::<Vec<_>>();
        let result = manager.transcribe_pcm(pcm).await;
        if *cancel.borrow() {
            return Ok(());
        }
        shared.apply(&result.map_err(|error| error.message)?);
    }
}

fn spawn_decoder(ffmpeg: &Path, playback_url: &str, preflight: bool) -> Result<Child, String> {
    let mut command = Command::new(ffmpeg);
    #[cfg(windows)]
    {
        command.creation_flags(CREATE_NO_WINDOW);
    }
    for name in [
        "http_proxy",
        "HTTP_PROXY",
        "https_proxy",
        "HTTPS_PROXY",
        "all_proxy",
        "ALL_PROXY",
        "no_proxy",
        "NO_PROXY",
    ] {
        command.env_remove(name);
    }
    command.args([
        "-nostdin",
        "-nostats",
        "-hide_banner",
        "-loglevel",
        "error",
        "-protocol_whitelist",
        "http,tcp,crypto",
        "-fflags",
        "+genpts",
        "-i",
        playback_url,
    ]);
    if preflight {
        command.args(["-t", "1"]);
    }
    command.args([
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-acodec",
        "pcm_f32le",
        "-f",
        "f32le",
        "pipe:1",
    ]);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "无法启动 FFmpeg 解码直播音频".into())
}

async fn preflight_audio(
    ffmpeg: &Path,
    playback_url: &str,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), String> {
    let mut child = spawn_decoder(ffmpeg, playback_url, true)?;
    let Some(mut stdout) = child.stdout.take() else {
        terminate(&mut child).await;
        return Err("无法读取 FFmpeg 音频输出".into());
    };
    let needed = PREFLIGHT_SAMPLES * SAMPLE_BYTES;
    let mut bytes = vec![0_u8; needed];
    let mut filled = 0;
    let deadline = tokio::time::Instant::now() + PREFLIGHT_TIMEOUT;
    let relay_closed = crate::network::RELAY.wait_until_closed(playback_url);
    tokio::pin!(relay_closed);
    let result = loop {
        if *cancel.borrow() {
            break Err("字幕准备已取消".into());
        }
        if filled >= needed {
            break Ok(());
        }
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            break Err("直播音频预检超时，请确认视频仍在播放".into());
        }
        tokio::select! {
            _ = cancel.changed() => {
                if *cancel.borrow() {
                    break Err("字幕准备已取消".into());
                }
            }
            _ = &mut relay_closed => {
                break Err("直播播放已结束，请重新打开直播间".into());
            }
            result = tokio::time::timeout(remaining, stdout.read(&mut bytes[filled..])) => {
                let count = match result {
                    Ok(Ok(count)) => count,
                    Ok(Err(_)) => break Err("读取直播音频失败".to_owned()),
                    Err(_) => {
                        break Err("直播音频预检超时，请确认视频仍在播放".into());
                    }
                };
                if count == 0 {
                    break Err("无法从当前直播流读取音频，请确认视频仍在播放".into());
                }
                filled += count;
            }
        }
    };
    drop(stdout);
    terminate(&mut child).await;
    result
}

async fn terminate(child: &mut Child) {
    if let Ok(None) = child.try_wait() {
        let _ = child.start_kill();
    }
    let _ = child.wait().await;
}

fn terminal_state(state: AsrModelState) -> bool {
    matches!(state, AsrModelState::Unsupported | AsrModelState::Error)
}

fn model_failure(status: &AsrModelStatus) -> String {
    status.message.clone().unwrap_or_else(|| {
        if status.state == AsrModelState::Unsupported {
            "当前设备无法运行本地语音字幕".into()
        } else {
            "语音字幕模型准备失败，请检查网络或存储空间后重试".into()
        }
    })
}

fn model_message(status: &AsrModelStatus) -> String {
    let mut message = status
        .message
        .clone()
        .unwrap_or_else(|| "正在准备语音字幕模型".into());
    if status.state == AsrModelState::Downloading
        && let Some(total) = status.total_bytes.filter(|total| *total > 0)
    {
        let percent = status.downloaded_bytes.saturating_mul(100) / total;
        message.push_str(&format!("（{percent}%）"));
    }
    message
}

async fn settle_asr(manager: &AsrManager) {
    let ready = manager
        .status()
        .is_ok_and(|status| status.state == AsrModelState::Ready);
    let _ = manager.reset_stream();
    if !ready {
        let _ = manager.disable().await;
    }
}

fn asr_manager() -> Result<&'static AsrManager, String> {
    ASR.as_ref().map_err(Clone::clone)
}

fn current_session(session_id: &str) -> Option<Arc<SessionShared>> {
    lock_current()
        .as_ref()
        .filter(|session| session.id == session_id)
        .map(|session| session.shared.clone())
}

fn lock_current() -> MutexGuard<'static, Option<ActiveSession>> {
    CURRENT
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn next_session_id() -> String {
    let sequence = NEXT_SESSION.fetch_add(1, Ordering::Relaxed);
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    format!("captions-{}-{timestamp}-{sequence}", std::process::id())
}

struct ActiveSession {
    id: String,
    shared: Arc<SessionShared>,
    cancel: watch::Sender<bool>,
    task: JoinHandle<()>,
}

struct SessionShared {
    font_size: u32,
    state: Mutex<CaptionState>,
}

struct CaptionState {
    state: String,
    text: Option<String>,
    message: Option<String>,
    speaker_id: Option<u32>,
    text_at: Option<Instant>,
}

impl SessionShared {
    fn snapshot(&self) -> LiveCaptionSnapshot {
        let state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let expired = state
            .text_at
            .is_some_and(|at| at.elapsed() >= TEXT_RETENTION);
        LiveCaptionSnapshot {
            state: state.state.clone(),
            text: (!expired).then(|| state.text.clone()).flatten(),
            message: state.message.clone(),
            speaker_id: (!expired).then_some(state.speaker_id).flatten(),
            font_size: self.font_size,
        }
    }

    fn preparing(&self, message: String) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.state = "preparing".into();
        state.message = Some(message);
    }

    fn listen(&self) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.state = "listening".into();
        state.message = None;
    }

    fn fail(&self, message: String) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.state = "failed".into();
        state.text = None;
        state.speaker_id = None;
        state.text_at = None;
        state.message = Some(message);
    }

    fn apply(&self, result: &AsrTranscribeResult) {
        let committed = result
            .segments
            .iter()
            .map(|segment| segment.text.trim())
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        let partial = result
            .partial
            .as_deref()
            .map(str::trim)
            .filter(|text| !text.is_empty());
        let text = match (committed.is_empty(), partial) {
            (true, None) => return,
            (true, Some(partial)) => partial.to_owned(),
            (false, None) => committed,
            (false, Some(partial)) => format!("{committed}\n{partial}"),
        };
        let speaker_id = result
            .segments
            .last()
            .and_then(|segment| segment.speaker_id);
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.text = Some(text);
        state.speaker_id = speaker_id;
        state.text_at = Some(Instant::now());
    }
}

struct StreamingGuard(AsrManager);

impl Drop for StreamingGuard {
    fn drop(&mut self) {
        self.0.streaming_stopped();
    }
}
