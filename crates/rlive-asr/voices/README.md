# Base 预设音色来源

这里的 WAV 是为 rLiveN 离线制作的 AI 合成语音，不是真人录音。使用 [Qwen3-TTS 0.6B CustomVoice Q8](https://huggingface.co/cstr/qwen3-tts-0.6b-customvoice-GGUF/tree/29094dcb46f19b0898616aa9aeb876aa9aa6e086) 的九个预设说话人、12 Hz F16 声码器和 [CrispASR v0.8.59](https://github.com/CrispStrobe/CrispASR/tree/v0.8.59) 合成原创短句，按语句边界裁剪，转换为 24 kHz 单声道 16 位 PCM，并用本地语音识别核对原文。模型发布方标注的许可证为 [Apache-2.0](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice)。本目录不含模型权重。

| 文件 | 录音原文 |
| --- | --- |
| serena.wav、vivian.wav、dylan.wav、eric.wav | 清晨的阳光穿过树林，微风轻轻吹过湖面。 |
| uncle_fu.wav | 清晨的阳光穿过树林。 |
| ryan.wav、aiden.wav | The morning sun shines through the trees, and a gentle breeze moves across the lake. |
| ono_anna.wav | 朝の光が木々の間から差し込み、そよ風が湖の上を吹いています。 |
| sohee.wav | 오늘은 날씨가 좋아서 친구와 함께 호수 주변을 걸었어요. |

客户端仅运行 Base。录音作为独立的 GitHub Release 附件分发，首次使用某个音色时只取对应的一段。Debug 宿主优先从此源码目录读取缺失的录音，同样检查大小与 SHA-256，便于发布前验证。两档模型共用缓存。两种规格从同一段参考音频分别提取音色特征，不共享模型专用的说话人向量。替换录音时须同时更新对应的参考文本和来源记录。
