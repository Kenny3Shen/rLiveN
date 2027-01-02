# rlive-video 工作区契约

本文说明 `Video` 原生模块与 `rlive-video` crate 的集成边界。类型以 Rust 导出和
NSH 生成声明为准；行为变更需同步更新本文。

## TS 形状

```ts
export interface VideoSite {
  id: string;
  label: string;
  sections: VideoSection[];
}

export interface VideoSection {
  id: string;
  label: string;
}

export interface VideoSearchFilters {
  /** `search/type` 的排序键；空串为综合排序。 */
  order: string;
  /** 时长档 0-4；0 为全部时长。 */
  duration: number;
  /** 搜索分区 tid；0 为全部分区。 */
  zone: number;
  /** 发布时间预设：`day`、`week`、`halfYear`；空串为全部时间。 */
  pubTime: string;
}

export interface VideoPage {
  items: VideoCard[];
  hasMore: boolean;
  /** 仅用于需要真实游标的分区；普通页码分区为 null。 */
  nextCursor: string | null;
}

export interface VideoCard {
  kind: string;
  siteId: string;
  id: string;
  title: string;
  cover: string;
  author: string;
  authorId: string | null;
  authorAvatar: string | null;
  /** 秒。 */
  duration: number;
  /** Unix 秒；未知为 0。 */
  publishedAt: number;
  playCount: number;
  danmakuCount: number | null;
  commentCount: number | null;
  badge: string | null;
  reason: string | null;
  orientation: "landscape" | "portrait" | "square" | "unknown";
  /** 竖屏短视频流直接用它决定舞台与裁切；列表未给时为 null。 */
  dimension: VideoDimension | null;
  channelId: string | null;
  channelName: string | null;
  /** 短视频卡携带的首个分 P cid；其他列表为 null。 */
  cid: number | null;
  /** 短视频卡携带的 aid；其他列表为 null。 */
  aid: string | null;
}

export interface VideoDimension {
  width: number;
  height: number;
  /** 非 0 时宽高互换才是实际画幅。 */
  rotate: number;
}

export interface VideoPart {
  /** UI 原样回传给 open/danmaku/subtitles。 */
  id: string;
  /** 站点原始分 P 标识：UGC 为 cid，PGC 为 epId，AcFun 为内部 videoId。 */
  partId: string;
  /** 从 1 开始。 */
  index: number;
  title: string;
  /** 秒。 */
  duration: number;
  cover: string | null;
  bvid: string | null;
  aid: string | null;
  cid: number | null;
  epId: string | null;
  seasonId: string | null;
}

export interface VideoDetail {
  kind: string;
  siteId: string;
  id: string;
  title: string;
  cover: string;
  description: string;
  author: string;
  authorId: string | null;
  authorAvatar: string | null;
  /** Unix 秒；未知为 0。 */
  publishedAt: number;
  playCount: number;
  danmakuCount: number;
  commentCount: number;
  tags: string[];
  dimension: VideoDimension | null;
  /** 所打开稿件内的分 P，或番剧分集。 */
  parts: VideoPart[];
  /** B 站稿件所属合集。各条目按原顺序保存自己的 bvid 和 cid，不混入稿件的分 P。 */
  collection?: { title: string; parts: VideoPart[] } | null;
  related: VideoCard[];
  /** AcFun 文章使用；视频为空数组。 */
  articleBlocks: VideoArticleBlock[];
  /** B 站结构化简介片段；只有平台提供的有效链接才标记为 link。 */
  descriptionSpans: VideoDescriptionSpan[];
}

export interface VideoDescriptionSpan {
  kind: "text" | "link";
  text: string;
  url: string;
}

export interface VideoChapter {
  /** 相对当前分集开头的秒数。 */
  startTime: number;
  /** 相对当前分集开头的秒数。 */
  endTime: number;
  title: string;
}

export interface VideoPlayerMeta {
  subtitles: VideoSubtitle[];
  chapters: VideoChapter[];
}

export interface VideoQuality {
  id: string;
  label: string;
  available: boolean;
}

export interface VideoPlayback {
  /** 传给 Video.close 的幂等会话标识。 */
  sessionId: string;
  /**
   * native：把 url 交给 NSH <Video>。
   * dash：url 为空，需要独立 DASH 渲染/中继消费 mpdUrl 与轨道。
   */
  mode: "native" | "dash";
  protocol: "mp4" | "hls" | "dash";
  url: string;
  /**
   * 后端合成或上游 DASH MPD 地址。NSH Windows <Video> 不支持 MPD，
   * 不得把该值直接交给 <Video>。
   */
  mpdUrl: string;
  videoUrl: string;
  audioUrl: string;
  /** 秒；未知为 0。 */
  duration: number;
  quality: string;
  qualityLabel: string;
  qualities: VideoQuality[];
  dimension: VideoDimension | null;
  audioOnly: boolean;
  /** DASH/独立中继需要的上游请求头。 */
  headers: Record<string, string>;
  /** 独立 DASH 中继/下载可直接消费的轨道；native 模式可为空。 */
  tracks: VideoPlaybackTrack[];
}

export interface VideoPlaybackTrack {
  role: "video" | "audio";
  /** 上游直链；`Video.open` 返回前会清空 tracks，不把认证地址暴露给 TS。 */
  url: string;
  backupUrls: string[];
  codecs: string;
  bandwidth: number;
  width: number | null;
  height: number | null;
  /** 旧版 SegmentBase 初始化段 range，如 `0-999`（含端点）。 */
  initialization: string;
  /** 旧版 SegmentBase 的 sidx range，如 `1000-1200`（含端点）。 */
  indexRange: string;
}

export interface VideoComment {
  id: string;
  parentId: string | null;
  author: string;
  authorId: string | null;
  avatar: string | null;
  content: string;
  emotes: VideoCommentEmote[];
  /** Unix 秒。 */
  createdAt: number;
  likeCount: number;
  isUploader: boolean;
  /** 平台公开标记了 UP 主点赞；未提供该信息时为 false。 */
  likedByUp: boolean;
  pictures: string[];
  replies: VideoComment[];
  replyCount: number;
}

export interface VideoCommentEmote {
  /** 评论原文里对应的占位符。 */
  text: string;
  url: string;
}

export interface VideoCommentPage {
  items: VideoComment[];
  hasMore: boolean;
  total: number;
  /** 下一页页码；评论回复等游标接口为 null。 */
  nextPage: number | null;
}

export interface VideoDanmakuItem {
  id: string;
  /** 相对视频开头的毫秒。 */
  progressMs: number;
  mode: number;
  fontSize: number;
  color: number;
  content: string;
  weight: number;
  pool: number;
}

export interface VideoDanmakuPage {
  items: VideoDanmakuItem[];
  hasMore: boolean;
  /** 下一段号；Bilibili 为 6 分钟一段，AcFun 一次返回全部。 */
  nextSegment: number | null;
}

export interface VideoSubtitle {
  lan: string;
  label: string;
  url: string;
}

export interface VideoTimelinePreview {
  /**
   * 进度缩略图图集。每张图按 columns × rows 行优先铺格；
   * 第 n 帧位于 images[floor(n / (columns * rows))]。
   */
  images: string[];
  /**
   * 每帧开始秒数，与图集格子顺序一一对应。
   * 平台 index[0] 是恒为 0 的哨兵，这里已丢弃；末项是最后一个采样秒，
   * 不一定等于视频总时长。
   */
  times: number[];
  columns: number;
  rows: number;
  /** 单帧宽度。 */
  width: number;
  /** 单帧高度。 */
  height: number;
}

export interface VideoArticleInline {
  kind: "text" | "link";
  text: string;
  url: string | null;
  bold: boolean;
  italic: boolean;
}

export interface VideoArticleBlock {
  kind:
    | "paragraph"
    | "heading"
    | "image"
    | "link"
    | "quote"
    | "list"
    | "code"
    | "divider";
  text: string;
  level: number;
  url: string;
  alt: string | null;
  ordered: boolean;
  items: string[];
  language: string | null;
  inlines: VideoArticleInline[];
}

export interface VideoModule {
  sites(): Promise<VideoSite[]>;
  sections(siteId: string): Promise<VideoSection[]>;
  /** Bilibili 搜索筛选分区；id 为搜索 tid，不含默认的「全部分区」。 */
  searchZones(): Promise<VideoSection[]>;
  browse(
    siteId: string,
    section: string,
    query: string | null,
    page: number,
    /** AcFun 文章发现续载时使用上一批的 `nextCursor`。 */
    cursor?: string | null,
    /** 仅 Bilibili 的 `search` 使用；省略等同四个字段均为默认值。 */
    filters?: VideoSearchFilters | null,
  ): Promise<VideoPage>;
  /** 竖屏短视频流；seed 为当前 bvid，更多时传 true。 */
  shorts(siteId: string, seed: string | null, more: boolean, portraitOnly?: boolean): Promise<VideoPage>;
  detail(kind: string, id: string): Promise<VideoDetail>;
  /** B 站稿件的公开粉丝数、投稿数和分 P 在线人数；字段不可用时为空，不影响播放。 */
  sidebarStats(bvid: string, cid: number, authorId?: string | null): Promise<{
    followerCount: number | null;
    archiveCount: number | null;
    onlineTotal: string | null;
  }>;
  /**
   * 读取 Bilibili UGC/PGC 的进度缩略图图集索引。
   * cid 必填；bvid 或 aid 至少一个有效。无缩略图时返回空数组和 0 尺寸，
   * 网络错误、无效标识或异常图集数据仍会拒绝。
   */
  timelinePreview(
    bvid: string,
    aid: string,
    cid: number,
  ): Promise<VideoTimelinePreview>;
  comments(
    kind: string,
    id: string,
    page: number,
    sort?: "hot" | "time" | null,
  ): Promise<VideoCommentPage>;
  commentReplies(
    kind: string,
    id: string,
    rootId: string,
    page: number,
  ): Promise<VideoCommentPage>;
  danmaku(
    kind: string,
    id: string,
    partId: string | null,
    segment?: number | null,
  ): Promise<VideoDanmakuPage>;
  subtitles(
    kind: string,
    id: string,
    partId: string | null,
  ): Promise<VideoSubtitle[]>;
  /** 读取当前分集的字幕和章节；章节按起点排序，不可用时为空。 */
  playerMeta(
    kind: string,
    id: string,
    partId: string | null,
  ): Promise<VideoPlayerMeta>;
  subtitle(url: string): Promise<string>;
  createOpenRequest(): number;
  cancelOpen(id: number): void;
  open(
    kind: string,
    id: string,
    partId: string | null,
    quality: string | null,
    requestId?: number | null,
  ): Promise<VideoPlayback>;
  close(sessionId: string): void;
}
```

