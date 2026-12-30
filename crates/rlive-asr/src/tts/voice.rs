use std::io::Read;
use std::path::Path;

use hound::{SampleFormat, WavReader};
use rlive_live::error::{AppError, AppResult};
use rlive_settings::proxy::ProxyRoute;
use sha2::{Digest, Sha256};

use super::{TtsManager, asr_download_client, cancelled_error, download, lock_runtime_assets};

pub(super) const RATE: usize = 24_000;
const CHINESE: &str = "清晨的阳光穿过树林，微风轻轻吹过湖面。";
const ENGLISH: &str =
    "The morning sun shines through the trees, and a gentle breeze moves across the lake.";

pub(super) fn transcript(text: &str) -> AppResult<String> {
    let text = text
        .trim_start_matches('\u{feff}')
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if text.is_empty() || text.chars().any(char::is_control) || text.chars().count() > 500 {
        return Err(AppError::new(
            "tts_voice_text",
            "无法识别视频原声中的语音，请换一段有清晰人声的位置再试。",
        ));
    }
    Ok(text)
}

pub(super) fn validate_reference(pcm: &[f32]) -> AppResult<()> {
    if !pcm.iter().all(|sample| sample.is_finite()) {
        return Err(AppError::new("tts_voice_samples", "视频原声格式无效。"));
    }
    if !(3 * RATE..=15 * RATE).contains(&pcm.len()) {
        return Err(AppError::new(
            "tts_voice_duration",
            "视频原声的参考片段需要为 3～15 秒。",
        ));
    }
    let mean_square = pcm.iter().map(|sample| sample * sample).sum::<f32>() / pcm.len() as f32;
    if mean_square.sqrt() < 0.001 {
        return Err(AppError::new(
            "tts_voice_silent",
            "视频原声没有清晰可用的声音。",
        ));
    }
    Ok(())
}

pub(super) fn to_16khz(pcm: &[f32]) -> Vec<f32> {
    let output_rate = 16_000;
    (0..pcm.len() * output_rate / RATE)
        .map(|index| {
            let position = index * RATE;
            let left = position / output_rate;
            let fraction = (position % output_rate) as f32 / output_rate as f32;
            pcm[left] + (pcm[(left + 1).min(pcm.len() - 1)] - pcm[left]) * fraction
        })
        .collect()
}

fn read_wav(input: impl Read) -> AppResult<Vec<f32>> {
    let invalid = || AppError::new("tts_voice_format", "预设音色参考音频无效。");
    let mut reader = WavReader::new(input).map_err(|_| invalid())?;
    let spec = reader.spec();
    if spec.sample_format != SampleFormat::Int
        || spec.bits_per_sample != 16
        || spec.channels != 1
        || spec.sample_rate as usize != RATE
    {
        return Err(invalid());
    }
    let duration = reader.duration() as usize;
    let mut samples = reader.samples::<i16>();
    let pcm = samples
        .by_ref()
        .map(|sample| {
            sample
                .map(|value| f32::from(value) / 32768.0)
                .map_err(|_| invalid())
        })
        .collect::<AppResult<Vec<_>>>()?;
    if pcm.len() != duration {
        return Err(invalid());
    }
    validate_reference(&pcm)?;
    Ok(pcm)
}

const RELEASE: &str = "https://github.com/Kenny3Shen/rLiveN/releases/latest/download";

struct Preset {
    size: u64,
    sha256: &'static str,
    text: &'static str,
}

