use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};

/// 比引入它们的版本更早的记录里缺失、且必须按当前默认值回填的顶层设置字段。
///
/// 已保存设置与配置包对其余字段仍然严格必填：缺字段说明记录不是当前 schema，
/// 用默认值静默掩盖会丢掉用户的真实选择。只有纯新增的字段进入这份名单，
/// 因为旧记录不可能表达过对它的偏好。
pub const BACKFILLED_SETTINGS_FIELDS: &[&str] = &[
    "room_card_preview_enabled",
    "live_room_prefetch_enabled",
    "danmaku_blocked_users",
    "recording_max_concurrent",
    "dynamic_background_enabled",
    "hidden_home_entry_ids",
    "video_recommend_api",
    "video_next_episode_preload",
    "video_blocked_uploaders",
    "video_blocked_uploader_names",
    "proxy_mode",
    "github_proxy",
    "asr_model",
    "live_start_notifications_enabled",
    "video_dubbing_model",
    "video_dubbing_provider",
    "video_dubbing_voice_clone",
    "video_dubbing_voice",
    "video_dubbing_volume",
    "video_dubbing_original_volume",
    "video_dubbing_auto_translate",
];

/// 可由用户在「设置 → 外观配置 → 主页入口」中隐藏的导航入口 id。
///
/// 存储隐藏项而不是可见项：新版本新增的入口默认可见，旧记录也不需要迁移。
/// 首页、关注、设置是应用骨架，不在其中。
pub const HOME_ENTRY_IDS: &[&str] = &["video", "shorts", "iptv"];
pub const DANMAKU_MERGE_WINDOW_SECONDS_MAX: u32 = 30;
pub const VIDEO_BLOCKED_UPLOADERS_MAX: usize = 500;
pub const DANMAKU_FONT_STROKE_MIN: f32 = 0.0;
pub const DANMAKU_FONT_STROKE_MAX: f32 = 1.5;
const fn default_danmaku_font_size(is_mobile: bool) -> u32 {
    if is_mobile { 12 } else { 20 }
}

const fn default_danmaku_font_stroke(is_mobile: bool) -> f32 {
    if is_mobile { 1.0 } else { 0.0 }
}

const IS_MOBILE_TARGET: bool = cfg!(any(target_os = "android", target_os = "ios"));
pub const DANMAKU_FONT_SIZE_DEFAULT: u32 = default_danmaku_font_size(IS_MOBILE_TARGET);
pub const DANMAKU_FONT_STROKE_DEFAULT: f32 = default_danmaku_font_stroke(IS_MOBILE_TARGET);
pub const ASR_FONT_SIZE_MIN: u32 = 12;
pub const ASR_FONT_SIZE_MAX: u32 = 48;
pub const ASR_FONT_SIZE_DEFAULT: u32 = 20;
pub const VIDEO_DUBBING_MODEL_06B: &str = "qwen3-tts-0.6b";
pub const VIDEO_DUBBING_MODEL_17B: &str = "qwen3-tts-1.7b";
pub const VIDEO_DUBBING_VOLUME_DEFAULT: u32 = 100;
pub const VIDEO_DUBBING_ORIGINAL_VOLUME_DEFAULT: u32 = 20;
pub const VIDEO_DUBBING_VOICES: &[&str] = &[
    "serena", "vivian", "uncle_fu", "dylan", "eric", "ryan", "aiden", "ono_anna", "sohee",
];
pub const VIDEO_DUBBING_LANGUAGES: &[&str] =
    &["zh", "en", "ja", "ko", "de", "fr", "ru", "pt", "es", "it"];

/// 播放器弹幕描边只接受半像素步进；损坏或越界值回到当前默认值。
///
/// 设置存储与 NSH 滑杆遵循同一规则，保证保存值与显示一致。
pub fn normalize_danmaku_font_stroke(value: f32) -> f32 {
    if !value.is_finite() {
        return DANMAKU_FONT_STROKE_DEFAULT;
    }
    let bounded = value.clamp(DANMAKU_FONT_STROKE_MIN, DANMAKU_FONT_STROKE_MAX);
    (bounded * 2.0).round() / 2.0
}

