import { reduceMotion, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import { Button, Icon } from "../ui";
import type { RecordingController } from "./recordingController";

export function RecordingWindowFeedback(props: {
  controller: RecordingController;
  exitOpen: boolean;
  closing: boolean;
  onCancelExit: () => void;
  onConfirmExit: () => void;
}) {
  const leave = props.controller.leaveRequest;
  const leaveItem = props.controller.leaveItem;
  const choice = props.controller.leaveChoice;
  const busy = () => Boolean(choice() || props.controller.pending().has(leaveItem()?.sourceKey ?? ""));
  const pageLabel = () => leave()?.target.kind === "iptv" ? "频道" : "直播间";
  const leaveMessage = () => {
    const subject = leaveItem()?.title || `当前${pageLabel()}`;
    return `「${subject}」正在录制。离开${pageLabel()}前请选择如何处理这次录制。` +
      (leaveItem()?.includeDanmaku ? "继续录制时，弹幕也会在后台持续记录。" : "");
  };
  return (
    <>
      <If when={props.controller.notices()}>
        {(notice) => (
          <View style={{ pointerEvents: "none" }} class="absolute bottom-4 right-4 z-40 max-w-[420px] rounded-xl border border-border bg-popover px-4 py-3 shadow-lg">
            <Text role={notice().error ? "alert" : undefined} accessibilityLiveRegion="polite" class={notice().error ? "text-sm text-destructive" : "text-sm text-foreground"}>
              {notice().text}
            </Text>
          </View>
        )}
      </If>
      <Dialog
        open={leave() !== null}
        role="alertdialog"
        accessibilityLabel="录制仍在进行"
        accessibilityDescription={leaveMessage()}
        testID="recording-leave-dialog"
        animation={reduceMotion() ? "none" : "fade"}
        backdropClass="bg-overlay"
        class="absolute left-1/2 top-1/2 w-80 max-w-full -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl border border-border bg-popover shadow-lg"
        closeOnEscape={!choice()}
        closeOnBackdropPress={false}
        onOpenChange={({ open }) => { if (!open) props.controller.cancelLeave(); }}
      >
        <View class="items-center gap-2 p-4">
          <View class="size-10 items-center justify-center rounded-lg bg-destructive/10">
            <Icon name="circle-dot" size={20} tone="destructive" />
          </View>
          <Text role="header" accessibilityLevel={2} class="text-center text-base font-semibold text-foreground">录制仍在进行</Text>
          <Text class="text-center text-sm leading-5 text-muted-foreground">{leaveMessage()}</Text>
          <If when={props.controller.leaveError()}>
            {(error) => <Text role="alert" class="text-sm text-destructive">{error()}</Text>}
          </If>
        </View>
        <View class="gap-2 border-t border-border bg-muted/50 p-4">
          <View class="flex-row gap-2">
            <Button label={`留在${pageLabel()}`} size="sm" class="flex-1" disabled={choice() !== null} onPress={props.controller.cancelLeave} />
            <Button label={choice() === "continue" ? "正在切换录制" : "继续录制并离开"} size="sm" class="flex-1" disabled={busy() || !leaveItem()} loading={choice() === "continue"} onPress={() => void props.controller.confirmLeave("continue")} />
          </View>
          <View class="flex-row gap-2">
            <Button label={choice() === "stop" ? "正在保存" : "停止录制并离开"} size="sm" class="flex-1" variant="danger" disabled={busy() || !leaveItem()} loading={choice() === "stop"} onPress={() => void props.controller.confirmLeave("stop")} />
            <View class="flex-1" />
          </View>
        </View>
      </Dialog>
      <Dialog
        open={props.exitOpen}
        role="alertdialog"
        accessibilityLabel="结束录制并退出"
        testID="recording-exit-dialog"
        animation={reduceMotion() ? "none" : "fade"}
        backdropClass="bg-overlay"
        class="absolute left-1/2 top-1/2 w-[416px] max-w-full -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl border border-border bg-popover shadow-lg"
        closeOnEscape={!props.closing}
        closeOnBackdropPress={false}
        onOpenChange={({ open }) => { if (!open && !props.closing) props.onCancelExit(); }}
      >
        <View class="gap-2 p-4">
          <Text role="header" accessibilityLevel={2} class="text-base font-semibold text-foreground">仍有录制任务</Text>
          <Text class="text-sm leading-5 text-muted-foreground">退出前会停止所有任务并保存已录制的内容。</Text>
        </View>
        <View class="flex-row justify-end gap-2 border-t border-border bg-muted/50 p-4">
          <Button label="继续录制" size="sm" disabled={props.closing} onPress={props.onCancelExit} />
          <Button label={props.closing ? "正在保存" : "结束录制并退出"} size="sm" variant="danger" loading={props.closing} onPress={props.onConfirmExit} />
        </View>
      </Dialog>
    </>
  );
}
