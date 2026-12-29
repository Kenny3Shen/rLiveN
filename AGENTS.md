# rLiveN Agent 规范

## 工作边界

- 沟通、交付和新增文档使用中文；标识符、命令、路径、库名和协议字段保留英文。
- 在 `~/python/rLiveN` 编辑源文件；`/mnt/d/dev/rLiveN`（`D:\dev\rLiveN`）只作 Windows 镜像。不要修改旧项目或在镜像中手工改源码。
- 功能迁移暂停在录制与回放；不主动迁移视频点播、下载、多画面或其他未完成能力。
- 复杂任务由主 Agent 规划、拆分和验收，子 Agent 执行。仅改本任务涉及的模块。
- 不把账户凭据、用户数据库、私人节目源、测试输出或构建产物收入 Git。常规验证不另建隔离数据目录；会修改或清空用户数据的验证使用测试库或用户授权的副本。

## NSH 开发

- 项目从 NSH mixed 脚手架展开，仅交付 Windows 桌面。CLI 与 `nsh-core` 同用 0.11.1；升级先读官方 breaking changes。
- 先读 [NSH Skill](.agents/skills/nsh/SKILL.md) 的 mixed、coding guides 和对应功能章节。改变界面前完整阅读 [NSH Design Guides](.agents/skills/nsh-design-guides/SKILL.md) 与 [DESIGN.md](DESIGN.md)。通过官方文档、Rust 源码和 `.nsh/types/` 查证 API，不猜测属性，不改生成文件。
- `App.tsx` 组装窗口和全局会话；`src/` 分领域维护 NSH TSX，`src/ui/` 管样式组件。组件函数只运行一次，响应式读取留在绑定或 `effect` 中；每份状态只有一个所有者。不得引入 DOM、浏览器播放器或另一套前端运行时。
- `ext/rlive-native/` 是通过 `nsh.json` 注册的 Rust 扩展，桥接类型从 Rust 生成。站点、弹幕、IPTV、SQLite、FFmpeg、录制等业务在 `crates/`；优先使用已有服务与会话边界，不在 TSX 重写业务。
- 原生播放器与媒体中继负责直播、IPTV 和本地回放；仅以媒体时钟推进判断起播，不把拿到 URL 或收到首个分片当作播放成功。

## UI 与文档

- UI 以中文为主。自有文案不以间隔号拼接，优先清晰的标题、控件标签和必要反馈，不用小字解释替代标签。
- 明暗主题使用 `theme.json` 的语义 token，组件复用 `src/ui/`，交互保留键盘、焦点和减少动态效果支持。未明确指顶部或底部时，「控制栏」同时指 HUD 和底部控制栏。
- 文档入口为 `README.md`、`docs/README.md`，中文详档在 `docs/zh/`。行为、配置、运行方式和架构变更均更新文档。

## 验证与交付

- Windows 脚本使用 PowerShell 7（`#Requires -Version 7.0`）。交互优先在 Windows 原生窗口验证，可用 UI Automation 定位控件，播放问题观察实际媒体时钟和系统输出。后台 UIA 操作必须通过原生 `IUIAutomation2` 显式关闭 `AutoSetFocus`，并检查前台窗口、键盘焦点没有被抢占；完整无抢占流程使用 `nsh run --target windows --background` 复验。
- 本地统一使用 `nsh run --target windows` 的 Debug 宿主调试，不运行发行打包。发行版仅由 GitHub Actions 构建；发行前验收使用下载的 CI 产物。
- 本地验证复用现有 Debug 宿主、默认构建目录和增量缓存，不为同一改动另建隔离构建环境或重复编译。需要隔离数据时只切换数据路径，不切换构建目录。
- 代码改动运行最聚焦的现有 `nsh check`、`nsh build`、`nsh test <文件>` 或 `cargo test`。减少冒烟和重复验证，不新增 JS 夹具，不跳过必要回归。
- 检查通过后、交付前运行 `bash scripts/sync-to-windows.sh`。只读任务无需同步。交付说明检查、同步结果与已知限制；不主动对安装包计算或校验哈希。
- 提交标题用 `type(scope): 中文摘要`，范围是功能域。一次提交只含一项主题，非平凡提交须在空行后说明背景、行为及关键实现。仅发布时改 `nsh.json` 的版本与构建号，见[发布流程](docs/zh/发布流程.md)。