/// 把播放器字幕字号钳制到 NSH 支持的 12 ..= 48。
pub fn normalize_asr_font_size(value: u32) -> u32 {
    value.clamp(ASR_FONT_SIZE_MIN, ASR_FONT_SIZE_MAX)
}

/// 修复本机识别偏好中的模型、后端、窗口和热词。
///
/// 共享存储与 Windows NSH 桥都使用这一条规则；翻译语言仍由旧存储层单独
/// 处理，避免改变既有翻译行为。
pub fn normalize_asr_recognition_preferences(settings: &mut AppSettings) {
    if !matches!(settings.asr_model.as_str(), "qwen3" | "xasr") {
        settings.asr_model = "qwen3".to_owned();
    }

    if !matches!(settings.asr_provider.as_str(), "auto" | "cpu" | "cuda") {
        settings.asr_provider = "auto".to_owned();
    }

    if !settings.asr_window_seconds.is_finite() {
        settings.asr_window_seconds = 0.2;
    } else {
        let bounded = settings.asr_window_seconds.clamp(0.2, 1.0);
        settings.asr_window_seconds = (bounded * 10.0).round() / 10.0;
    }

    let mut seen = HashSet::new();
    settings.asr_hotwords.retain_mut(|word| {
        *word = word
            .chars()
            .filter(|character| !character.is_control())
            .collect::<String>()
            .trim()
            .to_owned();
        if word.is_empty() || word.chars().count() > 80 {
            return false;
        }
        seen.insert(word.to_lowercase())
    });
    settings.asr_hotwords.truncate(100);
}

/// 修复 AI 配音设置，保证手工修改的旧记录与界面使用同一套范围。
pub fn normalize_video_dubbing_preferences(settings: &mut AppSettings) {
    if !matches!(
        settings.video_dubbing_model.as_str(),
        VIDEO_DUBBING_MODEL_06B | VIDEO_DUBBING_MODEL_17B
    ) {
        settings.video_dubbing_model = default_video_dubbing_model();
    }
    if !matches!(
        settings.video_dubbing_provider.as_str(),
        "auto" | "cpu" | "cuda"
    ) {
        settings.video_dubbing_provider = default_video_dubbing_provider();
    }
    if !VIDEO_DUBBING_VOICES.contains(&settings.video_dubbing_voice.as_str()) {
        settings.video_dubbing_voice = default_video_dubbing_voice();
    }
    settings.video_dubbing_volume = settings.video_dubbing_volume.min(100);
    settings.video_dubbing_original_volume = settings.video_dubbing_original_volume.min(100);
}

/// 录制弹幕伴生文件转换为 ASS 字幕时使用的外观、排版与过滤设置。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct RecordingAssSettings {
    pub resolution_width: u32,
    pub resolution_height: u32,
    /// 写入 ASS 样式的已安装字体族名或 PostScript 名称。
    pub font_name: String,
    pub font_size: u32,
    /// 文本整体不透明度，百分比 0 ..= 100。
    pub opacity_percent: u32,
    pub outline: f32,
    pub shadow: f32,
    pub bold: bool,
    /// 单条滚动弹幕横穿画布所需的时间。
    pub scroll_duration_seconds: u32,
    /// 滚动弹幕占画布高度的比例，以百分比计。
    pub display_area_percent: u32,
    /// 车道耗尽策略：`overlap` | `drop` | `delay`。
    ///
    /// 为该选项出现之前的记录回填的默认值，因为其余字段仍为必填，
    /// 不能被默认值遮蔽。
    #[serde(default = "default_recording_ass_overflow_policy")]
    pub overflow_policy: String,
    /// `delay` 策略应用的时间偏移上限，单位为秒。
    #[serde(default = "default_recording_ass_max_delay_seconds")]
    pub max_delay_seconds: u32,
    /// 合并重复聊天消息的固定窗口；为零时禁用。
    pub merge_window_seconds: u32,
    pub filter_gifts: bool,
    pub show_super_chat: bool,
    /// 每项一个字面子串或正则表达式。
    pub shield_rules: Vec<String>,
    pub shield_regex: bool,
}

