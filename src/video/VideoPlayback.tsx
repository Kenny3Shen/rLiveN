import { batch, cleanup, Clipboard, computed, openUrl, resource, Scroll, signal, Text, View, List } from "nsh";
import { currentWindow } from "nsh/desktop";
import { Settings, Video as NativeVideo, type VideoDetail, type VideoHistoryItem, type VideoPart } from "rlive-native";
import { DownloadDialog, type DownloadTarget } from "../downloads";
import { AnchorAvatar } from "../follow/AnchorAvatar";
import { PlayerActionBar, PlayerActionButton } from "../player/PlayerActionBar";
import { SeekablePlayer, type PlaybackClock } from "../player/SeekablePlayer";
import { Button, EmptyState, IconButton, LoadingIndicator, PageTab, PageTabs } from "../ui";
import { formatMediaTime } from "../ui/MediaTimeline";
import { readCaptionCues, VideoOverlays } from "./VideoOverlays";
import { VideoComments } from "./VideoComments";
import { videoErrorText } from "./VideoCatalog";
import { videoPageUrl, workRoute, type VideoRoute, type VideoWorkKind } from "./routes";
import { isVideoFinished, shouldReportVideoProgress, videoLibrary } from "./videoLibrary";

export type WorkRoute = { kind: VideoWorkKind; id: string; partId?: string };

function matchesHistory(part: VideoPart, record: VideoHistoryItem): boolean {
  if (record.kind === "acfun") return part.id === record.partId;
  if (record.epId && part.epId) return part.epId === record.epId;
  return Boolean(record.cid && part.cid === record.cid);
}

function selectPart(detail: VideoDetail, route: WorkRoute, record: VideoHistoryItem | null): VideoPart | undefined {
  const requested = route.partId || (route.kind === "pgc" && /^ep\d+$/i.test(route.id) ? route.id.slice(2) : "");
  return (requested ? detail.parts.find((part) => part.id === requested || part.epId === requested || String(part.cid) === requested) : undefined)
    ?? (record ? detail.parts.find((part) => matchesHistory(part, record)) : undefined)
    ?? detail.parts[0];
}

function resumePosition(part: VideoPart, record: VideoHistoryItem | null): number {
  return record && matchesHistory(part, record) && record.progress >= 3 && !isVideoFinished(record.progress, record.duration) ? record.progress : 0;
}

let queuedProgress = Promise.resolve();

function savePlaybackProgress(item: VideoHistoryItem) {
  queuedProgress = queuedProgress.then(() => videoLibrary.set(item)).catch(() => {});
}

export function VideoPlayback(props: {
  route: WorkRoute;
  compact?: boolean;
  onBack: () => void;
  onOpen: (route: VideoRoute) => void;
  onNextShort?: () => void;
  onPrevShort?: () => void;
}) {
  const detail = resource(async () => {
    const work = await NativeVideo.detail(props.route.kind, props.route.id);
    const history = await videoLibrary.get(props.route.kind, work.id).catch(() => null);
    const first = selectPart(work, props.route, history);
    if (!first) throw new Error("平台未提供可播放的分集。");
    return { work, first, history };
  });
  const partId = signal<string | null>(null);
  const preferredQuality = signal<string | null>(null);
  const autoNext = signal(true);
  const repeat = signal(Boolean(props.compact));
  const sidebar = signal(!props.compact);
  const showDanmaku = signal(!props.compact);
  const panel = signal<"detail" | "comments" | "danmaku">("detail");
  const fullScreen = () => currentWindow().state()?.mode === "fullScreen";
  const currentPart = computed(() => {
    if (detail.state() !== "ready") return [];
    const ready = detail();
    if (!ready) return [];
    const part = ready.work.parts.find((part) => part.id === partId()) ?? ready.first;
    return [{ work: ready.work, part, resume: resumePosition(part, ready.history) }];
  });

  function nextPart() {
    const current = currentPart()[0];
    if (!current) return;
    const next = current.work.parts[current.work.parts.findIndex((part) => part.id === current.part.id) + 1];
    if (next) partId.set(next.id);
  }

  return (
    <View class="min-h-0 flex-1" testID="video-playback">
      <If when={detail.loading()}>
        <View class="min-h-0 flex-1">
          <View class="flex-row px-3 py-2"><IconButton icon="arrow-left" label="返回" onPress={props.onBack} /></View>
          <View class="flex-1 items-center justify-center"><LoadingIndicator label="正在加载视频资料" size={24} /></View>
        </View>
      </If>
      <If when={detail.state() === "errored"}>
        <EmptyState title="无法打开视频" description={videoErrorText(detail.error(), "请稍后重试。")} icon="circle-alert" action={
          <View class="flex-row gap-2"><Button label="返回" onPress={props.onBack} /><Button label="重试" onPress={() => void detail.refetch()} /></View>
        } />
      </If>
      <Each of={currentPart()} key={(entry) => entry.part.id}>
        {(data) => <VideoPartPlayback
          detail={data().work} part={data().part} kind={props.route.kind} resume={data().resume}
          compact={props.compact === true} fullScreen={fullScreen()}
          onBack={props.onBack} onOpen={props.onOpen}
          onNextShort={props.onNextShort} onPrevShort={props.onPrevShort}
          onNextPart={data().part.id === data().work.parts.at(-1)?.id ? undefined : nextPart}
          onSelectPart={partId.set}
          selectedQuality={preferredQuality()} onQuality={preferredQuality.set}
          repeat={repeat()} onRepeat={() => repeat.update((value) => !value)}
          autoNext={autoNext()} onAutoNext={() => autoNext.update((value) => !value)}
          showDanmaku={showDanmaku()} onDanmaku={() => showDanmaku.update((value) => !value)}
          sidebar={sidebar() && !fullScreen()} onSidebar={() => sidebar.update((value) => !value)}
          panel={panel()} onPanel={panel.set}
        />}
      </Each>
    </View>
  );
}

