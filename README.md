# rLiveN

rLiveN 是面向 Windows 的原生直播与 IPTV 客户端。应用基于 [Native Shell](https://nsh.dev/) 0.9.0 的 mixed 脚手架：TSX 提供界面与交互，Rust 负责站点接入、本地数据、媒体中继和录制。工程可独立检出和构建，不需要旁边另有 rLive 仓库。

## 已有功能

- 哔哩哔哩、斗鱼、虎牙、抖音、Twitch、YouTube 和 AcFun 的直播与实时弹幕；首页提供分类横栏和滚动续载。平台的浏览、账号和发送能力见[平台接入](docs/zh/平台接入.md)。
- IPTV 频道列表和自定义 M3U、频道关注、HLS/MP4 直链播放；直播支持局域网 DLNA 投屏。
- 关注、开播通知、播放历史、档案导入导出、局域网同步和本地语音字幕。
- 直播与 IPTV 录制、关注主播自动录制、录制库、本地回放和 ASS 弹幕导出。

当前拆仓到录制与回放为止，后续功能迁移已暂停。视频点播、下载和多画面不在本版范围内；字幕、直播源与回放的限制见[文档索引](docs/README.md)。

## 在 Windows 构建

安装 NSH 0.9.0、Bun、Rust/MSVC、Windows SDK、PowerShell 7 和录制所需的 FFmpeg 开发库。详情见[构建指南](BUILD.md)。在仓库根目录运行：

```powershell
bun install --frozen-lockfile
pwsh -NoProfile -File scripts/nsh-windows.ps1 -Mode All
```

便携版在 `.nsh/out/rLiveN/`，ZIP 在 `.nsh/out/rLiveN.zip`。不要只移动 EXE；同目录的 NSH 资源和 FFmpeg DLL 也是运行所需文件。应用不共用旧库，可按[数据库迁移说明](docs/zh/用户指南.md#从-rlive-迁移数据库)将 rLive 的数据导入独立的新库。

开发前阅读 [AGENTS.md](AGENTS.md)、[NSH 官方 Skill](.agents/skills/nsh/SKILL.md) 和[界面契约](DESIGN.md)。
