# rLiveN

rLiveN 是一款适用于 Windows 和 Android 的原生直播、视频与 IPTV 客户端。你可以在同一个应用里关注不同平台的主播、看直播和弹幕、添加 IPTV 频道，也可以录制节目，稍后从上次看到的位置继续播放。

## 下载与安装

在 [GitHub Releases](https://github.com/Kenny3Shen/rLiveN/releases) 查看已发布版本和更新说明。Windows 启动发现新版时会弹窗提示，稍后也可从左侧导航的「升级」继续。可在「设置 → 关于 rLiveN」手动检查更新；Windows 可在应用内下载并选择重启安装，Android 会打开 APK 下载地址，再交给系统安装器。需要试用尚未发布的构建时，可按[发布流程](docs/zh/发布流程.md)从 GitHub Actions 下载对应平台的产物。

| 平台 | 安装包 | 安装方法 |
| --- | --- | --- |
| Windows x64 | `rLiveN.zip` | 完整解压后运行 `rLiveN.exe`，保留同目录的 `nsh/` 和 FFmpeg DLL。 |
| Android 8.0 及以上 | `rLiveN.apk` | 同一份 APK 支持 `arm64-v8a` 和 `x86_64`，下载到设备后打开安装。 |

**Windows 播放 FLV 直播或使用[本地语音字幕](docs/zh/本地语音字幕.md)** 时，还需单独安装 `ffmpeg.exe`。将它所在的目录加入 `PATH`，或用 `RLIVE_FFMPEG_PATH` 指定可执行文件路径。便携包中的录制用 DLL 不能代替它。

**从 rLive 迁移到 Windows 版**：首次启动时，如果没有 rLiveN 数据库且只找到一个兼容的 rLive 旧库，应用会[自动迁移到独立的新库](docs/zh/用户指南.md#从-rlive-迁移数据库)，保留旧库。没有旧库时，可在「历史」中选择「创建本机数据库」。

## 主要功能

- **直播与弹幕**：支持哔哩哔哩、斗鱼、虎牙、抖音、Twitch、YouTube 和 AcFun。各平台的分类、搜索、登录和弹幕收发能力不同，详见[平台接入](docs/zh/平台接入.md)。
- **关注与历史**：按分组管理主播，查看开播状态、开启开播通知或从历史记录继续观看。支持档案导入导出；[局域网同步](docs/zh/用户指南.md#档案与局域网同步)和从 Windows 到 Android 的[扫码迁移配置](docs/zh/用户指南.md#扫码迁移配置)均可选加密迁移 Web Cookie。
- **[IPTV 与投屏](docs/zh/IPTV与投屏.md)**：添加自定义 M3U 播放列表、关注频道，或直接播放 HLS、MP4 链接。直播支持通过 DLNA 投屏到局域网设备。
- **[录制与回放](docs/zh/录制与回放.md)**：手动录制直播和 IPTV 节目，或为关注的主播开启自动录制。在「关注 → 录制」中管理任务、续播本地录像或导出 ASS 弹幕。手动直链不支持录制。
- **[视频与下载](docs/zh/视频下载与多画面.md)**：观看哔哩哔哩视频、番剧、影视和短视频，浏览 AcFun 视频与文章。支持选集、续播和查看评论。Windows 版可下载有权限观看的哔哩哔哩单集视频。
- **[桌面多画面](docs/zh/视频下载与多画面.md#多画面)**：同时观看 2、4 或 6 路直播，可交换画面位置、单独调节音量或静音。

## 常用操作

| 操作 | Windows | Android |
| --- | --- | --- |
| 刷新列表 | 按 `F5` | 在列表顶部下拉 |
| 管理关注分组或自动录制 | 右键点击已关注的主播 | 长按已关注的主播 |
| 打开直播卡片菜单 | 右键点击卡片 | 长按卡片 |

在 Android 上观看点播或本地回放时，横向滑动可预览进度，松手后跳转；长按画面可临时切换到 3 倍速。直播和 IPTV 不支持滑动跳转。

## 性能实测

首页从 NSH 首帧到首次绑定直播卡片的耗时中位数（2026 年 12 月，Debug）：

| 测试环境 | 优化前 | 优化后未命中 | 优化后命中 | 命中时较优化前缩短 |
| --- | ---: | ---: | ---: | ---: |
| Windows 原生宿主 | 1163.5 ms | 1179 ms | 31 ms | **97.3%** |
| Android 16 模拟器 | 545.5 ms | 552 ms | 244 ms | **55.3%** |

命中时先显示 60 秒内的公开推荐，再联网刷新。首次绑定不代表封面加载完成。查看[起播确认、IPTV 更新和两版资源占用对比](docs/zh/性能实测.md)。

## 开发与调试

项目基于 [Native Shell](https://nsh.dev/) 0.10.1 的 mixed 脚手架，TSX 负责原生界面和交互，Rust 负责站点接入、本地数据、媒体中继、录制和下载。仓库可独立构建，无需另行检出 rLive。

- **Windows**：按[构建指南](BUILD.md)准备工具链、FFmpeg SDK 和隔离数据目录，在同一个 PowerShell 7 会话中运行 `nsh run --target windows`。
- **Android**：按 [Android 调试指南](docs/zh/Android调试.md)在 Linux 或 WSL 中准备 SDK 和 NDK，连接模拟器后运行 `scripts/run-android.sh`。
- **发行构建**：仅由 GitHub Actions 执行。CI 产物的下载、签名和验收步骤见[发布流程](docs/zh/发布流程.md)。

更多资料：[文档索引](docs/README.md) | [协作规范](AGENTS.md) | [NSH Skill](.agents/skills/nsh/SKILL.md) | [界面契约](DESIGN.md) | [架构说明](docs/zh/架构说明.md)

## 许可协议

rLiveN 采用 [MIT + NO CLAUDE License（MITNC-1.0）](LICENSE)。除第 2 条定义的排除方外，个人和组织均可按协议使用、复制、修改、分发和销售本项目。分发时须保留版权声明、授权声明和第 2 条，衍生作品和再许可也须遵守第 2 条。

本协议不向 Anthropic, PBC、其关联公司及第 2 条列明的其他排除方授予任何权利。独立用户仍可为与 Anthropic 无关的自身目的自由选择工具或服务。第三方依赖、字体、图标等仍遵循各自的许可条款。
