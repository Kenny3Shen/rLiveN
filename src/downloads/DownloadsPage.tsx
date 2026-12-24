import {
  cleanup,
  computed,
  signal,
  Text,
  View,
} from "nsh";
import { PlayerActionButton } from "../player/PlayerActionBar";
import { formatByteSize } from "../shared/formatByteSize";
import {
  Badge,
  Button,
  CollectionLayout,
  collectionListClass,
  collectionScrollbar,
  Dialog,
  EmptyState,
  Icon,
  IconButton,
  RefreshEmpty,
  RefreshList,
  Separator,
  Tab,
  Tabs,
} from "../ui";
import { CollectionRevealItem, createCollectionMotion } from "../ui/CollectionMotion";
import { Progress } from "../ui/Progress";
import { skeletonMotion } from "../ui/motion";
import { isMobile } from "../shell/device";
import { downloadsApi, downloadMessage } from "./api";
import { Downloads, createDownloadsSession } from "./session";
import { DownloadCover } from "./DownloadCover";
import { DownloadPlayback } from "./DownloadPlayback";
import {
  downloadPercent,
  downloadQualityLabel,
  downloadStatusLabel,
  downloadStatusTone,
  isDownloadUnfinished,
} from "./format";
import type { DownloadItem } from "./types";

type Scope = "all" | "active" | "completed";

const scopes = [
  { value: "all", label: "全部", icon: "download" },
  { value: "active", label: "未完成", icon: "loader-circle" },
  { value: "completed", label: "已完成", icon: "inbox" },
] as const;

function sizeLabel(item: DownloadItem): string {
  if (item.status === "completed") {
    return formatByteSize(item.totalBytes || item.downloadedBytes);
  }
  if (item.totalBytes > 0) {
    return `${formatByteSize(item.downloadedBytes)} / ${formatByteSize(item.totalBytes)}`;
  }
  return item.downloadedBytes > 0
    ? `已下载 ${formatByteSize(item.downloadedBytes)}`
    : "大小未知";
}

function DownloadDetails(props: { item: DownloadItem }) {
  const showProgress = () => props.item.status !== "completed" && props.item.totalBytes > 0;
  const percent = () => Math.round(downloadPercent(props.item));
  return (
    <View class="pointer-events-none min-w-0 grow basis-80 flex-row items-center gap-3">
      <DownloadCover cover={props.item.cover} duration={props.item.duration} />
      <View class="min-w-0 flex-1 gap-1">
        <Text class="line-clamp-2 text-sm font-medium leading-5 text-foreground">
          {props.item.title}
        </Text>
        <View class="flex-row items-center gap-2">
          <Text class="min-w-0 shrink truncate text-xs text-muted-foreground">
            {props.item.author.trim() || "Bilibili"}
          </Text>
          <Text class="shrink-0 text-xs text-muted-foreground">{downloadQualityLabel(props.item)}</Text>
        </View>
        <View class="flex-row flex-wrap items-center gap-2">
          <Badge label={downloadStatusLabel(props.item.status)} tone={downloadStatusTone(props.item.status)} pill />
          <Text class="text-xs tabular-nums text-muted-foreground">{sizeLabel(props.item)}</Text>
          <If when={showProgress()}>
            <Text class="ml-auto text-xs font-medium tabular-nums text-foreground">{percent()}%</Text>
          </If>
        </View>
        <If when={showProgress()}>
          <Progress value={percent()} label={`${props.item.title} 下载进度`} />
        </If>
        <If when={props.item.error}>
          {(message) => <Text class="text-xs text-destructive">{message()}</Text>}
        </If>
      </View>
    </View>
  );
}

