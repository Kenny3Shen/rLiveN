# rLiveN 1.4.1

修复 Windows 点播配音在未配置外部 `ffmpeg.exe` 时无法克隆原声音色的问题。现在应用直接使用随包提供的 FFmpeg 动态库提取原声，无需安装命令行工具或设置环境变量。

- 首次使用音色克隆时仍会按需下载 xASR 识别模型。请仅使用本人或已获授权的声音。
- FLV 直播和旧版 Windows 的语音字幕兼容路径仍需外部 `ffmpeg.exe`。
- Windows 和 Android 均需整包更新，不提供 OTA。Android 无功能变化。

## 签名与验收

Android 安装包使用正式签名，Windows 程序和安装器未做代码签名。Windows 已验证无外部 FFmpeg 时的 AAC 原声提取和取消。完整音色克隆、Windows 安装与卸载、Android 真机安装与覆盖升级，以及两端的播放、录制与回放仍待使用 CI 产物人工验收。
