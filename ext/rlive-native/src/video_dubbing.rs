use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use nsh_core::prelude::*;
use rlive_asr::{TtsLanguage, TtsManager};
use rlive_video::dubbing::{self, Cue};

use crate::dub_audio::DubAudio;
use crate::video::VideoSubtitle;

mod clip;

const LOOKAHEAD: f64 = 60.0;
const HISTORY: f64 = 30.0;
const MAX_STALL: Duration = Duration::from_millis(500);
const MAX_CACHED_SAMPLES: usize = 24_000 * 120;
static PREPARE: Mutex<()> = Mutex::new(());
static SESSIONS: Mutex<BTreeMap<String, Session>> = Mutex::new(BTreeMap::new());

fn sessions() -> MutexGuard<'static, BTreeMap<String, Session>> {
    SESSIONS.lock().unwrap_or_else(|error| error.into_inner())
}

#[derive(JsObject)]
pub struct DubTrack {
    pub url: String,
    pub source: String,
}

#[derive(JsObject)]
pub struct DubCue {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

#[derive(Clone, Default, JsObject)]
pub struct DubStatus {
    pub speaking: bool,
    pub message: String,
    pub failed: bool,
}

#[derive(Clone, Copy)]
struct Clock {
    position: f64,
    rate: f64,
    volume: f64,
    running: bool,
    reported: Instant,
    revision: u64,
}

impl Clock {
    fn position_at(self, now: Instant) -> Option<f64> {
        let age = now.saturating_duration_since(self.reported);
        (self.running && age < MAX_STALL && self.volume > 0.0)
            .then_some(self.position + age.as_secs_f64() * self.rate)
    }

    fn report(&mut self, position: f64, running: bool, rate: f64, volume: f64, now: Instant) {
        let changed = running != self.running || rate != self.rate;
        if self.position != position || changed {
            let expected = self.position_at(now).unwrap_or(self.position);
            if changed || position < self.position || (position - expected).abs() > 0.35 {
                self.revision += 1;
            }
            self.reported = now;
        }
        self.position = position;
        self.running = running;
        self.rate = rate;
        self.volume = volume;
    }
}

#[derive(Default)]
struct State {
    stopped: bool,
    status: DubStatus,
    clock: Option<Clock>,
    audio: BTreeMap<usize, Arc<[f32]>>,
}

impl State {
    fn next_cue(&mut self, cues: &[Cue], lead: f64) -> Option<(usize, usize)> {
        let clock = self.clock?;
        let position = clock.position;
        let end = cues.partition_point(|cue| cue.start <= position + LOOKAHEAD);
        self.audio
            .retain(|index, _| *index < end && cues[*index].end > position - HISTORY);
        let start = cues.partition_point(|cue| cue.end <= position);
        let mut missing = (start..end).filter(|index| !self.audio.contains_key(index));
        let first = missing.next()?;
        let deadline = position + lead * clock.rate;
        let index = if clock.running && cues[first].end <= deadline {
            missing
                .find(|index| cues[*index].end > deadline)
                .unwrap_or(first)
        } else {
            first
        };
        if cues[index].start > position + 3.0
            && self
                .audio
                .values()
                .map(|samples| samples.len())
                .sum::<usize>()
                >= MAX_CACHED_SAMPLES
        {
            return None;
        }
        Some((index, end))
    }
}

#[derive(Clone, Default)]
struct Session(Arc<Mutex<State>>);

impl Session {
    fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(|error| error.into_inner())
    }

    fn message(&self, message: String) {
        let mut state = self.state();
        if !state.stopped {
            state.status.message = message;
        }
    }