/// 录制回放是离线的，因此有界的时间偏移优于弹幕重叠或丢弃聊天内容。
fn default_recording_ass_overflow_policy() -> String {
    "delay".into()
}

fn default_recording_ass_max_delay_seconds() -> u32 {
    5
}

impl Default for RecordingAssSettings {
    fn default() -> Self {
        let font_name = if cfg!(target_os = "macos") {
            "PingFang SC"
        } else if cfg!(target_os = "linux") {
            "Noto Sans SC"
        } else {
            "Microsoft YaHei"
        };
        Self {
            resolution_width: 1920,
            resolution_height: 1080,
            font_name: font_name.into(),
            font_size: 36,
            opacity_percent: 80,
            outline: 2.0,
            shadow: 0.0,
            bold: false,
            scroll_duration_seconds: 12,
            display_area_percent: 25,
            overflow_policy: default_recording_ass_overflow_policy(),
            max_delay_seconds: default_recording_ass_max_delay_seconds(),
            merge_window_seconds: 10,
            filter_gifts: true,
            show_super_chat: true,
            shield_rules: Vec::new(),
            shield_regex: false,
        }
    }
}

/// 出站请求的代理模式。
///
/// 与地址分开保存：切到「自动」或「关闭」后再切回「自定义」时，
/// 用户填过的地址仍然在。
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProxyMode {
    /// 跟随系统代理（环境变量与操作系统设置）。
    #[default]
    Auto,
    /// 始终直连，忽略系统代理与环境变量。
    Off,
    /// 使用 `AppSettings::proxy` 中的地址。
    Custom,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
pub enum GithubProxy {
    #[default]
    #[serde(rename = "gh-proxy.com")]
    Com,
    #[serde(rename = "gh-proxy.org")]
    Org,
    #[serde(rename = "off")]
    Off,
}

impl GithubProxy {
    fn hosts(self) -> &'static [&'static str] {
        match self {
            Self::Com => &["gh-proxy.com", "gh-proxy.org"],
            Self::Org => &["gh-proxy.org", "gh-proxy.com"],
            Self::Off => &[],
        }
    }

    pub fn name(self) -> &'static str {
        self.hosts().first().copied().unwrap_or("off")
    }

    pub fn fallbacks(self, url: &str) -> impl Iterator<Item = String> {
        let release = url.strip_prefix("https://github.com/").is_some_and(|path| {
            !path.contains(['?', '#']) && path.split('/').nth(2) == Some("releases")
        });
        self.hosts()
            .iter()
            .filter(move |_| release)
            .map(move |host| format!("https://{host}/{url}"))
    }
}

/// 视频点播推荐接口的全局偏好。
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum VideoRecommendApi {
    #[default]
    App,
    Web,
}

