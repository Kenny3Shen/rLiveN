<div align="center">

<img src="assets/rlive.png" alt="rLiveN 图标" width="96" height="96" />

# rLiveN

**适用于 Windows 与 Android 的高性能原生直播、视频点播与 IPTV 客户端**

基于 [Native Shell](https://nsh.dev/) 原生视图与 Rust 媒体管线构建，告别 WebView 多进程开销，在单一轻量应用中聚合多平台直播、120Hz 弹幕、在线视频、IPTV、本地语音字幕与自动录制回放。

<p>
  <a href="https://github.com/Kenny3Shen/rLiveN/releases"><img src="https://img.shields.io/github/v/release/Kenny3Shen/rLiveN?label=%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC&color=5E79FF" alt="最新版本" /></a>
  <img src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%20x64%20%7C%20Android%208.0%2B-29B87A" alt="支持平台" />
  <img src="https://img.shields.io/badge/%E6%9E%B6%E6%9E%84-NSH%200.12.0%20%2B%20Rust-7C6BFF" alt="技术架构" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-MITNC--1.0-475569" alt="许可协议" /></a>
</p>

<p>
  <a href="#下载与安装">下载与安装</a> |
  <a href="#产品特征">产品特征</a> |
  <a href="#性能与资源占用">性能实测</a> |
  <a href="#支持平台一览">支持平台</a> |
  <a href="#架构亮点">架构亮点</a> |
  <a href="docs/README.md">完整文档</a>
</p>

<p>
  <img src="assets/site-logos/bilibili.svg" alt="哔哩哔哩" width="28" height="28" />&nbsp;&nbsp;
  <img src="assets/site-logos/douyu.svg" alt="斗鱼" width="28" height="28" />&nbsp;&nbsp;
  <img src="assets/site-logos/huya.svg" alt="虎牙" width="28" height="28" />&nbsp;&nbsp;
  <img src="assets/site-logos/douyin-colors.svg" alt="抖音" width="28" height="28" />&nbsp;&nbsp;
  <img src="assets/site-logos/twitch.svg" alt="Twitch" width="28" height="28" />&nbsp;&nbsp;
  <img src="assets/site-logos/youtube.svg" alt="YouTube" width="28" height="28" />&nbsp;&nbsp;
  <img src="assets/site-logos/acfun.svg" alt="AcFun" width="28" height="28" />
</p>

<img src="docs/images/readme-hero.svg" alt="rLiveN Windows 桌面端与 Android 移动端界面及核心能力总览" width="100%" />

</div>

---

## 为什么选择 rLiveN

- **原生播放**：Windows 使用 libmpv，Android 使用 [Media3 1.11.2](docs/zh/播放器技术文档.md#android-原流优先)，不依赖浏览器内核或 WebView2。两端在线点播优先直读 MP4、HLS 和 DASH 音视频双轨，直连失败时回退本机中继。Windows 录制回放直接读取原文件。
- **B 站直播直连**：Windows 和 Android 符合条件的匿名直播间自动选线优先直读 HTTP-FLV，其次直读同画质 HLS（fMP4 或 TS），两者都不建本机中继、不启动外部 FFmpeg。直连失败后使用同画质 HLS 中继。Web 登录播放可直读同档 HLS，不提供账号直链复制；预览和语音字幕仍走中继。详见[选路与实测](docs/zh/播放器技术文档.md#b-站直播直连)。
- **其他平台直播直连**：Windows 和 Android 可直读斗鱼、虎牙、AcFun 的 FLV 和抖音、Twitch、YouTube 的 HLS，抖音同档有可用 FLV 时，Android 自动选线优先 FLV，Windows 默认 HLS。线路不合格、开启语音字幕或直连失败时使用中继。见[平台限制](docs/zh/播放器技术文档.md#其他平台直播直连)。
- **真实媒体时钟与零转码中继**：只在媒体时钟正向推进后确认起播。需要中继的来源仍由 Rust 处理代理路由、FLV 关键帧拼接转 HLS 与 B 站 DASH 字节区间映射 fMP4，流复制不重编码。
- **一站式观看、录制与无障碍理解**：同时覆盖 7 大直播平台、B 站与 AcFun 点播、短视频舞台、自定义 M3U IPTV、后台自动录制（含弹幕轨与 ASS 导出）及设备端本地 AI 语音字幕。
- **双端协同与隐私留存本机**：所有账号凭据、观看记录和分组存储于本机 SQLite；支持从旧版 rLive 自动无损迁移，支持局域网配对与电脑到手机扫码加密同步（可选加密携带 Web Cookie）。

---

## 产品特征

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>多平台直播与 120Hz 原生弹幕</h3>
      <p>聚合哔哩哔哩、斗鱼、虎牙、抖音、Twitch、YouTube 与 AcFun。支持桌面卡片悬停静音预览、焦点停留 150ms 直播间预取与换线保流。</p>
      <ul>
        <li>默认支持 <b>120Hz 高刷飘屏</b>（高刷显示器可随刷新率绘制），内置重复弹幕合并计数、醒目留言（SC）固定轨道与本人回显高亮。</li>
        <li>支持 B 站与 Twitch 行内图片表情混排、关键词/正则屏蔽、快捷表情与收藏面板，以及可发送平台的定时自动发弹幕。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3><a href="docs/zh/本地语音字幕.md">设备端本地 AI 语音字幕</a></h3>
      <p>基于 CrispASR 在本机运行 <b>Qwen3-ASR</b> 或 <b>xASR</b>（支持 CPU 与 NVIDIA CUDA 加速），直播与 HLS IPTV 频道均可一键开启。</p>
      <ul>
        <li>Windows 11（build 20348+）直接从本应用进程树实际播放音频取样，与画面声音严格同步，静音自动暂停识别，音频绝不上传云端。</li>
        <li>支持自定义热词、说话人区分、独立转录历史窗口，以及可选的定稿文本实时双语翻译。</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3><a href="docs/zh/录制与回放.md">独立流录制、回放与 ASS 导出</a></h3>
      <p>录制与播放采用独立连接，切页或关闭播放器不影响后台录制；支持为关注的主播开启<b>开播自动录制</b>，按分钟轮询并支持按时长自动分段、最高 6 路并发。</p>
      <ul>
        <li>内置精简 FFmpeg 动态库（未压缩合计 &lt; 4 MiB）流复制封装，零重编码画质损耗。</li>
        <li>回放支持断点续播、0.25x–2.0x 倍速与平滑校时飘屏，可按自定义分辨率、字体、描边与过滤规则<b>导出 ASS 弹幕字幕</b>。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3><a href="docs/zh/视频下载与多画面.md">在线视频、短视频舞台与离线下载</a></h3>
      <p>支持哔哩哔哩推荐（App / Web 双接口切换）、热门、番剧、影视、分 P 选集、合集、进度条章节缩略图预览，以及 AcFun 视频与原生文章阅读。</p>
      <ul>
        <li><b>B 站短视频舞台</b>：三槽位静音预载原生画面，跟手上下滑动即刻起播，支持边刷边看评论、时间点跳转与长按临时 3 倍速。</li>
<li><b>Windows 双语字幕</b>：B 站普通点播默认关闭字幕。选中主字幕后，从「平台字幕 → 双语字幕」选择平台提供的其他语言；缺少中文或英语字幕时，也可手动选择 Google 翻译。</li>
        <li><b>Windows 多语言配音</b>：优先朗读平台提供的目标语字幕（含自动字幕），缺少时可通过 Google 翻译。Qwen3-TTS Base 0.6B 和 1.7B 支持十种语言，共用九种按需下载的预设音色，也可打开「音色克隆」开关使用当前视频原声，可选择自动／CPU／CUDA 推理并调整混音音量。</li>
        <li><b>评论与离线下载</b>：支持楼中楼、行内表情、多图 400% 缩放查看与评论时间戳跳转；Windows 支持有权限单集视频断点下载与本机回放。</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3><a href="docs/zh/视频下载与多画面.md#多画面">桌面多画面同屏</a> &amp; <a href="docs/zh/IPTV与投屏.md">IPTV / DLNA 投屏</a></h3>
      <p>Windows 桌面端支持 <b>2 / 4 / 6 路直播同屏</b>，每格独立媒体时钟，可单独调音、静音、交换位置、一键同步刷新或开启副画面节能降画质。</p>
      <ul>
        <li><b>IPTV</b>：支持内置源与自定义 HTTP(S) M3U 播放列表（最高 8 MB / 4000 频道）、批量可用性检测、分组筛选、频道收藏与直链播放。</li>
        <li><b>直播投屏</b>：支持局域网 DLNA 电视渲染器发现与匿名取流投屏，离房或换线不中断电视播放。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3><a href="docs/zh/用户指南.md#账号与数据">跨端互通、账号签到与安全更新</a></h3>
      <p>按分组管理关注主播，后台定时巡检开播状态并推送通知；支持从关注、历史进房时的共享封面/头像丝滑过渡与精确滚动位置恢复。</p>
      <ul>
        <li>B 站一次扫码同时签发并验证 Web 与 App 授权；斗鱼支持账号<b>自动签到</b>；应用内置自动、关闭与自定义 HTTP(S) 代理路由。</li>
        <li>支持旧版 rLive 数据库自动只读快照迁移、局域网扫码加密同步，以及<b>整包应用内升级与可选的签名 OTA 更新</b>。</li>
      </ul>
    </td>
  </tr>
</table>

---

## 性能与资源占用

以下 Windows 播放数据来自迁移前的 NSH `Video`，不代表 libmpv 的起播耗时或资源占用。

直播飘屏在每秒输入 200 条纯文字消息的独立压测中，Windows 200 Hz 实机的 NSH 帧率均值为 **199.70 FPS**，Android 60 Hz 真机的应用主层呈现均值为 **59.93 FPS**。这不是视频解码帧率。起播仍以媒体时钟推进确认，不以拿到流地址或首包计时。详细环境、资源开销和复现步骤见 [性能实测报告](docs/zh/性能实测.md)。

<div align="center">
  <img src="docs/images/readme-performance.svg" alt="rLiveN 首页响应、起播确认与 rLive 9.8.0 资源占用实测对比图表" width="100%" />
</div>

### 首页响应、起播确认与批量更新

| 测试维度与环境（中位数，2026 年 12 月，Debug） | 优化前 | 优化后（未命中） | 优化后（命中 / 预取） | 提升幅度 |
| --- | ---: | ---: | ---: | ---: |
| **Windows 原生宿主**：NSH 首帧到首次绑定直播卡片 | 1163.5 ms | 1179 ms | **31 ms** | **↓ 97.3%** |
| **Android 16 模拟器**：NSH 首帧到首次绑定直播卡片 | 545.5 ms | 552 ms | **244 ms** | **↓ 55.3%** |
| **Windows 本地样片**：`play()` 到 MP4 媒体时钟 > 0 | 438 ms | — | **168 ms** | **↓ 61.6%** |
| **Windows 本地样片**：`play()` 到 HLS 媒体时钟 > 0（含清单预取） | 783 ms | 477 ms | **441 ms** | **↓ 43.7%** |
| **IPTV 频道检测**：30 频道批量更新提交（列表 JS 耗时 ↓ 46.5%） | 3.004 ms | — | **1.801 ms** | **↓ 40.0%** |

> 启动时并行读取最小设置与 15 分钟内的公开推荐缓存，先展示可用缓存并在后台静默刷新；分类请求延后，不占首页首屏关键路径。首次绑定不含远端封面解码完成时间。

### 与旧版 rLive 9.8.0（Tauri + WebView2）同机对比

| 平台与实测指标（中位数） | rLive 9.8.0 | rLiveN | 节省 / 变化 |
| --- | ---: | ---: | ---: |
| **Windows** 进程启动到首页控件就绪 | 2071 ms（8 进程） | **461 ms**（单进程） | **↓ 1610 ms（77.7%）** |
| **Windows** 首页工作集内存 / 私有提交量 | 585.3 / 442.3 MiB | **150.1 / 156.3 MiB** | **↓ 74.4% / ↓ 64.7%** |
| **Windows** 直播播放工作集内存 / 私有提交量 | 734.7 / 533.3 MiB | **197.4 / 228.8 MiB** | **↓ 73.1% / ↓ 57.1%** |
| **Windows** 直播播放整机 CPU 占用 | 1.39% | **0.68%** | **↓ 51.1%** |
| **Android 16** 播放 720p HLS 主进程 CPU / PSS 内存 | 74.7% / 217.0 MiB | **43.7% / 174.4 MiB** | **CPU ↓ 41.5% / PSS ↓ 19.6%** |

---

## 支持平台一览

各平台的协议细节、签名链路与鉴权边界详见 [平台接入](docs/zh/平台接入.md) 及各站点 API 技术文档：

| 平台 | 直播浏览与取流 | 在线视频 / 其他内容 | 账号登录与增值能力 | 弹幕与互动能力 |
| --- | --- | --- | --- | --- |
| <img src="assets/site-logos/bilibili.svg" width="16" height="16" alt="" /> **[哔哩哔哩](docs/zh/哔哩哔哩平台API文档.md)** | 推荐（优先 App 授权）、分区、搜索；Windows 匿名 FLV 直连、匿名与登录 HLS 直连、HLS 原画多线路 | 推荐、热门、番剧、影视、短视频（Story）、单集下载 | 一次扫码同时获取 Web + App 授权，支持手动填 Cookie | 游客/登录接收（含表情与 SC），Web 登录后可发送直播与视频弹幕 |
| <img src="assets/site-logos/douyu.svg" width="16" height="16" alt="" /> **[斗鱼](docs/zh/斗鱼平台API文档.md)** | 推荐、分区、搜索；纯 Rust 签名链，FLV 转本机 HLS | — | 扫码或手动填写 Cookie；支持按账号开启**自动签到** | 游客/登录接收，登录后可发送弹幕 |
| <img src="assets/site-logos/huya.svg" width="16" height="16" alt="" /> **[虎牙](docs/zh/虎牙平台API文档.md)** | 推荐、分区、搜索，多线路清晰度解析；FLV 转本机 HLS | — | 扫码或手动填写 Cookie（凭据仅发往官方房间页） | 游客/登录接收（TARS 协议），登录后可发送弹幕 |
| <img src="assets/site-logos/douyin-colors.svg" width="16" height="16" alt="" /> **[抖音](docs/zh/抖音平台API文档.md)** | 公开推荐首屏、数字房号或链接直达；HLS 播放 | — | 手动填写 Cookie（备用匿名请求严格隔离凭据） | 游客/登录接收，登录后可发送并等待平台回执确认 |
| <img src="assets/site-logos/twitch.svg" width="16" height="16" alt="" /> **[Twitch](docs/zh/Twitch平台API文档.md)** | 公开 GraphQL 浏览与搜索；短时 HLS 流（遵循应用代理） | — | 免登录公开访问 | 匿名 IRC 实时接收（支持行内图片表情），只读 |
| <img src="assets/site-logos/youtube.svg" width="16" height="16" alt="" /> **[YouTube](docs/zh/YouTube平台API文档.md)** | 主题浏览、匿名直播搜索、视频 ID 直达；HLS 多画质 | — | 免登录公开访问 | 网页直播聊天实时接收，只读 |
| <img src="assets/site-logos/acfun.svg" width="16" height="16" alt="" /> **[AcFun](docs/zh/AcFun平台API文档.md)** | 公开推荐、分区、搜索（资料与取流解耦）；FLV 转本机 HLS | 视频点播、评论楼层与原生文章阅读 | 免登录公开访问 | 公开直播与视频弹幕实时接收，只读 |

---

## 架构亮点

<div align="center">
  <img src="docs/images/readme-architecture.svg" alt="rLiveN 单进程混合原生架构图" width="100%" />
</div>

- **零 npm 运行时依赖的混合工程**：TSX 运行于 QuickJS，仅负责细粒度 Signal 绑定、原生导航栈与语义化主题组件（`theme.json` 明暗双主题 + 减少动态效果适配）；无任何第三方前端运行时包，字素切分等能力均下沉至 Rust 原生扩展。
- **类型安全的自动桥接**：`ext/rlive-native/` 通过 `#[native_module]` 导出业务接口并自动生成 `.nsh/types/` 声明，所有网络 I/O、SQLite 读写、加密配对和媒体重封装均在 Rust 异步任务或专用线程中执行，永不阻塞 UI 线程。
- **模块化 Rust 领域服务（`crates/`）**：按职责拆分为站点协议（`rlive-live`、`rlive-video`）、实时弹幕（`rlive-danmaku`）、本机媒体中继（`rlive-stream-proxy`）、录制与下载（`rlive-recording`、`rlive-download`）、本地语音识别（`rlive-asr`）、数据库与无损迁移（`rlive-db-schema`）及局域网同步（`rlive-lan-sync`）。详见 [架构说明](docs/zh/架构说明.md) 与 [播放器技术文档](docs/zh/播放器技术文档.md)。

---

## 下载与安装

前往 [GitHub Releases](https://github.com/Kenny3Shen/rLiveN/releases) 获取最新正式版与更新日志：

| 平台 | 安装包 | 安装与运行说明 |
| --- | --- | --- |
| **Windows x64**（Win 10 1809+ / Win 11） | `rLiveN.zip` | 完整解压便携包后运行 `rLiveN.exe`，保留同目录下的 `nsh/`、`libmpv-2.dll`、录制用 FFmpeg DLL 及许可文件。 |
| **Android 8.0 及以上** | `rLiveN.apk` | 单一 APK 同时包含 `arm64-v8a` 与 `x86_64` 原生库，下载到设备后直接安装。 |

- **应用内更新与 OTA**：每个正式版都提供整包，仅界面代码和资源变更时可额外提供签名 OTA。应用启动时自动检查更新，Windows 整包和 OTA 均支持增量补丁。Windows 发现新版时会弹窗提示（也可稍后从左侧导航栏的「升级」或「设置 → 关于 rLiveN」继续），支持应用内下载并一键重启启用/安装；Android 的 OTA 更新在下次启动生效，整包更新支持按设备架构在应用内校验下载并调起系统安装器（清单回退链接仍可由浏览器下载）。需要试用未发布构建时，可按 [发布流程](docs/zh/发布流程.md) 从 GitHub Actions 下载产物。
- **Windows 外部 FFmpeg 提示**：FLV 直播中继（斗鱼、虎牙、AcFun，含直连失败后的恢复）和旧版 Windows 的语音字幕兼容路径仍需将 `ffmpeg.exe` 加入 `PATH`，或通过 `RLIVE_FFMPEG_PATH` 指定路径。**配音音色克隆**与录制重封装使用随应用提供的 FFmpeg 动态库，无需额外配置。Android 版已内置进程内 FFmpeg 管道。
- **从旧版 rLive 无损迁移**：Windows 首次启动时，若尚未创建 rLiveN 数据库且仅检测到一份兼容的旧版 rLive（SQLite v9）数据库，应用会[自动以只读快照迁移至独立新库](docs/zh/用户指南.md#从-rlive-迁移数据库)并完整保留旧库。全新安装无旧库时，可在「历史」页点击「创建本机数据库」，或在「设置 → 数据管理」中手动导入旧库或配置档案。

---

## 常用交互速查

| 常见操作 | Windows 桌面端 | Android 触屏端 |
| --- | --- | --- |
| **刷新当前列表** | 按 `F5`、滚到顶部停顿后再上滚一格，或鼠标按住下拉 | 在列表顶部直接下拉刷新 |
| **切换平台 / 浏览分类** | 点击顶部页签，或 `Tab` 聚焦后用左右方向键切换 | 点击页签，或在直播 / IPTV 列表区域直接左右横滑 |
| **直播卡片快捷菜单** | 右键点击卡片（或按 `Shift+F10`），悬停 600ms 可静音预览 | 长按直播卡片唤出底部原生操作面板 |
| **分组管理与自动录制** | 右键点击已关注的主播，选择分组或开关「自动录制」 | 长按已关注的主播，在底部菜单管理分组或自动录制 |
| **点播与回放进度 / 倍速** | 进度条悬停看章节缩略图；`Space`/`K` 暂停，方向键跳转/调音，`F` 全屏 | 画面横向滑动预览时间并跳转；**长按画面临时 3 倍速**；全屏左侧提供防误触锁屏键 |
| **手机亮度 / 媒体音量** | — | 左半区竖滑调亮度，右半区竖滑调系统媒体音量；自动亮度下只调播放窗口，手动亮度下按提示授权调系统亮度 |
| **手机短视频** | 播放页或 B 站页点手机图标进入 | 单指竖向滑动换片，轻点暂停，长按临时 3 倍速并隐藏视频信息和互动栏；右侧可收藏、切换弹幕和查看评论，底栏可发弹幕或隐藏界面 |

---

## 开发与构建

项目基于 [Native Shell](https://nsh.dev/) `0.12.0` 的 mixed 脚手架，仓库可完全独立编译，无需检出旧版工程，也无需安装任何 npm 依赖。

- **Windows 调试**：按 [构建指南](BUILD.md) 准备 Rust（MSVC）、PowerShell 7、NSH 0.12.0、libmpv 0.42.0 和精简 FFmpeg SDK，运行 `nsh run --target windows`。
- **Android 调试**：按 [Android 调试指南](docs/zh/Android调试.md) 在 Linux 或 WSL 中配置 Android SDK / NDK，编译原生依赖后运行 `scripts/run-android.sh`。
- **发行打包**：正式版仅由 GitHub Actions 自动编译、校验并签名发布，流程详见 [发布流程](docs/zh/发布流程.md)。

更多文档：[文档总索引](docs/README.md) | [用户指南](docs/zh/用户指南.md) | [界面与设计系统](DESIGN.md) | [架构说明](docs/zh/架构说明.md) | [播放器技术文档](docs/zh/播放器技术文档.md) | [协作规范](AGENTS.md)

---

## 许可协议

rLiveN 采用 [MIT + NO CLAUDE License（MITNC-1.0）](LICENSE)。除协议第 2 条定义的排除方外，个人和组织均可按协议自由使用、复制、修改、分发和商业化本项目；分发、衍生作品和再许可须保留版权声明、授权声明及第 2 条限制条款。

本协议不向 Anthropic, PBC、其关联公司及第 2 条列明的其他排除方授予任何权利。独立用户仍可为与 Anthropic 无关的自身目的自由选择工具或服务。项目所引用的第三方依赖、字体与图标各自遵循其原有许可条款。

Windows 版动态链接 [mpv 0.42.0 官方 x64 LGPL 构建](https://github.com/mpv-player/mpv/releases/tag/v0.42.0)（LGPLv3）。来源及许可见随包的 `libmpv-README.txt` 和许可文件。