    fn spawn(
        &self,
        name: &str,
        job: impl FnOnce(&Self) -> Result<(), String> + Send + 'static,
    ) -> Result<(), String> {
        let session = self.clone();
        thread::Builder::new()
            .name(name.into())
            .spawn(move || {
                if let Err(message) = job(&session) {
                    let mut state = session.state();
                    if !state.stopped {
                        state.status = DubStatus {
                            failed: true,
                            speaking: false,
                            message,
                        };
                        state.stopped = true;
                    }
                }
            })
            .map_err(|error| format!("无法启动配音任务：{error}"))?;
        Ok(())
    }
}

#[doc = "管理视频播放器的 AI 配音会话。"]
#[module]
pub struct VideoDubbing;

#[module]
impl VideoDubbing {
    #[doc = "选择配音字幕，优先目标语言，同语言优先人工字幕。"]
    pub fn select_track(target: String, tracks: Vec<VideoSubtitle>) -> Option<DubTrack> {
        dubbing::select_track(
            &target,
            tracks
                .iter()
                .map(|track| (track.lan.as_str(), track.url.as_str())),
        )
        .map(|(source, url)| DubTrack {
            source: source.into(),
            url: url.into(),
        })
    }

    #[doc = "从平台字幕创建配音；音色克隆从 playbackSession 当前进度附近提取视频原声。"]
    pub fn create(
        target: String,
        source: String,
        cues: Vec<DubCue>,
        voice: String,
        model: String,
        provider: String,
        playback_session: String,
        position: f64,
    ) -> Result<String, String> {
        if !cfg!(windows) {
            return Err("AI 配音仅支持 Windows".into());
        }
        let language = TtsLanguage::from_code(&target).ok_or("不支持的配音语言")?;
        let source = TtsLanguage::from_code(&source).ok_or("不支持的字幕语言")?;
        if !TtsManager::supports_voice(&voice) {
            return Err("不支持的配音音色".into());
        }
        if cues.is_empty() {
            return Err("当前视频没有可用的字幕".into());
        }
        let playback_url = if voice == "custom" {
            let session_id = playback_session.trim();
            if session_id.is_empty() {
                return Err("当前视频尚未就绪，请稍后重试。".into());
            }
            Some(
                crate::video::playback_audio_url(session_id)
                    .ok_or_else(|| "视频播放会话已结束，请重新开启配音。".to_string())?,
            )
        } else {
            None
        };
        let session = Session::default();
        session.message("正在准备配音模型…".into());
        session.spawn("rlive-dub-tts", move |session| {
            let cues = dubbing::timeline(
                cues.into_iter()
                    .map(|cue| Cue {
                        start: cue.start,
                        end: cue.end,
                        text: cue.text,
                    })
                    .collect(),
            );
            if cues.is_empty() {
                return Err("字幕没有可朗读的内容".into());
            }
            synthesize(
                session,
                Arc::new(cues),
                language,
                voice,
                source,
                &model,
                &provider,
                playback_url.as_deref(),
                position,
            )
        })?;
        let id = uuid::Uuid::new_v4().to_string();
        sessions().insert(id.clone(), session);
        Ok(id)
    }

    #[doc = "提交实际媒体时间、运行状态、播放倍速与 0 至 1 音量，返回配音状态。"]
    pub fn update(id: String, position: f64, running: bool, rate: f64, volume: f64) -> DubStatus {
        let Some(session) = sessions().get(&id).cloned() else {
            return DubStatus {
                failed: true,
                speaking: false,
                message: "配音会话已结束".into(),
            };
        };
        let mut state = session.state();
        let now = Instant::now();
        let clock = state.clock.get_or_insert(Clock {
            position,
            running,
            rate,
            volume,
            reported: now,
            revision: 0,
        });
        clock.report(position, running, rate, volume, now);
        if !running || volume <= 0.0 {
            state.status.speaking = false;
        }
        state.status.clone()
    }

    #[doc = "停止指定会话的配音并取消后续翻译与合成，重复调用无影响。"]
    pub fn dispose(id: String) {
        if let Some(session) = sessions().remove(&id) {
            session.state().stopped = true;
        }
    }
}

