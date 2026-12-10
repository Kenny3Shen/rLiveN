import { cleanup, signal, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import { Recording } from "rlive-native";
import { Button, IconButton } from "../ui";
import { type RecordingController, type RecordingTarget, recordingMessage } from "./recordingController";

export function RecordingButton(props: {
  controller: RecordingController;
  target: RecordingTarget | null;
  testID: string;
  onDialogOpenChange: (open: boolean) => void;
}) {
  const selection = signal<RecordingTarget | null>(null);
  const includeDanmaku = signal(true);
  const loading = signal(false);
  const active = () => props.target ? props.controller.activeFor(props.target) : undefined;
  const busy = () => loading() || Boolean(props.target && props.controller.busy(props.target));
  const label = () => active() ? "停止录制并保存" : busy() ? "正在开始录制" : "开始录制";
  cleanup(() => props.onDialogOpenChange(false));

  function dismiss() {
    selection.set(null);
    props.onDialogOpenChange(false);
  }

  async function press() {
    const item = active();
    if (item) {
      void props.controller.stop(item);
      return;
    }
    const target = props.target;
    if (!target || busy()) return;
    loading.set(true);
    try {
      if (target.kind === "live") includeDanmaku.set(await Recording.defaultIncludeDanmaku());
      if (props.target?.kind !== target.kind) return;
      if (target.kind === "live" && props.target.kind === "live" && (
        props.target.room.siteId !== target.room.siteId || props.target.room.roomId !== target.room.roomId
      )) return;
      selection.set(target);
      props.onDialogOpenChange(true);
    } catch (error) {
      props.controller.notify(`无法读取录制设置：${recordingMessage(error)}`, true);
    } finally {
      loading.set(false);
    }
  }

  async function confirm() {
    const target = selection();
    if (!target) return;
    dismiss();
    try {
      const saved = await props.controller.start(target, target.kind === "live" && includeDanmaku());
      if (saved) props.controller.notify(`正在录制「${saved.title}」`);
    } catch (error) {
      props.controller.notify(`开始录制失败：${recordingMessage(error)}`, true);
    }
  }

  return (
    <>
      <IconButton
        icon={active() ? "square" : "circle-dot"}
        label={label()}
        size="media"
        tone="media"
        selected={Boolean(active())}
        placement="bottom"
        disabled={!props.target || busy()}
        testID={props.testID}
        onPress={() => void press()}
      />
      <Dialog
        open={selection() !== null}
        accessibilityLabel="开始录制"
        testID={`${props.testID}-dialog`}
        animation="none"
        backdropClass="bg-overlay backdrop-blur-xs"
        class="absolute left-1/2 top-1/2 w-[416px] max-w-full -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[16.8px] border border-border bg-popover shadow-lg"
        closeOnEscape
        onOpenChange={({ open }) => { if (!open) dismiss(); }}
      >
        <View class="gap-3 p-4">
          <Text role="header" accessibilityLevel={2} class="text-base font-semibold text-foreground">开始录制</Text>
          <Text class="text-sm leading-5 text-muted-foreground">切换页面后仍会继续录制，可在「关注 → 录制」停止。</Text>
          <If when={selection()?.kind === "live"}>
            <Button
              label="包含弹幕"
              variant={includeDanmaku() ? "primary" : "secondary"}
              size="sm"
              selected={includeDanmaku()}
              class="self-start"
              testID={`${props.testID}-danmaku`}
              onPress={() => includeDanmaku.update((value) => !value)}
            />
          </If>
        </View>
        <View class="flex-row justify-end gap-2 border-t border-border bg-muted/50 p-4">
          <Button label="取消" size="sm" onPress={dismiss} />
          <Button label="开始录制" size="sm" variant="primary" testID={`${props.testID}-start`} onPress={() => void confirm()} />
        </View>
      </Dialog>
    </>
  );
}
