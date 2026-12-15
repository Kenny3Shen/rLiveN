import {
  cleanup,
  computed,
  effect,
  Image,
  reduceMotion,
  resource,
  signal,
  Text,
  View,
} from "nsh";
import { Dialog, Tab, Tabs } from "nsh/base";
import { formatByteSize } from "../shared/formatByteSize";
import {
  Badge,
  Button,
  CollectionLayout,
  EmptyState,
  Icon,
  RefreshEmpty,
  RefreshList,
  Separator,
} from "../ui";
import { CollectionRevealItem, createCollectionMotion } from "../ui/CollectionMotion";
import { formatMediaTime } from "../ui/MediaTimeline";
import { skeletonMotion } from "../ui/motion";
import { downloadsApi, downloadMessage } from "./api";
import { DownloadPlayback } from "./DownloadPlayback";
import {
  downloadPercent,
  downloadQualityLabel,
  downloadStatusLabel,
  downloadStatusTone,
  isDownloadActive,
  isDownloadUnfinished,
} from "./format";
import type { DownloadItem } from "./types";

type Scope = "all" | "active" | "completed";

const scopes = [
  { value: "all", label: "全部", icon: "download" },
  { value: "active", label: "未完成", icon: "loader-circle" },
  { value: "completed", label: "已完成", icon: "inbox" },
] as const;

function coverUrl(value: string): string | undefined {
  const source = value.trim();
  if (source.startsWith("//")) return `https:${source}`;
  return /^https?:\/\//i.test(source) ? source : undefined;
}

function sizeLabel(item: DownloadItem): string {
  if (item.status === "completed") {
    return formatByteSize(item.totalBytes || item.downloadedBytes);
  }
  if (item.totalBytes > 0) {
    return `${formatByteSize(item.downloadedBytes)} / ${formatByteSize(item.totalBytes)}`;
  }
  return item.downloadedBytes > 0
    ? `已下载 ${formatByteSize(item.downloadedBytes)}`
    : "等待获取大小";
}

function hasKnownTotal(item: DownloadItem): boolean {
  return Number.isFinite(item.totalBytes) && item.totalBytes > 0;
}

function progressWidth(item: DownloadItem): `${number}%` {
  return hasKnownTotal(item) ? `${downloadPercent(item)}%` : "0%";
}