fn translation_code(language: TtsLanguage) -> &'static str {
    match language.code() {
        "zh" => "zh-CN",
        other => other,
    }
}

fn synthesize(
    session: &Session,
    cues: Arc<Vec<Cue>>,
    language: TtsLanguage,
    voice: String,
    source: TtsLanguage,
    model: &str,
    provider: &str,
    playback_url: Option<&str>,
    position: f64,
) -> Result<(), String> {
    let runtime = crate::network::runtime()?;
    let settings =
        crate::settings::configured_preserved_settings().map_err(|error| error.to_string())?;
    let route = settings.proxy_route();
    let reference = if let Some(playback_url) = playback_url {
        session.message("正在提取视频原声…".into());
        let session = session.clone();
        Some(clip::extract(playback_url, position, &cues, move || {
            session.state().stopped
        })?)
    } else {
        None
    };
    let mut manager = TtsManager::new(&crate::native_data_directory("asr", "nsh-asr")?)
        .with_github_proxy(settings.github_proxy);
    {
        let _prepare = PREPARE.lock().unwrap_or_else(|error| error.into_inner());
        runtime
            .block_on(manager.prepare(
                &route,
                model,
                provider,
                |message| session.message(message),
                || session.state().stopped,
            ))
            .map_err(|error| error.message)?;
    }
    if let Some(reference) = reference {
        runtime
            .block_on(manager.set_video_voice(
                &route,
                reference,
                |message| session.message(message),
                || session.state().stopped,
            ))
            .map_err(|error| error.message)?;
    } else {
        runtime
            .block_on(manager.prepare_preset(
                &voice,
                &route,
                |message| session.message(message),
                || session.state().stopped,
            ))
            .map_err(|error| error.message)?;
    }
    session.message(String::new());
    let playback = cues.clone();
    session.spawn("rlive-dub-output", move |session| play(session, &playback))?;
    let mut translations = BTreeMap::new();
    let mut lead = 0.0;
    loop {
        let next = {
            let mut state = session.state();
            if state.stopped {
                return Ok(());
            }
            state.next_cue(&cues, lead)
        };
        let Some((index, end)) = next else {
            thread::sleep(Duration::from_millis(100));
            continue;
        };
        if source != language && !translations.contains_key(&index) {
            let batch_end = (index + 1..end.min(index + 16))
                .find(|next| translations.contains_key(next))
                .unwrap_or(end.min(index + 16));
            let lines = cues[index..batch_end]
                .iter()
                .map(|cue| cue.text.clone())
                .collect();
            let translated = runtime.block_on(crate::caption_translation::translate_batch(
                lines,
                translation_code(source).into(),
                translation_code(language).into(),
            ))?;
            translations.extend((index..).zip(translated));
            continue;
        }
        let text = translations.get(&index).unwrap_or(&cues[index].text);
        let started = Instant::now();
        let pcm = manager
            .synthesize_cue(text, language, &voice, || {
                let state = session.state();
                !state.stopped
                    && state.clock.is_some_and(|clock| {
                        clock.position < cues[index].end
                            && cues[index].start <= clock.position + LOOKAHEAD
                    })
            })
            .map_err(|error| error.message)?
            .unwrap_or_default();
        let elapsed = started.elapsed().as_secs_f64();
        let samples: Arc<[f32]> = pcm.into();
        let mut state = session.state();
        if !state.stopped {
            let Some(clock) = state.clock else { continue };
            if cues[index].end <= clock.position - HISTORY
                || cues[index].start > clock.position + LOOKAHEAD
            {
                lead = 0.0;
                continue;
            }
            let late = clock.running && clock.position >= cues[index].end;
            lead = if late {
                elapsed + 0.5
            } else {
                lead * 0.7 + elapsed * 0.3
            }
            .min(15.0);
            state.audio.insert(index, samples);
        }
    }
}

