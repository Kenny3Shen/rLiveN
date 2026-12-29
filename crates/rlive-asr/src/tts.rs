//! 本地 Qwen3-TTS CustomVoice 准备与合成。
//!
//! 会话由调用线程独占。模型下载复用 ASR 的可续传与校验实现，运行库和 ASR
//! 共用同一个目录及资产互斥锁。

use std::path::{Path, PathBuf};

use rlive_live::error::{AppError, AppResult};
use rlive_settings::model::{
    VIDEO_DUBBING_CHINESE_VOICES, VIDEO_DUBBING_ENGLISH_VOICES, VIDEO_DUBBING_MODEL_06B,
    VIDEO_DUBBING_MODEL_17B,
};
use rlive_settings::proxy::ProxyRoute;

use super::crispasr::TtsSession;
use super::runtime::{self, RuntimePackage};
use super::{ModelFile, RUNTIME_DIR_NAME, asr_download_client, download, lock_runtime_assets};

const MODEL_DIR_NAME: &str = "models/tts";

const QWEN3_TTS_06B: ModelFile = ModelFile {
    label: "Qwen3-TTS 0.6B CustomVoice Q8 模型",
    file_name: "qwen3-tts-12hz-0.6b-customvoice-q8_0.gguf",
    url: "https://huggingface.co/cstr/qwen3-tts-0.6b-customvoice-GGUF/resolve/29094dcb46f19b0898616aa9aeb876aa9aa6e086/qwen3-tts-12hz-0.6b-customvoice-q8_0.gguf",
    size: 967_980_192,
    sha256: "5227dcbc4df7c5533341d111cc469fa491a48e722b23dd10f553181b52dff2d9",
};

const QWEN3_TTS_17B: ModelFile = ModelFile {
    label: "Qwen3-TTS 1.7B CustomVoice Q8 模型",
    file_name: "qwen3-tts-12hz-1.7b-customvoice-q8_0.gguf",
    url: "https://huggingface.co/cstr/qwen3-tts-1.7b-customvoice-GGUF/resolve/4b5b1f6433ab161098601c0bcdc8a69dbf0830ad/qwen3-tts-12hz-1.7b-customvoice-q8_0.gguf",
    size: 2_042_225_952,
    sha256: "3985813e21a3f27407110ba3afcd8f12ebc19734a5160ec31992637cd62aa67e",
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
pub enum TtsLanguage {
    Chinese,
    English,
}

impl TtsLanguage {
    fn code(self) -> &'static str {
        match self {
            Self::Chinese => "zh",
            Self::English => "en",
        }
    }

    pub fn supports_voice(self, voice: &str) -> bool {
        match self {
            Self::Chinese => VIDEO_DUBBING_CHINESE_VOICES.contains(&voice),
            Self::English => VIDEO_DUBBING_ENGLISH_VOICES.contains(&voice),
        }
    }
}

/// 由后台语音线程独占；prepare 成功加载会话，后续 synthesize 复用该会话。
pub struct TtsManager {
    model_dir: PathBuf,
    runtime_dir: PathBuf,
    session: Option<TtsSession>,
}

impl TtsManager {
    pub fn new(app_directory: &Path) -> Self {
        Self {
            model_dir: app_directory.join(MODEL_DIR_NAME),
            runtime_dir: app_directory.join(RUNTIME_DIR_NAME),
            session: None,
        }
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
        let session = tokio::task::spawn_blocking(move || {
            let package = runtime::loaded().unwrap_or(package);
            runtime::load(package, &runtime_root).map_err(|error| error.message)?;
            let use_gpu = runtime::package_has_gpu(package)
                && super::effective_asr_provider("qwen3-tts", &provider)
                    == super::ASR_PROVIDER_CUDA;
            TtsSession::open(&model, &codec, super::asr_thread_count(), use_gpu)
        })
        .await
        .map_err(|_| AppError::new("tts_load_task", "语音模型加载任务失败"))?
        .map_err(|error| AppError::new("tts_load", error))?;
        if cancelled() {
            return Err(cancelled_error());
        }
        self.session = Some(session);
        Ok(())
    }