/// 持久化的应用偏好设置（`settings_kv` 中 key 为 `app_settings` 的 JSON）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct AppSettings {
    /// 9
    /// 被拒绝的原生请求仍可能通过下方 execCommand 成功。
    pub theme: String,
    /// 已删除播放器皮肤设置；仅消费旧记录中的字段，下一次保存时丢弃。
    #[serde(default, rename = "player_skin", skip_serializing)]
    pub legacy_player_skin: Option<String>,
    /// 已删除的「App 个性化推荐」开关；仅消费旧记录与旧配置包里的字段。
    ///
    /// 该开关已由「本机存在 TV 凭据即生效」取代，两套状态合并成一套。
    /// 保留字段只是为了不拒绝升级用户的已存记录（`deny_unknown_fields`）。
    #[serde(default, rename = "bilibili_app_personalization", skip_serializing)]
    pub legacy_bilibili_app_personalization: Option<bool>,
    /// 发送已改为提供 Cookie 即授权；只消费旧开关，既不作为门控也不再保存。
    #[serde(default, rename = "danmaku_send_enabled", skip_serializing)]
    pub legacy_danmaku_send_enabled: Option<bool>,
    pub default_site: String,
    /// 从发现页与房间导航中隐藏的平台 id。
    pub disabled_site_ids: Vec<String>,
    /// 用户在「设置 → 外观配置 → 主页入口」中隐藏的导航入口 id。
    ///
    /// 该字段在 6.0.0 引入，因此比它更早保存的设置记录和配置包里没有它，
    /// serde default 补齐空列表，见 `BACKFILLED_SETTINGS_FIELDS`。
    #[serde(default)]
    pub hidden_home_entry_ids: Vec<String>,
    /// 出站请求的代理模式；旧记录按地址迁移，见 `backfill_proxy_mode`。
    #[serde(default)]
    pub proxy_mode: ProxyMode,
    #[serde(default)]
    pub github_proxy: GithubProxy,
    /// 自定义代理地址，例如 `http://127.0.0.1:7890`。
    ///
    /// 只在 `proxy_mode` 为 `custom` 时生效，但无论模式如何都原样保留。
    pub proxy: Option<String>,
    /// 0.0 ..= 1.0
    pub danmaku_opacity: f32,
    /// 播放器弹幕描边宽度，CSS 像素，0.0 ..= 1.5。
    pub danmaku_font_stroke: f32,
    pub danmaku_font_size: u32,
    /// 滚动弹幕速度，CSS 像素每秒，50 ..= 200。
    pub danmaku_speed: u32,
    /// 滚动弹幕占视频高度的比例，0.1 ..= 1.0。
    pub danmaku_area: f32,
    /// 已删除的「画面弹幕碰撞检测算法」；只消费旧记录与旧配置包里的字段。
    ///
    /// 档位不再开放：库的 `mode` 固定为 `strict`、`distribution` 固定为 `random`，
    /// 保留字段只是为了不拒绝升级用户的已存记录（`deny_unknown_fields`）。
    #[serde(default, rename = "danmaku_collision_mode", skip_serializing)]
    pub legacy_danmaku_collision_mode: Option<serde_json::Value>,
    /// 合并重复聊天消息的滑动窗口，单位为秒。
    /// 为零时禁用合并；
    /// 在设置持久化边界处归一化到 0 ..= 30。
    pub danmaku_merge_window_seconds: u32,
    /// 是否在弹幕流中隐藏与礼物相关的消息。
    pub danmaku_filter_gifts: bool,
    /// 当前站点是否启用 Super Chat 卡片。
    pub super_chat_enabled: bool,
    pub danmaku_shield_words: Vec<String>,
    /// 按展示昵称屏蔽的用户。平台事件缺少稳定用户 id，因此以昵称为准；
    /// 与屏蔽词一样是便携过滤偏好，随配置包导出导入。
    ///
    /// 比它更早的设置记录与配置包里没有它，serde default 补齐空列表；
    /// 必填校验把它列入 `BACKFILLED_SETTINGS_FIELDS`。
    #[serde(default)]
    pub danmaku_blocked_users: Vec<String>,
    /// 偏好的起始清晰度：`high` | `mid` | `low`。
    pub quality_level: String,
    /// 同协议媒体适配器的切换路径。前端对不兼容协议和切换失败仍保留硬刷新兜底。
    pub playback_soft_switch_enabled: bool,
    /// 视频点播推荐接口；旧记录回填 App API，见 `BACKFILLED_SETTINGS_FIELDS`。
    #[serde(default)]
    pub video_recommend_api: VideoRecommendApi,
    /// 只预加载下一分集的初始化段与首个音视频分片，不预载相关视频。
    /// 默认关闭，避免新安装或升级后自动额外消耗流量；旧记录同样回填关闭。
    #[serde(default)]
    pub video_next_episode_preload: bool,
    /// 按 UP 主屏蔽的 VOD 列表条目，以稿件详情里的作者 UID（`owner.mid`）为准。
    ///
    /// 与按昵称匹配的 `danmaku_blocked_users` 是两件事：昵称会重名、会改，
    /// 而列表条目大多带 `mid`（列表里缺失时前端不屏蔽，宁可少屏蔽不可错屏蔽）。
    /// 它只过滤浏览列表与竖屏流，不影响播放页本身 —— 屏蔽是「别再推给我」
    /// 而不是「禁止我打开」。
    ///
    /// 旧记录与旧配置包里没有它，serde default 补齐空列表，
    /// 见 `BACKFILLED_SETTINGS_FIELDS`。
    #[serde(default)]
    pub video_blocked_uploaders: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub video_blocked_uploader_names: BTreeMap<String, String>,
    /// 在浏览页悬停直播间卡片时播放静音直播预览。
    ///
    /// 该字段在 2.12.0 引入，因此比它更早保存的设置记录和配置包里没有它。
    /// 设置与 profile 的必填校验把它列入 `BACKFILLED_SETTINGS_FIELDS`，
    /// 由这里的 serde default 补齐，避免升级后整份设置不可读。
    #[serde(default = "default_room_card_preview_enabled")]
    pub room_card_preview_enabled: bool,
    /// 悬停或聚焦直播间入口时提前准备播放。
    ///
    /// 默认开启；旧设置和旧配置包由 serde default 回填开启，
    /// 见 `BACKFILLED_SETTINGS_FIELDS`。
    #[serde(default = "default_live_room_prefetch_enabled")]
    pub live_room_prefetch_enabled: bool,
    /// 是否对所有直播关注发送开播事件。默认关闭；旧设置和旧配置包
    /// 由 serde default 回填关闭，见 `BACKFILLED_SETTINGS_FIELDS`。
    #[serde(default)]
    pub live_start_notifications_enabled: bool,
    /// 画面之外的留白是否用内容自身的模糊放大铺底（当前只有短视频竖屏流有这种
    /// 留白）。默认关闭：那一层是全屏尺寸的模糊合成，在低端设备上每帧都要重新
    /// 采样，而它带来的只是观感上的一点氛围。
    ///
    /// 该字段在 6.0.0 引入，因此比它更早保存的设置记录和配置包里没有它，
    /// 见 `BACKFILLED_SETTINGS_FIELDS`。
    #[serde(default = "default_dynamic_background_enabled")]
    pub dynamic_background_enabled: bool,
    /// 可选端侧 ASR 模型的本机同意开关。默认关闭，
    /// 保证首次启动绝不下载模型数据。
    pub asr_enabled: bool,
    /// 本机 ASR 识别模型：`qwen3` 或 `xasr`。
    ///
    /// 更早保存的设置记录里没有它，由 serde default 回填 Qwen3。
    /// 配置包不携带这项设备选择。
    #[serde(default = "default_asr_model")]
    pub asr_model: String,
    /// 本机 ASR 执行后端：`auto`、`cpu` 或 `cuda`。
    pub asr_provider: String,
    /// 启用 Silero VAD 分句。默认开启；
    /// 关闭后仅保留最大语句长度边界。
    pub asr_vad_enabled: bool,
    /// 保留识别结果中的标点。默认开启；关闭后去掉标点。
    pub asr_punctuation_enabled: bool,
    /// 可选的端点级说话人区分。该设置仅存于本机，
    /// 因为启用它会下载并加载额外的说话人嵌入模型。
    pub asr_speaker_diarization_enabled: bool,
    /// Device-local domain phrases (主播名、游戏名等), one phrase per item.
    pub asr_hotwords: Vec<String>,
    /// 本机流式 PCM 分片间隔，单位为秒，钳制到 0.2..=1.0 并保留一位小数。
    pub asr_window_seconds: f32,
    /// 播放器字幕字号，CSS 像素。
    pub asr_font_size: u32,
    /// 把已定稿的 ASR 字幕发送到 Google 翻译的本机同意开关。
    /// 字幕文本会离开设备，因此默认关闭。
    pub asr_translation_enabled: bool,
    /// Google 翻译源语言，`auto` 表示自动检测。
    pub asr_translation_from: String,
    /// Google 翻译目标语言，`auto` 表示自动选择。
    pub asr_translation_to: String,
    #[serde(default = "default_video_dubbing_model")]
    pub video_dubbing_model: String,
    #[serde(default = "default_video_dubbing_provider")]
    pub video_dubbing_provider: String,
    #[serde(default)]
    pub video_dubbing_voice_clone: bool,
    #[serde(default = "default_video_dubbing_voice")]
    pub video_dubbing_voice: String,
    /// AI 配音音量，百分比 0 ..= 100。
    #[serde(default = "default_video_dubbing_volume")]
    pub video_dubbing_volume: u32,
    /// 朗读配音时保留的原声音量，百分比 0 ..= 100。
    #[serde(default = "default_video_dubbing_original_volume")]
    pub video_dubbing_original_volume: u32,
    /// 缺少目标语言字幕时，是否自动翻译另一种语言的字幕。
    #[serde(default = "default_video_dubbing_auto_translate")]
    pub video_dubbing_auto_translate: bool,
    /// 本设备的自定义 IPTV M3U 地址（可选）。
    ///
    /// 播放列表 URL 可能标识私有来源或包含访问 token，
    /// 因此刻意排除在配置导出/导入之外。
    pub iptv_custom_m3u_url: Option<String>,
    /// 仅为读取后台录制成为无条件行为之前写入的设置而保留。
    /// 现在录制在其页面被离开后总是继续。
    #[serde(default, rename = "recording_continue_after_leave", skip_serializing)]
    pub legacy_recording_continue_after_leave: bool,
    /// 直播录制默认包含同步的弹幕伴生文件。
    pub recording_include_danmaku: bool,
    /// 单个 FFmpeg 录制分卷的最大时长，单位为分钟。
    /// 为零表示任务停止前一直使用同一个分卷。
    pub recording_auto_split_minutes: u32,
    /// 同时进行的录制任务上限，在设置持久化边界处钳制到 1 ..= 6。
    ///
    /// 比它更早的设置记录与配置包里没有它，serde default 补齐旧的固定上限；
    /// 必填校验把它列入 `BACKFILLED_SETTINGS_FIELDS`。
    #[serde(default = "default_recording_max_concurrent")]
    pub recording_max_concurrent: u32,
    /// FFmpeg/libavformat 阻塞读取超时，单位为秒。
    pub ffmpeg_rw_timeout_seconds: u32,
    /// FFmpeg 网络重连尝试之间的最大延迟，单位为秒。
    pub ffmpeg_reconnect_delay_max_seconds: u32,
    /// 失败的 HLS 媒体分片的重试次数。
    pub ffmpeg_hls_segment_retry_count: u32,
    pub recording_ass: RecordingAssSettings,
}

