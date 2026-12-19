import { cleanup, computed, reduceMotion, resource, signal, Text, View } from "nsh";
import { Dialog, Select, Tab, Tabs } from "nsh/base";
import { Recording, type NativeRecordingItem } from "rlive-native";
import { formatByteSize } from "../shared/formatByteSize";
import { LIVE_SITE_IDS, SITE_LABELS } from "../shared/siteId";
import { Badge, Button, CollectionLayout, CollectionOption, EmptyState, Icon, RefreshList, Separator } from "../ui";
import { CollectionRevealItem, createCollectionMotion } from "../ui/CollectionMotion";
import { colorMotion } from "../ui/motion";
import { AssExportDialog } from "./AssExportDialog";
import { type RecordingController, recordingMessage } from "./recordingController";
import { formatRecordingDate, formatRecordingTime, recordingStatusLabel } from "./recordingFormat";
import { RecordingPlayback } from "./RecordingPlayback";
import { rememberReplayPosition } from "./replayPosition";
import { isMobile } from "../shell/device";

type Scope = "all" | "active" | "saved";
const scopes = [
  { value: "all", label: "全部", icon: "cassette-tape" },
  { value: "active", label: "录制中", icon: "circle-dot" },
  { value: "saved", label: "已录制", icon: "inbox" },
] as const;
const platforms = [
  { value: "all", title: "全部平台" },
  ...LIVE_SITE_IDS.map((site) => ({ value: site, title: SITE_LABELS[site] })),
  { value: "iptv", title: "IPTV" },
];

