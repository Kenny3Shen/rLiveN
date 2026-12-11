# rLiveN

rLiveN 是面向 Windows 的原生直播、视频与 IPTV 客户端。应用基于 [Native Shell](https://nsh.dev/) 0.9.0 的 mixed 脚手架：TSX 提供界面与交互，Rust 负责站点接入、本地数据、媒体中继、录制和下载。工程可独立检出和构建，不需要旁边另有 rLive 仓库。

## 已有功能

- 哔哩哔哩、斗鱼、虎牙、抖音、Twitch、YouTube 和 AcFun 的直播与实时弹幕；首页提供分类横栏和滚动续载。平台的浏览、账号和发送能力见[平台接入](docs/zh/平台接入.md)。
- IPTV 频道列表和自定义 M3U、频道关注、HLS/MP4 直链播放；直播支持局域网 DLNA 投屏。
- 关注、开播通知、播放历史、档案导入导出、局域网同步和本地语音字幕。
- Bilibili 视频、番剧、影视与短视频，AcFun 视频与文章；支持选集、续播、只读评论和 B 站单集下载。
- 2、4、6 路直播多画面，可换位并独立调节音量。
- 直播与 IPTV 录制、关注主播自动录制、录制库、本地回放和 ASS 弹幕导出。

视频、下载与多画面先迁移主流程，已知差异和复验路径见[视频、下载与多画面](docs/zh/视频下载与多画面.md)。其他功能限制见[文档索引](docs/README.md)。

## 在 Windows 调试

按[构建指南](BUILD.md)准备 NSH 0.9.0、Bun、Rust/MSVC、Windows SDK、PowerShell 7 和 FFmpeg SDK，并设置隔离数据路径。在 Windows 仓库根目录启动 Debug 宿主：

```powershell
nsh run --target windows
```

发行版只在 GitHub Actions 构建。按[发布流程](docs/zh/发布流程.md)下载 CI 便携包，完整解压后运行 `rLiveN.exe`，不要只移动 EXE。应用不共用旧库，可按[数据库迁移说明](docs/zh/用户指南.md#从-rlive-迁移数据库)将 rLive 的数据导入独立的新库。

开发前阅读 [AGENTS.md](AGENTS.md)、[NSH 官方 Skill](.agents/skills/nsh/SKILL.md) 和[界面契约](DESIGN.md)。
