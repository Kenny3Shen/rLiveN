import { cleanup, Clipboard, List, reduceMotion, resource, signal, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import { Button, EmptyState, IconButton } from "../ui";
import { isHistoryDatabaseMissingError, LIVE_SITE_LABELS } from "./liveModel";
import type { DanmakuFavoritesApi, LiveSiteId } from "./types";

export function LiveDanmakuFavoritesDialog(props: {
  api: DanmakuFavoritesApi;
  siteId: LiveSiteId;
  onClose: () => void;
}) {
  const items = resource(() => props.siteId, (siteId) => props.api.list(siteId));
  const removing = signal(false);
  const feedback = signal<{ message: string; failed?: boolean } | null>(null);
  const title = () => `${LIVE_SITE_LABELS[props.siteId]}弹幕收藏`;
  let disposed = false;
  cleanup(() => { disposed = true; });

  async function copy(content: string) {
    try {
      const result = await Clipboard.writeText(content);
      if (disposed) return;
      if (result === "written") feedback.set({ message: "弹幕已复制" });
      else if (result === "requested") feedback.set({ message: "复制请求已发送，请确认剪贴板内容" });
      else feedback.set({ message: "复制弹幕失败，请重试。", failed: true });
    } catch {
      if (!disposed) feedback.set({ message: "复制弹幕失败，请重试。", failed: true });
    }
  }

  async function remove(content: string) {
    if (removing()) return;
    removing.set(true);
    feedback.set(null);
    try {
      await props.api.remove(props.siteId, content);
      if (disposed) return;
      items.mutate((items() ?? []).filter((item) => item.content !== content));
      feedback.set({ message: "已移除收藏" });
    } catch {
      if (!disposed) feedback.set({ message: "收藏未移除，请重试。", failed: true });
    } finally {
      if (!disposed) removing.set(false);
    }
  }

  return (
    <Dialog testID="live-danmaku-favorites" accessibilityLabel={title()}
      animation={reduceMotion() ? "none" : "fade"} backdropClass="bg-overlay"
      class="h-[400px] w-128 max-h-[85%] max-w-[90%] rounded-xl border border-border bg-popover p-4 shadow-lg"
      onOpenChange={({ open }) => { if (!open) props.onClose(); }}>
      <View class="min-h-0 flex-1 gap-3">
        <View class="h-7 shrink-0 flex-row items-center justify-between gap-2">
          <Text role="header" class="text-base font-medium leading-6 text-popover-foreground">{title()}</Text>
          <IconButton icon="x" label="关闭" size="iconSm" class="size-7 rounded-[9.6px]"
            testID="live-danmaku-favorites-close" onPress={props.onClose} />
        </View>
        <If when={items.loading()}>
          <EmptyState title="正在读取收藏" />
        </If>
        <If when={items.state() === "errored"}>
          <EmptyState title="无法读取收藏"
            description={isHistoryDatabaseMissingError(items.error()) ? "请先在历史页创建本机数据库。" : undefined}
            action={<Button label="重试" size="sm" onPress={items.refetch} />} />
        </If>
        <If when={items.state() === "ready" && !items()?.length}>
          <EmptyState title="暂无收藏弹幕" icon="star" testID="live-danmaku-favorites-empty" />
        </If>
        <If when={items.state() === "ready" && (items()?.length ?? 0) > 0}>
          <List testID="live-danmaku-favorites-list" accessibilityLabel="收藏弹幕"
            each={items() ?? []} keyExtractor={(item) => item.content} estimatedItemSize={40}
            class="min-h-0 flex-1 overflow-hidden rounded-(--radius) border border-border-subtle">
            {(item) => (
              <View testID="live-danmaku-favorite-row" role="group" accessibilityLabel={item().content}
                class="h-10 flex-row items-center gap-2 border-b border-border-subtle px-2">
                <Text testID="live-danmaku-favorite-text" class="min-w-0 flex-1 truncate text-sm leading-5 text-popover-foreground">
                  {item().content}
                </Text>
                <IconButton icon="copy" label="复制收藏弹幕" placement="left" size="iconSm" class="size-7"
                  testID="live-danmaku-favorite-copy" onPress={() => void copy(item().content)} />
                <IconButton icon="trash" label="移除收藏" placement="left" size="iconSm" class="size-7"
                  testID="live-danmaku-favorite-remove" disabled={removing()}
                  onPress={() => void remove(item().content)} />
              </View>
            )}
          </List>
        </If>
        <If when={feedback()}>
          {(result) => <Text testID="live-danmaku-favorites-feedback" accessibilityLiveRegion="polite"
            role={result().failed ? "alert" : undefined}
            class={`shrink-0 text-sm ${result().failed ? "text-destructive" : "text-muted-foreground"}`}>
            {result().message}
          </Text>}
        </If>
      </View>
    </Dialog>
  );
}