fn preset(id: &str) -> AppResult<Preset> {
    Ok(match id {
        "aiden" => Preset {
            size: 280_456,
            sha256: "95696c912bc12b8d7feee2dec7c80c5e52039927f04ea5bae670975c2d958db2",
            text: ENGLISH,
        },
        "dylan" => Preset {
            size: 299_598,
            sha256: "520c457153885484f6140653bac30d74f3e57c9cdaf9ddfecfac9d3c1715dfa8",
            text: CHINESE,
        },
        "eric" => Preset {
            size: 284_238,
            sha256: "75773ecf340d3a342bffc931cb76b97814300b424f699c4b3cedf7f675b4c87a",
            text: CHINESE,
        },
        "ono_anna" => Preset {
            size: 341_838,
            sha256: "2558141507fcf0db47d087c3cc408cf24ff0da68eacafdfd77cdd46001994cad",
            text: "朝の光が木々の間から差し込み、そよ風が湖の上を吹いています。",
        },
        "ryan" => Preset {
            size: 371_176,
            sha256: "e9636a319b8338b03804215d32fffffef44584f08d9e65b7b2cdf3abbb05ed8a",
            text: ENGLISH,
        },
        "serena" => Preset {
            size: 215_176,
            sha256: "8cd08523bfd4ed55d407d9f264ba6c31f63469d59cfd6c1b2f0f9782b4a52cf9",
            text: CHINESE,
        },
        "sohee" => Preset {
            size: 303_438,
            sha256: "a7a2257d25ade1ebae7ca75497f50fc8b395e807d61e8907e14feb5582c3bc61",
            text: "오늘은 날씨가 좋아서 친구와 함께 호수 주변을 걸었어요.",
        },
        "uncle_fu" => Preset {
            size: 220_936,
            sha256: "102a3a3f351336f0f01cb69430b1e16071ea33e47a8f1b99d63f23a9265acd94",
            text: "清晨的阳光穿过树林。",
        },
        "vivian" => Preset {
            size: 264_136,
            sha256: "522e6bb74c878f46edf6b7236b89a03de31b6a99a03d409c552318b690d829cc",
            text: CHINESE,
        },
        _ => return Err(AppError::new("tts_voice_invalid", "未知的配音音色。")),
    })
}

impl Preset {
    async fn cached(&self, path: &Path) -> Option<Vec<u8>> {
        if tokio::fs::metadata(path).await.ok()?.len() != self.size {
            return None;
        }
        let bytes = tokio::fs::read(path).await.ok()?;
        (hex::encode(Sha256::digest(&bytes)) == self.sha256).then_some(bytes)
    }
}

impl TtsManager {
    pub(super) async fn preset_audio(
        &self,
        id: &str,
        route: &ProxyRoute,
        on_update: &impl Fn(String),
        cancelled: &impl Fn() -> bool,
    ) -> AppResult<(Vec<f32>, &'static str)> {
        let preset = preset(id)?;
        let directory = self.model_dir.join("voices");
        let path = directory.join(format!("{id}.wav"));
        let _assets = lock_runtime_assets().await;
        if cancelled() {
            return Err(cancelled_error());
        }
        if let Some(bytes) = preset.cached(&path).await {
            return Ok((read_wav(bytes.as_slice())?, preset.text));
        }
        tokio::fs::create_dir_all(&directory)
            .await
            .map_err(|_| AppError::new("tts_voice_dir", "无法创建配音音色目录"))?;
        let partial = path.with_extension("wav.part");
        #[cfg(debug_assertions)]
        {
            let local = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("voices")
                .join(format!("{id}.wav"));
            if let Some(bytes) = preset.cached(&local).await {
                tokio::fs::write(&partial, bytes)
                    .await
                    .map_err(|_| AppError::new("tts_voice_write", "无法缓存本地配音音色"))?;
            }
        }
        let source = download::Source {
            label: "配音音色",
            url: &format!("{RELEASE}/rlive-voice-{id}.wav"),
            size: preset.size,
            sha256: preset.sha256,
        };
        self.download(
            &asr_download_client(route)?,
            &source,
            &partial,
            on_update,
            cancelled,
        )
        .await
        .map_err(|error| match error.code.as_str() {
            "asr_model_download" => {
                AppError::new("tts_voice_download", "配音音色下载失败，请检查网络后重试。")
            }
            _ => error,
        })?;
        let bytes = tokio::fs::read(&partial)
            .await
            .map_err(|_| AppError::new("tts_voice_read", "无法读取配音音色"))?;
        let pcm = read_wav(bytes.as_slice())?;
        tokio::fs::rename(&partial, &path)
            .await
            .map_err(|_| AppError::new("tts_voice_write", "无法保存配音音色"))?;
        Ok((pcm, preset.text))
    }

