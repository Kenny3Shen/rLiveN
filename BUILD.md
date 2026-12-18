# Debug 构建与验证

Android 见 [Android 调试](docs/zh/Android调试.md)。以下为 Windows Debug 流程。

## 工具链

- Windows 10 1809 或更新版本（x86_64）、PowerShell 7、[NSH 0.10.0](https://github.com/longbridge/nsh/releases/tag/v0.10.0)、Bun、Rust/Cargo（`x86_64-pc-windows-msvc`）、Visual Studio C++ Build Tools 和 Windows SDK。将 `nsh` 加入 `PATH`，CLI 与两个扩展的 `nsh-core` 版本须一致。
- 录制、回放需要 MSYS2 和 LLVM/Clang。可设置 `MSYS2_ROOT` 到 MSYS2 根目录，`LIBCLANG_PATH` 到同时含 `clang.exe`、`libclang.dll` 的目录。首次准备时脚本会通过 `pacman` 补齐 MinGW-w64 工具，并下载、校验和编译 FFmpeg 9.0.2 官方源码。
- FLV 直播中继和语音字幕另需要可执行的 `ffmpeg.exe`。放进 `PATH`，或设置 `RLIVE_FFMPEG_PATH`；CI 便携包只带录制的 FFmpeg 动态库，不带此工具。

## 准备构建环境

如果在 WSL 编辑，先在 WSL 仓库根目录运行 `bash scripts/sync-to-windows.sh`。镜像固定在 `D:\dev\rLiveN`，只同步源码，不复制或删除本机缓存和未管理文件；切分支或重命名后注意清理镜像的过期源码。

打开 Visual Studio 的 **x64 Native Tools Command Prompt**，运行 `pwsh -NoProfile` 继承 MSVC 环境，再进入 Windows 侧仓库根目录。以下命令及后续 `nsh` 命令在同一个 PowerShell 7 会话运行，让 `nsh` 和 Cargo 继承准备脚本设置的 FFmpeg 与 Clang 环境。

```powershell
nsh --version
bun install --frozen-lockfile
& .\scripts\prepare-windows-ffmpeg.ps1
```

### FFmpeg 精简范围

准备脚本默认使用自编译 SDK，按源码版本和配置缓存到 `%LOCALAPPDATA%\rLiveN\build`。脚本覆盖当前会话的 `FFMPEG_DIR`，不修改系统环境变量。若仅在本地调试时要用自备 SDK，先设置 `FFMPEG_DIR`，再运行 `& .\scripts\prepare-windows-ffmpeg.ps1 -UseExternalSdk`。自备 SDK 须提供 FFmpeg 9 头文件、导入库、DLL、许可和 `aac_adtstoasc` 等重封装组件。

录制和回放以重封装为主。保留 FLV、HLS、MPEG-TS、MOV/MP4 和 HTTP(S) 代理等依赖，以及 Windows Schannel 所需的 DTLS 和 UDP。H.264、HEVC、AAC、AAC LATM 解码器用于探测参数。启用 `--enable-small`，关闭独立 x86 汇编、编码器、滤镜、缩放、重采样和命令行程序。构建时比对完整模块清单，托管 SDK 的 `avcodec`、`avformat`、`avutil` 三个 DLL 未压缩合计超过 4 MiB 时中止。调整清单前应复验录制和回放。

## 启动 Debug

本地统一用 `nsh run --target windows` 启动支持热更新的 Debug 宿主，不加 `--release`。调试前在专用会话设置隔离数据路径，结束后关闭该会话：

```powershell
bun scripts/prepare-nsh-debug.ts
$env:CARGO_TERM_VERBOSE = 'false'
$env:RLIVE_DATA_DIR = Join-Path $env:TEMP ('rliven-dev-' + [guid]::NewGuid().ToString('N'))
$env:RLIVE_DB_PATH = Join-Path $env:RLIVE_DATA_DIR 'rlive.db'
nsh run --target windows
```

已有窗口运行时，不要关闭其他实例；用 `nsh run --target windows --port 0` 启用独立端口。

`prepare-nsh-debug.ts` 在项目 `.cargo` 下为 `nsh-core 0.10.0` 创建本地副本，应用 [NSH #6408](https://github.com/longbridge/nsh/pull/6408) 的调试诊断修复。首次缺少依赖时先运行 `nsh check`。启用或撤销后需重建 Debug 宿主，已有窗口仅热更新 TSX 不会替换 Rust 代码。运行 `bun scripts/prepare-nsh-debug.ts --remove` 撤销。脚本不会改写全局 Cargo 缓存，CI 不执行此步骤。

## 聚焦检查

`nsh check` 检查 Rust 和 TSX 类型。`nsh build` 编译 Rust 桥接描述和 TSX bundle，检查资源和能力声明，不生成 Windows EXE 或发行包。NSH 生成 `.nsh/types/` 和 runner 源码，不需要手动修改。

按改动选择最接近的现有测试。`bun run test:nsh` 在临时数据目录中运行 `App.test.tsx`，也可以指定一个测试文件。`bun run test:iptv` 使用同一入口运行 IPTV 页面测试。筛选、诊断和原生验证见[开发指南](docs/zh/开发指南.md#分层测试)。

```powershell
bun run test:nsh
bun run test:nsh src/live/LivePage.test.tsx --filter 转圈
bun run test:iptv
cargo test --locked --manifest-path ext/rlive-iptv-native/Cargo.toml --test local_http
```

开发复验与发行前验收入口见[集成检查](integration/README.md)。窗口能启动和无界面测试通过均不代替 Windows 媒体验证。诊断截图、日志和数据库只放在忽略目录中。

## 发行产物

Windows 发行版仅由 [GitHub Actions 工作流](.github/workflows/windows-release.yml) 编译和打包，本地不构建发行版。下载 CI 产物和发行前验收见[发布流程](docs/zh/发布流程.md)。
