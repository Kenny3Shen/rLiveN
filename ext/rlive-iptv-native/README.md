# rlive-iptv-native

Windows NSH 的 IPTV 桥由 [`nsh.json`](../../nsh.json) 注册，[`src/iptvNative.ts`](../../src/iptvNative.ts) 适配页面类型。以 [Rust 导出](src/lib.rs) 和生成的 `rlive-iptv-native.d.ts` 为接口来源，不另维护类型副本。

- **列表与检测**：复用 [`rlive-iptv`](../../crates/rlive-iptv)。只接受 HTTP(S)，单个清单最多 8 MB、4000 个频道；每批最多检测 32 项，按 URL 和受支持的请求头去重。只在读到可识别的媒体内容时判为可用。
- **预览**：仅转发 `User-Agent` 和 `Referer`，走同一应用代理与本机媒体中继；换台、结束或离页需关闭会话。路由不变时复用网络客户端；数据库冲突或设置损坏时不发起请求。
- **收藏**：与历史使用同一数据库，以频道源和 URL 为联合键。移除分组会将频道移回未分组；重复收藏不改变已有分组。数据库 I/O 与网络请求不占用 UI 线程。

扩展回归检查见 `tests/`，可在此运行 `cargo test`；Windows 实机验收见[构建指南](../../BUILD.md)。
