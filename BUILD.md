# Windows Debug 构建与验证

## 工具链

- Windows 10 1809 或更新版本（x86_64）、PowerShell 7、[NSH 0.9.0](https://github.com/longbridge/nsh/releases/tag/v0.9.0)、Bun、Rust/Cargo（`x86_64-pc-windows-msvc`）、Visual Studio C++ Build Tools 和 Windows SDK。将 `nsh` 加入 `PATH`，CLI 与两个扩展的 `nsh-core` 版本须一致。
- 录制、回放需要 FFmpeg 9 开发库和 LLVM/Clang。可设置 `FFMPEG_DIR` 到含头文件、导入库、DLL 和许可的 SDK，`LIBCLANG_PATH` 到同时含 `clang.exe`、`libclang.dll` 的目录。自备 SDK 须含 `aac_adtstoasc` 等必要重封装组件；未设置 `FFMPEG_DIR` 时，准备脚本用 MSYS2 从固定版本的 FFmpeg 官方源码构建精简 SDK。
- FLV 直播中继和语音字幕另需要可执行的 `ffmpeg.exe`。放进 `PATH`，或设置 `RLIVE_FFMPEG_PATH`；CI 便携包只带录制的 FFmpeg 动态库，不带此工具。

## 准备构建环境

如果在 WSL 编辑，先在 WSL 仓库根目录运行 `bash scripts/sync-to-windows.sh`。镜像固定在 `D:\dev\rLiveN`，只同步源码，不复制或删除本机缓存和未管理文件；切分支或重命名后注意清理镜像的过期源码。

打开 Visual Studio 的 **x64 Native Tools Command Prompt**，运行 `pwsh -NoProfile` 继承 MSVC 环境，再进入 Windows 侧仓库根目录。以下命令及后续 `nsh` 命令在同一个 PowerShell 7 会话运行，让 `nsh` 和 Cargo 继承准备脚本设置的 FFmpeg 与 Clang 环境。

```powershell
nsh --version
bun install --frozen-lockfile
& .\scripts\prepare-windows-ffmpeg.ps1
```

## 启动 Debug

本地统一用 `nsh run --target windows` 启动支持热更新的 Debug 宿主，不加 `--release`。调试前在专用会话设置隔离数据路径，结束后关闭该会话：

```powershell
$env:RLIVE_DATA_DIR = Join-Path $env:TEMP ('rliven-dev-' + [guid]::NewGuid().ToString('N'))
$env:RLIVE_DB_PATH = Join-Path $env:RLIVE_DATA_DIR 'rlive.db'
nsh run --target windows
```

已有窗口运行时，不要关闭其他实例；用 `nsh run --target windows --port 0` 启用独立端口。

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