export function DownloadsPage(props: {
  onPlayingChange?: (playing: boolean) => void;
}) {
  const scope = signal<Scope>("all");
  const playing = signal<DownloadItem | null>(null);
  const deleting = signal<DownloadItem | null>(null);
  const busy = signal<string | null>(null);
  const notice = signal<{ text: string; error: boolean } | null>(null);
  const reveal = createCollectionMotion();
  const contextDownloads = Downloads();
  const downloads = contextDownloads ?? createDownloadsSession();
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  const rows = () => downloads.items() ?? [];
  const loading = computed(() => downloads.items() === undefined && downloads.loading());
  const scopedItems = computed(() => {
    const all = rows();
    return scope() === "completed"
      ? all.filter((item) => item.status === "completed")
      : scope() === "active"
        ? all.filter((item) => isDownloadUnfinished(item.status))
        : all;
  });
  const scopeOptions = () => {
    const all = rows();
    return scopes.map((entry) => ({
      ...entry,
      count:
        entry.value === "active"
          ? all.filter((item) => isDownloadUnfinished(item.status)).length
          : entry.value === "completed"
            ? all.filter((item) => item.status === "completed").length
            : all.length,
    }));
  };

  cleanup(() => {
    if (noticeTimer !== undefined) clearTimeout(noticeTimer);
    props.onPlayingChange?.(false);
  });

  function notify(text: string, error = false) {
    clearTimeout(noticeTimer);
    notice.set({ text, error });
    noticeTimer = setTimeout(() => notice.set(null), error ? 6500 : 3500);
  }

  function changePlayback(item: DownloadItem | null) {
    playing.set(item);
    props.onPlayingChange?.(item !== null);
  }

  async function action(
    item: DownloadItem,
    operation: () => Promise<unknown>,
    success?: string,
  ) {
    if (busy()) return;
    busy.set(item.id);
    try {
      await operation();
      if (success) notify(success);
    } catch (error) {
      notify(downloadMessage(error), true);
    } finally {
      busy.set(null);
    }
  }

  async function remove() {
    const item = deleting();
    if (!item) return;
    await action(
      item,
      async () => {
        await downloads.remove(item.id);
        deleting.set(null);
      },
      "下载已删除",
    );
  }

  async function openDirectory() {
    if (busy()) return;
    busy.set("__directory__");
    try {
      await downloadsApi.revealDirectory();
    } catch (error) {
      notify(downloadMessage(error), true);
    } finally {
      busy.set(null);
    }
  }

  return (
    <>
      <If
        when={playing()}
        else={
          <View testID="downloads-page" class="relative min-h-0 flex-1">
            <CollectionLayout
              sidebarLabel="下载筛选"
              filterSummary={isMobile && scope() !== "all" ? scopeOptions().find((entry) => entry.value === scope())?.label : undefined}
              sidebarTestID="downloads-filter"
              sidebar={
                <>
                  <Text class="mb-1 px-2 text-sm text-muted-foreground">下载状态</Text>
                  <Tabs
                    orientation="vertical"
                    accessibilityLabel="下载范围"
                    class="bg-transparent p-0"
                    indicatorClass="inset-x-0 bg-secondary shadow-none"
                  >
                    <Each of={scopeOptions()} key={(entry) => entry.value}>
                      {(entry) => (
                        <Tab
                          selected={scope() === entry().value}
                          accessibilityLabel={entry().label}
                          accessibilityDescription={`${entry().count} 个下载任务`}
                          onPress={() => scope.set(entry().value)}
                          class="h-9 px-2.5 hover:bg-muted/60 active:bg-muted"
                        >
                          <Icon
                            name={entry().icon}
                            size={16}
                            tone={
                              scope() === entry().value
                                ? "foreground"
                                : "muted"
                            }
                          />
                          <Text class="min-w-0 flex-1 truncate text-sm font-medium text-muted-foreground group-selected:text-foreground">
                            {entry().label}
                          </Text>
                          <Text class="text-xs tabular-nums text-muted-foreground">
                            {entry().count}
                          </Text>
                        </Tab>
                      )}
                    </Each>
                  </Tabs>
                  <Separator class="my-1" />
                  <Button
                    accessibilityLabel="打开下载文件夹"
                    size="compact"
                    variant="secondary"
                    class="w-full justify-start"
                    disabled={busy() !== null}
                    testID="downloads-open-directory"
                    onPress={() => void openDirectory()}
                  >
                    <Icon name="folder-open" size={16} tone="foreground" />
                    <Text class="text-sm font-medium text-foreground">打开下载文件夹</Text>
                  </Button>
                </>
              }
            >
              <If when={notice()}>
                {(current) => (
                  <View
                    testID="downloads-notice"
                    class={`flex-row items-center gap-2 rounded-lg border p-3 ${
                      current().error
                        ? "border-destructive/30 bg-destructive/10"
                        : "border-border bg-card"
                    }`}
                  >
                    <Text
                      role={current().error ? "alert" : undefined}
                      accessibilityLiveRegion="polite"
                      class={`min-w-0 flex-1 text-sm ${
                        current().error
                          ? "text-destructive"
                          : "text-foreground"
                      }`}
                    >
                      {current().text}
                    </Text>
                  </View>
                )}
              </If>

              <If when={loading()}>
                <DownloadSkeleton />
              </If>

              <If when={downloads.error() !== undefined && downloads.items() === undefined}>
                <EmptyState
                  collection
                  testID="downloads-error"
                  title="下载列表加载失败"
                  description={downloadMessage(downloads.error())}
                  icon="circle-alert"
                  action={
                    <Button
                      label="重试"
                      size="sm"
                      testID="downloads-retry"
                      onPress={() => void downloads.refresh()}
                    />
                  }
                />
              </If>

              <If when={downloads.error() !== undefined && downloads.items() !== undefined}>
                <View
                  testID="downloads-refresh-error"
                  class="flex-row items-center gap-2 rounded-lg border border-border bg-card p-3"
                >
                  <Text role="alert" class="min-w-0 flex-1 text-sm text-destructive">
                    {downloadMessage(downloads.error())}
                  </Text>
                  <Button
                    label="重试"
                    size="sm"
                    testID="downloads-refresh-retry"
                    onPress={() => void downloads.refresh()}
                  />
                </View>
              </If>

              <If
                when={
                  !scopedItems().length &&
                  !loading() &&
                  downloads.items() !== undefined
                }
              >
                <RefreshEmpty
                  refreshing={downloads.loading()}
                  refreshDisabled={downloads.loading()}
                  onRefresh={() => void downloads.refresh()}
                >
                  <EmptyState
                    collection
                    testID="downloads-empty"
                    class="rounded-[16.8px] border border-dashed border-border"
                    title={
                      scope() === "completed"
                        ? "还没有完成的下载"
                        : scope() === "active"
                          ? "没有未完成的下载"
                          : "还没有下载任务"
                    }
                    description={
                      scope() === "completed"
                        ? "下载完成后，点击卡片即可离线播放。"
                        : "在哔哩哔哩播放页选择「下载当前集」，选好画质后加入下载。"
                    }
                    icon="download"
                  />
                </RefreshEmpty>
              </If>

              <If when={scopedItems().length > 0}>
                <RefreshList
                  testID="downloads-list"
                  accessibilityLabel="下载任务列表"
                  class={collectionListClass}
                  contentClass={isMobile ? "gap-3 pl-px pr-3 pt-px pb-px" : "gap-3 pl-px pr-5 pt-px pb-px"}
                  scrollbar={collectionScrollbar}
                  each={scopedItems()}
                  keyExtractor={(item) => item.id}
                  estimatedItemSize={108}
                  refreshing={downloads.loading()}
                  refreshDisabled={downloads.loading()}
                  onRefresh={() => void downloads.refresh()}
                >
                  {(read, index) => (
                    <CollectionRevealItem reveal={reveal} index={index}>
                      <View
                        testID="download-row"
                        class="relative min-w-0 flex-row flex-wrap items-center gap-3 rounded-[16.8px] bg-card p-3 ring-1 ring-border-subtle"
                      >
                        <If when={read().status === "completed"}>
                          <Button
                            variant="card"
                            class="absolute inset-0 rounded-[16.8px] p-0 hover:bg-card-elevated active:bg-muted"
                            testID={`download-play:${read().id}`}
                            accessibilityLabel={`播放 ${read().title}`}
                            disabled={busy() !== null}
                            onPress={() => changePlayback(read())}
                          />
                        </If>
                        <DownloadDetails item={read()} />
                        <View
                          class="ml-auto max-w-full flex-row flex-wrap items-center justify-end gap-1.5"
                          style={{ pointerEvents: "box-none" }}
                        >
                          <If when={read().status === "queued" || read().status === "downloading"}>
                            <PlayerActionButton
                              icon="pause"
                              label="暂停"
                              testID={`download-pause:${read().id}`}
                              disabled={busy() !== null}
                              onPress={() => void action(read(), () => downloads.pause(read().id), "已暂停下载")}
                            />
                          </If>
                          <If when={read().status === "paused" || read().status === "failed"}>
                            <PlayerActionButton
                              icon={read().status === "failed" ? "refresh-cw" : "play"}
                              label={read().status === "failed" ? "重试" : "继续"}
                              testID={`download-resume:${read().id}`}
                              disabled={busy() !== null}
                              onPress={() => void action(read(), () => downloads.resume(read().id), "已继续下载")}
                            />
                          </If>
                          <If when={read().status === "completed"}>
                            <PlayerActionButton
                              icon="external-link"
                              label="用系统播放器打开"
                              testID={`download-external:${read().id}`}
                              disabled={busy() !== null}
                              onPress={() => void action(read(), () => downloadsApi.openExternal(read().id))}
                            />
                            <PlayerActionButton
                              icon="folder-open"
                              label="在文件夹中显示"
                              testID={`download-reveal:${read().id}`}
                              disabled={busy() !== null}
                              onPress={() => void action(read(), () => downloadsApi.reveal(read().id))}
                            />
                          </If>
                          <IconButton
                            icon="trash"
                            label="删除下载"
                            tone="destructive"
                            placement="left"
                            size="iconSm"
                            testID={`download-delete:${read().id}`}
                            disabled={busy() !== null}
                            onPress={() => deleting.set(read())}
                          />
                        </View>
                      </View>
                    </CollectionRevealItem>
                  )}
                </RefreshList>
              </If>
            </CollectionLayout>
          </View>
        }
      >
        {(item) => (
          <DownloadPlayback
            item={item()}
            onBack={() => changePlayback(null)}
            onMessage={notify}
          />
        )}
      </If>

      <Dialog
        open={deleting() !== null}
        role="alertdialog"
        accessibilityLabel="删除下载"
        class="m-auto w-[416px] overflow-hidden"
        closeOnBackdropPress={false}
        closeOnEscape={!busy()}
        onOpenChange={({ open }) => {
          if (!open && !busy()) deleting.set(null);
        }}
      >
        <Text class="p-4 text-sm text-foreground">
          删除「{deleting()?.title}」？{deleting()?.status === "completed" ? "本地视频将被永久删除。" : "下载任务和已下载的分片将被永久删除。"}
        </Text>
        <View class="flex-row justify-end gap-2 border-t border-border p-4">
          <Button
            label="取消"
            size="sm"
            disabled={busy() !== null}
            onPress={() => deleting.set(null)}
          />
          <Button
            label="删除下载"
            size="sm"
            variant="danger"
            loading={busy() !== null}
            onPress={() => void remove()}
          />
        </View>
      </Dialog>
    </>
  );
}

const skeletonRows = Array.from({ length: 4 }, (_, index) => index);

function DownloadSkeleton() {
  return (
    <View
      testID="downloads-loading"
      accessibilityLabel="正在读取下载任务"
      accessibilityLiveRegion="polite"
      class="gap-3 px-px pt-px"
    >
      <Each of={skeletonRows}>
        {() => (
          <View class={`${skeletonMotion} flex-row items-center gap-3 rounded-[16.8px] bg-card p-3 ring-1 ring-border-subtle`}>
            <View class="aspect-video w-32 shrink-0 rounded-lg bg-muted" />
            <View class="min-w-0 flex-1 gap-2">
              <View class="h-3.5 w-3/5 rounded-full bg-muted" />
              <View class="h-3 w-2/5 rounded-full bg-muted" />
              <View class="h-3 w-1/2 rounded-full bg-muted" />
            </View>
            <View class="h-8 w-16 shrink-0 rounded-lg bg-muted" />
          </View>
        )}
      </Each>
    </View>
  );
}
