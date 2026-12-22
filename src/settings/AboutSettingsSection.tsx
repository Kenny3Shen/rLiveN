import { appInfo, openUrl, platform, Scroll, signal, Text, View } from "nsh";
import {
  checkForUpdate as checkNshForUpdate,
  downloadUpdate,
  installAndRestart,
} from "nsh/updater";
import type { AppUpdate } from "nsh/updater";
import { checkForPackage, downloadPackage, restartToPackage } from "nsh/updater";
import {
  DISCLAIMER_PARAGRAPHS,
  DISCLAIMER_SUMMARY,
  PROJECT_HOMEPAGE_URL,
} from "../shared/about";
import { Badge, Button, Dialog, Icon, useFeedback } from "../ui";
import { AppLogDrawer } from "./AppLogDrawer";
import { SettingsActionButton } from "./SettingsActionButton";
import { SettingsLabel, SettingsRow, SettingsSectionFrame } from "./SettingsSectionFrame";
import { isMobile } from "../shell/device";

export function AboutSettingsSection(props: {
  onDialogOpenChange?: (open: boolean) => void;
} = {}) {
  const version = appInfo().version;
  const checking = signal(false);
  const downloading = signal(false);
  const progress = signal<number | null>(null);
  const available = signal<AppUpdate | null>(null);
  const downloaded = signal(false);
  const packageChecking = signal(false);
  const packageDownloading = signal(false);
  const packageReady = signal(false);
  const dialog = signal<"disclaimer" | "logs" | null>(null);
  const notifyProject = useFeedback("about-project");
  const notifyUpdate = useFeedback("about-update");

  function setDialog(next: ReturnType<typeof dialog>) {
    if (dialog() === next) return;
    dialog.set(next);
    props.onDialogOpenChange?.(next !== null);
  }

  async function openProjectPage(url: string) {
    notifyProject(null);
    try {
      const result = await openUrl(url);
      if (!result.opened) notifyProject({ kind: "error", text: "未能打开浏览器，请稍后重试" });
    } catch {
      notifyProject({ kind: "error", text: "未能打开浏览器，请稍后重试" });
    }
  }

  async function checkForUpdate() {
    if (checking() || downloading()) return;

    checking.set(true);
    notifyUpdate(null);
    try {
      const latest = await checkNshForUpdate({ locale: "zh-CN" });
      available.set(latest);
      downloaded.set(false);
      if (latest) notifyUpdate({ kind: "success", text: `发现新版本 ${latest.version}` });
      else notifyUpdate({ kind: "success", text: "当前已是最新版本" });
    } catch (error) {
      notifyUpdate({
        kind: "error",
        text: error instanceof Error && error.message ? error.message : "检查更新失败，请稍后重试",
        retry: checkForUpdate,
        retryLabel: "重新检查更新",
      });
    } finally {
      checking.set(false);
    }
  }

  async function downloadAndInstall() {
    if (downloading()) return;
    if (!available()?.canInstall) {
      const url = available()?.url;
      if (url) await openProjectPage(url);
      return;
    }
    if (downloaded()) {
      try {
        await installAndRestart();
      } catch (error) {
        notifyUpdate({ kind: "error", text: error instanceof Error && error.message ? error.message : "安装更新失败，请稍后重试" });
      }
      return;
    }
    downloading.set(true);
    progress.set(0);
    notifyUpdate(null);
    try {
      await downloadUpdate(({ received, total }) => {
        progress.set(total ? Math.min(100, Math.floor(received * 100 / total)) : null);
      });
      downloaded.set(true);
      notifyUpdate({ kind: "success", text: "更新已下载，准备好后可立即重启安装" });
    } catch (error) {
      notifyUpdate({
        kind: "error",
        text: error instanceof Error && error.message ? error.message : "下载更新失败，请稍后重试",
        retry: downloadAndInstall,
        retryLabel: "重新下载",
      });
    } finally {
      downloading.set(false);
    }
  }

  async function checkAndDownloadPackage() {
    if (packageChecking() || packageDownloading()) return;
    if (packageReady()) {
      if (platform.os === "android" || platform.os === "ios") {
        notifyUpdate({ kind: "success", text: "OTA 更新已准备好，下次启动应用时生效" });
        return;
      }
      try {
        await restartToPackage();
      } catch (error) {
        notifyUpdate({ kind: "error", text: error instanceof Error && error.message ? error.message : "重启应用以启用 OTA 更新失败" });
      }
      return;
    }
    packageChecking.set(true);
    notifyUpdate(null);
    try {
      const latest = await checkForPackage({ locale: "zh-CN" });
      if (!latest) {
        notifyUpdate({ kind: "success", text: "当前没有可用的 OTA 更新" });
        return;
      }
      packageDownloading.set(true);
      await downloadPackage();
      packageReady.set(true);
      notifyUpdate({ kind: "success", text: platform.os === "android" || platform.os === "ios" ? `OTA 更新 ${latest.version} 已准备好，下次启动应用时生效` : `OTA 更新 ${latest.version} 已下载，重启后生效` });
    } catch (error) {
      notifyUpdate({
        kind: "error",
        text: error instanceof Error && error.message ? error.message : "检查或下载 OTA 更新失败，请稍后重试",
        retry: checkAndDownloadPackage,
        retryLabel: "重新检查 OTA 更新",
      });
    } finally {
      packageChecking.set(false);
      packageDownloading.set(false);
    }
  }

  return (
    <>
      <SettingsSectionFrame title="关于 rLiveN" testID="about-settings">
        <SettingsRow
          testID="about-version-row"
          title="当前版本"
          status={available() ? `发现新版本 ${available()!.version}` : undefined}
          wrap
          control={
            <View class="flex-row items-center gap-2">
              <Badge label={version ? `v${version}` : "开发版本"} tone="secondary" pill testID="about-version" />
              <SettingsActionButton
                testID="about-update"
                label={checking() ? "正在检查" : downloading() ? `正在下载${progress() === null ? "" : ` ${progress()}%`}` : available() ? downloaded() ? "重启安装" : platform.os === "android" || !available()!.canInstall ? "下载更新" : "下载并安装" : "检查更新"}
                icon={checking() || downloading() ? "refresh-cw" : available() ? downloaded() ? "refresh-cw" : "download" : "refresh-cw"}
                appearance="compact"
                accessibilityHint={available() ? `新版本 ${available()!.version}` : undefined}
                loading={checking() || downloading()}
                disabled={checking() || downloading()}
                onPress={() => void (available() ? downloadAndInstall() : checkForUpdate())}
              />
            </View>
          }
        />
        <SettingsRow
          title="应用内 OTA 更新"
          status={packageReady() ? "更新已准备好" : "更新界面和逻辑，无需重新安装应用"}
          wrap
          control={
            <SettingsActionButton
              testID="about-ota-update"
              label={packageChecking() ? "正在检查" : packageDownloading() ? "正在下载" : packageReady() ? platform.os === "android" || platform.os === "ios" ? "下次启动生效" : "重启启用更新" : "检查 OTA 更新"}
              icon={packageReady() ? "refresh-cw" : "download"}
              appearance="compact"
              loading={packageChecking() || packageDownloading()}
              disabled={packageChecking() || packageDownloading()}
              onPress={() => void checkAndDownloadPackage()}
            />
          }
        />
        <SettingsRow
          title={<SettingsLabel title="运行日志" hint="只记录失败类型，不含账号凭据、播放地址或弹幕。反馈问题时可复制日志。" />}
          control={
            <SettingsActionButton
              testID="about-log-open"
              label="查看"
              icon="scroll-text"
              accessibilityLabel="查看运行日志"
              onPress={() => setDialog("logs")}
            />
          }
        />
        <SettingsRow
          title="项目主页"
          control={
            <SettingsActionButton
              testID="about-project-homepage"
              label="GitHub"
              icon="external-link"
              accessibilityLabel="在浏览器打开 rLiveN GitHub 项目主页"
              onPress={() => void openProjectPage(PROJECT_HOMEPAGE_URL)}
            />
          }
        />
        <SettingsRow
          title="免责声明"
          control={
            <SettingsActionButton
              testID="about-disclaimer"
              label="查看"
              icon="shield-alert"
              accessibilityLabel="查看完整免责声明"
              onPress={() => setDialog("disclaimer")}
            />
          }
          last
        />
      </SettingsSectionFrame>

      <If when={dialog() === "logs"}>
        <AppLogDrawer onClose={() => setDialog(null)} />
      </If>
      <Dialog
        testID="about-disclaimer-dialog"
        role="alertdialog"
        open={dialog() === "disclaimer"}
        accessibilityLabel="免责声明"
        accessibilityDescription={DISCLAIMER_SUMMARY}
        backdropClass="bg-overlay backdrop-blur-xs"
        class={isMobile
          ? "m-auto h-[448px] flex-col max-h-[90%] w-[352px] max-w-[92%] overflow-hidden rounded-[16.8px] border border-border bg-popover shadow-lg"
          : "absolute left-1/2 top-1/2 flex-col w-96 max-w-full -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[16.8px] border border-border bg-popover shadow-lg"}
        closeOnBackdropPress={false}
        closeOnEscape
        onOpenChange={({ open }) => {
          if (!open) setDialog(null);
        }}
      >
        <Scroll class={isMobile ? "min-h-0 flex-1" : "shrink"} contentClass="gap-4 p-4">
          <View class="flex-row items-start gap-4">
            <View class="size-10 shrink-0 items-center justify-center rounded-[9.6px] bg-muted">
              <Icon name="shield-alert" size={24} tone="foreground" />
            </View>
            <View class="min-w-0 flex-1 gap-1.5">
              <Text role="header" accessibilityLevel={1} class="text-base font-medium leading-6 text-foreground">
                免责声明
              </Text>
              <Text class="text-sm leading-5 text-muted-foreground">{DISCLAIMER_SUMMARY}</Text>
            </View>
          </View>
          <View class="gap-2">
            <Each of={DISCLAIMER_PARAGRAPHS} key={(paragraph) => paragraph}>
              {(paragraph) => (
                <Text class="text-sm leading-5 text-muted-foreground">{paragraph()}</Text>
              )}
            </Each>
          </View>
        </Scroll>
        <View
          class="flex-row justify-end border-t border-border bg-muted/50 p-4"
        >
          <Button
            testID="about-disclaimer-close"
            label="我已了解"
            size="sm"
            class="rounded-(--radius) bg-background px-2.5"
            onPress={() => setDialog(null)}
          />
        </View>
      </Dialog>
    </>
  );
}