`kind` 取值：`ugc`、`pgc`、`acfun`、`acfun-article`。

短视频先同步调用 `createOpenRequest()` 取得一次性编号，再传给 `open`。`cancelOpen` 可在网络任务启动前或取流中撤销请求，重复调用无影响。它不关闭已经生成的播放会话；取消与成功返回同时发生时，调用方仍须对迟到结果调用 `close(sessionId)`。常规点播省略编号。

`timelinePreview` 直接请求平台
`https://api.bilibili.com/x/player/videoshot?index=1`，复用视频模块的代理、
Cookie、UA 与 Referer。UGC 与 PGC 都只传 `cid` 加一个有效 `bvid` 或 `aid`。
返回的图集地址只接受 HTTPS 的 `hdslb.com` 主机，且不追加封面缩放后缀；
前端按 `images`、`times`、`columns`、`rows` 自行裁切。平台返回
`code=10008`（稿件没有缩略图）或空图集时降级为空预览。

`browse` 的 `section`：

B 站 `recommend` 按设置的 `video_recommend_api` 选择上游：默认 App API，并发 4 批取得并去重至多 20 条，不回退到 Web；单批空页或失败不会丢弃后续有效批次，全部无可用条目时才失败。显式 Web 时保持原有 WBI 推荐。App 推荐不保证有 `cid` 或日期，未知字段不补造。其他站点和栏目不受该设置影响。

