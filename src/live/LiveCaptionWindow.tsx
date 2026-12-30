import { effect, List, signal, Text, View, type ListRef } from "nsh";
import { AlertDialog } from "nsh/base";
import { currentWindow, Window } from "nsh/desktop";
import { hasWindowBackdrop, windowBackdrop } from "../settings/windowBackdrop";
import { Button, EmptyState, Icon, WindowTitleBar } from "../ui";
import { captionTranscript, clearCaptionTranscript } from "./liveCaptionTranscript";

function transcriptTime(at: number) {
  const time = new Date(at);
  return [time.getHours(), time.getMinutes(), time.getSeconds()]
    .map((value) => String(value).padStart(2, "0")).join(":");
}

export function openLiveCaptionWindow() {
  return Window.open(LiveCaptionWindow, {
    id: "live-captions",
    title: "语音字幕",
    parent: "main",
    backdrop: windowBackdrop(),
    defaultSize: { width: 640, height: 520 },
    minSize: { width: 400, height: 300 },
    titleBar: { style: "hidden", height: 36 },
    restoreBounds: true,
  });
}

function LiveCaptionWindow() {
  const hostWindow = currentWindow();
  effect(() => hostWindow.set({ backdrop: windowBackdrop() }));
  const following = signal(true);
  const clearing = signal(false);
  let list: ListRef | undefined;

  async function clear() {
    if (clearing()) return;
    clearing.set(true);
    try {
      const result = await AlertDialog.show({
        title: "清空转录？",
        description: "本次运行的字幕记录会被清除，正在进行的识别将继续。",
        closeOnEscape: true,
        actions: [
          { id: "cancel", label: "取消", role: "cancel" },
          { id: "clear", label: "清空转录", role: "destructive" },
        ],
      });
      if (result.action === "clear") clearCaptionTranscript();
    } finally {
      clearing.set(false);
    }
  }

  return (
    <View class={`min-h-0 flex-1 ${hasWindowBackdrop() ? "bg-background/20" : "bg-background"}`}>
      <WindowTitleBar accessibilityLabel="字幕窗口标题栏">
        <Text class="min-w-0 flex-1 truncate px-3 text-sm font-medium text-foreground">语音字幕</Text>
      </WindowTitleBar>
      <View class="flex-row items-center gap-3 border-b border-border px-4 py-3">
        <Icon name="captions" size={20} />
        <View class="min-w-0 flex-1 gap-1">
          <Text class="truncate text-sm font-medium text-foreground">{captionTranscript.sourceTitle()}</Text>
          <Text accessibilityLiveRegion="polite" class="text-xs text-muted-foreground">
            {captionTranscript.notice() ?? (captionTranscript.active() ? "正在识别" : "字幕已关闭")}
          </Text>
        </View>
        <Button label="清空转录…" size="sm" disabled={clearing() || captionTranscript.entries().length === 0}
          testID="caption-transcript-clear" onPress={() => void clear()} />
      </View>
      <List
        ref={(node) => { list = node; }}
        testID="caption-transcript-list"
        accessibilityLabel="字幕转录记录"
        each={captionTranscript.entries()}
        keyExtractor={(entry) => String(entry.id)}
        estimatedItemSize={80}
        initialScrollAtEnd
        maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 28, animated: false }}
        onScroll={({ contentSize, offset, size }) => following.set(contentSize.height - offset.y - size.height <= 28)}
        class="min-h-0 flex-1"
        contentClass="gap-3 p-4"
        empty={<EmptyState icon="captions" title="还没有字幕" description="在播放器中开启本地字幕后，定稿会保留在这里。" />}
      >
        {(entry) => (
          <View class="gap-1" selectable={entry().kind === "caption"}>
            <If when={entry().kind === "source"} else={
              <>
                <Text class="text-xs tabular-nums text-muted-foreground">
                  {transcriptTime(entry().at)}{entry().speakerId === null ? "" : `  说话人 ${entry().speakerId}`}
                </Text>
                <Text class="font-medium text-foreground" style={{ fontSize: captionTranscript.fontSize(), lineHeight: captionTranscript.fontSize() * 1.625 }}>{entry().text}</Text>
                <If when={entry().translation}>
                  {(translation) => <Text testID={`caption-transcript-translation-${entry().id}`} class="text-muted-foreground" style={{ fontSize: captionTranscript.fontSize(), lineHeight: captionTranscript.fontSize() * 1.625 }}>{translation()}</Text>}
                </If>
              </>
            }>
              <View class="flex-row items-center gap-2 py-2">
                <View class="h-px flex-1 bg-border" />
                <Text class="text-xs text-muted-foreground">{entry().text}</Text>
                <View class="h-px flex-1 bg-border" />
              </View>
            </If>
          </View>
        )}
      </List>
      <If when={captionTranscript.partial()}>
        {(partial) => <Text testID="caption-transcript-partial" class="border-t border-border px-4 py-3 text-muted-foreground" style={{ fontSize: captionTranscript.fontSize(), numberOfLines: 3 }}>{partial()}</Text>}
      </If>
      <View class="flex-row items-center justify-end gap-2 border-t border-border px-4 py-2">
        <Button label="回到最新" size="sm" disabled={following()} testID="caption-transcript-latest" onPress={() => {
          following.set(true);
          list?.scrollToEnd({ animated: false });
        }} />
        <Button label="关闭窗口" size="sm" onPress={() => hostWindow.close()} />
      </View>
    </View>
  );
}
