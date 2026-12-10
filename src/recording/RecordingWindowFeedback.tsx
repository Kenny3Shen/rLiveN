import { Text, View } from "nsh";
import { Dialog } from "nsh/base";
import { Button } from "../ui";
import type { RecordingController } from "./recordingController";

export function RecordingWindowFeedback(props: {
  controller: RecordingController;
  exitOpen: boolean;
  closing: boolean;
  onCancelExit: () => void;
  onConfirmExit: () => void;
}) {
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
        open={props.exitOpen}
        role="alertdialog"
        accessibilityLabel="结束录制并退出"
        testID="recording-exit-dialog"
        animation="none"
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
