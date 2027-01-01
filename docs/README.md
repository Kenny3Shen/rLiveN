# rLiveN 文档

## 使用

| 文档 | 内容 |
| --- | --- |
| [用户指南](zh/用户指南.md) | 观看直播、关注、设置、数据库与档案 |
| [视频、下载与多画面](zh/视频下载与多画面.md) | 点播、双语字幕、多语言配音、文章、短视频、离线播放和多路直播 |
| [录制与回放](zh/录制与回放.md) | 手动和自动录制、回放、续播及 ASS 导出 |
| [IPTV 与投屏](zh/IPTV与投屏.md) | 频道、M3U、手动直链和直播 DLNA 投屏 |
| [本地语音字幕](zh/本地语音字幕.md) | 启用、模型与设备要求 |

## 开发

| 文档 | 内容 |
| --- | --- |
| [AGENTS.md](../AGENTS.md) | 项目协作规范与官方 Skill |
| [构建指南](../BUILD.md) | Windows 工具链、NSH Debug 和实机检查 |
| [Android 调试](zh/Android调试.md) | 模拟器、原生依赖、播放验证及与 rLive 的性能对比 |
| [开发指南](zh/开发指南.md) | NSH 开发、验证和问题排查 |
| [性能实测](zh/性能实测.md) | Windows 和 Android 高码率解码叠加高负载飘屏、独立飘屏帧率、首页加载、起播确认、IPTV 更新与资源占用 |
| [架构说明](zh/架构说明.md) | TSX、Rust 扩展、业务层和存储边界 |
| [计划 A：Android 直播弹幕单 Canvas](zh/Android弹幕单Canvas计划.md) | 原生单层绘制、兼容方案、真机对照与启用条件 |
| [计划 B：跨平台 Rust 与 wgpu 弹幕](zh/跨平台弹幕wgpu路线.md) | 共享引擎、透明合成、文字渲染与五端验收路线 |
| [界面契约](../DESIGN.md) | 主题、组件、布局、交互与焦点 |
| [播放器技术文档](zh/播放器技术文档.md) | Windows libmpv、B 站 FLV 与 HLS 直连、网页时差实测、中继与重连 |
| [平台接入](zh/平台接入.md) | 各平台的直播、账号、弹幕能力、代码入口和直播直连迁移清单 |
| [发布流程](zh/发布流程.md) | GitHub Actions 发行构建、整包与 OTA 发布条件、签名和回退 |

## 平台技术文档

| 平台 | 文档 | 内容 |
| --- | --- | --- |
| 哔哩哔哩 | [哔哩哔哩平台 API 文档](zh/哔哩哔哩平台API文档.md) | 直播推荐与鉴权边界、WBI/TV 凭据、弹幕收发与错误码 |
| 斗鱼 | [斗鱼平台 API 文档](zh/斗鱼平台API文档.md) | 房间与搜索索引、纯 Rust 签名链、客户端签到与弹幕状态机 |
| 虎牙 | [虎牙平台 API 文档](zh/虎牙平台API文档.md) | 移动端页解析、anticode 签名、FLV 与 TARS 弹幕收发 |
| 抖音 | [抖音平台 API 文档](zh/抖音平台API文档.md) | 直播 feed 与分区、`a_bogus` 验签、本地签名弹幕与发送确认 |
| Twitch | [Twitch 平台 API 文档](zh/Twitch平台API文档.md) | 公开 GraphQL、语言分片分页、HLS 与匿名 IRC 弹幕 |
| YouTube | [YouTube 平台 API 文档](zh/YouTube平台API文档.md) | 匿名直播搜索、频道直播入口、HLS 清晰度与网页聊天 |
| AcFun | [AcFun 平台 API 文档](zh/AcFun平台API文档.md) | 直播、视频与文章公开接口、弹幕、评论与播放边界 |

返回[项目首页](../README.md)。