App 推荐与 Story 在存在本机 App 授权时由扩展提供 `AppAuth`，仅允许相应的推荐端点。授权失效或校验失败时报告错误，不自动切到游客请求。未保存 App 授权时仍可使用公开推荐。Web 登录独立用于 Web 接口。

`shorts` 的 `portraitOnly` 为 `true` 时按旋转后的实际宽高只保留竖屏并有限补批，未知画幅不会当作竖屏：首屏首个有效批次有一条即可返回，由前端队列继续预取；续页凑到 3 条早停。省略或 `false` 保持原有混合画幅。带有种子的请求先剔除种子，避免立即重复。

- Bilibili：`recommend`、`popular`、`zone`、`search`、`author`、`bangumi`、
  `movie`、`vertical`。`zone` 使用分区 id，`search` 使用关键词，`author`
  使用 UP 主 mid。
- AcFun：`recommend`、`zone`、`search`、`article`。`zone` 使用 `query`
  作为分区 id，`search` 使用关键词，`article` 可用 `query` 作为文章分区 id，
  `article-search` 使用关键词。

多级 `section` 可用冒号分隔参数，例如 `zone:1005`、`search:原神`、
`author:123456`、`article:1`、`article-search:原神`；UI 也可继续走单独的
`query` 参数，二者等价。

