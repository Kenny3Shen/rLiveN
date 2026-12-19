import { cleanup, Clipboard, computed, signal, Text, View } from "nsh";
import { currentWindow } from "nsh/desktop";
import { AppDiagnostics, type LogSnapshot } from "rlive-native";
import { formatByteSize } from "../shared/formatByteSize";
import { Button, Dialog, Icon, RefreshList } from "../ui";
import { SettingsActionButton } from "./SettingsActionButton";
import { isMobile } from "../shell/device";

const tabLabels = { current: "当前日志", previous: "上一份日志" } as const;
type LogTab = keyof typeof tabLabels;

const actionErrors = {
  refresh: "无法读取日志，请重试。",
  copy: "无法复制日志，请重试。",
  reveal: "无法显示日志目录。",
  clear: "无法清空日志，请重试。",
} as const;
type LogAction = keyof typeof actionErrors;

export function AppLogDrawer(props: { onClose: () => void }) {
  const window = currentWindow();
  const snapshot = signal<LogSnapshot | null>(null);
  const tab = signal<LogTab>("current");
  const pending = signal<LogAction | null>(null);
  const feedback = signal<{ message: string; error?: boolean } | null>(null);
  const copied = signal(false);
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  cleanup(() => {
    disposed = true;
    clearTimeout(copyTimer);
  });

  const active = () => snapshot()?.[tab()];
  const text = computed(() => active()?.text.trimEnd() ?? "");
  const lines = computed(() => text() ? text().split("\n") : []);
  const emptyText = () => {
    if (!snapshot()) return pending() ? "正在读取日志…" : "下拉或按 F5 重试。";
    return active()?.exists
      ? "日志文件为空，说明运行期间没有记录到警告或错误。"
      : "还没有日志文件，说明运行期间没有记录到警告或错误。";
  };

  function resetCopied() {
    clearTimeout(copyTimer);
    copied.set(false);
  }

  async function run(action: LogAction) {
    if (pending()) return;
    pending.set(action);
    feedback.set(null);
    resetCopied();
    try {
      if (action === "copy") {
        if (await Clipboard.writeText(text()) === "failed") throw new Error(actionErrors.copy);
        if (!disposed) {
          copied.set(true);
          copyTimer = setTimeout(resetCopied, 2_000);
        }
      } else if (action === "reveal") {
        await AppDiagnostics.reveal();
      } else {
        const next = await (action === "clear" ? AppDiagnostics.clear() : AppDiagnostics.snapshot());
        if (disposed) return;
        snapshot.set(next);
        if (!next.previous.exists || action === "clear") tab.set("current");
        if (action === "clear") feedback.set({ message: "已清空日志。" });
      }
    } catch {
      if (!disposed) feedback.set({ message: actionErrors[action], error: true });
    } finally {
      if (!disposed) pending.set(null);
    }
  }

  void run("refresh");

  return (
    <Dialog
      testID="app-log-drawer"
      accessibilityLabel="运行日志"
      backdropClass="bg-transparent"
      class={isMobile
        ? "absolute inset-0 h-full w-full overflow-hidden border border-border bg-popover"
        : "absolute inset-y-0 right-0 w-[768px] max-w-[90%] overflow-hidden rounded-l-[21.6px] border border-border bg-popover shadow-lg"}
      onOpenChange={({ open }) => { if (!open) props.onClose(); }}
    >
      <View
        class="h-full min-h-0 flex-col gap-3 p-4"
        style={isMobile ? {
          paddingTop: "calc(env(safe-area-inset-top) + 16px)",
          paddingBottom: "calc(env(safe-area-inset-bottom) + 16px)",
        } : undefined}
      >
        <View class={`${isMobile ? "min-h-12" : "h-7"} shrink-0 flex-row items-center justify-between gap-2`} style={{ paddingRight: window.titleBar().right }}>
          <Text testID="app-log-title" role="header" class="text-base font-medium leading-6 text-popover-foreground">运行日志</Text>
          <Button
            testID="app-log-close"
            variant="ghost"
            size="iconSm"
            class={`${isMobile ? "size-12" : "size-7"} rounded-[9.6px]`}
            accessibilityLabel="关闭"
            onPress={props.onClose}
          >
            <Icon name="chevron-right" size={isMobile ? 20 : 16} tone="foreground" />
          </Button>
        </View>
        <Text testID="app-log-directory" class="shrink-0 text-sm leading-5 text-muted-foreground">
          {snapshot()?.directory ?? (pending() ? "正在读取日志目录…" : "日志目录不可用")}
        </Text>
        <If when={snapshot()?.previous.exists}>
          <View role="group" accessibilityLabel="选择要查看的日志文件" class="shrink-0 flex-row flex-wrap gap-1">
            <Each of={Object.keys(tabLabels) as LogTab[]} key={(item) => item}>
              {(item) => (
                <Button
                  size="compact"
                  class="rounded-[9.6px] bg-background selected:bg-muted"
                  accessibilityLabel={tabLabels[item()]}
                  testID={`app-log-tab-${item()}`}
                  selected={tab() === item()}
                  onPress={() => { resetCopied(); tab.set(item()); }}
                >
                  <Text class={`${isMobile ? "text-base" : "text-[12.8px] leading-[19.2px]"} font-medium text-foreground`}>{tabLabels[item()]}</Text>
                </Button>
              )}
            </Each>
          </View>
        </If>
        <View
          testID="app-log-content"
          role="group"
          accessibilityLabel="日志内容"
          class="min-h-0 flex-1 overflow-hidden rounded-[9.6px] border border-border bg-muted/40"
        >
          <RefreshList
            each={lines()} estimatedItemSize={19.5} class="min-h-0 flex-1" contentClass="p-3"
            refreshDisabled={pending() !== null}
            refreshing={pending() === "refresh" && !!snapshot()}
            onRefresh={() => void run("refresh")}
            empty={<Text testID="app-log-empty" class="text-sm leading-5 text-muted-foreground">{emptyText()}</Text>}
          >
            {(line) => <Text class="font-mono text-xs leading-[19.5px] text-popover-foreground">{line()}</Text>}
          </RefreshList>
        </View>
        <If when={active()?.truncated ? active() : null}>
          {(file) => (
            <Text accessibilityLiveRegion="polite" class="shrink-0 text-sm leading-5 text-muted-foreground">
              {`文件较大（${formatByteSize(file().sizeBytes)}），这里只显示末尾部分。完整内容请打开日志目录查看。`}
            </Text>
          )}
        </If>
        <If when={feedback()}>
          {(result) => (
            <Text
              testID="app-log-feedback"
              role={result().error ? "alert" : undefined}
              accessibilityLiveRegion="polite"
              class={`shrink-0 text-sm leading-5 ${result().error ? "text-destructive" : "text-muted-foreground"}`}
            >
              {result().message}
            </Text>
          )}
        </If>
        <View class="shrink-0 flex-row flex-wrap gap-2">
          <SettingsActionButton
            testID="app-log-copy" label={copied() ? "已复制" : "复制"} icon={copied() ? "clipboard-check" : "clipboard-copy"}
            appearance="compact" class={isMobile ? "min-w-0 flex-1" : copied() ? "w-[74.4px]" : "w-[61.6px]"}
            disabled={!text() || pending() !== null} onPress={() => void run("copy")}
          />
          <SettingsActionButton
            testID="app-log-reveal" label="显示目录" icon="folder-open" appearance="compact" class={isMobile ? "min-w-0 flex-1" : "w-[87.2px]"}
            disabled={!snapshot() || pending() !== null} onPress={() => void run("reveal")}
          />
          <SettingsActionButton
            testID="app-log-clear" label="清空" icon="trash" appearance="compact" class={isMobile ? "min-w-0 flex-1" : "w-[61.6px]"}
            disabled={pending() !== null} onPress={() => void run("clear")}
          />
        </View>
      </View>
    </Dialog>
  );
}
