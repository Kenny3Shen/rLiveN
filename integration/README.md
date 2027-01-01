# Windows 集成检查

这里保留原生主窗口、回环媒体和受控断流的已有检查，按需运行，不作为每次改动的默认全量测试。脚本使用 PowerShell 7，不要与正在操作的用户窗口混用。

## 开发复验

- 日常使用 [`nsh run --target windows` 的 Debug 宿主](../BUILD.md)，不打包发行版。先按[视频运行库准备步骤](../BUILD.md#windows-视频运行库)准备 libmpv，确认播放时进程加载的是缓存中的 `libmpv-2.dll`，日志未报告回退。设置 `$env:RLIVE_WINDOWS_PLAYER = 'nsh'` 后重启可用同一媒体源对照，结束后清除变量并重启。
- 主窗口验证卡片静音预览、直播切线、IPTV 换台、录制回放拖动和倍速，检查弹幕与控制栏层级、暂停与恢复、全屏和最小化还原。只以媒体时钟推进确认起播，另查实际画面和系统声音输出；加载 DLL 或收到首帧均不算起播。
- `Run-IptvMedia.ps1` 不加 `-ReleaseWindow` 时使用 NSH Windows 测试宿主检查本机 IPTV 样片。
- `Test-UiaInputIsolation.ps1`：默认用 `nsh run --target windows --background` 启动隔离的 Debug 宿主，并以原生 `IUIAutomation2` 显式关闭 `AutoSetFocus`，检查启动阶段以及 UI Automation 只读查找、`InvokePattern` 与 `ValuePattern` 不改变前台窗口或键盘焦点；桌面静止时加 `-CheckCursor` 同时检查鼠标位置。后台启动抢占前台会直接判失败，长等待和画面采样期间持续检查，首次变化即中止并只报告 PID 与窗口句柄。`-Attach` 可附着到已运行的后台宿主，`-ProcessId` 用于指定实例；`-Exe` 可验证解压后的发行包，但发行包的普通启动激活会单独报告，不计入 UIA 结果。
- `Test-FlvRecovery.ps1`：生成受控断流并调用 `media-probe/Measure-Live.ps1`。探针是独立 NSH 小应用，不进入主应用包，也不连接用户数据库。探针使用 NSH `Video`，不能替代主应用的 libmpv 验证。

### 后台对照播放

在项目根目录用 PowerShell 7 执行。下例在一个终端生成样片并启动只监听本机的 HTTP 服务，也可复用现有的本机 MP4 或 HLS 测试地址。

```powershell
& .\integration\media-probe\Prepare-Sample.ps1
python integration/serve_media.py 18914 integration/media-probe
```

另一个终端准备依赖，用同一地址分别检查默认后端和强制回退。每次只启动一个后台 Debug 宿主，使用临时数据与默认增量构建目录。检查要求媒体时钟推进至少 2 秒，并核对进程模块和回退日志，不能代替画面及音频验收。完成后在首个终端按 Ctrl+C 停止服务。

```powershell
& .\scripts\prepare-windows-video.ps1
& .\scripts\prepare-windows-ffmpeg.ps1
$sample = 'http://127.0.0.1:18914/sample.mp4'
$previous = $env:RLIVE_WINDOWS_PLAYER
try {
    Remove-Item Env:RLIVE_WINDOWS_PLAYER -ErrorAction SilentlyContinue
    & .\integration\Test-UiaInputIsolation.ps1 -DebugBackground -MediaUrl $sample
    $env:RLIVE_WINDOWS_PLAYER = 'nsh'
    & .\integration\Test-UiaInputIsolation.ps1 -DebugBackground -MediaUrl $sample
} finally {
    $env:RLIVE_WINDOWS_PLAYER = $previous
}
```

### 录制续播与回环代理

准备好 Windows Debug 宿主和运行库后，使用 `integration/media-probe/Prepare-Sample.ps1` 生成的 16 秒 MP4，无需启动 HTTP 服务。移除 `RLIVE_WINDOWS_PLAYER=nsh` 后，在桌面空闲时执行：

```powershell
& .\integration\Test-UiaInputIsolation.ps1 -DebugBackground -CheckRecordingReplay -CheckCursor
```

脚本将样片复制到隔离录制库，预设静音和 7 秒进度。在测试进程环境中把 `HTTP_PROXY` 指向只绑定、不监听的本机端口，并清除 `NO_PROXY`，退出时恢复。录制回放必须能通过本机 Range 服务读取 MP4，不依赖代理可用。两次进入回放都要确认 libmpv 未回退、首次非零读数等于保存位置且随后时钟推进；中间检查暂停、恢复和离页保存。重新打开后，暂停并用 `RangeValuePattern` 以 0.25 秒步长向后调整到 8 秒，再确认时钟从新位置推进到 9 秒。不能和 `-MediaUrl` 或 `-BilibiliRoomId` 共用，默认不检查声音。

如需同时验证静音切换，确保宿主使用 Windows 默认播放设备，给 `-RecordingAudioPython` 传入已安装 `pycaw` 的 Python 解释器。测试会短暂播放样片声音，只读取宿主进程的音频会话峰值，不录音、不调整系统音量。

```powershell
& .\integration\Test-UiaInputIsolation.ps1 -DebugBackground -CheckRecordingReplay -CheckCursor -RecordingAudioPython python.exe
```

初始静音、恢复声音、再次静音三个阶段各采样 10 次，均须确认回放时钟推进。两次静音期间峰值必须全为零，恢复声音时至少 2 次非零。缺少活动音频会话或读数不完整判失败，不当作静音。该检查不替代鼠标拖动和实际听感验收。

### 其他平台后台直播测试

用 PowerShell 7 准备好 Windows 运行库和 Debug 环境。脚本通过 `nsh run --target windows --background` 启动静音测试宿主，使用临时数据，不改日常代理、历史或账号。只填公开房间页（斗鱼、虎牙、AcFun、抖音数字房间，Twitch 频道或 YouTube watch 页），不要填签名地址。

```powershell
$probe = @{ DebugBackground = $true; LiveRoomUrl = Read-Host '公开房间页'; LiveProxyOff = $true }
& .\integration\Test-UiaInputIsolation.ps1 @probe -LiveObserveSeconds 30
& .\integration\Test-UiaInputIsolation.ps1 @probe -LiveSwitchLine '刷新播放' -MonitorHostFocus
& .\integration\Test-UiaInputIsolation.ps1 @probe -LiveLowQuality -LiveObserveSeconds 600 -ObserveRecovery -MonitorHostFocus
```

- 默认严格检查前台和键盘焦点。长测可加 `-MonitorHostFocus`，仅对新建测试窗口设置不激活和工具窗口样式，核对宿主是否取得前台或键盘焦点，允许其他应用间切换；不能据此宣称桌面全程不变。两种模式均使用原生 IUIAutomation2 并关闭 AutoSetFocus。不要点击或最小化测试窗口。
- 所有直连平台均可用 `-LiveSwitchLine '刷新播放'` 单独刷新。抖音默认 HLS、有一条同档 FLV 时，可加 `-LiveSwitchLine 'FLV 直连','刷新播放','线路1 HLS','刷新播放'` 依次验证切线与刷新。多条 FLV 直连时使用「线路1 FLV 直连」等实际名称，普通 FLV 线路使用「线路1 FLV」。刷新须保持当前协议，每次操作都要求新加载且媒体时钟推进，不允许中继或自动回退。
- `-LiveLowQuality` 只修改临时库，便于斗鱼游客取得请求档位。`-LiveProxyOff` 仅关闭测试应用代理。`-ExpectRelay` 用于已知走中继的基线，只改变断言，不强制改变播放路径。
- `-LiveObserveSeconds` 范围 5–86400。默认要求一直直连；`-ObserveRecovery` 允许一次自动转入同档中继，分段检查新加载、媒体时钟、画面变化和监听端口。持续直连不等于发生过续签。若无法确认原地址有效期及失效证据，记录实际观测时长，不把普通 EOF 或跨过 300 秒判为签名自然过期。
- 整机断网只在可控的独立 Windows 测试机上进行：确认直连时钟推进后，由操作者断开全部外网出口，记录断网时间、系统网络状态以及恢复出口时间，在补试窗口内恢复。无需点刷新；核对中继新加载和时钟推进。脚本不操作网卡，代理实验不能替代整机断网。

### B 站直播直连与回退

准备好 Windows 运行库和构建环境后，选择一个有动态画面、匿名能拿到同档 AVC FLV、TS HLS 和 fMP4 HLS 的公开直播间。使用真实数字房间号，不能用短号代替线路记忆的键。在桌面空闲时按需逐项运行，每次只启动一个后台 Debug 宿主。脚本隔离数据库、应用数据和静音偏好，结束后清理，不需要登录凭据或带签名的媒体地址。

下例的 `-BilibiliProxyOff` 仅在临时测试库中通过设置页关闭应用代理，不改系统或日常配置；需要代理的网络应去掉此参数。HLS 直连要求无代理，或 HTTP 与 HTTPS 共用同一无认证 HTTP 系统代理且没有绕过规则。不满足条件时回退中继是正常行为，不能算直连检查通过。

```powershell
$room = Read-Host '在播的 B 站真实房间号'
$probe = @{ DebugBackground = $true; BilibiliRoomId = $room; BilibiliProxyOff = $true }
$previous = $env:RLIVE_WINDOWS_PLAYER
try {
    Remove-Item Env:RLIVE_WINDOWS_PLAYER -ErrorAction SilentlyContinue
    & .\integration\Test-UiaInputIsolation.ps1 @probe
    & .\integration\Test-UiaInputIsolation.ps1 @probe -BilibiliHlsFormat TS -BilibiliObserveSeconds 35
    & .\integration\Test-UiaInputIsolation.ps1 @probe -BilibiliHlsFormat fMP4 -BilibiliObserveSeconds 45
    & .\integration\Test-UiaInputIsolation.ps1 @probe -LiveSwitchLine '刷新播放' -MonitorHostFocus
    & .\integration\Test-UiaInputIsolation.ps1 @probe -BilibiliSwitchLine '线路3 HLS TS','线路1 HLS fMP4','FLV 直连'
    $env:RLIVE_WINDOWS_PLAYER = 'nsh'
    & .\integration\Test-UiaInputIsolation.ps1 @probe
} finally {
    $env:RLIVE_WINDOWS_PLAYER = $previous
}
```

- 常规检查默认要求 FLV 直连。日志须有一次媒体时钟推进，实际观测时长和 UIA 播放位置的推进量均不少于 `-BilibiliObserveSeconds` 指定的秒数（默认 5，范围 5–86400）。画面中心采样须有变化，且未采样到宿主的外部 FFmpeg 子进程。直连还应加载 libmpv，日志无中继或切换记录，宿主无监听端口。强制 NSH 时则应有 HLS 中继和监听端口，不加载 libmpv。
- 匿名访问原画时若平台只返回较低档位，可加 `-LiveLowQuality` 在临时测试库选择低画质，不放宽实际档位校验。
- `-BilibiliHlsFormat TS` 和 `-BilibiliHlsFormat fMP4` 分别用临时记忆线路的首位和末位选线，再按日志核实实际格式，不强改上游响应。缺少对应格式、实际画质与请求不符或选中线路不可用时，换符合条件的在播房间复验。
- `-BilibiliSwitchLine`（别名 `-LiveSwitchLine`）按名称依次选择线路或刷新当前直连，每次检查实际直连协议及新加载的媒体时钟推进。默认从 FLV 开始，也可指定 `-BilibiliHlsFormat`。脚本暂时展开播放设置以保持控制栏可见。请按房间真实菜单调整编号。
- 输出的耗时从播放器开始加载算到首次媒体时钟推进，不含房间解析，不是与网页的同画面时差。静音检查不验证实际声音输出；手动刷新不模拟上游故障。起播超时、停钟、错误、暂停、字幕和迟到事件由 `nsh test src/live/liveRoomPlayback.test.ts` 单独覆盖。

逐级回退检查 `-CheckBilibiliFallback` 需要本机无认证 HTTP 代理。指定代理在 `127.0.0.1` 上的端口，不传 `-BilibiliProxyOff`、`-BilibiliHlsFormat` 或 `-LiveSwitchLine`：

```powershell
$port = [int](Read-Host '本机 HTTP 代理端口')
& .\integration\Test-UiaInputIsolation.ps1 -DebugBackground -BilibiliRoomId $room -CheckBilibiliFallback -BilibiliRecoveryProxyPort $port -BilibiliObserveSeconds 25
```

脚本只为测试进程设置临时回环转发，不修改系统代理。在 FLV 直连、同档 HLS 直连的媒体时钟分别推进后，各断开一次转发，同时中断媒体和房间接口。每次确认重新取流和首次自动补试均失败后恢复转发，等待下一段媒体时钟推进，全程不点刷新。最后验证 HLS 中继持续播放且只有一个监听端口，离房后释放。示例观测 25 秒，超过 20 秒停钟阈值。此项不模拟整机断网、自然过期或登录播放。

## 发行前验收

只使用从 [GitHub Actions](../docs/zh/发布流程.md) 下载的便携 ZIP，完整解压，保留 EXE 同目录的 NSH、FFmpeg 和 libmpv 文件。以下脚本默认读取 `.nsh/out/rLiveN/rLiveN.exe`；可将便携 ZIP 完整解压到 `.nsh/out`。

- 新安装及从旧宿主整包升级后，确认播放进程加载的是 EXE 同目录的 `libmpv-2.dll` 而非 Debug 缓存。用独立的解压副本移走 DLL 并重新启动，验证同一可播放样片能回退到 NSH `Video`。回退成功不计作 libmpv 通过。
- `Run-IptvMedia.ps1 -ReleaseWindow`：用本机 MP4/HLS 检查 IPTV；可用 `-ReleaseExe` 指向其他解压位置，`-Recovery` 单独验证 MP4 重连。
- `Test-CustomSourceRelease.ps1`、`Test-IptvFollowRelease.ps1`：用隔离数据检查自定义来源、代理与关注。
- `Test-LiveRelease.ps1`、`Test-DouyinHlsRelease.ps1`：单一公开直播源的时钟、窗口和历史路径。真实平台不可用时如实记为未验收。
- 直播长播报告的 `status` 只判定媒体时钟。启用 `-ObserveVideoFrames` 时，`summary.json` 的 `video_evidence` 另报画面采样状态及可比较、变化的样本对数；仅比较相邻的有效播放样本。没有可比较样本或未检出变化都不能判为冻结，也不能用取流或中继成功替代时钟、画面验证。

`.generated/` 和媒体探针生成的样片、截图、报告均不入库。Python 工具仅用于本机服务或观察；带 `libx264` 的外部 FFmpeg 用于生成样片。