    pub async fn prepare_preset(
        &mut self,
        id: &str,
        route: &ProxyRoute,
        on_update: impl Fn(String),
        cancelled: impl Fn() -> bool,
    ) -> AppResult<()> {
        self.loaded_voice = None;
        let (pcm, text) = self.preset_audio(id, route, &on_update, &cancelled).await?;
        if cancelled() {
            return Err(cancelled_error());
        }
        self.session
            .as_mut()
            .ok_or_else(|| AppError::new("tts_not_ready", "本地语音尚未加载"))?
            .set_voice(&pcm, text)
            .map_err(|error| AppError::new("tts_voice_load", error))?;
        self.loaded_voice = Some(id.to_owned());
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rlive_settings::model::VIDEO_DUBBING_VOICES;

    #[tokio::test]
    async fn every_preset_has_distinct_audio_and_a_transcript() {
        let mut voices = Vec::new();
        for id in VIDEO_DUBBING_VOICES {
            let preset = preset(id).unwrap();
            let path = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("voices")
                .join(format!("{id}.wav"));
            let bytes = preset.cached(&path).await.unwrap();
            let pcm = read_wav(bytes.as_slice()).unwrap();
            assert!(!voices.contains(&pcm));
            assert!(!preset.text.is_empty());
            voices.push(pcm);
        }
        assert_eq!(voices.len(), 9);
        assert!(preset("custom").is_err());
        assert!(preset("../serena").is_err());
    }

    #[cfg(debug_assertions)]
    #[tokio::test]
    async fn cache_checks_contents_and_only_fetches_the_requested_voice() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let manager = TtsManager::new(&root);
        let cache = manager.model_dir.join("voices");
        let load = || manager.preset_audio("serena", &ProxyRoute::Direct, &|_| {}, &|| false);
        let (samples, _) = load().await.unwrap();
        assert_eq!(std::fs::read_dir(&cache).unwrap().count(), 1);
        let path = cache.join("serena.wav");
        tokio::fs::write(&path, vec![0; preset("serena").unwrap().size as usize])
            .await
            .unwrap();
        assert!(preset("serena").unwrap().cached(&path).await.is_none());
        assert_eq!(load().await.unwrap().0, samples);
        let cached = manager
            .preset_audio(
                "serena",
                &ProxyRoute::Direct,
                &|_| panic!("重复下载"),
                &|| false,
            )
            .await
            .unwrap();
        assert_eq!(cached.0, samples);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn video_reference_must_be_audible_finite_and_three_to_fifteen_seconds() {
        let clip = vec![0.25; 3 * RATE];
        assert!(validate_reference(&clip).is_ok());
        assert!(validate_reference(&clip[..clip.len() - 1]).is_err());
        assert!(validate_reference(&vec![0.25; 16 * RATE]).is_err());
        assert!(validate_reference(&vec![0.0; 3 * RATE]).is_err());
        let mut invalid = vec![0.25; 3 * RATE];
        invalid[1] = f32::NAN;
        assert!(validate_reference(&invalid).is_err());
        assert_eq!(transcript("\u{feff}  你好。\n").unwrap(), "你好。");
        assert!(transcript(" ").is_err());
        assert!(transcript(&"字".repeat(501)).is_err());
        assert!(transcript("原文\0").is_err());
        let resampled = to_16khz(&vec![0.25; RATE]);
        assert_eq!(resampled.len(), 16_000);
        assert!(resampled.iter().all(|sample| *sample == 0.25));
    }

    #[test]
    fn preset_wav_rejects_broken_input() {
        assert!(read_wav(&b"truncated"[..]).is_err());
    }
}