fn play(session: &Session, cues: &[Cue]) -> Result<(), String> {
    let mut output = DubAudio::open()?;
    let mut last = None;
    loop {
        let (current, volume) = {
            let state = session.state();
            if state.stopped {
                return Ok(());
            }
            let current = state.clock.and_then(|clock| {
                let position = clock.position_at(Instant::now())?;
                let index = cues.partition_point(|cue| cue.end <= position);
                let samples = state.audio.get(&index)?;
                let plan = cues[index].playback(position, clock.rate, samples.len())?;
                Some(((index, clock.revision), plan, samples.clone()))
            });
            (current, state.clock.map_or(0.0, |clock| clock.volume))
        };
        if let Some((key, plan, samples)) = current {
            if last != Some(key) {
                output.play(&samples[plan.offset..], plan.rate, volume)?;
                last = Some(key);
            }
            output.set_volume(volume);
        } else if last.take().is_some() {
            output.stop();
        }
        let speaking = output.pump()?;
        session.state().status.speaking = speaking;
        thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_dubbing_languages_map_to_supported_translation_codes() {
        for &code in rlive_settings::model::VIDEO_DUBBING_LANGUAGES {
            let translated = translation_code(TtsLanguage::from_code(code).unwrap());
            assert!(crate::caption_translation::is_supported_language(
                translated
            ));
            assert_eq!(translated, if code == "zh" { "zh-CN" } else { code });
        }
    }

    #[test]
    fn dense_captions_prioritize_reachable_slots_and_reuse_on_seek() {
        let cues: Vec<_> = (0..200)
            .map(|second| Cue {
                start: second as f64,
                end: second as f64 + 1.0,
                text: second.to_string(),
            })
            .collect();
        let mut state = State {
            clock: Some(Clock {
                position: 10.0,
                rate: 1.5,
                volume: 1.0,
                running: true,
                reported: Instant::now(),
                revision: 0,
            }),
            ..State::default()
        };
        assert_eq!(state.next_cue(&cues, 2.0), Some((13, 71)));
        state.audio.insert(13, Arc::from([0.1]));
        assert_eq!(state.next_cue(&cues, 2.0), Some((14, 71)));
        state.clock.as_mut().unwrap().running = false;
        assert_eq!(state.next_cue(&cues, 2.0), Some((10, 71)));
        state.audio.insert(10, Arc::from([]));
        assert!(
            cues[10]
                .playback(10.0, 1.5, state.audio[&10].len())
                .is_none()
        );
        assert_eq!(state.next_cue(&cues, 2.0), Some((11, 71)));
        state.clock.as_mut().unwrap().position = 13.0;
        assert_eq!(state.next_cue(&cues, 2.0), Some((14, 74)));
        state.clock.as_mut().unwrap().position = 105.0;
        assert_eq!(state.next_cue(&cues, 2.0), Some((105, 166)));
        assert!(state.audio.is_empty());
    }

    #[test]
    fn polling_cannot_keep_a_stalled_media_clock_running() {
        let now = Instant::now();
        let mut clock = Clock {
            position: 2.0,
            rate: 1.0,
            volume: 0.6,
            running: true,
            reported: now,
            revision: 0,
        };
        let later = now + Duration::from_millis(250);
        clock.report(2.0, true, 1.0, 0.6, later);
        assert_eq!(clock.position_at(later), Some(2.25));
        assert_eq!(clock.position_at(now + MAX_STALL), None);
        clock.report(2.25, false, 1.0, 0.6, later);
        assert_eq!(clock.position_at(later), None);
        clock.report(2.25, true, 2.0, 0.6, later);
        assert_eq!(
            clock.position_at(later + Duration::from_millis(250)),
            Some(2.75)
        );
        let revision = clock.revision;
        clock.report(1.0, true, 2.0, 0.6, later);
        assert_ne!(clock.revision, revision);
        clock.report(1.0, true, 2.0, 0.0, later);
        assert_eq!(clock.position_at(later), None);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "需要隔离的 RLIVE_DATA_DIR、Qwen3-TTS、Windows 进程回采和音频设备"]
    fn windows_dubbing_follows_clock() {
        measure_dubbing("zh", "zh", "这是本地中文语音测试。", "serena");
        if std::env::var_os("RLIVE_TTS_TEST_TRANSLATION").is_some() {
            measure_dubbing("zh", "en", "This is a local Chinese speech test.", "vivian");
            measure_dubbing("en", "zh", "这是本地英语语音测试。", "ryan");
        }
    }

    #[cfg(windows)]
    fn measure_dubbing(target: &str, source: &str, text: &str, voice: &str) {
        use crate::live_captions_audio::RenderedAudio;
        eprintln!("{source} -> {target}");
        let directory = std::env::var_os("RLIVE_DATA_DIR").expect("需要隔离目录");
        assert!(
            std::path::PathBuf::from(directory)
                .join("nsh-asr/models/tts")
                .exists()
        );
        let id = VideoDubbing::create(
            target.into(),
            source.into(),
            vec![
                DubCue {
                    start: 1.0,
                    end: 3.8,
                    text: text.into(),
                },
                DubCue {
                    start: 3.8,
                    end: 7.0,
                    text: if source == "zh" {
                        "接下来是第二句话。"
                    } else {
                        "Here comes the second sentence."
                    }
                    .into(),
                },
            ],
            voice.into(),
            "qwen3-tts-0.6b".into(),
            "auto".into(),
            String::new(),
            0.0,
        )
        .unwrap();
        let update = |position, running, rate, volume| {
            let status = VideoDubbing::update(id.clone(), position, running, rate, volume);
            assert!(!status.failed, "{}", status.message);
            status.speaking
        };
        let start = Instant::now();
        while sessions().get(&id).unwrap().state().audio.len() < 2 {
            assert!(!update(0.0, false, 1.0, 0.15));
            assert!(start.elapsed() < Duration::from_secs(90));
            thread::sleep(Duration::from_millis(50));
        }
        let mut capture = RenderedAudio::start(1600).unwrap();
        let measure = |position: f64,
                       running: bool,
                       rate: f64,
                       volume: f64,
                       capture: &mut RenderedAudio| {
            let mut peak = 0.0_f32;
            let mut spoke = false;
            let start = Instant::now();
            for tick in 0..8 {
                let seconds = if running {
                    start.elapsed().as_secs_f64() * rate
                } else {
                    0.0
                };
                let speaking = update(position + seconds, running, rate, volume);
                thread::sleep(Duration::from_millis(100));
                while let Ok(samples) = capture.windows.try_recv() {
                    let samples = samples.unwrap();
                    if tick >= 3 {
                        peak = samples
                            .iter()
                            .fold(peak, |value, sample| value.max(sample.abs()));
                    }
                }
                spoke |= tick >= 3 && speaking;
            }
            eprintln!(
                "position={position}, running={running}, rate={rate}, volume={volume}, speaking={spoke}, peak={peak:.5}"
            );
            assert_eq!(spoke, peak > 0.001);
            spoke
        };
        assert!(!measure(0.0, true, 1.0, 0.15, &mut capture));
        assert!(measure(1.0, true, 1.0, 0.15, &mut capture));
        assert!(!measure(1.8, false, 1.0, 0.15, &mut capture));
        assert!(measure(1.0, true, 1.5, 0.15, &mut capture));
        assert!(!measure(2.2, true, 1.5, 0.0, &mut capture));
        assert!(measure(3.4, true, 1.5, 0.15, &mut capture));
        assert!(measure(4.6, true, 1.0, 0.15, &mut capture));
        assert!(!measure(9.0, true, 1.0, 0.15, &mut capture));
        VideoDubbing::dispose(id.clone());
        assert!(VideoDubbing::update(id, 1.0, true, 1.0, 0.15).failed);
    }
}
