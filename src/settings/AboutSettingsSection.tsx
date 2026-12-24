import { appInfo, openUrl, platform, Scroll, signal, Text, View } from "nsh";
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
import { applyReadyUpdate, checkUpdates, downloadFoundUpdate, updateCandidate, updateError, updateProgress, updateStatus } from "../updates/updateSession";

export function AboutSettingsSection(props: {
  onDialogOpenChange?: (open: boolean) => void;
} = {}) {
  const version = appInfo().version;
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

  const busy = () => updateStatus() === "checking" || updateStatus() === "downloading";
  const isAndroidInstall = () => platform.os === "android";
  const label = () => {
    const current = updateStatus();
    const found = updateCandidate();
    if (current === "checking") return "正在检查";
    if (current === "downloading") return `正在下载${updateProgress() === null ? "" : ` ${updateProgress()}%`}`;
    if (current === "ready" && found) {
      if (found.kind === "package") return platform.os === "android" || platform.os === "ios" ? "下次启动生效" : "重启启用更新";
      return isAndroidInstall() ? "安装更新" : "重启安装";
    }
    if (current === "available" && found) {
      if (found.kind === "app" && found.update.canInstall) return "下载并安装";
      return "下载更新";
    }
    return "检查更新";
  };
  const statusText = () => {
    const current = updateStatus();
    const found = updateCandidate();
    if (!found) return current === "error" ? "检查更新失败" : current === "checking" ? "正在检查更新" : undefined;
    if (current === "checking") return "正在检查更新";
    if (current === "downloading") return "正在下载更新";
    if (current === "ready") {
      if (found.kind === "package") return "界面更新已准备好，重启后生效";
      return isAndroidInstall() ? "安装包已下载，点击调起系统安装器" : "新版本已下载，重启后安装";
    }
    if (current === "available") return found.kind === "package" ? `发现 OTA 更新 ${found.update.version}` : `发现新版本 ${found.update.version}`;
    return undefined;
  };

  async function handleUpdatePress() {
    if (busy()) return;
    const current = updateStatus();
    if (current === "idle" || current === "error") {
      const result = await checkUpdates();
      if (result === "none") notifyUpdate({ kind: "success", text: "当前已是最新版本" });
      else if (result === "error") notifyUpdate({ kind: "error", text: updateError() ?? "检查更新失败，请稍后重试", retry: handleUpdatePress, retryLabel: "重新检查更新" });
      else notifyUpdate({ kind: "success", text: `发现新版本 ${updateCandidate()?.update.version}` });
      return;
    }
    if (current === "available") {
      const result = await downloadFoundUpdate();
      if (result === "opened") notifyUpdate({ kind: "success", text: "已打开更新下载页面" });
      else if (result === "downloaded") {
        const found = updateCandidate();
        const text = found?.kind === "app" && isAndroidInstall()
          ? "安装包已下载，可点击安装更新"
          : "更新已下载，准备好后可重启安装";
        notifyUpdate({ kind: "success", text });
      }
      else if (result === "error") notifyUpdate({ kind: "error", text: updateError() ?? "下载更新失败，请稍后重试", retry: handleUpdatePress, retryLabel: "重新下载" });
      return;
    }
    if (current === "ready") {
      const result = await applyReadyUpdate();
      if (result === "deferred") notifyUpdate({ kind: "success", text: "OTA 更新会在下次启动应用时生效" });
      else if (result === "error") notifyUpdate({ kind: "error", text: updateError() ?? "安装更新失败，请稍后重试" });
    }
  }

  return (
    <>
      <SettingsSectionFrame title="关于 rLiveN" testID="about-settings">
        <SettingsRow
          testID="about-version-row"
          title="当前版本"
          status={statusText()}
          wrap
          control={
            <View class="flex-row items-center gap-2">
              <Badge label={version ? `v${version}` : "开发版本"} tone="secondary" pill testID="about-version" />
              <SettingsActionButton
                testID="about-update"
                label={label()}
                icon={busy() || !updateCandidate() || updateStatus() === "ready" ? "refresh-cw" : "download"}
                appearance="compact"
                accessibilityHint={updateCandidate() ? `新版本 ${updateCandidate()!.update.version}` : undefined}
                loading={busy()}
                disabled={busy()}
                onPress={() => void handleUpdatePress()}
              />
            </View>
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
