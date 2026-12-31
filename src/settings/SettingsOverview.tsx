import { computed, platform, Text, View } from "nsh";
import { Button, EmptyState, Icon, IndicatorBadge, Input, type IconName } from "../ui";
import type { SettingsIconTone } from "../ui/Icon";
import { createEntrance } from "../ui/motion";
import { SettingsScroll } from "./SettingsSectionFrame";
import { isMobile } from "../shell/device";
import { updateCandidate } from "../updates/updateSession";

export type SettingsSectionId =
  | "home"
  | "appearance"
  | "playback"
  | "platform"
  | "network"
  | "recording"
  | "account"
  | "data"
  | "history"
  | "about";

type SettingsOverviewEntry = {
  key: SettingsSectionId;
  label: string;
  icon: IconName;
  iconTone: SettingsIconTone;
  tileClass: string;
  searchText: string;
};

const settingsEntries: Record<SettingsSectionId, SettingsOverviewEntry> = {
  home: {
    key: "home",
    label: "主页入口",
    icon: "home",
    iconTone: "settings-home",
    tileClass: "bg-settings-home/12",
    searchText: "主页 首页 直播 入口 导航 侧栏 侧边栏 底栏 视频 IPTV 显示 隐藏 home",
  },
  appearance: {
    key: "appearance",
    label: "外观配置",
    icon: "palette",
    iconTone: "settings-appearance",
    tileClass: "bg-settings-appearance/12",
    searchText:
      "外观 配置 主题 深色 暗色 浅色 亮色 亮暗 明暗 模式 跟随系统 动态背景 窗口背景 材质 纯色 Mica Mica Alt 亚克力 Acrylic 控制栏" +
      (platform.os === "windows" ? " 页签切换动画 Tab 滑动 淡入" : ""),
  },
  playback: {
    key: "playback",
    label: "播放与弹幕",
    icon: "monitor-play",
    iconTone: "settings-playback",
    tileClass: "bg-settings-playback/12",
    searchText:
      "播放 播放质量 清晰度 B 站视频 推荐接口 App API Web API 屏蔽 UP 主 屏蔽UP主 解除屏蔽 作者 黑名单 直播卡片 卡片 悬停 预览 卡片悬停预览 直播间预取 提前加载 起播 弹幕 飘屏 轨道 区域 文字 透明度 字号 速度 过滤 屏蔽词 恢复默认 语音字幕 字幕 本机识别 Qwen3 Qwen3-ASR xASR 热词 VAD 分句 标点 说话人 CPU CUDA 计算后端 推理后端 AI 配音 配音模型 Qwen3-TTS Base TTS模型 配音音色 预设音色 音色克隆 视频原声 本地识别 朗读 语音合成 原声 音量 自动翻译 Google",
  },
  platform: {
    key: "platform",
    label: "直播平台",
    icon: "radio",
    iconTone: "settings-platform",
    tileClass: "bg-settings-platform/12",
    searchText:
      "平台 直播平台 bilibili 哔哩哔哩 douyu 斗鱼 huya 虎牙 douyin 抖音 twitch youtube acfun 开播 通知",
  },
  network: {
    key: "network",
    label: "网络与 IPTV",
    icon: "network",
    iconTone: "settings-network",
    tileClass: "bg-settings-network/12",
    searchText:
      "网络 代理 加速代理 GitHub gh-proxy.com gh-proxy.org 应用更新 语音资源 iptv IPTV M3U 源 地址 直链 播放 媒体 HLS M3U8 FLV MPEG-TS MP4",
  },
  recording: {
    key: "recording",
    label: "录制设置",
    icon: "circle-dot",
    iconTone: "settings-recording",
    tileClass: "bg-settings-recording/12",
    searchText: "录制 默认 弹幕 后台 离开 自动 分割 时长 保存 路径 ASS 分辨率 FFmpeg",
  },
  account: {
    key: "account",
    label: "账号与权限",
    icon: "user-round",
    iconTone: "settings-account",
    tileClass: "bg-settings-account/12",
    searchText:
      "账号 平台账号 bilibili 哔哩哔哩 B站 Bilibili TV 直播推荐 短视频 App Web 个性化 推荐 douyu 斗鱼 自动签到 huya 虎牙 douyin 抖音 cookie 失效 登录 扫码 授权",
  },
  data: {
    key: "data",
    label: "数据管理",
    icon: "database",
    iconTone: "settings-data",
    tileClass: "bg-settings-data/12",
    searchText: "数据 保存 路径 目录 局域网 同步 导入 导出 配置 档案 缓存 清理 空间 rLive 数据库 迁移 旧版 rlive.db 二维码 扫码 扫描 手机 Cookie",
  },
  history: {
    key: "history",
    label: "观看记录",
    icon: "history",
    iconTone: "settings-history",
    tileClass: "bg-settings-history/12",
    searchText: "历史 观看 观看历史 弹幕历史 记录 时间线 日期 筛选 清空 删除 history",
  },
  about: {
    key: "about",
    label: "关于 rLiveN",
    icon: "info",
    iconTone: "settings-about",
    tileClass: "bg-settings-about/12",
    searchText: "关于 rLiveN 当前版本 version 检查更新 自动检查更新 升级 update OTA 发布页 项目主页 github 免责声明 运行日志 log 报错 错误 诊断",
  },
};