Bilibili 搜索筛选会并入现有 WBI 签名请求。`order` 只接受空串、`click`、
`pubdate`、`dm`、`stow`、`scores`，未知值回落综合排序；`duration` 夹到
0-4；`zone` 是搜索 tid，不是分区榜 rid。`pubTime` 的 `day`、`week`、
`halfYear` 分别表示今天、含今天在内最近 7 个自然日、最近 180 个自然日，
按本地时区换算为 `pubtime_begin_s` 和 `pubtime_end_s`。默认筛选仍发送
`order=""`、`duration=0`、`tids=0`，不带发布时间范围。

## Rust 公开接口

```rust
use std::collections::BTreeMap;

pub struct DownloadRequest {
    pub kind: String,
    pub id: String,
    pub part_id: Option<String>,
    pub quality: Option<String>,
}

pub enum MediaProtocol {
    Mp4,
    Hls,
    Dash,
}

pub struct VideoSearchFilters {
    pub order: String,
    pub duration: u32,
    pub zone: u32,
    pub pub_time: String,
}

pub fn search_zones() -> Vec<VideoSection>;

pub struct MediaTrack {
    pub role: String,      // "video" | "audio"
    pub url: String,
    pub backup_urls: Vec<String>,
    pub codecs: String,
    pub bandwidth: i64,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub initialization: String, // 旧版 SegmentBase，含端点，如 "0-999"
    pub index_range: String,    // 旧版 SegmentBase，含端点，如 "1000-1200"
}

pub struct DownloadSource {
    pub protocol: MediaProtocol,
    pub url: String,
    pub backup_urls: Vec<String>,
    pub headers: BTreeMap<String, String>,
    pub duration: f64,
    pub quality: String,
    pub quality_label: String,
    pub tracks: Vec<MediaTrack>,
    pub audio_only: bool,
}

pub struct VideoTimelinePreview {
    pub images: Vec<String>,
    pub times: Vec<i64>, // 每帧开始秒数；已丢弃平台 index[0] 哨兵
    pub columns: i64,
    pub rows: i64,
    pub width: i64,
    pub height: i64,
}

pub async fn timeline_preview(
    bvid: &str,
    aid: &str,
    cid: i64,
    route: &rlive_settings::proxy::ProxyRoute,
    cookie: Option<&str>,
) -> Result<VideoTimelinePreview, VideoError>;

pub async fn resolve_download_source(
    request: DownloadRequest,
    route: &rlive_settings::proxy::ProxyRoute,
    cookie: Option<&str>,
) -> Result<DownloadSource, VideoError>;
```