/// 兼容旧数据库与配置包：有非空地址视为自定义，否则使用新的自动默认值。
/// 显式模式（包括非法取值）绝不覆盖，让后续 serde 校验报错。
pub fn backfill_proxy_mode(value: &mut serde_json::Value) {
    let Some(object) = value.as_object_mut() else {
        return;
    };
    if object.contains_key("proxy_mode") {
        return;
    }
    let custom = object
        .get("proxy")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|proxy| !proxy.trim().is_empty());
    object.insert(
        "proxy_mode".into(),
        serde_json::Value::String(if custom { "custom" } else { "auto" }.into()),
    );
}

impl AppSettings {
    /// 把当前模式与地址解析成运行时路由。
    pub fn proxy_route(&self) -> crate::proxy::ProxyRoute {
        crate::proxy::ProxyRoute::resolve(self.proxy_mode, self.proxy.as_deref())
    }
}

fn default_room_card_preview_enabled() -> bool {
    true
}

fn default_live_room_prefetch_enabled() -> bool {
    true
}

fn default_dynamic_background_enabled() -> bool {
    false
}

fn default_recording_max_concurrent() -> u32 {
    4
}

fn default_asr_model() -> String {
    "qwen3".into()
}

fn default_video_dubbing_model() -> String {
    VIDEO_DUBBING_MODEL_06B.into()
}

