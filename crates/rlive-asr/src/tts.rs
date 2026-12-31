//! 本地 Qwen3-TTS Base 准备、音色参考与合成。
//!
//! 会话由调用线程独占。模型下载复用 ASR 的可续传与校验实现，运行库和 ASR
//! 共用同一个目录及资产互斥锁。

use std::path::{Path, PathBuf};

use rlive_live::error::{AppError, AppResult};
use rlive_settings::model::{
    VIDEO_DUBBING_LANGUAGES, VIDEO_DUBBING_MODEL_06B, VIDEO_DUBBING_MODEL_17B, VIDEO_DUBBING_VOICES,
};
use rlive_settings::{model::GithubProxy, proxy::ProxyRoute};

use super::crispasr::{Session, TtsSession};
use super::runtime::{self, RuntimePackage};
use super::{ModelFile, RUNTIME_DIR_NAME, asr_download_client, download, lock_runtime_assets};

mod voice;

const MODEL_DIR_NAME: &str = "models/tts";
const SAMPLES_PER_FRAME: usize = 1_920;
static VOICE_TRANSCRIBE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

const QWEN3_TTS_06B: ModelFile = ModelFile {
    label: "Qwen3-TTS 0.6B Base Q8 模型",
    file_name: "qwen3-tts-12hz-0.6b-base-q8_0.gguf",
    url: "https://huggingface.co/cstr/qwen3-tts-0.6b-base-GGUF/resolve/94072f5c394b4dc4d98e97cc874800dde6ecacda/qwen3-tts-12hz-0.6b-base-q8_0.gguf",
    size: 985_716_544,
    sha256: "6162637048fff8ca7f7a16bebc8a62ea8181f4aec4f160894955dee5b87c1961",
};

const QWEN3_TTS_17B: ModelFile = ModelFile {
    label: "Qwen3-TTS 1.7B Base Q8 模型",
    file_name: "qwen3-tts-12hz-1.7b-base-q8_0.gguf",
    url: "https://huggingface.co/cstr/qwen3-tts-1.7b-base-GGUF/resolve/1d9fa40e85c64e699f3f9fea5aa7fc69a7b2d4ff/qwen3-tts-12hz-1.7b-base-q8_0.gguf",
    size: 2_066_258_176,
    sha256: "bbb93ab1f4a3f771f94fc6f68404b2b969bdf3b14c6303473dbf64c63011520d",
};

const QWEN3_TTS_CODEC: ModelFile = ModelFile {
    label: "Qwen3-TTS 12 Hz F16 声码器",
    file_name: "qwen3-tts-tokenizer-12hz.gguf",
    url: "https://huggingface.co/cstr/qwen3-tts-tokenizer-12hz-GGUF/resolve/344e279551177654762e5c7d39e217834325f222/qwen3-tts-tokenizer-12hz.gguf",
    size: 358_453_280,
    sha256: "70dc95dbfdd9aa5d9d406236ff771d061bf17b0cda02a72513953355606e719b",
};

const TTS_ASSETS: [&ModelFile; 3] = [&QWEN3_TTS_06B, &QWEN3_TTS_17B, &QWEN3_TTS_CODEC];

