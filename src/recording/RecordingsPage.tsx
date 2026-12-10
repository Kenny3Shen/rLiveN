import { computed, List, resource, signal, Text, View } from "nsh";
import { Dialog, Tab, Tabs } from "nsh/base";
import { Recording, type NativeRecordingItem } from "rlive-native";
import { formatByteSize } from "../shared/formatByteSize";
import { Badge, Button, EmptyState } from "../ui";
import { type RecordingController, recordingMessage } from "./recordingController";
import { formatRecordingTime } from "./recordingFormat";
import { RecordingPlayback } from "./RecordingPlayback";
import { rememberReplayPosition } from "./replayPosition";

type Scope = "all" | "active" | "saved";
const scopes = [
  { value: "all", label: "全部" },
  { value: "active", label: "录制中" },
  { value: "saved", label: "已录制" },
] as const;

const statusLabels: Record<string, string> = {
  recording: "录制中", completed: "已保存", interrupted: "已中断", failed: "失败",
};

export function RecordingsPage(props: { controller: RecordingController }) {
  const scope = signal<Scope>("all");
  const deleting = signal<NativeRecordingItem | null>(null);
  const playing = signal<NativeRecordingItem | null>(null);
  const busy = signal<string | null>(null);
  const saved = resource(props.controller.revision, () => Recording.list());
  const items = computed(() => {
    const active = props.controller.active();
    if (scope() === "active") return active;
    const completed = (saved() ?? []).filter((item) => item.status !== "recording");
    return scope() === "saved" ? completed : [...active, ...completed];
  });

  async function action(item: NativeRecordingItem, operation: () => Promise<unknown>, success?: string) {
    if (busy()) return;
    busy.set(item.id);
    try {
      await operation();
      if (success) props.controller.notify(success);
    } catch (error) {
      props.controller.notify(recordingMessage(error), true);
    } finally {
      busy.set(null);
    }
  }

  async function remove() {
    const item = deleting();
    if (!item) return;
    await action(item, async () => {
      await Recording.delete(item.id);
      rememberReplayPosition(item.id, 0, 0);
      deleting.set(null);
      void saved.refetch();
    }, "录制已删除");
  }

  return (
    <If when={playing()} else={
    <View testID="recordings-page" class="mx-auto min-h-0 w-full max-w-6xl flex-1 gap-3 px-5 py-3">
      <View class="flex-row items-center justify-between gap-3">
        <Tabs orientation="horizontal" accessibilityLabel="录制范围" class="flex-row gap-1" indicatorClass="bottom-0 h-0.5 rounded-full bg-primary">
          <Each of={scopes} key={(entry) => entry.value}>
            {(entry) => (
              <Tab selected={scope() === entry().value} onPress={() => scope.set(entry().value)} class="h-9 rounded-t-lg px-3 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
                <Text class="text-sm font-medium text-foreground">{entry().label}</Text>
              </Tab>
            )}
          </Each>
        </Tabs>
        <Button label="打开保存位置" size="sm" onPress={() => void Recording.revealStorage().catch((error) => props.controller.notify(recordingMessage(error), true))} />
      </View>
      <If when={saved.state() === "errored" && scope() !== "active"}>
        <View class="flex-row items-center gap-2 rounded-lg border border-border bg-card p-3">
          <Text role="alert" class="min-w-0 flex-1 text-sm text-destructive">{recordingMessage(saved.error())}</Text>
          <Button label="重试" size="sm" onPress={() => void saved.refetch()} />
        </View>
      </If>
      <If when={!items().length && (scope() === "active" || saved.state() === "ready")}>
        <EmptyState title={scope() === "active" ? "当前没有录制中的任务" : "还没有录制"} description="从直播间、关注主播或 IPTV 频道开始录制。" icon="circle-dot" />
      </If>
      <List class="min-h-0 flex-1" contentClass="gap-2" each={items()} keyExtractor={(item) => item.id} estimatedItemSize={72}>
          {(read) => (
            <View testID="recording-row" class="min-h-16 flex-row items-center gap-3 rounded-xl border border-border bg-card px-4 py-2.5">
              <View class="min-w-0 flex-1 gap-1">
                <Text class="truncate text-sm font-medium text-foreground">{read().title}</Text>
                <View class="flex-row flex-wrap items-center gap-2">
                  <Badge label={statusLabels[read().status] ?? "未知状态"} tone={read().status === "recording" ? "primary" : "muted"} />
                  <Text class="text-sm text-muted-foreground">{read().userName || "IPTV"}</Text>
                  <Text class="text-sm tabular-nums text-muted-foreground">{formatRecordingTime(read().durationMs)}</Text>
                  <Text class="text-sm tabular-nums text-muted-foreground">{formatByteSize(read().sizeBytes)}</Text>
                  <If when={read().includeDanmaku}>
                    <Text class="text-sm text-muted-foreground">{read().danmakuCount} 条弹幕</Text>
                  </If>
                </View>
                <If when={read().error}>
                  {(error) => <Text class="text-sm text-destructive">{error()}</Text>}
                </If>
              </View>
              <If when={read().status === "recording"}>
                <Button label="停止并保存" size="sm" testID="recording-stop" disabled={props.controller.pending().has(read().sourceKey)} onPress={() => void props.controller.stop(read())} />
              </If>
              <If when={read().status !== "recording"}>
                <If when={read().sizeBytes > 0}>
                  <Button label="回放" size="sm" testID="recording-play" disabled={busy() !== null} onPress={() => playing.set(read())} />
                  <Button label="定位文件" size="sm" disabled={busy() !== null} onPress={() => void action(read(), () => Recording.reveal(read().id))} />
                </If>
                <If when={read().includeDanmaku && read().danmakuCount > 0}>
                  <Button label="导出 ASS" size="sm" testID="recording-export-ass" disabled={busy() !== null} onPress={() => void action(read(), () => Recording.exportAss(read().id), "ASS 字幕已保存到录制目录")} />
                </If>
                <Button label="删除" variant="danger" size="sm" disabled={busy() !== null} onPress={() => deleting.set(read())} />
              </If>
            </View>
          )}
      </List>
      <Dialog
        open={deleting() !== null}
        role="alertdialog"
        accessibilityLabel="删除录制"
        animation="none"
        backdropClass="bg-overlay"
        class="absolute left-1/2 top-1/2 w-[416px] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl border border-border bg-popover"
        closeOnBackdropPress={false}
        closeOnEscape={!busy()}
        onOpenChange={({ open }) => { if (!open && !busy()) deleting.set(null); }}
      >
        <Text class="p-4 text-sm text-foreground">确定删除「{deleting()?.title}」？媒体和弹幕文件都将删除，无法恢复。</Text>
        <View class="flex-row justify-end gap-2 border-t border-border p-4">
          <Button label="取消" size="sm" disabled={busy() !== null} onPress={() => deleting.set(null)} />
          <Button label="删除录制" size="sm" variant="danger" loading={busy() !== null} onPress={() => void remove()} />
        </View>
      </Dialog>
    </View>
    }>
      {(item) => <RecordingPlayback item={item()} onBack={() => playing.set(null)} />}
    </If>
  );
}
