import { Scroll, signal, Text, View } from "nsh";
import { Button, Dialog } from "../ui";
import { MarkdownNotice } from "../ui/ReadingDocument";
import {
  applyReadyUpdate,
  downloadFoundUpdate,
  isUpdateNoticeSkipped,
  skipUpdateNotice,
  updateCandidate,
  updateError,
  updateProgress,
  updateStatus,
} from "./updateSession";

export function UpdateDialog(props: { open: boolean; onClose: () => void; recordingActive: () => boolean }) {
  const pending = signal<"skip" | "restart" | null>(null);
  const skipError = signal(false);
  const status = () => updateStatus();
  const available = () => status() === "available";
  const downloading = () => status() === "downloading";
  const ready = () => status() === "ready";
  const restartBlocked = () => ready() && props.recordingActive();
  const isPackage = () => updateCandidate()?.kind === "package";
  const canInstall = () => {
    const found = updateCandidate();
    return found?.kind === "app" && found.update.canInstall;
  };
  const title = () => isPackage() ? "发现界面更新" : "发现新版本";
  const notes = () => updateCandidate()?.update.notes?.trim();
  const action = () => {
    if (pending() === "restart") return "正在重启";
    if (downloading()) return "正在下载";
    if (ready()) return isPackage() ? "重启启用更新" : "重启安装";
    return isPackage() || canInstall() ? "下载更新" : "在浏览器中下载";
  };
  const description = () => {
    if (downloading()) {
      const progress = updateProgress();
      return progress === null ? "正在下载更新…" : `正在下载更新 ${progress}%`;
    }
    if (restartBlocked()) return "更新已下载。请先结束录制，再重启。";
    if (ready()) return isPackage() ? "界面更新已下载，重启后生效。" : "新版本已下载，重启后安装。";
    return `可更新至 ${updateCandidate()?.update.version ?? ""}。`;
  };
  const error = () => skipError() ? "无法保存提示设置，请重试。" : updateError();

  function close() {
    skipError.set(false);
    props.onClose();
  }

  async function skip() {
    if (pending() || !available()) return;
    pending.set("skip");
    skipError.set(false);
    try {
      await skipUpdateNotice();
      close();
    } catch {
      skipError.set(true);
    } finally {
      pending.set(null);
    }
  }

  async function update() {
    if (pending()) return;
    skipError.set(false);
    if (available()) {
      if (await downloadFoundUpdate() === "opened") close();
    } else if (ready() && !restartBlocked()) {
      pending.set("restart");
      try {
        await applyReadyUpdate();
      } finally {
        pending.set(null);
      }
    }
  }

  return (
    <Dialog
      open={props.open && updateCandidate() !== null}
      testID="update-dialog"
      accessibilityLabel={title()}
      closeOnBackdropPress={false}
      closeOnEscape={!pending()}
      class={`m-auto max-h-[90%] max-w-full overflow-hidden rounded-2xl ${notes() ? "w-[512px]" : "w-[416px]"}`}
      onOpenChange={({ open }) => { if (!open) close(); }}
    >
      <View class="gap-2 p-4">
        <Text role="header" accessibilityLevel={2} class="text-base font-medium leading-6 text-foreground">
          {title()}
        </Text>
        <Text testID="update-dialog-status" accessibilityLiveRegion="polite" class="text-sm leading-5 text-muted-foreground">
          {description()}
        </Text>
        <If when={error()}>
          <Text role="alert" accessibilityLiveRegion="polite" class="text-sm leading-5 text-destructive">
            {error()}
          </Text>
        </If>
      </View>
      <If when={notes()}>
        {(markdown) => (
          <View class="min-h-0 shrink gap-2 border-t border-border p-4">
            <Text role="header" accessibilityLevel={3} class="text-sm font-medium leading-5 text-foreground">
              更新公告
            </Text>
            <Scroll testID="update-notes" accessibilityLabel="更新公告" class="max-h-64 min-h-0 shrink" contentClass="pr-3">
              <MarkdownNotice markdown={markdown()} />
            </Scroll>
          </View>
        )}
      </If>
      <View class="shrink-0 flex-row flex-wrap justify-end gap-2 border-t border-border bg-muted/50 p-4">
        <Button label="稍后" size="sm" disabled={pending() !== null} onPress={close} />
        <If when={available() && !isUpdateNoticeSkipped()}>
          <Button label="此版本不再提示" size="sm" loading={pending() === "skip"} onPress={() => void skip()} />
        </If>
        <Button
          label={action()}
          variant="primary"
          size="sm"
          loading={downloading() || pending() === "restart"}
          disabled={pending() === "skip" || restartBlocked() || (!available() && !ready())}
          onPress={() => void update()}
        />
      </View>
    </Dialog>
  );
}