function VideoPartPlayback(props: {
  detail: VideoDetail;
  part: VideoPart;
  kind: VideoWorkKind;
  resume: number;
  compact: boolean;
  fullScreen: boolean;
  onBack: () => void;
  onOpen: (route: VideoRoute) => void;
  onNextShort?: () => void;
  onPrevShort?: () => void;
  onNextPart?: () => void;
  onSelectPart: (id: string) => void;
  selectedQuality: string | null;
  onQuality: (id: string) => void;
  repeat: boolean;
  onRepeat: () => void;
  autoNext: boolean;
  onAutoNext: () => void;
  showDanmaku: boolean;
  onDanmaku: () => void;
  sidebar: boolean;
  onSidebar: () => void;
  panel: "detail" | "comments" | "danmaku";
  onPanel: (panel: "detail" | "comments" | "danmaku") => void;
}) {
  const work = props.detail;
  const part = props.part;
  const kind = props.kind;
  const webUrl = videoPageUrl(kind, kind === "pgc" && part.epId ? `ep${part.epId.replace(/^ep/, "")}` : work.id);
  const request = signal(0);
  let sessionId: string | undefined;
  let closed = false;
  let seek: ((seconds: number) => void) | undefined;
  const resume = signal(props.resume);
  let lastReport: number | null = null;
  let lastSavedPosition = -1;
  let watch: PlaybackClock | undefined;
  const notice = signal("");
  const download = signal<DownloadTarget | null>(null);
  const position = signal(0);
  const selectedCaption = signal<string | null>(null);
  const lease = resource(() => ({ quality: props.selectedQuality, request: request() }), async ({ quality }, { signal: abort }) => {
    if (sessionId) NativeVideo.close(sessionId);
    sessionId = undefined;
    const response = await NativeVideo.open(kind, work.id, part.id, quality);
    if (abort.aborted || closed) {
      NativeVideo.close(response.sessionId);
    } else sessionId = response.sessionId;
    return response;
  });
  const captions = resource(() => work.siteId === "bilibili", () => NativeVideo.subtitles(kind, work.id, part.id));
  const captionSource = () => captions()?.find((track) => track.lan === selectedCaption())?.url;
  const captionCues = resource(captionSource, async (url) => readCaptionCues(await NativeVideo.subtitle(url)));
  const segment = computed(() => (props.showDanmaku || (props.sidebar && props.panel === "danmaku")) ? Math.floor(position() / 360) + 1 : false);
  const danmaku = resource(segment, (value) => NativeVideo.danmaku(kind, work.id, part.id, value));
  const filters = resource(() => Settings.getDanmakuFilter().catch(() => null));
  const visibleDanmaku = computed(() => {
    const shieldWords = filters()?.shieldWords.filter(Boolean) ?? [];
    return (danmaku()?.items ?? [])
      .filter((message) => message.content && !shieldWords.some((word) => message.content.includes(word)))
      .sort((left, right) => left.progressMs - right.progressMs);
  });
  const follows = resource(() => kind === "ugc" && Boolean(work.authorId), () => videoLibrary.load());
  const followed = () => follows()?.follows.some((value) => value.mid === work.authorId) ?? false;
  const savingFollow = signal(false);

  function saveClock(clock: PlaybackClock) {
    if (Math.abs(clock.position - lastSavedPosition) < 0.1) return;
    lastSavedPosition = clock.position;
    lastReport = Date.now();
    savePlaybackProgress({
      kind, oid: work.id, title: work.title, cover: work.cover, author: work.author,
      partTitle: part.title, bvid: part.bvid ?? (kind === "ugc" ? work.id : ""),
      cid: part.cid ?? 0, epId: part.epId ?? "", aid: part.aid ?? "", partId: kind === "acfun" ? part.id : "",
      progress: clock.position, duration: clock.duration, watchedAt: lastReport,
    });
  }

  function onClock(clock: PlaybackClock) {
    position.set(clock.position);
    if (!clock.advanced || clock.position < 3) return;
    watch = clock;
    if (shouldReportVideoProgress(clock.position, lastReport)) saveClock(clock);
  }

  function onEnded() {
    if (watch) {
      watch = { ...watch, position: watch.duration || watch.position };
      saveClock(watch);
    }
    if (props.autoNext) props.onNextPart?.();
  }

  function retry(seconds: number) {
    batch(() => { resume.set(seconds || resume()); request.update((value) => value + 1); });
  }

  async function changeFollow() {
    if (!work.authorId || savingFollow()) return;
    savingFollow.set(true);
    try {
      if (followed()) await videoLibrary.remove(work.authorId);
      else await videoLibrary.upsert({ mid: work.authorId, name: work.author || work.authorId, face: work.authorAvatar });
      await follows.refetch();
    } catch (error) { if (!closed) notice.set(videoErrorText(error, "无法更新视频关注。")); }
    finally { if (!closed) savingFollow.set(false); }
  }

  function chooseDownload() {
    const qualities = (lease()?.qualities ?? [])
      .map((item) => ({ quality: Number(item.id), label: item.label, available: item.available }))
      .filter((item) => Number.isInteger(item.quality) && item.quality >= 0 && item.available);
    download.set({
      kind, contentId: work.id, partId: part.id, title: work.title, partTitle: part.title,
      cover: work.cover, author: work.author, duration: part.duration,
      defaultQuality: Number(lease()?.quality ?? 0),
      qualities: qualities.length ? qualities : [{ quality: 0, label: "平台默认" }],
    });
  }

  function copyLink() {
    void Clipboard.writeText(webUrl)
      .then((result) => notice.set(result === "failed" ? "无法复制链接。" : "已请求复制链接。"))
      .catch(() => notice.set("无法复制链接。"));
  }

  cleanup(() => {
    closed = true;
    if (sessionId) NativeVideo.close(sessionId);
    if (watch) saveClock(watch);
  });

  return (
    <View class="min-h-0 flex-1 bg-background">
      <View class="min-h-0 flex-1 flex-row">
        <SeekablePlayer
          title={work.parts.length > 1 ? `${work.title}  ${part.title}` : work.title}
          src={lease.state() === "ready" ? lease()?.url : undefined}
          error={lease.state() === "errored" ? videoErrorText(lease.error(), "无法获取视频流。") : null}
          resume={resume()} duration={part.duration}
          onBack={props.onBack} onRetry={retry} onClock={onClock} onEnded={onEnded}
          onSeekReady={(jump) => { seek = jump; }} repeat={props.repeat}
          dialogOpen={download() !== null}
          renderOverlay={(clock) => <VideoOverlays clock={clock} danmaku={props.showDanmaku ? visibleDanmaku() : []} captions={captionSource() && captionCues.state() === "ready" ? captionCues() ?? [] : []} />}
          hudActions={<>
            <If when={props.onPrevShort}><IconButton icon="chevron-left" label="上一条短视频" size="media" tone="media" onPress={props.onPrevShort} /></If>
            <If when={props.onNextShort}><IconButton icon="chevron-right" label="下一条短视频" size="media" tone="media" onPress={props.onNextShort} /></If>
            <If when={props.onNextPart}><IconButton icon="chevron-right" label="下一集" size="media" tone="media" onPress={props.onNextPart} /></If>
          </>}
          overlayAction={<IconButton icon={props.showDanmaku ? "message-square-text" : "message-square-off"} label={props.showDanmaku ? "关闭飘屏" : "开启飘屏"} size="media" tone="media" onPress={props.onDanmaku} />}
          panelAction={
            <If when={!props.fullScreen}>
              <IconButton icon={props.sidebar ? "panel-right-close" : "panel-right-open"} label={props.sidebar ? "隐藏侧栏" : "显示侧栏"} testID="video-sidebar-toggle" size="media" tone="media" onPress={() => props.onSidebar()} />
            </If>
          }
        />
        <If when={props.sidebar}>
          <View role="region" accessibilityLabel="视频侧栏" testID="video-playback-sidebar" class="min-h-0 w-80 shrink-0 border-l border-border-subtle bg-sidebar xl:w-[340px]">
          <View class="h-11 shrink-0 border-b border-border-subtle">
            <PageTabs label="视频侧栏" compact>
              <PageTab label="详情" selected={props.panel === "detail"} onPress={() => props.onPanel("detail")} />
              <PageTab label="评论" selected={props.panel === "comments"} onPress={() => props.onPanel("comments")} />
              <PageTab label="弹幕" selected={props.panel === "danmaku"} onPress={() => props.onPanel("danmaku")} />
            </PageTabs>
          </View>
          <If when={props.panel === "comments"}>
            <VideoComments kind={kind} id={work.id} onSeek={(seconds) => seek?.(seconds)} />
          </If>
          <If when={props.panel === "danmaku"}>
            <If when={danmaku.loading()}><LoadingIndicator label="正在加载弹幕" class="my-4" /></If>
            <If when={danmaku.state() === "errored"}>
              <EmptyState title="弹幕加载失败" action={<Button label="重试" size="sm" onPress={() => void danmaku.refetch()} />} />
            </If>
            <If when={danmaku.state() === "ready"}>
              <List each={visibleDanmaku()} estimatedItemSize={34} keyExtractor={(message) => `${message.id}:${message.progressMs}`} class="min-h-0 flex-1" contentClass="p-2" empty={() => <EmptyState title="当前时段暂无弹幕" collection />}>
                {(message) => <Button variant="row" size="compact" class="w-full justify-start" accessibilityLabel={`跳到 ${formatMediaTime(message().progressMs / 1000)}：${message().content}`} onPress={() => seek?.(message().progressMs / 1000)}>
                  <Text class="w-12 shrink-0 font-mono text-xs text-muted-foreground">{formatMediaTime(message().progressMs / 1000)}</Text>
                  <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{message().content}</Text>
                </Button>}
              </List>
            </If>
          </If>
          <If when={props.panel === "detail"}>
            <Scroll class="min-h-0 flex-1" contentClass="gap-3 p-3">
              <Text role="header" class="text-base font-semibold text-foreground">{work.title}</Text>
              <If when={work.author || work.authorId}>
                <View class="min-w-0 flex-row items-center gap-2 border-b border-border-subtle pb-3">
                  <AnchorAvatar name={() => work.author || "视频作者"} face={() => work.authorAvatar} class="size-10" />
                  <If when={kind === "ugc" ? work.authorId : null} else={<Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{work.author}</Text>}>
                    {(mid) => <>
                      <Button variant="row" size="compact" class="min-w-0 flex-1 shrink justify-start" accessibilityLabel={`查看 ${work.author || "作者"} 的投稿`} onPress={() => props.onOpen({ kind: "author", id: mid(), title: work.author || mid() })}>
                        <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{work.author || "查看投稿"}</Text>
                      </Button>
                      <Button label={followed() ? "已关注" : "关注作者"} variant="ghost" size="compact" selected={followed()} disabled={follows.loading() || follows.state() === "errored"} loading={savingFollow()} onPress={() => void changeFollow()} />
                    </>}
                  </If>
                </View>
              </If>
              <If when={work.description}><Text class="text-sm leading-relaxed text-muted-foreground">{work.description}</Text></If>
              <If when={work.parts.length > 1}>
                <Text role="header" class="text-sm font-semibold text-foreground">选集</Text>
                <View class="gap-1">
                  <Each of={work.parts} key={(entry) => entry.id}>
                    {(entry) => {
                      const title = () => entry().title || `第 ${entry().index} 集`;
                      return (
                        <Button variant="row" size="compact" class="w-full min-w-0 justify-start" selected={entry().id === part.id} accessibilityLabel={title()} onPress={() => props.onSelectPart(entry().id)}>
                          <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{title()}</Text>
                        </Button>
                      );
                    }}
                  </Each>
                </View>
              </If>
              <If when={lease()?.qualities.length}>
                <Text role="header" class="text-sm font-semibold text-foreground">清晰度</Text>
                <View class="flex-row flex-wrap gap-1">
                  <Each of={lease()?.qualities ?? []} key={(quality) => quality.id}>
                    {(quality) => <Button variant="ghost" size="compact" label={quality().label} selected={lease()?.quality === quality().id} disabled={!quality().available || lease.loading()} onPress={() => batch(() => { resume.set(position()); props.onQuality(quality().id); })} />}
                  </Each>
                </View>
              </If>
              <If when={captions()?.length}>
                <Text role="header" class="text-sm font-semibold text-foreground">字幕</Text>
                <View class="flex-row flex-wrap gap-1">
                  <Button variant="ghost" size="compact" label="关闭" selected={!selectedCaption()} onPress={() => selectedCaption.set(null)} />
                  <Each of={captions() ?? []} key={(track) => track.lan}>
                    {(track) => <Button variant="ghost" size="compact" label={track().label} selected={selectedCaption() === track().lan} onPress={() => selectedCaption.set(track().lan)} />}
                  </Each>
                </View>
                <If when={captionSource() && captionCues.state() === "errored"}>
                  <Button label="重试加载字幕" size="compact" onPress={() => void captionCues.refetch()} />
                </If>
              </If>
              <View class="flex-row flex-wrap gap-1">
                <Button variant="ghost" size="compact" label="循环播放" selected={props.repeat} onPress={props.onRepeat} />
                <If when={work.parts.length > 1}><Button variant="ghost" size="compact" label="自动切集" selected={props.autoNext} onPress={props.onAutoNext} /></If>
                <If when={kind === "ugc" && !props.onNextShort}><Button variant="ghost" size="compact" label="看短视频" onPress={() => props.onOpen({ kind: "shorts", id: work.id })} /></If>
              </View>
              <If when={work.related.length}>
                <Text role="header" class="text-sm font-semibold text-foreground">相关视频</Text>
                <Each of={work.related.slice(0, 15)} key={(entry) => `${entry.kind}:${entry.id}`}>
                  {(entry) => <Button variant="row" size="compact" class="justify-start" accessibilityLabel={entry().title} onPress={() => {
                    const next = workRoute(entry().kind, entry().id);
                    if (next) props.onOpen(next);
                  }}><Text class="min-w-0 flex-1 truncate text-sm text-foreground">{entry().title}</Text></Button>}
                </Each>
              </If>
            </Scroll>
          </If>
          </View>
        </If>
      </View>
      <If when={!props.fullScreen && (!props.compact || props.sidebar)}>
        <PlayerActionBar testID="video-playback-actions" leading={
          <If when={notice()}><Text accessibilityLiveRegion="polite" class="min-w-0 flex-1 truncate text-sm text-muted-foreground">{notice()}</Text></If>
        }>
          <If when={kind !== "acfun"}>
            <PlayerActionButton icon="download" label="下载当前集…" testID="video-download-current" disabled={lease.loading()} onPress={chooseDownload} />
          </If>
          <PlayerActionButton icon="link-2" label="复制链接" onPress={copyLink} />
          <PlayerActionButton icon="external-link" label="在浏览器中打开" onPress={() => void openUrl(webUrl).catch(() => notice.set("无法打开浏览器。"))} />
        </PlayerActionBar>
      </If>
      <DownloadDialog open={download() !== null} target={download()} onOpenChange={(open) => { if (!open) download.set(null); }} onStarted={() => notice.set("已加入下载队列，可到关注页查看。")} />
    </View>
  );
}
