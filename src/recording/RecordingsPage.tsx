import { cleanup, computed, Image, linkedSignal, reduceMotion, resource, signal, Text, View } from "nsh";
import { Dialog, Select, Tab, Tabs } from "nsh/base";
import { Recording, type NativeRecordingItem } from "rlive-native";
import { formatByteSize } from "../shared/formatByteSize";
import { isSiteId, LIVE_SITE_IDS, SITE_LABELS, type SiteId } from "../shared/siteId";
import { IptvChannelLogo } from "../iptv/IptvChannelLogo";
import { createLiveCoverSource } from "../live/liveCoverSource";
import { PlayerActionButton } from "../player/PlayerActionBar";
import { Badge, Button, CollectionLayout, CollectionOption, collectionListClass, collectionScrollbar, EmptyState, Icon, IconButton, RefreshList, Separator } from "../ui";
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

function LiveRecordingCover(props: { site: () => SiteId; cover: () => string }) {
  const source = linkedSignal(createLiveCoverSource(props.site, props.cover));
  return (
    <If when={source()} else={<Icon name="live" size={24} />}>
      {(url) => <Image src={url()} accessibilityElementsHidden class="size-full object-cover" onError={() => source.set(null)} />}
    </If>
  );
}

function RecordingCover(props: { item: () => NativeRecordingItem }) {
  const site = computed(() => {
    const id = props.item().siteId;
    return isSiteId(id) ? id : null;
  });
  const cover = computed(() => props.item().cover.trim());
  return (
    <View class="relative aspect-video w-32 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted ring-1 ring-border-subtle">
      <If when={site()} else={
        <IptvChannelLogo url={() => cover() || null} class="size-full items-center justify-center" iconSize={20} imageClass="size-full object-contain p-2" />
      }>
        {(id) => <LiveRecordingCover site={id} cover={cover} />}
      </If>
      <View class="absolute bottom-1 right-1 rounded-sm bg-media-stage/80 px-1.5 py-0.5">
        <Text class="text-xs font-medium tabular-nums text-media-controls-foreground">{formatRecordingTime(props.item().durationMs)}</Text>
      </View>
    </View>
  );
}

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
    const rows = new Map<string, { label: string; count: number; icon: "user-round" | "iptv" }>();
    for (const item of scopedItems()) {
      const existing = rows.get(item.sourceKey);
      if (existing) existing.count += 1;
      else rows.set(item.sourceKey, {
        label: item.siteId ? item.userName || item.title || "未知主播" : item.title || "未命名频道",
        icon: item.siteId ? "user-round" : "iptv",
        count: 1,
      });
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
          <If when={!isMobile}>
            <Button
              variant="secondary"
              size="compact"
              class="w-full justify-start"
              accessibilityLabel="打开录制文件夹"
              onPress={() => void Recording.revealStorage().catch((error) => props.controller.notify(recordingMessage(error), true))}
            >
              <Icon name="folder-open" size={16} tone="foreground" />
              <Text class="text-sm font-medium text-foreground">打开录制文件夹</Text>
            </Button>
            <Separator class="my-1" />
          </If>
          <View class="mb-1 flex-row items-center justify-between px-2">
            <Text class="text-sm text-muted-foreground">主播与频道</Text>
            <Text class="text-xs tabular-nums text-muted-foreground">{groups().length}</Text>
          </View>
          <Each of={groups()} key={(entry) => entry.key}>
            {(entry) => <CollectionOption label={entry().label} count={entry().count} icon={entry().icon} selected={selectedGroup() === entry().key} onPress={() => group.set(selectedGroup() === entry().key ? null : entry().key)} />}
          </Each>
        </>}
      >
      <If when={saved.state() === "errored" && scope() !== "active"}>
        <View class="flex-row items-center gap-2 rounded-lg border border-border bg-card p-3">
          <Text role="alert" class="min-w-0 flex-1 text-sm text-destructive">{recordingMessage(saved.error())}</Text>
          <Button label="重试" size="sm" onPress={() => void saved.refetch()} />
        </View>
      </If>
      <RefreshList
        class={collectionListClass}
        contentClass={isMobile ? "gap-3 pl-px pr-3 pt-px pb-px" : "gap-3 pl-px pr-5 pt-px pb-px"}
        scrollbar={collectionScrollbar}
        each={items()}
        keyExtractor={(item) => item.id}
        estimatedItemSize={isMobile ? 176 : 108}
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
            <View testID="recording-row" class="relative min-w-0 flex-row flex-wrap items-center gap-3 rounded-[16.8px] bg-card p-3 ring-1 ring-border-subtle">
              <If when={read().status !== "recording" && read().sizeBytes > 0}>
                <Button
                  variant="card"
                  class="absolute inset-0 rounded-[16.8px] p-0 hover:bg-card-elevated active:bg-muted"
                  testID="recording-play"
                  accessibilityLabel={`回放 ${read().title}`}
                  accessibilityDescription={formatRecordingDate(read().startedAt)}
                  disabled={busy() !== null}
                  onPress={() => changePlayback(read())}
                />
              </If>
              <View class="pointer-events-none min-w-0 grow basis-80 flex-row items-center gap-3">
                <RecordingCover item={read} />
                <View class="min-w-0 flex-1 gap-1">
                  <Text class="line-clamp-2 text-sm font-medium leading-5 text-foreground">{read().title}</Text>
                  <View class="flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
                    <If when={read().siteId && read().userName}>
                      <Text class="max-w-full truncate text-xs text-muted-foreground">{read().userName}</Text>
                    </If>
                    <Text class="text-xs text-muted-foreground">{read().siteId ? SITE_LABELS[read().siteId ?? ""] ?? read().siteId : "IPTV"}</Text>
                    <Text class="text-xs tabular-nums text-muted-foreground">{formatRecordingDate(read().startedAt)}</Text>
                  </View>
                  <View class="flex-row flex-wrap items-center gap-2">
                    <Text class="text-xs tabular-nums text-muted-foreground">{formatByteSize(read().sizeBytes)}</Text>
                    <Badge label={recordingStatusLabel(read().status)} tone={read().status === "recording" ? "primary" : "secondary"} pill />
                    <If when={read().includeDanmaku}>
                      <Text class="text-xs tabular-nums text-muted-foreground">{read().danmakuCount} 条弹幕</Text>
                    </If>
                  </View>
                  <If when={read().error}>
                    {(error) => <Text class="text-sm text-destructive">{error()}</Text>}
                  </If>
                </View>
              </View>
              <View class="ml-auto max-w-full flex-row flex-wrap items-center justify-end gap-1.5" style={{ pointerEvents: "box-none" }}>
                <If when={read().status === "recording"}>
                  <Button variant="primary" size="sm" accessibilityLabel="停止并保存" testID="recording-stop" disabled={props.controller.pending().has(read().sourceKey)} onPress={() => void props.controller.stop(read())}>
                    <Icon name="square" size={14} tone="primary-foreground" />
                    <Text class="text-sm font-medium text-primary-foreground">停止并保存</Text>
                  </Button>
                </If>
                <If when={read().status !== "recording"}>
                  <If when={!isMobile && read().sizeBytes > 0}>
                    <PlayerActionButton icon="folder-open" label="在文件夹中显示" disabled={busy() !== null} onPress={() => void action(read(), () => Recording.reveal(read().id))} />
                  </If>
                  <If when={read().includeDanmaku && read().danmakuCount > 0}>
                    <PlayerActionButton icon="captions" label="导出弹幕字幕" testID="recording-export-ass" disabled={busy() !== null} onPress={() => assItem.set(read())} />
                  </If>
                  <IconButton icon="trash" label="删除录制" placement="left" tone="destructive" size="iconSm" disabled={busy() !== null} onPress={() => deleting.set(read())} />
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
        <Text class="p-4 text-sm text-foreground">删除「{deleting()?.title}」？{deleting()?.includeDanmaku ? "录制文件和弹幕将被永久删除。" : "录制文件将被永久删除。"}</Text>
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