const settingsOverviewGroups: { label: string; entries: SettingsSectionId[] }[] = [
  { label: "通用", entries: ["home", "appearance"] },
  { label: "观看体验", entries: ["playback", "platform", "network"] },
  { label: "账号与数据", entries: ["history", "account", "recording", "data"] },
  { label: "应用信息", entries: ["about"] },
];

export function settingsSectionLabel(section: SettingsSectionId): string {
  return settingsEntries[section].label;
}

function matchesSearch(entry: SettingsOverviewEntry, tokens: readonly string[]): boolean {
  const haystack = `${entry.label} ${entry.searchText}`.toLocaleLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function unavailableReason(section: SettingsSectionId): string {
  if (section === "history") return "观看记录入口尚未接入";
  return `${settingsSectionLabel(section)}尚未迁移到 Windows`;
}

function SettingsOverviewRow(props: {
  entry: SettingsOverviewEntry;
  expiredCookieDescription?: string;
  available: boolean;
  reason?: string;
  last: boolean;
  onOpen: () => void;
}) {
  const pendingUpdate = () => props.available && props.entry.key === "about" ? updateCandidate() : null;
  const accessibilityDescription = () => {
    if (!props.available) return props.reason;
    if (props.expiredCookieDescription) return props.expiredCookieDescription;
    const found = pendingUpdate();
    return found ? `发现新版本 ${found.update.version}` : undefined;
  };
  return (
    <View class="relative">
      <Button
        variant="row"
        testID={`settings-open-${props.entry.key}`}
        disabled={!props.available}
        onPress={props.available ? props.onOpen : undefined}
        accessibilityLabel={props.entry.label}
        accessibilityDescription={accessibilityDescription()}
        accessibilityHint={props.available ? undefined : props.reason}
        class={`h-16 w-full flex-row items-center gap-3 rounded-none px-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-45 ${
          props.available
            ? "hover:bg-muted/40 active:bg-muted/60"
            : "cursor-default"
        }`}
      >
        <View
          class={`size-10 shrink-0 items-center justify-center rounded-lg ${props.entry.tileClass}`}
        >
          <Icon name={props.entry.icon} size={20} tone={props.entry.iconTone} />
        </View>
        <Text class="min-w-0 flex-1 truncate text-sm font-medium leading-5 text-foreground">
          {props.entry.label}
        </Text>
        <If when={pendingUpdate()}>
          <IndicatorBadge label="新版本" ring="card" testID="settings-about-update-badge" />
        </If>
        <If when={props.expiredCookieDescription}>
          <IndicatorBadge label="Cookie 已失效" ring="card" testID="settings-account-expired-badge" />
        </If>
        <If
          when={props.available}
          else={
            <Text class="shrink-0 text-sm text-muted-foreground">暂不可用</Text>
          }
        >
          <Icon name="chevron-right" size={16} tone="muted" />
        </If>
      </Button>
      <If when={!props.last}>
        <View
          accessible={false}
          class="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-border-subtle"
        />
      </If>
    </View>
  );
}

export function SettingsOverview(props: {
  expiredCookieDescription?: string;
  query: string;
  onQueryChange: (query: string) => void;
  canOpen: (section: SettingsSectionId) => boolean;
  onOpen: (section: SettingsSectionId) => void;
  returning?: boolean;
}) {
  const entrance = props.returning ? createEntrance("back") : undefined;
  const visibleGroups = computed(() => {
    const tokens = props.query.toLocaleLowerCase().match(/\S+/g) ?? [];
    return settingsOverviewGroups
      .map((group) => ({
        label: group.label,
        entries: group.entries
          .map((section) => settingsEntries[section])
          .filter((entry) => matchesSearch(entry, tokens)),
      }))
      .filter((group) => group.entries.length > 0);
  });

  return (
    <SettingsScroll testID="settings-scroll" style={entrance}>
      <View class="min-h-full w-full flex-col gap-6">
        <View class="flex-col gap-4">
          <Text
            role="header"
            accessibilityLevel={1}
            class="text-2xl font-semibold leading-8 text-foreground"
          >
            设置
          </Text>
          <View class={`w-full max-w-2xl flex-row items-center gap-1.5 rounded-[16.8px] border border-border-subtle bg-card/80 px-3 shadow-sm focus-within:ring-2 focus-within:ring-ring ${isMobile ? "h-12" : "h-11"}`}>
            <Icon name="search" size={16} tone="muted" />
            <Input
              testID="settings-search"
              value={props.query}
              onChange={({ value }) => props.onQueryChange(value)}
              placeholder="搜索设置项"
              accessibilityLabel="搜索设置项"
              autoCorrect={false}
              class="min-h-0 min-w-0 flex-1 border-0 bg-transparent px-0 py-0 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
            />
            <If when={props.query.length > 0}>
              <Button
                variant="ghost"
                size="iconXs"
                accessibilityLabel="清除设置搜索"
                testID="settings-search-clear"
                onPress={() => props.onQueryChange("")}
              >
                <Icon name="x" size={16} tone="muted" />
              </Button>
            </If>
          </View>
        </View>

        <If
          when={visibleGroups().length > 0}
          else={
            <View class="min-h-64 w-full max-w-4xl rounded-xl border border-dashed border-border-subtle bg-muted/10">
              <EmptyState
                testID="settings-search-empty"
                icon="search-x"
                title="没有匹配的设置"
                description="试试其他关键词，或清除搜索继续浏览。"
              />
            </View>
          }
        >
          <View class="w-full max-w-4xl flex-col gap-5 px-px">
            <Each of={visibleGroups()} key={(group) => group.label}>
              {(group) => (
                <View class="flex-col gap-2">
                  <Text
                    role="header"
                    accessibilityLevel={2}
                    class="px-1 text-xs font-semibold leading-4 tracking-[0.24px] text-muted-foreground"
                  >
                    {group().label}
                  </Text>
                  <View class="overflow-hidden rounded-[16px] bg-card/85 ring-1 ring-border-subtle shadow-sm shadow-black/10">
                    <Each of={group().entries} key={(entry) => entry.key}>
                      {(entry) => {
                        const last = () =>
                          group().entries[group().entries.length - 1]?.key === entry().key;
                        const available = () => props.canOpen(entry().key);
                        return (
                          <SettingsOverviewRow
                            entry={entry()}
                            expiredCookieDescription={entry().key === "account" && available() ? props.expiredCookieDescription : undefined}
                            available={available()}
                            reason={available() ? undefined : unavailableReason(entry().key)}
                            last={last()}
                            onOpen={() => props.onOpen(entry().key)}
                          />
                        );
                      }}
                    </Each>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>
    </SettingsScroll>
  );
}
