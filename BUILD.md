# Windows NSH 构建与验证

## 工具链

- Windows 10 1809 或更新版本（x86_64）、PowerShell 7、[NSH 0.9.0](https://github.com/longbridge/nsh/releases/tag/v0.9.0)、Bun、Rust/Cargo（MSVC 目标）、Visual Studio C++ Build Tools 和 Windows SDK。`nsh` 与两个扩展的 `nsh-core` 版本须一致。
- 录制、回放需要 FFmpeg 9 开发库和 LLVM/Clang。可设置 `FFMPEG_DIR` 到完整 SDK，`LIBCLANG_PATH` 到同时含 `clang.exe`、`libclang.dll` 的目录。SDK 需包含脚本校验的重封装组件，包括 `aac_adtstoasc`。没设置 `FFMPEG_DIR` 时，脚本通过 MSYS2 从固定版本的 FFmpeg 官方源码构建精简 SDK。
- FLV 直播中继和语音字幕另需要可执行的 `ffmpeg.exe`。放进 `PATH`，或设置 `RLIVE_FFMPEG_PATH`；便携包只带录制的 FFmpeg 动态库，不带此工具。生成安装器另需 Inno Setup 6，便携包不需要。

## 开发与打包

在 Windows 仓库根目录执行：

```powershell
bun install --frozen-lockfile
pwsh -NoProfile -File scripts/nsh-windows.ps1 -Mode Run
pwsh -NoProfile -File scripts/nsh-windows.ps1 -Mode All
```

`Run` 只启动开发宿主；`Package` 只打包检查；`Verify` 检查并启动已有便携版；`All` 打包、检查并启动便携版。可用 `-NshPath`、`-VcVarsPath`、`-OutDir` 和 `-EvidenceDir` 覆盖默认值。此前已有真实窗口正在运行时，不为验收关闭它。

- 便携输出：`.nsh/out/rLiveN/rLiveN.exe`、同目录的 `nsh/` 运行资源和 FFmpeg DLL/许可，以及 `.nsh/out/rLiveN.zip`。
- 验收输出：`.nsh/nsh-windows/` 的打包日志、release runner 依赖树和检查结果。脚本要求 release runner 排除 `webview`、开发及测试运行时，且不使用预构建回退。
- 验证只在隔离数据库路径启动，检查窗口出现、可响应且启动未创建数据库。出现窗口不能替代媒体功能验收。

## 聚焦复验

使用现有用例，按改动选择一项。在 WSL 改代码、上 Windows 验证时先运行 `bash scripts/sync-to-windows.sh`。镜像固定在 `D:\dev\rLiveN`，只同步源码，不复制或删除本机缓存和未管理文件；切分支或重命名后注意清理镜像的过期源码。

```powershell
nsh check
nsh build
nsh test App.test.tsx
bun run test:iptv
cargo test --locked --manifest-path ext/rlive-iptv-native/Cargo.toml --test local_http
```

直接运行 `nsh` 或 `cargo` 检查 mixed 应用时，需先配置 MSVC、`FFMPEG_DIR` 和 `LIBCLANG_PATH`。NSH 生成 `.nsh/types/` 和 runner 源码，不需要手动修改。`nsh check` 检查 Rust 与类型，`nsh build` 检查打包、资源和能力；无界面测试不代替 Windows 媒体验证。

Windows 原生窗口复验入口在 `integration/`。`Run-IptvMedia.ps1 -ReleaseWindow` 使用本机样片；加 `-Recovery` 单测 MP4 重连。`Test-LiveRelease.ps1 -Site <平台> -RoomId <房号>` 使用公开房间；`Test-FlvRecovery.ps1 -Ffmpeg <路径> -Nsh <路径>` 验证受控断流，不代表真实平台 CDN 续签成功。用于诊断的截图、日志和数据库只放在忽略目录中，更多见[开发指南](docs/zh/开发指南.md)。