fn default_video_dubbing_provider() -> String {
    "auto".into()
}

fn default_video_dubbing_voice() -> String {
    "serena".into()
}

fn default_video_dubbing_volume() -> u32 {
    VIDEO_DUBBING_VOLUME_DEFAULT
}

fn default_video_dubbing_original_volume() -> u32 {
    VIDEO_DUBBING_ORIGINAL_VOLUME_DEFAULT
}

fn default_video_dubbing_auto_translate() -> bool {
    true
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "system".into(),
            legacy_player_skin: None,
            legacy_bilibili_app_personalization: None,
            legacy_danmaku_send_enabled: None,
            default_site: "bilibili".into(),
            disabled_site_ids: Vec::new(),
            hidden_home_entry_ids: Vec::new(),
            proxy_mode: ProxyMode::default(),
            github_proxy: GithubProxy::default(),
            proxy: None,
            danmaku_opacity: 0.8,
            danmaku_font_stroke: DANMAKU_FONT_STROKE_DEFAULT,
            danmaku_font_size: DANMAKU_FONT_SIZE_DEFAULT,
            danmaku_speed: 100,
            danmaku_area: 0.25,
            danmaku_filter_gifts: true,
            danmaku_merge_window_seconds: 10,
            super_chat_enabled: true,
            danmaku_shield_words: Vec::new(),
            danmaku_blocked_users: Vec::new(),
            quality_level: "high".into(),
            playback_soft_switch_enabled: true,
            video_recommend_api: VideoRecommendApi::default(),
            video_next_episode_preload: false,
            video_blocked_uploaders: Vec::new(),
            video_blocked_uploader_names: BTreeMap::new(),
            room_card_preview_enabled: default_room_card_preview_enabled(),
            live_room_prefetch_enabled: default_live_room_prefetch_enabled(),
            live_start_notifications_enabled: false,
            dynamic_background_enabled: default_dynamic_background_enabled(),
            asr_enabled: false,
            asr_model: default_asr_model(),
            asr_provider: "auto".into(),
            asr_vad_enabled: true,
            asr_punctuation_enabled: true,
            asr_speaker_diarization_enabled: false,
            asr_hotwords: Vec::new(),
            asr_window_seconds: 0.2,
            asr_font_size: 20,
            asr_translation_enabled: false,
            asr_translation_from: "auto".into(),
            asr_translation_to: "zh-CN".into(),
            video_dubbing_model: default_video_dubbing_model(),
            video_dubbing_provider: default_video_dubbing_provider(),
            video_dubbing_voice_clone: false,
            video_dubbing_voice: default_video_dubbing_voice(),
            video_dubbing_volume: default_video_dubbing_volume(),
            video_dubbing_original_volume: default_video_dubbing_original_volume(),
            video_dubbing_auto_translate: default_video_dubbing_auto_translate(),
            iptv_custom_m3u_url: None,
            legacy_recording_continue_after_leave: false,
            legacy_danmaku_collision_mode: None,
            recording_include_danmaku: true,
            recording_auto_split_minutes: 0,
            recording_max_concurrent: default_recording_max_concurrent(),
            ffmpeg_rw_timeout_seconds: 10,
            ffmpeg_reconnect_delay_max_seconds: 8,
            ffmpeg_hls_segment_retry_count: 5,
            recording_ass: RecordingAssSettings::default(),
        }
    }
}

