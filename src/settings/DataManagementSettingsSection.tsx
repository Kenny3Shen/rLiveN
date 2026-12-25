import { cleanup, computed, platform, resource, signal, Text, View } from "nsh";
import {
  Database,
  ImageCache,
  Profile,
  type ImageCacheUsage,
  type ImportedProfileSummary,
} from "rlive-native";
import { formatByteSize } from "../shared/formatByteSize";
import { Input, useFeedback } from "../ui";
import type { HomeEntryControls } from "./homeEntryPreference";
import { LanSyncSettingsSection, type ProfileImportFeedback } from "./LanSyncSettingsSection";
import { reloadLiveRoomPrefetchPreference } from "./liveRoomPrefetchPreference";
import { ProfileQrDialog, type TransferSource } from "./ProfileQrDialog";
import type { LiveStartNotificationControls } from "./LiveStartNotificationSettingsSection";
import { SettingsActionButton } from "./SettingsActionButton";
import { SettingsLabel, SettingsRow, SettingsSectionFrame } from "./SettingsSectionFrame";
import { reloadThemePreference } from "./themePreference";
import { reloadVideoRecommendApi } from "./VideoRecommendApi";
import { reloadBlockedVideoAuthors } from "../video/blockedVideoAuthors";
import { isMobile } from "../shell/device";

type Feedback = ProfileImportFeedback;

const busy = signal<"import" | "export" | "database" | null>(null);

function cacheUsageText(usage: ImageCacheUsage): string {
  return `图片 ${usage.files} 个文件（${formatByteSize(usage.bytes)}）`;
}

function errorMessage(cause: unknown): string {
  if (typeof cause === "string" && cause.trim()) return cause.trim();
  if (cause instanceof Error && cause.message.trim()) return cause.message.trim();
  if (typeof cause === "object" && cause !== null && "message" in cause) {
    const message = String((cause as { message: unknown }).message).trim();
    if (message) return message;
  }
  return "操作失败，请重试。";
}

function importSummary(result: ImportedProfileSummary, action: "导入" | "合并"): string {
  return `已${action}：${result.follows} 个主播关注、${result.videoFollows} 个视频关注、${result.videoFollowGroups} 个视频关注分组、${result.iptvFavorites} 个 IPTV 关注、${result.iptvFavoriteGroups} 个 IPTV 分组、${result.tags} 个标签、${result.history} 条历史记录。`;
}

async function afterImport(
  summary: string,
  props: {
    homeEntry?: HomeEntryControls;
    liveStartNotifications?: LiveStartNotificationControls;
  },
): Promise<Feedback> {
  const themeReloaded = await reloadThemePreference();
  props.homeEntry?.reload();
  props.liveStartNotifications?.reload();
  reloadLiveRoomPrefetchPreference();
  reloadVideoRecommendApi();
  await reloadBlockedVideoAuthors();
  return themeReloaded
    ? { kind: "success", text: summary }
    : {
        kind: "error",
        text: `${summary} 主题设置重新读取失败，请重新选择主题。`,
      };
}

