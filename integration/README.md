# Windows 集成检查

这里保留原生主窗口、回环媒体和受控断流的已有检查，按需运行，不作为每次改动的默认全量测试。脚本使用 PowerShell 7，不要与正在操作的用户窗口混用。

## 开发复验

- 日常使用 [`nsh run --target windows` 的 Debug 宿主](../BUILD.md)，不打包发行版。
- `Run-IptvMedia.ps1` 不加 `-ReleaseWindow` 时使用 NSH Windows 测试宿主检查本机 IPTV 样片。
- `Test-UiaInputIsolation.ps1`：默认用 `nsh run --target windows --background` 启动隔离的 Debug 宿主，并以原生 `IUIAutomation2` 显式关闭 `AutoSetFocus`，检查启动阶段以及 UI Automation 只读查找、`InvokePattern` 与 `ValuePattern` 不改变前台窗口或键盘焦点；桌面静止时加 `-CheckCursor` 同时检查鼠标位置。`-Attach` 可附着到已运行的后台宿主，`-ProcessId` 用于指定实例；`-Exe` 可验证解压后的发行包，但发行包的普通启动激活会单独报告，不计入 UIA 结果。
- `Test-FlvRecovery.ps1`：生成受控断流并调用 `media-probe/Measure-Live.ps1`。探针是独立 NSH 小应用，不进入主应用包，也不连接用户数据库。

## 发行前验收

只使用从 [GitHub Actions](../docs/zh/发布流程.md) 下载的便携 ZIP，完整解压，保留 EXE 同目录的 NSH 和 FFmpeg 文件。以下脚本默认读取 `.nsh/out/rLiveN/rLiveN.exe`；可将便携 ZIP 完整解压到 `.nsh/out`。

- `Run-IptvMedia.ps1 -ReleaseWindow`：用本机 MP4/HLS 检查 IPTV；可用 `-ReleaseExe` 指向其他解压位置，`-Recovery` 单独验证 MP4 重连。
- `Test-CustomSourceRelease.ps1`、`Test-IptvFollowRelease.ps1`：用隔离数据检查自定义来源、代理与关注。
- `Test-LiveRelease.ps1`、`Test-DouyinHlsRelease.ps1`：单一公开直播源的时钟、窗口和历史路径。真实平台不可用时如实记为未验收。
- 直播长播报告的 `status` 只判定媒体时钟。启用 `-ObserveVideoFrames` 时，`summary.json` 的 `video_evidence` 另报画面采样状态及可比较、变化的样本对数；仅比较相邻的有效播放样本。没有可比较样本或未检出变化都不能判为冻结，也不能用取流或中继成功替代时钟、画面验证。

`.generated/` 和媒体探针生成的样片、截图、报告均不入库。Python 工具仅用于本机服务或观察；带 `libx264` 的外部 FFmpeg 用于生成样片。