impl AppSettings {
    pub fn normalize_video_blocked_uploaders(&mut self) {
        let mut seen = HashSet::new();
        self.video_blocked_uploaders.retain_mut(|key| {
            *key = key.trim().to_owned();
            !key.is_empty() && seen.insert(key.clone())
        });
        let excess = self
            .video_blocked_uploaders
            .len()
            .saturating_sub(VIDEO_BLOCKED_UPLOADERS_MAX);
        for key in self.video_blocked_uploaders.drain(..excess) {
            seen.remove(&key);
        }
        self.video_blocked_uploader_names.retain(|key, name| {
            *name = name
                .trim()
                .chars()
                .filter(|ch| !ch.is_control())
                .take(80)
                .collect();
            seen.contains(key) && !name.is_empty()
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn github_fallbacks_only_wrap_release_urls_in_preference_order() {
        let url = "https://github.com/org/repo/releases/download/v1/file.zip";
        let com = format!("https://gh-proxy.com/{url}");
        let org = format!("https://gh-proxy.org/{url}");
        assert!(
            GithubProxy::default()
                .fallbacks(url)
                .eq([com.as_str(), org.as_str()])
        );
        assert!(GithubProxy::Org.fallbacks(url).eq([org, com]));
        assert_eq!(GithubProxy::Off.fallbacks(url).count(), 0);
        for other in [
            "https://github.com.example/org/repo/releases/file",
            "https://huggingface.co/model",
            "https://github.com/org/repo/issues",
            "https://github.com/org/repo/releases/file?query",
        ] {
            assert_eq!(GithubProxy::Com.fallbacks(other).count(), 0);
        }
    }

    #[test]
    fn video_dubbing_defaults_backfill_and_normalize() {
        let mut legacy = serde_json::to_value(AppSettings::default()).unwrap();
        legacy["asr_provider"] = json!("cpu");
        for field in [
            "video_dubbing_model",
            "video_dubbing_provider",
            "video_dubbing_voice_clone",
            "video_dubbing_voice",
            "video_dubbing_volume",
            "video_dubbing_original_volume",
            "video_dubbing_auto_translate",
        ] {
            legacy.as_object_mut().unwrap().remove(field);
        }
        let settings = crate::decode_saved_settings(&legacy.to_string()).unwrap();
        assert_eq!(settings.video_dubbing_model, VIDEO_DUBBING_MODEL_06B);
        assert_eq!(settings.video_dubbing_provider, "auto");
        assert!(!settings.video_dubbing_voice_clone);
        assert_eq!(settings.video_dubbing_voice, "serena");
        assert_eq!(settings.video_dubbing_volume, 100);
        assert_eq!(settings.video_dubbing_original_volume, 20);
        assert!(settings.video_dubbing_auto_translate);

        let mut invalid = settings;
        invalid.video_dubbing_model = "unknown".into();
        invalid.video_dubbing_provider = "unknown".into();
        invalid.video_dubbing_voice = "unknown".into();
        invalid.video_dubbing_volume = 101;
        invalid.video_dubbing_original_volume = 101;
        normalize_video_dubbing_preferences(&mut invalid);
        assert_eq!(invalid.video_dubbing_model, VIDEO_DUBBING_MODEL_06B);
        assert_eq!(invalid.video_dubbing_provider, "auto");
        assert_eq!(invalid.video_dubbing_voice, "serena");
        assert_eq!(invalid.video_dubbing_volume, 100);
        assert_eq!(invalid.video_dubbing_original_volume, 100);
    }

    #[test]
    fn mobile_danmaku_defaults_use_compact_font_with_outline() {
        assert_eq!(default_danmaku_font_size(false), 20);
        assert_eq!(default_danmaku_font_stroke(false), 0.0);
        assert_eq!(default_danmaku_font_size(true), 12);
        assert_eq!(default_danmaku_font_stroke(true), 1.0);
    }

    #[test]
    fn legacy_settings_are_consumed_but_not_written_back() {
        for (field, value) in [
            ("player_skin", json!("minimal")),
            ("recording_continue_after_leave", json!(true)),
            ("bilibili_app_personalization", json!(true)),
            ("danmaku_collision_mode", json!("adaptive")),
        ] {
            let mut input = serde_json::to_value(AppSettings::default()).unwrap();
            input[field] = value;
            let decoded: AppSettings = serde_json::from_value(input).unwrap();
            assert!(
                serde_json::to_value(decoded).unwrap().get(field).is_none(),
                "{field}"
            );
        }
    }

    #[test]
    fn rejects_unknown_and_missing_required_fields() {
        for field in [
            "recording_auto_follow",
            "motion_mode",
            "recording_ass",
            "danmaku_speed",
        ] {
            let mut input = serde_json::to_value(AppSettings::default()).unwrap();
            if input.get(field).is_some() {
                input.as_object_mut().unwrap().remove(field);
            } else {
                input[field] = json!(true);
            }
            assert!(
                serde_json::from_value::<AppSettings>(input).is_err(),
                "{field}"
            );
        }
    }
}