export function DataManagementSettingsSection(props: {
  onDialogOpenChange: (open: boolean) => void;
  onCookiesChanged: (sites?: readonly string[]) => void;
  onBilibiliChange?: (appChanged: boolean) => void;
  homeEntry?: HomeEntryControls;
  liveStartNotifications?: LiveStartNotificationControls;
}) {
  const notifyProfile = useFeedback("profile", { success: "profile-feedback", error: "profile-error" });
  const transfer = signal<TransferSource | null>(null);
  function showTransfer(source: TransferSource | null) {
    if (source) notifyProfile(null);
    transfer.set(source);
    props.onDialogOpenChange(source !== null);
  }
  const cacheUsage = resource(() => ImageCache.usage());
  const notifyCache = useFeedback("cache", { success: "cache-feedback", error: "cache-action-error" });
  const cacheAction = signal<"reveal" | "clear" | null>(null);
  const cacheBusy = () => cacheAction() !== null;
  const cacheLoading = computed(
    () =>
      cacheUsage() === undefined &&
      (cacheUsage.state() === "unresolved" || cacheUsage.state() === "pending"),
  );
  const cacheLoadError = computed(
    () => cacheUsage() === undefined && cacheUsage.state() === "errored",
  );
  const cacheStatusText = () => {
    const usage = cacheUsage();
    if (usage) return cacheUsageText(usage);
    return cacheLoadError() ? "缓存信息读取失败，请重试。" : "正在读取缓存占用…";
  };
  let cacheDisposed = false;
  cleanup(() => {
    cacheDisposed = true;
  });

  async function exportProfile() {
    if (busy() !== null) return;
    busy.set("export");
    notifyProfile(null);
    try {
      if (!(await Profile.exportArchive())) return;
      notifyProfile({
        kind: "success",
        text: "配置已导出。档案不包含 Cookie 或本机路径。",
      });
    } catch (cause) {
      notifyProfile({ kind: "error", text: `导出失败：${errorMessage(cause)}` });
    } finally {
      busy.set(null);
    }
  }

  async function importProfile() {
    if (busy() !== null) return;
    busy.set("import");
    notifyProfile(null);
    try {
      const result = await Profile.importArchive();
      if (result === null) return;
      notifyProfile(await afterImport(importSummary(result, "导入"), props));
    } catch (cause) {
      notifyProfile({ kind: "error", text: `导入失败：${errorMessage(cause)}` });
    } finally {
      busy.set(null);
    }
  }

  async function importDatabase() {
    if (busy() !== null) return;
    busy.set("database");
    notifyProfile(null);
    props.onDialogOpenChange(true);
    try {
      const rows = await Database.importRliveDatabase();
      if (rows === null) return;
      props.onCookiesChanged();
      notifyProfile(await afterImport(`已从 rLive 导入 ${rows} 条记录。请重启 rLiveN 以应用全部设置。`, props));
    } catch (cause) {
      notifyProfile({ kind: "error", text: `数据库导入失败：${errorMessage(cause)}` });
    } finally {
      props.onDialogOpenChange(false);
      busy.set(null);
    }
  }

  async function revealCache() {
    if (cacheBusy() || cacheLoading() || cacheLoadError() || !cacheUsage()?.path) {
      return;
    }
    notifyCache(null);
    cacheAction.set("reveal");
    try {
      await ImageCache.reveal();
    } catch {
      if (!cacheDisposed) {
        notifyCache({ kind: "error", text: "无法显示缓存目录，请重试。" });
      }
    } finally {
      if (!cacheDisposed) cacheAction.set(null);
    }
  }

  async function clearCache() {
    if (cacheBusy() || cacheLoading() || cacheLoadError() || !cacheUsage()) return;
    notifyCache(null);
    cacheAction.set("clear");
    try {
      const next = await ImageCache.clear();
      if (!cacheDisposed) {
        cacheUsage.mutate(next);
        notifyCache({ kind: "success", text: "已清除图片缓存。" });
      }
    } catch {
      if (!cacheDisposed) {
        notifyCache({ kind: "error", text: "清除缓存失败，请重试。" });
      }
    } finally {
      if (!cacheDisposed) cacheAction.set(null);
    }
  }

  function retryCache() {
    if (cacheBusy()) return;
    notifyCache(null);
    void cacheUsage.refetch();
  }

  return (
    <>
      <SettingsSectionFrame title="导入 / 导出" testID="profile-settings">
        <If when={!isMobile || platform.os === "android"}>
          <SettingsRow
            title="扫码迁移配置"
            hint="手机和桌面端需连接同一局域网。"
            control={
              <SettingsActionButton
                label={isMobile ? "扫描二维码" : "展示二维码"}
                icon="qr-code"
                variant="primary"
                disabled={busy() !== null}
                accessibilityLabel={isMobile ? "扫描桌面端配置二维码" : "生成配置二维码"}
                testID={isMobile ? "qr-profile-scan" : "qr-profile-show"}
                onPress={() => showTransfer({ kind: "qr" })}
              />
            }
          />
        </If>
        <SettingsRow
          title="配置档案"
          wrap={isMobile}
          control={
            <View class="flex-row flex-wrap items-center justify-end gap-2">
              <SettingsActionButton
                label={busy() === "export" ? "导出中…" : "导出配置"}
                icon="download"
                variant="primary"
                class={isMobile ? "min-w-[88px]" : "w-[98px]"}
                disabled={busy() !== null}
                loading={busy() === "export"}
                accessibilityLabel={busy() === "export" ? "正在导出配置档案" : "导出配置档案"}
                testID="profile-export"
                onPress={() => void exportProfile()}
              />
              <SettingsActionButton
                label={busy() === "import" ? "导入中…" : "导入配置"}
                icon="upload"
                class={isMobile ? "min-w-[88px]" : "w-[98px]"}
                disabled={busy() !== null}
                loading={busy() === "import"}
                accessibilityLabel={busy() === "import" ? "正在导入配置档案" : "导入配置档案"}
                testID="profile-import"
                onPress={() => void importProfile()}
              />
            </View>
          }
        />
        <SettingsRow
          title="rLive 数据库"
          hint="选择旧版 rlive.db（SQLite v9），导入关注、历史、设置和账号授权。已有 rLiveN 数据库时会先询问是否覆盖。"
          last
          control={
            <SettingsActionButton
              label={busy() === "database" ? "导入中…" : "导入数据库"}
              icon="folder-open"
              disabled={busy() !== null}
              loading={busy() === "database"}
              accessibilityLabel={busy() === "database" ? "正在导入 rLive 数据库" : "导入 rLive 数据库"}
              testID="rlive-database-import"
              onPress={() => void importDatabase()}
            />
          }
        />
      </SettingsSectionFrame>

      <If when={transfer()}>
        {(source) => (
          <ProfileQrDialog
            source={source()}
            onClose={() => showTransfer(null)}
            formatError={errorMessage}
            onImported={async (result, sites) => {
              props.onCookiesChanged(sites);
              if (sites.includes("bilibili")) props.onBilibiliChange?.(false);
              const accounts = sites.length ? `已更新 ${sites.length} 个平台的 Web Cookie。` : "未更改本机登录。";
              const message = await afterImport(importSummary(result, "合并") + accounts, props);
              const origin = source();
              if (origin.kind === "lan") origin.onFeedback(message);
              else notifyProfile(message);
            }}
          />
        )}
      </If>

      <LanSyncSettingsSection
        afterImport={(result) => afterImport(importSummary(result, "合并"), props)}
        onReceiveSecure={showTransfer}
        disabled={busy() !== null}
        formatError={errorMessage}
      />

      <SettingsSectionFrame title="本地缓存" testID="cache-settings">
        <View class="px-4 py-3">
          <SettingsLabel title="缓存目录" hint="仅管理关注主播的头像缓存，闲置 30 天后清理。" />
          <Input
            testID="cache-path"
            value={cacheUsage()?.path ?? ""}
            readonly
            autoCorrect={false}
            placeholder={cacheLoading() ? "正在读取缓存目录…" : "缓存目录读取失败"}
            accessibilityLabel="缓存目录"
            class={`mx-px mt-2.5 self-stretch rounded-(--radius) border border-input bg-background px-2.5 text-sm text-foreground ${isMobile ? "h-10" : "h-8"}`}
          />

          <Text
            testID="cache-usage"
            role={cacheLoadError() ? "alert" : undefined}
            accessibilityLabel={cacheStatusText()}
            accessibilityLiveRegion="polite"
            class={`mt-0.5 text-sm leading-[21px] ${cacheLoadError() ? "text-destructive" : "text-muted-foreground"}`}
          >
            {cacheStatusText()}
          </Text>

          <View class="mt-2 flex-row flex-wrap gap-2">
            <If when={cacheLoadError()}>
              <SettingsActionButton
                label="重试"
                icon="refresh-cw"
                appearance="compact"
                disabled={cacheBusy()}
                accessibilityLabel="重试读取本地缓存信息"
                testID="cache-retry"
                onPress={retryCache}
              />
            </If>
            <If when={!cacheLoadError()}>
              <SettingsActionButton
                label={cacheAction() === "reveal" ? "正在打开…" : "显示目录"}
                icon="folder-open"
                appearance="compact"
                class={isMobile ? "min-w-[87.2px]" : "w-[87.2px]"}
                disabled={cacheBusy() || cacheLoading() || !cacheUsage()?.path}
                loading={cacheAction() === "reveal"}
                accessibilityLabel="显示图片缓存目录"
                testID="cache-reveal"
                onPress={() => void revealCache()}
              />
              <SettingsActionButton
                label={cacheAction() === "clear" ? "正在清除…" : "清除缓存"}
                icon="trash"
                appearance="compact"
                class={isMobile ? "min-w-[87.2px]" : "w-[87.2px]"}
                disabled={cacheBusy() || cacheLoading() || !cacheUsage()}
                loading={cacheAction() === "clear"}
                accessibilityLabel="清除图片缓存"
                testID="cache-clear"
                onPress={() => void clearCache()}
              />
            </If>
          </View>

        </View>
      </SettingsSectionFrame>
    </>
  );
}