export function DownloadsPage(props: {
  onPlayingChange?: (playing: boolean) => void;
}) {
  const scope = signal<Scope>("all");
  const revision = signal(0);
  const playing = signal<DownloadItem | null>(null);
  const deleting = signal<DownloadItem | null>(null);
  const busy = signal<string | null>(null);
  const notice = signal<{ text: string; error: boolean } | null>(null);
  const reveal = createCollectionMotion();
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  const saved = resource(revision, () => downloadsApi.list());
  const rows = () => saved() ?? [];
  const loading = computed(() => saved() === undefined && saved.loading());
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

  effect(() => {
    if (saved.loading() || saved.state() === "errored") return;
    if (!rows().some((item) => isDownloadActive(item.status))) return;
    const timer = setTimeout(() => void saved.refetch(), 1000);
    return () => clearTimeout(timer);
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
      await saved.refetch();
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
        await downloadsApi.remove(item.id);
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
              sidebarTestID="downloads-filter"
              sidebar={
                <>
                  <View class="mb-1 flex-row items-center justify-between px-2">
                    <Text class="text-xs font-medium text-muted-foreground">
                      状态
                    </Text>
                    <Text class="text-xs tabular-nums text-muted-foreground">
                      {rows().length}
                    </Text>
                  </View>
                  <Tabs
                    orientation="vertical"
                    accessibilityLabel="下载范围"
                    class="gap-1"
                  >
                    <Each of={scopeOptions()} key={(entry) => entry.value}>
                      {(entry) => (
                        <Tab
                          selected={scope() === entry().value}
                          onPress={() => scope.set(entry().value)}
                          class="group h-9 flex-row items-center gap-2 rounded-lg px-2.5 hover:bg-muted selected:bg-secondary focus-visible:ring-2 focus-visible:ring-ring"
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
                    label="打开下载目录"
                    size="compact"
                    variant="ghost"
                    class="justify-start"
                    disabled={busy() !== null}
                    testID="downloads-open-directory"
                    onPress={() => void openDirectory()}
                  />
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

              <If when={saved.state() === "errored" && saved() === undefined}>
                <EmptyState
                  collection
                  testID="downloads-error"
                  title="下载列表加载失败"
                  description={downloadMessage(saved.error())}
                  icon="circle-alert"
                  action={
                    <Button
                      label="重试"
                      size="sm"
                      testID="downloads-retry"
                      onPress={() => void saved.refetch()}
                    />
                  }
                />
              </If>

              <If when={saved.state() === "errored" && saved() !== undefined}>
                <View
                  testID="downloads-refresh-error"
                  class="flex-row items-center gap-2 rounded-lg border border-border bg-card p-3"
                >
                  <Text role="alert" class="min-w-0 flex-1 text-sm text-destructive">
                    {downloadMessage(saved.error())}
                  </Text>
                  <Button
                    label="重试"
                    size="sm"
                    testID="downloads-refresh-retry"
                    onPress={() => void saved.refetch()}
                  />
                </View>
              </If>

              <If
                when={
                  !scopedItems().length &&
                  !loading() &&
                  saved() !== undefined
                }
              >
                <RefreshEmpty
                  refreshing={saved.loading()}
                  refreshDisabled={saved.loading()}
                  onRefresh={() => void saved.refetch()}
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
                        ? "下载完成后可在这里离线播放或定位文件。"
                        : "在视频关注或播放页选择当前集与清晰度后加入队列。"
                    }
                    icon="download"
                  />
                </RefreshEmpty>
              </If>

              <If when={scopedItems().length > 0}>
                <RefreshList
                  testID="downloads-list"
                  accessibilityLabel="下载任务列表"
                  class="min-h-0 flex-1"
                  contentClass="gap-3 px-px pt-px pb-px"
                  each={scopedItems()}
                  keyExtractor={(item) => item.id}
                  estimatedItemSize={104}
                  refreshing={saved.loading()}
                  refreshDisabled={saved.loading()}
                  onRefresh={() => void saved.refetch()}
                >
                  {(read, index) => (
                    <CollectionRevealItem reveal={reveal} index={index}>
                      <View
                        testID="download-row"
                        class="min-h-[92px] flex-row items-center gap-3 rounded-[16.8px] bg-card p-3 ring-1 ring-border-subtle"
                      >
                      <View class="relative h-[54px] w-24 shrink-0 items-center justify-center overflow-hidden rounded-[12px] bg-muted">
                        <View class="absolute inset-0 items-center justify-center">
                          <Icon name="video" size={24} />
                        </View>
                        <If when={coverUrl(read().cover)}>
                          {(url) => (
                            <Image
                              src={url()}
                              class="absolute inset-0 h-full w-full object-cover"
                              accessible={false}
                            />
                          )}
                        </If>
                        <If when={read().duration > 0}>
                          <Text class="absolute bottom-1 right-1 rounded-sm bg-media-stage/75 px-1 text-xs tabular-nums text-media-controls-foreground">
                            {formatMediaTime(read().duration)}
                          </Text>
                        </If>
                      </View>

                      <View class="min-w-0 flex-1 gap-1">
                        <Text class="truncate text-sm font-medium text-foreground">
                          {read().title}
                        </Text>
                        <Text class="truncate text-xs text-muted-foreground">
                          {read().author.trim() || "Bilibili"}，{downloadQualityLabel(read())}
                        </Text>
                        <View class="flex-row flex-wrap items-center gap-2">
                          <Badge
                            label={downloadStatusLabel(read().status)}
                            tone={downloadStatusTone(read().status)}
                            pill
                          />
                          <Text class="text-xs tabular-nums text-muted-foreground">
                            {sizeLabel(read())}
                          </Text>
                          <If
                            when={
                              hasKnownTotal(read()) &&
                              read().status !== "completed"
                            }
                          >
                            <Text class="text-xs tabular-nums text-muted-foreground">
                              {Math.round(downloadPercent(read()))}%
                            </Text>
                          </If>
                        </View>
                        <If
                          when={
                            read().status !== "completed" &&
                            hasKnownTotal(read())
                          }
                        >
                          <View
                            role="progressbar"
                            accessibilityLabel={`${read().title} 下载进度`}
                            accessibilityValue={{
                              min: 0,
                              max: 100,
                              now: Math.round(downloadPercent(read())),
                            }}
                            class="h-1 w-full overflow-hidden rounded-full bg-muted"
                          >
                            <View
                              class="h-full rounded-full bg-primary"
                              style={{ width: progressWidth(read()) }}
                            />
                          </View>
                        </If>
                        <If when={read().error}>
                          {(message) => (
                            <Text class="text-xs text-destructive">
                              {message()}
                            </Text>
                          )}
                        </If>
                      </View>

                      <View class="shrink-0 flex-row items-center justify-end gap-1">
                        <If
                          when={
                            read().status === "queued" ||
                            read().status === "downloading"
                          }
                        >
                          <Button
                            label="暂停"
                            size="sm"
                            testID={`download-pause:${read().id}`}
                            disabled={busy() !== null}
                            onPress={() =>
                              void action(
                                read(),
                                () => downloadsApi.pause(read().id),
                                "已暂停下载",
                              )
                            }
                          />
                        </If>
                        <If
                          when={
                            read().status === "paused" ||
                            read().status === "failed"
                          }
                        >
                          <Button
                            label={read().status === "failed" ? "重试" : "继续"}
                            size="sm"
                            testID={`download-resume:${read().id}`}
                            disabled={busy() !== null}
                            onPress={() =>
                              void action(
                                read(),
                                () => downloadsApi.resume(read().id),
                                "已继续下载",
                              )
                            }
                          />
                        </If>
                        <If when={read().status === "completed"}>
                          <Button
                            label="播放"
                            size="sm"
                            testID={`download-play:${read().id}`}
                            disabled={busy() !== null}
                            onPress={() => changePlayback(read())}
                          />
                          <Button
                            label="系统播放器"
                            size="sm"
                            testID={`download-external:${read().id}`}
                            disabled={busy() !== null}
                            onPress={() =>
                              void action(read(), () =>
                                downloadsApi.openExternal(read().id),
                              )
                            }
                          />
                          <Button
                            label="定位"
                            size="sm"
                            testID={`download-reveal:${read().id}`}
                            disabled={busy() !== null}
                            onPress={() =>
                              void action(read(), () =>
                                downloadsApi.reveal(read().id),
                              )
                            }
                          />
                        </If>
                        <Button
                          label="删除"
                          variant="danger"
                          size="sm"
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
        animation={reduceMotion() ? "none" : "fade"}
        backdropClass="bg-overlay"
        class="absolute left-1/2 top-1/2 w-[416px] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl border border-border bg-popover"
        closeOnBackdropPress={false}
        closeOnEscape={!busy()}
        onOpenChange={({ open }) => {
          if (!open && !busy()) deleting.set(null);
        }}
      >
        <Text class="p-4 text-sm text-foreground">
          确定删除「{deleting()?.title}」？本地成片和未完成分片都将删除，无法恢复。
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
          <View class={`${skeletonMotion} min-h-[92px] flex-row items-center gap-3 rounded-[16.8px] bg-card p-3 ring-1 ring-border-subtle`}>
            <View class="h-[54px] w-24 shrink-0 rounded-[12px] bg-muted" />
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
