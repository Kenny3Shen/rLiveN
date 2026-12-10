# Windows 集成检查

这里保留原生主窗口、回环媒体和受控断流的已有检查，按需运行，不作为每次改动的默认全量测试。脚本使用 PowerShell 7；窗口验收优先使用[打包后的 rLiveN](../BUILD.md)，不要与正在操作的用户窗口混用。

- `Run-IptvMedia.ps1 -ReleaseWindow`：用本机 MP4/HLS 检查 IPTV；`-Recovery` 单独验证 MP4 重连。
- `Test-CustomSourceRelease.ps1`、`Test-IptvFollowRelease.ps1`：用隔离数据检查自定义来源、代理与关注。
- `Test-LiveRelease.ps1`、`Test-DouyinHlsRelease.ps1`：单一公开直播源的时钟、窗口和历史路径。真实平台不可用时如实记为未验收。
- `Test-FlvRecovery.ps1`：生成受控断流并调用 `media-probe/Measure-Live.ps1`。探针是独立 NSH 小应用，不进入主应用包，也不连接用户数据库。

`.generated/` 和媒体探针生成的样片、截图、报告均不入库。Python 工具仅用于本机服务或观察；带 `libx264` 的外部 FFmpeg 用于生成样片。