    /// 合成文字并返回 Qwen3-TTS 的 24 kHz 单声道 f32 PCM。
    pub fn synthesize(
        &mut self,
        text: &str,
        language: TtsLanguage,
        voice: &str,
    ) -> AppResult<Vec<f32>> {
        if text.trim().is_empty() {
            return Err(AppError::new("tts_text_empty", "要朗读的文字为空"));
        }
        if !language.supports_voice(voice) {
            return Err(AppError::new("tts_voice_invalid", "所选音色不支持该语言"));
        }
        let session = self
            .session
            .as_mut()
            .ok_or_else(|| AppError::new("tts_not_ready", "本地语音尚未加载"))?;
        session
            .synthesize(text, voice, language.code())
            .map_err(|error| AppError::new("tts_synthesis", error))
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
        let finished =
            download::download(client, source, partial, &|| !cancelled(), &mut |progress| {
                match progress {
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
                }
            })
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
    fn manifest_and_voices_are_pinned() {
        for (id, size, variant) in [
            (VIDEO_DUBBING_MODEL_06B, 1_326_433_472, "0.6b"),
            (VIDEO_DUBBING_MODEL_17B, 2_400_679_232, "1.7b"),
        ] {
            let assets = model_assets(id).unwrap();
            let [model, codec] = assets;
            assert_eq!(
                model.file_name,
                format!("qwen3-tts-12hz-{variant}-customvoice-q8_0.gguf")
            );
            assert_eq!(codec.file_name, "qwen3-tts-tokenizer-12hz.gguf");
            assert_eq!(assets.iter().map(|model| model.size).sum::<u64>(), size);
        }
        assert!(model_assets("unknown").is_err());
        assert_eq!(TtsLanguage::Chinese.code(), "zh");
        assert_eq!(TtsLanguage::English.code(), "en");
        for voice in ["serena", "vivian", "uncle_fu"] {
            assert!(TtsLanguage::Chinese.supports_voice(voice));
            assert!(!TtsLanguage::English.supports_voice(voice));
        }
        for voice in ["ryan", "aiden"] {
            assert!(TtsLanguage::English.supports_voice(voice));
            assert!(!TtsLanguage::Chinese.supports_voice(voice));
        }
        assert!(!TtsLanguage::Chinese.supports_voice("unknown"));
    }

    #[tokio::test]
    #[ignore = "需要 RLIVE_TTS_TEST_DIR 指向已安装运行库及 Qwen3-TTS 模型的应用数据目录"]
    async fn prepare_and_synthesize_both_languages() {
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

        for (language, voice, text) in [
            (
                TtsLanguage::Chinese,
                "serena",
                "你好，这是本地中文语音测试。",
            ),
            (TtsLanguage::Chinese, "vivian", "这是中文音色测试。"),
            (TtsLanguage::Chinese, "uncle_fu", "这是中文音色测试。"),
            (
                TtsLanguage::English,
                "aiden",
                "This is a local English speech test.",
            ),
            (
                TtsLanguage::English,
                "ryan",
                "This is a local English speech test.",
            ),
        ] {
            let started = Instant::now();
            let pcm = manager.synthesize(text, language, voice).unwrap();
            let elapsed = started.elapsed();
            assert!(!pcm.is_empty());
            assert!(pcm.iter().all(|sample| sample.is_finite()));
            let rms =
                (pcm.iter().map(|sample| sample * sample).sum::<f32>() / pcm.len() as f32).sqrt();
            assert!(rms > 0.001, "synthesized audio is silent: rms={rms}");
            eprintln!(
                "{language:?}/{voice}: {} samples at 24 kHz in {} ms, rms={rms:.4}",
                pcm.len(),
                elapsed.as_millis()
            );
        }
    }
}