fn model_assets(model: &str) -> AppResult<[&'static ModelFile; 2]> {
    let model = match model {
        VIDEO_DUBBING_MODEL_06B => &QWEN3_TTS_06B,
        VIDEO_DUBBING_MODEL_17B => &QWEN3_TTS_17B,
        _ => return Err(AppError::new("tts_model_invalid", "不支持的配音模型")),
    };
    Ok([model, &QWEN3_TTS_CODEC])
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TtsLanguage(&'static str);

impl TtsLanguage {
    pub fn from_code(code: &str) -> Option<Self> {
        VIDEO_DUBBING_LANGUAGES
            .iter()
            .copied()
            .find(|&id| id == code)
            .map(Self)
    }

    pub fn code(self) -> &'static str {
        self.0
    }
}

fn frame_limit(text: &str) -> usize {
    std::env::var("CRISPASR_QWEN3_TTS_MAX_FRAMES")
        .ok()
        .and_then(|value| value.trim().parse::<usize>().ok())
        .filter(|frames| *frames > 0)
        .unwrap_or_else(|| (text.chars().count() * 12).max(240))
}

fn render_cue(
    text: &str,
    language: TtsLanguage,
    mut render: impl FnMut(&str, u64) -> Result<Vec<f32>, String>,
    can_retry: impl FnOnce() -> bool,
) -> AppResult<Option<Vec<f32>>> {
    let mut sentence = text.trim().to_owned();
    if sentence.ends_with(char::is_alphanumeric) {
        sentence.push(match language.code() {
            "zh" | "ja" => '。',
            _ => '.',
        });
    }
    let limit = frame_limit(&sentence).saturating_mul(SAMPLES_PER_FRAME);
    let mut attempt = |seed| {
        let pcm = render(&sentence, seed).map_err(|error| AppError::new("tts_synthesis", error))?;
        Ok((pcm.len() < limit).then_some(pcm))
    };
    match attempt(0)? {
        None if can_retry() => attempt(43),
        result => Ok(result),
    }
}

/// 由后台语音线程独占；prepare 成功加载会话，后续 synthesize 复用该会话。
pub struct TtsManager {
    github_proxy: GithubProxy,
    model_dir: PathBuf,
    asr_model_dir: PathBuf,
    runtime_dir: PathBuf,
    session: Option<TtsSession>,
    loaded_voice: Option<String>,
    use_gpu: bool,
}

impl TtsManager {
    pub fn new(app_directory: &Path) -> Self {
        Self {
            github_proxy: GithubProxy::default(),
            model_dir: app_directory.join(MODEL_DIR_NAME),
            asr_model_dir: app_directory.join("models").join("asr"),
            runtime_dir: app_directory.join(RUNTIME_DIR_NAME),
            session: None,
            loaded_voice: None,
            use_gpu: false,
        }
    }

    pub fn with_github_proxy(mut self, proxy: GithubProxy) -> Self {
        self.github_proxy = proxy;
        self
    }

    /// 准备运行库、Qwen3-TTS 模型并加载会话。
    ///
    /// on_update 接收可直接展示的中文进度。cancelled 返回 true 时停止可续传
    /// 下载并返回 tts_cancelled；已经进入原生解压/模型加载的调用不强行中断。
    pub async fn prepare(
        &mut self,
        route: &ProxyRoute,
        model: &str,
        provider: &str,
        on_update: impl Fn(String),
        cancelled: impl Fn() -> bool,
    ) -> AppResult<()> {
        if self.session.is_some() {
            return Ok(());
        }
        let assets = model_assets(model)?;
        if let Some(reason) = runtime::unsupported_reason() {
            return Err(AppError::new("tts_unsupported", reason));
        }
        if cancelled() {
            return Err(cancelled_error());
        }

        on_update("正在检测本地语音运行库…".to_string());
        let runtime_dir = self.runtime_dir.clone();
        let prefer_gpu = super::prefers_gpu(provider);
        let package = tokio::task::spawn_blocking(move || {
            runtime::required_package(&runtime_dir, prefer_gpu)
        })
        .await
        .map_err(|_| AppError::new("tts_runtime_probe", "语音运行库检测失败"))?
        .map_err(|reason| AppError::new("tts_unsupported", reason))?;
        if cancelled() {
            return Err(cancelled_error());
        }
        let client = asr_download_client(route)?;

        {
            let _assets = lock_runtime_assets().await;
            self.prepare_runtime(package, &client, &on_update, &cancelled)
                .await?;
        }

        tokio::fs::create_dir_all(&self.model_dir)
            .await
            .map_err(|_| AppError::new("tts_model_dir", "无法创建语音模型目录"))?;
        remove_stale_partials(&self.model_dir).await;
        for model in assets {
            if cancelled() {
                return Err(cancelled_error());
            }
            if file_complete(&self.model_dir, model) {
                continue;
            }
            let target = self.model_dir.join(model.file_name);
            let partial = self.model_dir.join(model.partial_name());
            let source = download::Source {
                label: model.label,
                url: model.url,
                size: model.size,
                sha256: model.sha256,
            };
            self.download(&client, &source, &partial, &on_update, &cancelled)
                .await?;
            tokio::fs::rename(&partial, &target)
                .await
                .map_err(|_| AppError::new("tts_model_write", "语音模型文件替换失败"))?;
        }
        if !assets
            .iter()
            .all(|model| file_complete(&self.model_dir, model))
        {
            return Err(AppError::new("tts_model_download", "语音模型文件不完整"));
        }
        if cancelled() {
            return Err(cancelled_error());
        }

        let [model, codec] = assets;
        on_update(format!("正在加载{}…", model.label));
        let model = self.model_dir.join(model.file_name);
        let codec = self.model_dir.join(codec.file_name);
        let runtime_root = self.runtime_dir.clone();
        let provider = provider.to_owned();
        let (session, use_gpu) = tokio::task::spawn_blocking(move || {
            let package = runtime::loaded().unwrap_or(package);
            runtime::load(package, &runtime_root).map_err(|error| error.message)?;
            let use_gpu = runtime::package_has_gpu(package)
                && super::effective_asr_provider("qwen3-tts", &provider)
                    == super::ASR_PROVIDER_CUDA;
            TtsSession::open(&model, &codec, super::asr_thread_count(), use_gpu)
                .map(|session| (session, use_gpu))
        })
        .await
        .map_err(|_| AppError::new("tts_load_task", "语音模型加载任务失败"))?
        .map_err(|error| AppError::new("tts_load", error))?;
        if cancelled() {
            return Err(cancelled_error());
        }
        self.session = Some(session);
        self.loaded_voice = None;
        self.use_gpu = use_gpu;
        Ok(())
    }

    pub fn supports_voice(voice: &str) -> bool {
        voice == "custom" || VIDEO_DUBBING_VOICES.contains(&voice)
    }

    pub async fn set_video_voice(
        &mut self,
        route: &ProxyRoute,
        pcm: Vec<f32>,
        on_update: impl Fn(String),
        cancelled: impl Fn() -> bool,
    ) -> AppResult<()> {
        self.loaded_voice = None;
        voice::validate_reference(&pcm)?;
        if self.session.is_none() {
            return Err(AppError::new("tts_not_ready", "本地语音尚未加载"));
        }
        if cancelled() {
            return Err(cancelled_error());
        }
        on_update("正在准备视频原声识别模型…".to_string());
        self.ensure_xasr_model(route, &on_update, &cancelled)
            .await?;
        if cancelled() {
            return Err(cancelled_error());
        }

        let _transcribe = VOICE_TRANSCRIBE.lock().await;
        if cancelled() {
            return Err(cancelled_error());
        }
        on_update("正在识别视频原声中的台词…".to_string());
        let model = self.asr_model_dir.join(super::XASR_MODEL.file_name);
        let audio = voice::to_16khz(&pcm);
        let use_gpu = self.use_gpu;
        let text = tokio::task::spawn_blocking(move || {
            let mut asr = Session::open(
                &model,
                super::ASR_MODEL_XASR,
                super::asr_thread_count(),
                use_gpu,
            )?;
            asr.transcribe(&audio)
        })
        .await
        .map_err(|_| {
            AppError::new(
                "tts_voice_transcribe_task",
                "视频原声识别任务未完成，请重试。",
            )
        })?
        .map_err(|error| AppError::new("tts_voice_transcribe", error))?;
        let reference_text = voice::transcript(&text)?;
        if cancelled() {
            return Err(cancelled_error());
        }

        let session = self
            .session
            .as_mut()
            .ok_or_else(|| AppError::new("tts_not_ready", "本地语音尚未加载"))?;
        session
            .set_voice(&pcm, &reference_text)
            .map_err(|error| AppError::new("tts_voice_load", error))?;
        self.loaded_voice = Some("custom".to_string());
        Ok(())
    }

    /// 合成文字并返回 Qwen3-TTS 的 24 kHz 单声道 f32 PCM。
    pub fn synthesize(
        &mut self,
        text: &str,
        language: TtsLanguage,
        voice: &str,
    ) -> AppResult<Vec<f32>> {
        self.synthesize_cue(text, language, voice, || true)?
            .ok_or_else(|| AppError::new("tts_frame_limit", "配音未正常结束，已丢弃异常语音"))
    }

    pub fn synthesize_cue(
        &mut self,
        text: &str,
        language: TtsLanguage,
        voice: &str,
        can_retry: impl FnOnce() -> bool,
    ) -> AppResult<Option<Vec<f32>>> {
        if text.trim().is_empty() {
            return Err(AppError::new("tts_text_empty", "要朗读的文字为空"));
        }
        let session = self
            .session
            .as_mut()
            .ok_or_else(|| AppError::new("tts_not_ready", "本地语音尚未加载"))?;
        if self.loaded_voice.as_deref() != Some(voice) {
            return Err(AppError::new("tts_voice_missing", "请先准备所选配音音色。"));
        }
        let result = render_cue(
            text,
            language,
            |sentence, seed| session.synthesize(sentence, language.code(), seed),
            can_retry,
        );
        if result.is_err() {
            self.loaded_voice = None;
        }
        result
    }

    async fn ensure_xasr_model(
        &self,
        route: &ProxyRoute,
        on_update: &impl Fn(String),
        cancelled: &impl Fn() -> bool,
    ) -> AppResult<()> {
        let model = &super::XASR_MODEL;
        if file_complete(&self.asr_model_dir, model) {
            return Ok(());
        }
        let _assets = lock_runtime_assets().await;
        if cancelled() {
            return Err(cancelled_error());
        }
        if file_complete(&self.asr_model_dir, model) {
            return Ok(());
        }
        tokio::fs::create_dir_all(&self.asr_model_dir)
            .await
            .map_err(|_| AppError::new("tts_voice_model_dir", "无法创建视频原声识别模型目录"))?;
        let partial = self.asr_model_dir.join(model.partial_name());
        let target = self.asr_model_dir.join(model.file_name);
        let source = download::Source {
            label: model.label,
            url: model.url,
            size: model.size,
            sha256: model.sha256,
        };
        let client = asr_download_client(route)?;
        self.download(&client, &source, &partial, on_update, cancelled)
            .await?;
        tokio::fs::rename(&partial, &target)
            .await
            .map_err(|_| AppError::new("tts_voice_model_write", "视频原声识别模型文件替换失败"))
    }

    async fn prepare_runtime(
        &self,
        package: &'static RuntimePackage,
        client: &reqwest::Client,
        on_update: &impl Fn(String),
        cancelled: &impl Fn() -> bool,
    ) -> AppResult<()> {
        if !package.is_installed(&self.runtime_dir) {
            tokio::fs::create_dir_all(&self.runtime_dir)
                .await
                .map_err(|_| AppError::new("tts_runtime_dir", "无法创建语音运行库目录"))?;
            let archive = self.runtime_dir.join(package.partial_name());
            let source = download::Source {
                label: "CrispASR 语音运行库",
                url: &package.url(),
                size: package.size,
                sha256: package.sha256,
            };
            self.download(client, &source, &archive, on_update, cancelled)
                .await?;
            on_update("正在解压 CrispASR 语音运行库…".to_string());
            let runtime_root = self.runtime_dir.clone();
            let archive_for_install = archive.clone();
            let installed = tokio::task::spawn_blocking(move || {
                runtime::install(package, &archive_for_install, &runtime_root)
            })
            .await
            .map_err(|_| AppError::new("tts_runtime_install", "语音运行库解压任务失败"));
            let _ = download::remove_partial(&archive).await;
            installed??;
        }
        let runtime_root = self.runtime_dir.clone();
        let _ = tokio::task::spawn_blocking(move || {
            runtime::remove_stale_entries(package, &runtime_root);
        })
        .await;
        Ok(())
    }

    async fn download(
        &self,
        client: &reqwest::Client,
        source: &download::Source<'_>,
        partial: &Path,
        on_update: &impl Fn(String),
        cancelled: &impl Fn() -> bool,
    ) -> AppResult<()> {
        let mut written = tokio::fs::metadata(partial)
            .await
            .ok()
            .filter(|metadata| metadata.is_file())
            .map(|metadata| metadata.len())
            .unwrap_or(0)
            .min(source.size);
        let finished = download::download(
            client,
            self.github_proxy,
            source,
            partial,
            &|| !cancelled(),
            &mut |progress| match progress {
                download::Progress::Downloading(value) => {
                    written = value;
                    on_update(download_message(source, written));
                }
                download::Progress::Retrying(value) => {
                    written = value;
                    on_update(format!(
                        "网络中断，正在续传{}：{}",
                        source.label,
                        progress_percent(value, source.size)
                    ));
                }
                download::Progress::Verifying => {
                    on_update(format!(
                        "正在校验已下载的{}：{}",
                        source.label,
                        progress_percent(written, source.size)
                    ));
                }
            },
        )
        .await?;
        if !finished || cancelled() {
            return Err(cancelled_error());
        }
        on_update(format!("{}下载并校验完成", source.label));
        Ok(())
    }
}

fn cancelled_error() -> AppError {
    AppError::new("tts_cancelled", "已取消本地语音准备")
}

fn download_message(source: &download::Source<'_>, written: u64) -> String {
    format!(
        "正在下载{}：{}（{:.1} / {:.1} MiB）",
        source.label,
        progress_percent(written, source.size),
        written as f64 / 1_048_576.0,
        source.size as f64 / 1_048_576.0
    )
}

fn progress_percent(written: u64, total: u64) -> String {
    let percent = if total == 0 {
        0
    } else {
        written.min(total).saturating_mul(100) / total
    };
    format!("{percent}%")
}

async fn remove_stale_partials(model_dir: &Path) {
    let keep = TTS_ASSETS
        .iter()
        .map(|model| model.partial_name())
        .collect::<Vec<_>>();
    let Ok(mut entries) = tokio::fs::read_dir(model_dir).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.ends_with(".part") && !keep.contains(&name) {
            let _ = tokio::fs::remove_file(entry.path()).await;
        }
    }
}