下载约定：

- `DownloadSource.url` 与 `tracks[].url` 是上游直链，不经本机媒体中继。
- `headers` 至少包含 Bilibili 媒体所需的 `User-Agent`、`Referer`。
- `protocol == Dash` 时由下载方按 `tracks` 独立下载/合并；NSH `<Video>` 不参与。
- 该接口不负责视频关注、播放历史或下载持久化。

下载方按以下模式处理媒体：

```text
Mp4  -> GET source.url with source.headers, Range 可用
Hls  -> GET source.url with source.headers，跟随 m3u8 子播放列表
Dash -> source.url 为空；按 tracks[].role 分别下载 video/audio 后自行合并
```

## 独立 DASH 中继接口

Windows SDK 已启用 mov demuxer 与 MP4 muxer，外部 `ffmpeg.exe` 不随发布包
提供。DASH 由现有 `rlive-stream-proxy` 转成本机 HLS，桥接层直接调用：

```rust
pub struct DashTrack {
    pub url: reqwest::Url,
    pub backup_urls: Vec<reqwest::Url>,
    pub initialization: String, // 含端点，如 "0-999"
    pub index_range: String,    // 含端点，如 "1000-1200"
}

impl MediaRelay {
    pub async fn open_dash(
        &self,
        client: reqwest::Client,
        video: DashTrack,
        audio: DashTrack,
    ) -> Result<String, String>;
}
```

`open_dash` 返回本机 HLS 主清单地址。`Video.open` 只返回该本机地址并复用
`Video.close` 关闭；返回给 TS 的 `headers` 与 `tracks` 均为空，认证 URL 仅
保留在 Rust 侧 `MediaTrack`/`DashTrack`。不要假设 NSH `<Video>` 能接 MPD。

## 首版可播放链路与限制

- Bilibili UGC 和 PGC 共用选轨逻辑。未指定画质且 Web Cookie 含未过期的非空 `SESSDATA` 时默认请求 1080P（`qn=80`），手动指定的画质优先。显式过期的会话凭据会在请求前移除；上游返回 `-101` 时再匿名重试一次，避免失效 Cookie 阻断播放。仅有 App 授权时不改变 Web 播放请求。
- 播放优先使用 html5 渐进式单段 MP4，检查主地址或备用地址的文件头。若实际画质低于请求值，再查同一分 P 或分集的 DASH；只有画质更高且音视频轨具备中继所需信息时才替换可用 MP4。直链失效或返回多段时仍使用 DASH 转本机 HLS，不静默只播首段。
- DASH 画质列表按实际返回的有地址视频轨判定可用性，`accept_quality` 和 `accept_description` 提供展示顺序与名称，请求的 `qn` 不代表账号权限。
- AcFun：`ksPlayJson` 的 HLS 地址，经现有 HLS 中继交给 NSH `<Video>`。
- NSH Windows `<Video>` 只接受单一 `src`，没有 WinRT `AdaptiveMediaSource`
  或 MPD 接口；`rlive-stream-proxy::MediaFormat` 也不支持 DASH。
  因此 `mpdUrl` 不能直接交给 `<Video>`。
- 无声 DASH 暂不支持：当前 `open_dash` 需要同时提供 video 与 audio 轨。
- Bilibili 作者投稿接口对共享的 `Edg/126` UA 会返回 412，视频 crate 使用独立
  Chrome UA，并在签名请求前补齐 `buvid3/buvid4`。
- 不迁移抖音已下线能力；不绕过付费、登录或地区访问控制。