export function RecordingsPage(props: {
  controller: RecordingController;
  onPlayingChange?: (playing: boolean) => void;
}) {
  const scope = signal<Scope>("all");
  const platform = signal("all");
  const group = signal<string | null>(null);
  const deleting = signal<NativeRecordingItem | null>(null);
  const assItem = signal<NativeRecordingItem | null>(null);
  const playing = signal<NativeRecordingItem | null>(null);
  const busy = signal<string | null>(null);
  const saved = resource(props.controller.revision, () => Recording.list());
  const scopedItems = computed(() => {
    const active = props.controller.active();
    const completed = (saved() ?? []).filter((item) => item.status !== "recording");
    const byScope = scope() === "active" ? active : scope() === "saved" ? completed : [...active, ...completed];
    const selectedPlatform = platform();
    return selectedPlatform === "all" ? byScope : byScope.filter((item) => (item.siteId ?? "iptv") === selectedPlatform);
  });
  const groups = computed(() => {
    const rows = new Map<string, { label: string; count: number }>();
    for (const item of scopedItems()) {
      const existing = rows.get(item.sourceKey);
      if (existing) existing.count += 1;
      else rows.set(item.sourceKey, { label: item.userName || item.title || "未命名频道", count: 1 });
    }
    return [...rows].map(([key, entry]) => ({ key, ...entry }));
  });
  const selectedGroup = computed(() => groups().some((entry) => entry.key === group()) ? group() : null);
  const items = computed(() => selectedGroup() === null
    ? scopedItems()
    : scopedItems().filter((item) => item.sourceKey === selectedGroup()),
  );
  const reveal = createCollectionMotion();

  cleanup(() => props.onPlayingChange?.(false));

  function changePlayback(item: NativeRecordingItem | null) {
    playing.set(item);
    props.onPlayingChange?.(item !== null);
  }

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
    <>
    <If when={playing()} else={
    <View testID="recordings-page" class="relative min-h-0 flex-1">
      <CollectionLayout
        sidebarLabel="录制筛选"
        filterSummary={isMobile ? [
          platform() !== "all" && platforms.find((entry) => entry.value === platform())?.title,
          scope() !== "all" && scopes.find((entry) => entry.value === scope())?.label,
          groups().find((entry) => entry.key === selectedGroup())?.label,
        ].filter(Boolean).join("、") : undefined}
        sidebar={<>
          <Select
            items={platforms}
            value={platform()}
            onChange={({ value }) => {
              if (value === null) return;
              platform.set(value);
              group.set(null);
            }}
            accessibilityLabel="按平台筛选录制"
            popupClass="min-w-40 rounded-(--radius) border border-border bg-popover p-1 shadow-lg"
            itemClass="rounded-md px-2.5 py-2 text-sm text-popover-foreground hover:bg-muted focus:bg-muted selected:bg-muted"
            trigger={
              <View class={`w-full flex-row items-center gap-1.5 rounded-[9.6px] border border-input px-2.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring ${isMobile ? "h-12" : "h-7"}`}>
                <Icon name="list-filter" size={16} tone="foreground" />
                <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{platforms.find((entry) => entry.value === platform())?.title}</Text>
                <Icon name="chevron-down" size={14} />
              </View>
            }
          />
          <Separator class="my-1" />
          <Text class="mb-1 px-2 text-sm text-muted-foreground">范围</Text>
          <Tabs orientation="vertical" accessibilityLabel="录制范围" class="gap-1" indicatorClass="inset-x-0 rounded-lg bg-secondary">
            <Each of={scopes} key={(entry) => entry.value}>
              {(entry) => (
                <Tab selected={scope() === entry().value} onPress={() => { scope.set(entry().value); group.set(null); }} class={`group ${isMobile ? "min-h-12" : "h-9"} flex-row items-center gap-2 rounded-lg px-2.5 hover:bg-muted/60 active:bg-muted focus-visible:ring-2 focus-visible:ring-ring ${colorMotion}`}>
                  <Icon name={entry().icon} size={16} tone={scope() === entry().value ? "foreground" : "muted"} />
                  <Text class="text-sm font-medium text-muted-foreground group-selected:text-foreground">{entry().label}</Text>
                </Tab>
              )}
            </Each>
          </Tabs>
          <Separator class="my-1" />
          <View class="mb-1 flex-row items-center justify-between px-2">
            <Text class="text-sm text-muted-foreground">用户</Text>
            <Text class="text-xs tabular-nums text-muted-foreground">{groups().length}</Text>
          </View>
          <Each of={groups()} key={(entry) => entry.key}>
            {(entry) => <CollectionOption label={entry().label} count={entry().count} icon="user-round" selected={selectedGroup() === entry().key} onPress={() => group.set(selectedGroup() === entry().key ? null : entry().key)} />}
          </Each>
          <If when={!isMobile}>
            <Button label="打开保存位置" size="compact" variant="ghost" class="justify-start" onPress={() => void Recording.revealStorage().catch((error) => props.controller.notify(recordingMessage(error), true))} />
          </If>
        </>}
      >
      <If when={saved.state() === "errored" && scope() !== "active"}>
        <View class="flex-row items-center gap-2 rounded-lg border border-border bg-card p-3">
          <Text role="alert" class="min-w-0 flex-1 text-sm text-destructive">{recordingMessage(saved.error())}</Text>
          <Button label="重试" size="sm" onPress={() => void saved.refetch()} />
        </View>
      </If>
      <RefreshList
        class="min-h-0 flex-1"
        contentClass="gap-3 px-px pt-px pb-px"
        each={items()}
        keyExtractor={(item) => item.id}
        estimatedItemSize={isMobile ? 148 : 92}
        refreshing={saved.state() === "refreshing"}
        refreshDisabled={saved.loading()}
        onRefresh={() => void saved.refetch()}
        empty={() => (
          <If when={scope() === "active" || saved.state() === "ready" || saved.state() === "refreshing"}>
            <EmptyState
              collection
              class="rounded-[16.8px] border border-dashed border-border"
              title={platform() !== "all" ? "没有符合条件的录制" : scope() === "active" ? "当前没有录制中的任务" : "还没有本地录制"}
              description={platform() !== "all" ? "试试切换平台或录制范围。" : "在直播间或 IPTV 播放页点击录制按钮开始。"}
              icon="cassette-tape"
            />
          </If>
        )}
      >
          {(read, index) => (
            <CollectionRevealItem reveal={reveal} index={index}>
            <View testID="recording-row" class={`min-h-[92px] gap-3 rounded-[16.8px] bg-card p-3 ring-1 ring-border-subtle ${isMobile ? "flex-col items-stretch" : "flex-row items-center"}`}>
              <View class={`min-w-0 flex-row items-center gap-3 ${isMobile ? "w-full" : "flex-1"}`}>
                <View class="relative h-14 w-[98px] shrink-0 items-center justify-center rounded-[16.8px] bg-muted">
                  <Icon name={read().siteId ? "live" : "iptv"} size={24} />
                  <Text class="absolute bottom-1 right-1 rounded-full bg-popover px-1.5 text-xs tabular-nums text-foreground">{formatRecordingTime(read().durationMs)}</Text>
                </View>
                <View class="min-w-0 flex-1 gap-1">
                  <Text class="truncate text-sm font-medium text-foreground">{read().title}</Text>
                  <Text class="truncate text-xs text-muted-foreground">{read().siteId ? SITE_LABELS[read().siteId ?? ""] ?? read().siteId : "IPTV"}，{formatRecordingDate(read().startedAt)}</Text>
                  <View class="flex-row flex-wrap items-center gap-2">
                    <Text class="text-xs tabular-nums text-muted-foreground">{formatByteSize(read().sizeBytes)}</Text>
                    <Badge label={recordingStatusLabel(read().status)} tone={read().status === "recording" ? "primary" : "secondary"} pill />
                    <If when={read().includeDanmaku}>
                      <Text class="text-sm text-muted-foreground">{read().danmakuCount} 条弹幕</Text>
                    </If>
                  </View>
                  <If when={read().error}>
                    {(error) => <Text class="text-sm text-destructive">{error()}</Text>}
                  </If>
                </View>
              </View>
              <View class={`flex-row items-center ${isMobile ? "w-full flex-wrap gap-2" : "shrink-0 gap-3"}`}>
                <If when={read().status === "recording"}>
                  <Button label="停止并保存" size="sm" testID="recording-stop" disabled={props.controller.pending().has(read().sourceKey)} onPress={() => void props.controller.stop(read())} />
                </If>
                <If when={read().status !== "recording"}>
                  <If when={read().sizeBytes > 0}>
                    <Button label="回放" size="sm" testID="recording-play" disabled={busy() !== null} onPress={() => changePlayback(read())} />
                    <If when={!isMobile}>
                      <Button label="定位文件" size="sm" disabled={busy() !== null} onPress={() => void action(read(), () => Recording.reveal(read().id))} />
                    </If>
                  </If>
                  <If when={read().includeDanmaku && read().danmakuCount > 0}>
                    <Button label="导出 ASS" size="sm" testID="recording-export-ass" disabled={busy() !== null} onPress={() => assItem.set(read())} />
                  </If>
                  <Button label="删除" variant="danger" size="sm" disabled={busy() !== null} onPress={() => deleting.set(read())} />
                </If>
              </View>
            </View>
            </CollectionRevealItem>
          )}
      </RefreshList>
      </CollectionLayout>
      <Dialog
        open={deleting() !== null}
        role="alertdialog"
        accessibilityLabel="删除录制"
        animation={reduceMotion() ? "none" : "fade"}
        backdropClass="bg-overlay"
        class="absolute left-1/2 top-1/2 w-[92%] max-w-[416px] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl border border-border bg-popover"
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
      {(item) => (
        <RecordingPlayback
          item={item()}
          busy={busy() !== null}
          onBack={() => changePlayback(null)}
          onReveal={() => void action(item(), () => Recording.reveal(item().id))}
          onExportAss={() => assItem.set(item())}
        />
      )}
    </If>
    <If when={assItem()}>
      {(item) => (
        <AssExportDialog
          item={item()}
          notify={(message, error) => props.controller.notify(message, error)}
          onClose={() => assItem.set(null)}
        />
      )}
    </If>
    </>
  );
}