fn file_complete(model_dir: &Path, model: &ModelFile) -> bool {
    model_dir
        .join(model.file_name)
        .metadata()
        .is_ok_and(|metadata| metadata.is_file() && metadata.len() == model.size)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn discards_276_frames_for_23_codepoints_and_retries_once() {
        let text = "字".repeat(22) + "。";
        let mut seeds = Vec::new();
        let result = render_cue(
            &text,
            TtsLanguage("zh"),
            |sentence, seed| {
                assert_eq!(sentence, text);
                seeds.push(seed);
                let frames = if seeds.len() == 1 { 276 } else { 40 };
                Ok(vec![0.5; frames * SAMPLES_PER_FRAME])
            },
            || true,
        )
        .unwrap();
        assert_eq!(result.unwrap().len(), 40 * SAMPLES_PER_FRAME);
        assert_eq!(seeds, [0, 43]);
    }

    #[test]
    fn skips_expired_or_repeated_runaways_but_propagates_runtime_errors() {
        for retry in [false, true] {
            let mut attempts = 0;
            let result = render_cue(
                "  Hello  ",
                TtsLanguage("en"),
                |sentence, _| {
                    assert_eq!(sentence, "Hello.");
                    attempts += 1;
                    Ok(vec![0.5; 240 * SAMPLES_PER_FRAME])
                },
                || retry,
            )
            .unwrap();
            assert!(result.is_none());
            assert_eq!(attempts, if retry { 2 } else { 1 });
        }
        let error = render_cue(
            "你好",
            TtsLanguage("zh"),
            |sentence, _| {
                assert_eq!(sentence, "你好。");
                Err("运行库不可用".into())
            },
            || panic!("运行库错误不应重试"),
        )
        .unwrap_err();
        assert_eq!(error.code, "tts_synthesis");
    }

    #[test]
    fn manifest_and_voices_are_pinned() {
        for (id, size, variant) in [
            (VIDEO_DUBBING_MODEL_06B, 1_344_169_824, "0.6b"),
            (VIDEO_DUBBING_MODEL_17B, 2_424_711_456, "1.7b"),
        ] {
            let assets = model_assets(id).unwrap();
            let [model, codec] = assets;
            assert_eq!(
                model.file_name,
                format!("qwen3-tts-12hz-{variant}-base-q8_0.gguf")
            );
            assert_eq!(codec.file_name, "qwen3-tts-tokenizer-12hz.gguf");
            assert_eq!(assets.iter().map(|model| model.size).sum::<u64>(), size);
        }
        assert!(model_assets("unknown").is_err());
        for &code in VIDEO_DUBBING_LANGUAGES {
            assert_eq!(TtsLanguage::from_code(code).unwrap().code(), code);
        }
        assert!(TtsLanguage::from_code("unknown").is_none());
        assert!(TtsManager::supports_voice("custom"));
        assert!(!TtsManager::supports_voice("unknown"));
    }

    async fn prepared_manager() -> (TtsManager, String) {
        let directory = std::env::var_os("RLIVE_TTS_TEST_DIR")
            .map(PathBuf::from)
            .expect("RLIVE_TTS_TEST_DIR must point to an installed TTS data directory");
        let mut manager = TtsManager::new(&directory);
        let updates = std::sync::Mutex::new(Vec::new());
        let model = std::env::var("RLIVE_TTS_TEST_MODEL")
            .unwrap_or_else(|_| VIDEO_DUBBING_MODEL_06B.to_owned());
        let provider =
            std::env::var("RLIVE_TTS_TEST_PROVIDER").unwrap_or_else(|_| "cpu".to_string());
        manager
            .prepare(
                &ProxyRoute::Direct,
                &model,
                &provider,
                |message| updates.lock().unwrap().push(message),
                || false,
            )
            .await
            .unwrap();
        assert!(!updates.lock().unwrap().is_empty());
        (manager, model)
    }

    #[tokio::test]
    #[ignore = "需要 RLIVE_TTS_TEST_DIR 和 CRISPASR_QWEN3_TTS_MAX_FRAMES=8"]
    async fn rejects_capped_native_audio() {
        assert_eq!(std::env::var("CRISPASR_QWEN3_TTS_MAX_FRAMES").unwrap(), "8");
        let (mut manager, _) = prepared_manager().await;
        manager
            .prepare_preset("serena", &ProxyRoute::Direct, |_| {}, || false)
            .await
            .unwrap();
        let error = manager
            .synthesize("这句测试语音不应被截断后播放", TtsLanguage("zh"), "serena")
            .unwrap_err();
        assert_eq!(error.code, "tts_frame_limit");
    }

    #[tokio::test]
    #[ignore = "需要 RLIVE_TTS_TEST_DIR 指向已安装运行库及 Qwen3-TTS 模型的应用数据目录"]
    async fn prepare_and_synthesize_all_languages() {
        let (mut manager, model) = prepared_manager().await;
        for (code, voice, text) in [
            ("zh", "serena", "你好，这是本地中文语音测试。"),
            ("zh", "serena", "这是连续中文配音测试。"),
            ("en", "ryan", "This is a local English speech test."),
            ("ja", "ono_anna", "今日はとてもいい天気です。"),
            ("ko", "sohee", "오늘은 날씨가 정말 좋습니다."),
            ("de", "vivian", "Heute scheint die Sonne."),
            ("fr", "uncle_fu", "Il fait beau aujourd’hui."),
            ("ru", "dylan", "Сегодня хорошая погода."),
            ("pt", "eric", "Hoje o tempo está ótimo."),
            ("es", "aiden", "Hoy hace muy buen tiempo."),
            ("it", "serena", "Oggi è una bella giornata."),
            ("zh", "custom", "这是视频原声音色克隆测试。"),
            ("en", "custom", "This is a voice cloning test."),
        ] {
            let language = TtsLanguage::from_code(code).unwrap();
            if voice == "custom" {
                let reference = manager
                    .preset_audio("serena", &ProxyRoute::Direct, &|_| {}, &|| false)
                    .await
                    .unwrap()
                    .0;
                manager
                    .set_video_voice(&ProxyRoute::Direct, reference, |_| {}, || false)
                    .await
                    .unwrap();
            } else if manager.loaded_voice.as_deref() != Some(voice) {
                manager
                    .prepare_preset(voice, &ProxyRoute::Direct, |_| {}, || false)
                    .await
                    .unwrap();
            }
            let started = Instant::now();
            let pcm = manager.synthesize(text, language, voice).unwrap();
            let elapsed = started.elapsed();
            assert!(!pcm.is_empty());
            assert!(pcm.iter().all(|sample| sample.is_finite()));
            let rms =
                (pcm.iter().map(|sample| sample * sample).sum::<f32>() / pcm.len() as f32).sqrt();
            assert!(rms > 0.001, "synthesized audio is silent: rms={rms}");
            eprintln!(
                "{model}/{language:?}/{voice}: {} samples at 24 kHz in {} ms, rms={rms:.4}",
                pcm.len(),
                elapsed.as_millis()
            );
        }
    }

    #[tokio::test]
    async fn video_voice_validates_audio_before_loading_a_model() {
        let mut manager = TtsManager::new(Path::new("unused"));
        let error = manager
            .set_video_voice(
                &ProxyRoute::Direct,
                vec![0.0; 3 * voice::RATE],
                |_| {},
                || false,
            )
            .await
            .unwrap_err();
        assert_eq!(error.code, "tts_voice_silent");
        let error = manager
            .set_video_voice(
                &ProxyRoute::Direct,
                vec![0.25; voice::RATE],
                |_| {},
                || false,
            )
            .await
            .unwrap_err();
        assert_eq!(error.code, "tts_voice_duration");
        let error = manager
            .set_video_voice(
                &ProxyRoute::Direct,
                vec![0.25; 3 * voice::RATE],
                |_| {},
                || false,
            )
            .await
            .unwrap_err();
        assert_eq!(error.code, "tts_not_ready");
    }
}
