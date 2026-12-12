import { batch, cleanup, Clipboard, computed, Image, openUrl, resource, Scroll, signal, Text, View } from "nsh";
import { Video as NativeVideo, type VideoDetail, type VideoHistoryItem, type VideoPart, type VideoQuality } from "rlive-native";
import { DownloadDialog, type DownloadTarget } from "../downloads";
import { AnchorAvatar } from "../follow/AnchorAvatar";
import { PlayerActionBar, PlayerActionButton } from "../player/PlayerActionBar";
import { PlayerAudioOnlyButton } from "../player/PlayerAudioOnly";
import { createPlayerFullscreen } from "../player/fullscreen";
import { SeekablePlayer, type PlaybackClock } from "../player/SeekablePlayer";
import { DanmakuAppearanceSettingsSection } from "../settings/DanmakuAppearanceSettingsSection";
import { DanmakuFilterSettingsSection } from "../settings/DanmakuFilterSettingsSection";
import { Button, EmptyState, Icon, IconButton, LoadingIndicator, PageTab, PageTabs, Surface } from "../ui";
import { MediaPopover } from "../ui/MediaPopup";
import { formatMediaTime } from "../ui/MediaTimeline";
import { readCaptionCues, VideoOverlays } from "./VideoOverlays";
import { VideoComments } from "./VideoComments";
import { videoCover, videoErrorText } from "./VideoCatalog";
import { VideoDanmakuList, createVideoDanmaku } from "./VideoDanmaku";
import { VideoDanmakuComposer } from "./VideoDanmakuComposer";
import { videoPageUrl, workRoute, type VideoRoute, type VideoWorkKind } from "./routes";
import { isVideoFinished, shouldReportVideoProgress, videoLibrary } from "./videoLibrary";

export type WorkRoute = { kind: VideoWorkKind; id: string; partId?: string };

const SIDEBAR_TABS = [
  { id: "related", label: "相关视频" }, { id: "comments", label: "评论" },
  { id: "danmaku", label: "弹幕" }, { id: "settings", label: "设置" },
] as const;
type SidebarTab = (typeof SIDEBAR_TABS)[number]["id"];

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
  onHome: () => void;
  onOpen: (route: VideoRoute) => void;
  onWindowFillChange: (filled: boolean) => void;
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
  const audioOnly = signal(false);
  const panel = signal<SidebarTab>("related");
  const windowFill = signal(false);
  const popupOpen = signal(false);
  const fullscreen = createPlayerFullscreen({
    canEnter: () => true,
    popupOpen,
    onEscape: () => windowFill() ? setWindowFill(false) : props.onBack(),
  });
  const immersive = () => fullscreen.fullScreen() || windowFill();

  function setWindowFill(filled: boolean) {
    windowFill.set(filled);
    props.onWindowFillChange(filled);
  }

  cleanup(() => { if (windowFill()) props.onWindowFillChange(false); });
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
          compact={props.compact === true} fullscreen={fullscreen} windowFill={windowFill()} immersive={immersive()}
          onBack={props.onBack} onHome={props.onHome} onOpen={props.onOpen} onWindowFillChange={setWindowFill}
          onPopupChange={popupOpen.set}
          onNextShort={props.onNextShort} onPrevShort={props.onPrevShort}
          onNextPart={data().part.id === data().work.parts.at(-1)?.id ? undefined : nextPart}
          onSelectPart={partId.set}
          selectedQuality={preferredQuality()} onQuality={preferredQuality.set}
          repeat={repeat()} onRepeat={() => repeat.update((value) => !value)}
          autoNext={autoNext()} onAutoNext={() => autoNext.update((value) => !value)}
          showDanmaku={showDanmaku()} onDanmaku={() => showDanmaku.update((value) => !value)}
          sidebar={sidebar() && !immersive()} onSidebar={() => sidebar.update((value) => !value)}
          onDanmakuSettings={() => batch(() => { sidebar.set(true); panel.set("settings"); })}
          audioOnly={audioOnly()} onAudioOnly={() => audioOnly.update((value) => !value)}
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
  fullscreen: ReturnType<typeof createPlayerFullscreen>;
  immersive: boolean;
  windowFill: boolean;
  onWindowFillChange: (filled: boolean) => void;
  onPopupChange: (open: boolean) => void;
  onBack: () => void;
  onHome: () => void;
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
  onDanmakuSettings: () => void;
  audioOnly: boolean;
  onAudioOnly: () => void;
  panel: SidebarTab;
  onPanel: (panel: SidebarTab) => void;
}) {
  const work = props.detail;
  const part = props.part;
  const kind = props.kind;
  const webUrl = videoPageUrl(kind, kind === "pgc" && part.epId ? `ep${part.epId.replace(/^ep/, "")}` : work.id);
  const request = signal(0);
  const confirmedQualities = signal<VideoQuality[]>([]);
  let sessionId: string | undefined;
  let closed = false;
  let seek: ((seconds: number) => void) | undefined;
  const resume = signal(props.resume);
  let lastReport: number | null = null;
  let lastSavedPosition = -1;
  let watch: PlaybackClock | undefined;
  const notice = signal("");
  const download = signal<DownloadTarget | null>(null);
  const clock = signal<PlaybackClock>({ position: 0, duration: part.duration, rate: 1, advanced: false, running: false, seeking: false });
  const captionOpen = signal(false);
  const actionsOpen = signal(false);
  const filterOpen = signal(false);
  const descriptionOpen = signal(false);
  const selectedCaption = signal<string | null>(null);
  const lease = resource(() => ({ quality: props.selectedQuality, request: request() }), async ({ quality }, { signal: abort }) => {
    if (sessionId) NativeVideo.close(sessionId);
    sessionId = undefined;
    const response = await NativeVideo.open(kind, work.id, part.id, quality);
    if (abort.aborted || closed) {
      NativeVideo.close(response.sessionId);
    } else {
      sessionId = response.sessionId;
      confirmedQualities.update((previous) => {
        const available = new Set(previous.filter((entry) => entry.available).map((entry) => entry.id));
        return response.qualities.map((entry) => available.has(entry.id) ? { ...entry, available: true } : entry);
      });
    }
    return response;
  });
  const captions = resource(() => work.siteId === "bilibili", () => NativeVideo.subtitles(kind, work.id, part.id));
  const captionSource = () => captions()?.find((track) => track.lan === selectedCaption())?.url;
  const captionCues = resource(captionSource, async (url) => readCaptionCues(await NativeVideo.subtitle(url)));
  const danmaku = createVideoDanmaku({ kind, id: work.id, partId: part.id, clock,
    initialPosition: props.resume, active: () => (props.showDanmaku && !props.audioOnly) || (props.sidebar && props.panel === "danmaku"),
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

  function onClock(next: PlaybackClock) {
    clock.set(next);
    if (!next.advanced || next.seeking || next.position < 3) return;
    watch = next;
    if (shouldReportVideoProgress(next.position, lastReport)) saveClock(next);
  }

  function onEnded() {
    if (watch) {
      watch = { ...watch, position: watch.duration || watch.position };
      saveClock(watch);
    }
    if (props.autoNext) props.onNextPart?.();
  }

  function retry(seconds: number) {
    batch(() => { if (clock().advanced) resume.set(seconds); request.update((value) => value + 1); });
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
    const qualities = confirmedQualities()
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

  function openLink() {
    void openUrl(webUrl).catch(() => notice.set("无法打开浏览器。"));
  }

  function moreAction(action: () => void) {
    actionsOpen.set(false);
    action();
  }

  const canDownload = () => kind !== "acfun" && lease.state() === "ready";

  cleanup(() => {
    closed = true;
    props.onPopupChange(false);
    if (sessionId) NativeVideo.close(sessionId);
    if (watch) saveClock(watch);
  });

  return (
    <View class="min-h-0 flex-1 bg-background">
      <View class="relative min-h-0 flex-1 flex-row">
        <SeekablePlayer
          title={work.parts.length > 1 ? `${work.title}  ${part.title}` : work.title}
          src={lease.state() === "ready" ? lease()?.url : undefined}
          error={lease.state() === "errored" ? videoErrorText(lease.error(), "无法获取视频流。") : null}
          resume={resume()} duration={part.duration}
          onBack={props.onBack} onRetry={retry} onClock={onClock} onEnded={onEnded}
          onSeekReady={(jump) => { seek = jump; }} repeat={props.repeat}
          fullscreen={props.fullscreen} windowFill={props.windowFill} onWindowFillChange={props.onWindowFillChange}
          onNext={props.onNextPart} audioOnly={props.audioOnly}
          dialogOpen={download() !== null || actionsOpen() || captionOpen() || filterOpen()}
          onDialogOpenChange={props.onPopupChange}
          renderOverlay={(mediaClock) => <VideoOverlays clock={mediaClock} danmaku={props.showDanmaku ? danmaku.items() : []} appearance={danmaku.appearance()} captions={captionSource() && captionCues.state() === "ready" ? captionCues() ?? [] : []} />}
          hudLeading={<IconButton icon="home" label="返回视频首页" placement="bottom" size="media" tone="media" onPress={props.onHome} />}
          hudActions={<>
            <PlayerAudioOnlyButton active={props.audioOnly} disabled={!clock().advanced} testID="video-audio-only" onPress={props.onAudioOnly} />
            <If when={kind === "ugc" && !props.compact}>
              <IconButton icon="video" label="看短视频" placement="bottom" size="media" tone="media" onPress={() => props.onOpen({ kind: "shorts", id: work.id })} />
            </If>
            <If when={props.onPrevShort}><IconButton icon="chevron-left" label="上一条短视频" size="media" tone="media" onPress={props.onPrevShort} /></If>
            <If when={props.onNextShort}><IconButton icon="chevron-right" label="下一条短视频" size="media" tone="media" onPress={props.onNextShort} /></If>
            <MediaPopover open={actionsOpen()} onOpenChange={({ open }) => actionsOpen.set(open)} placement="bottom" align="end" radiusClass="rounded-xl" popupClass="w-44 gap-1 p-2"
              trigger={<IconButton icon="ellipsis" label="更多播放操作" placement="bottom" size="media" tone="media" />}>
              <Button variant="media" size="compact" label="弹幕设置" disabled={props.immersive} onPress={() => moreAction(props.onDanmakuSettings)} />
              <If when={kind !== "acfun"}><Button variant="media" size="compact" label="下载当前集…" disabled={!canDownload()} onPress={() => moreAction(chooseDownload)} /></If>
              <Button variant="media" size="compact" label="复制链接" onPress={() => moreAction(copyLink)} />
              <Button variant="media" size="compact" label="在浏览器中打开" onPress={() => moreAction(openLink)} />
            </MediaPopover>
          </>}
          centerAction={work.siteId === "bilibili" && part.aid && part.cid ? (
            <VideoDanmakuComposer aid={part.aid} cid={part.cid} clock={clock} onSent={danmaku.refreshAt} />
          ) : undefined}
          playbackOptions={<>
            <If when={confirmedQualities().length}>
              <Text role="header" class="text-sm font-medium text-media-controls-foreground">清晰度</Text>
              <View class="flex-row flex-wrap gap-1">
                <Each of={confirmedQualities()} key={(quality) => quality.id}>
                  {(quality) => <Button variant="media" size="compact" label={quality().label} selected={lease()?.quality === quality().id} disabled={!quality().available || lease.loading()} onPress={() => {
                    if (lease()?.quality !== quality().id) batch(() => { resume.set(clock().position); props.onQuality(quality().id); });
                  }} />}
                </Each>
              </View>
            </If>
            <View class="flex-row flex-wrap gap-1">
              <Button variant="media" size="compact" label="循环播放" selected={props.repeat} onPress={props.onRepeat} />
              <If when={work.parts.length > 1}><Button variant="media" size="compact" label="自动切集" selected={props.autoNext} onPress={props.onAutoNext} /></If>
            </View>
          </>}
          overlayAction={<>
            <If when={captions()?.length || captions.state() === "errored"}>
              <MediaPopover open={captionOpen()} onOpenChange={({ open }) => captionOpen.set(open)} placement="top" radiusClass="rounded-xl" popupClass="w-36 gap-1 p-2"
                trigger={<IconButton icon={selectedCaption() ? "captions" : "captions-off"} label="平台字幕" size="media" tone="media" selected={selectedCaption() !== null} />}>
                <Button variant="media" size="compact" label="关闭字幕" selected={!selectedCaption()} onPress={() => { selectedCaption.set(null); captionOpen.set(false); }} />
                <Each of={captions() ?? []} key={(track) => track.lan}>
                  {(track) => <Button variant="media" size="compact" label={track().label} selected={selectedCaption() === track().lan} onPress={() => { selectedCaption.set(track().lan); captionOpen.set(false); }} />}
                </Each>
                <If when={captions.state() === "errored"}>
                  <Button variant="media" label="重试读取字幕列表" size="compact" onPress={() => void captions.refetch()} />
                </If>
                <If when={captionSource() && captionCues.state() === "errored"}>
                  <Button variant="media" label="重试加载字幕" size="compact" onPress={() => void captionCues.refetch()} />
                </If>
              </MediaPopover>
            </If>
            <IconButton icon={props.showDanmaku ? "message-square-text" : "message-square-off"} label={props.showDanmaku ? "关闭飘屏" : "开启飘屏"} size="media" tone="media" selected={props.showDanmaku} onPress={props.onDanmaku} />
          </>}
          panelAction={
            <If when={!props.immersive}>
              <IconButton icon={props.sidebar ? "panel-right-close" : "panel-right-open"} label={props.sidebar ? "隐藏侧栏" : "显示侧栏"} testID="video-sidebar-toggle" size="media" tone="media" selected={props.sidebar} onPress={props.onSidebar} />
            </If>
          }
        />
        <If when={props.immersive && notice()}>
          {(message) => <View class="absolute right-3 top-14 max-w-80 rounded-lg bg-media-popover px-3 py-2" style={{ pointerEvents: "none" }}>
            <Text accessibilityLiveRegion="polite" class="text-sm text-media-controls-foreground">{message()}</Text>
          </View>}
        </If>
        <If when={props.sidebar}>
          <View role="region" accessibilityLabel="视频侧栏" testID="video-playback-sidebar" class="min-h-0 w-80 shrink-0 border-l border-border-subtle bg-sidebar xl:w-[340px]">
          <View class="h-11 shrink-0 border-b border-border-subtle">
            <PageTabs label="视频侧栏" compact>
              <Each of={SIDEBAR_TABS} key={(tab) => tab.id}>
                {(tab) => <PageTab compact label={tab().label} testID={`video-sidebar-${tab().id}`} selected={props.panel === tab().id} onPress={() => props.onPanel(tab().id)} />}
              </Each>
            </PageTabs>
          </View>
          <If when={props.panel === "comments"}>
            <VideoComments kind={kind} id={kind === "acfun" ? work.id : part.aid || work.id} onSeek={(seconds) => seek?.(seconds)} />
          </If>
          <If when={props.panel === "danmaku"}>
            <VideoDanmakuList danmaku={danmaku} clock={clock} onSeek={(seconds) => seek?.(seconds)} />
          </If>
          <If when={props.panel === "settings"}>
            <Scroll class="min-h-0 flex-1" contentClass="gap-4 p-3">
              <DanmakuAppearanceSettingsSection title="视频飘屏" compact onSaved={danmaku.setAppearance} />
              <DanmakuFilterSettingsSection compact video onSaved={danmaku.setFilter} onDialogOpenChange={filterOpen.set} />
            </Scroll>
          </If>
          <If when={props.panel === "related"}>
            <Scroll class="min-h-0 flex-1" contentClass="gap-2 p-3">
              <Surface class="gap-2 p-3">
              <If when={work.author || work.authorId}>
                <View class="min-w-0 flex-row items-center gap-2">
                  <AnchorAvatar name={() => work.author || "视频作者"} face={() => work.authorAvatar} class="size-11" />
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
                <Text role="header" class="text-base font-semibold leading-6 text-foreground">{work.title}</Text>
                <If when={kind === "pgc" && part.title}><Text class="text-sm font-medium text-foreground">{part.title}</Text></If>
                <View class="min-w-0 flex-row flex-wrap gap-x-3 gap-y-1">
                  <If when={work.playCount > 0}><Text class="text-xs text-muted-foreground">{work.playCount.toLocaleString("zh-CN")} 播放</Text></If>
                  <If when={work.danmakuCount > 0}><Text class="text-xs text-muted-foreground">{work.danmakuCount.toLocaleString("zh-CN")} 弹幕</Text></If>
                  <If when={work.commentCount > 0}><Text class="text-xs text-muted-foreground">{work.commentCount.toLocaleString("zh-CN")} 评论</Text></If>
                </View>
                <If when={work.description || work.tags?.length}>
                  <Button variant="row" size="compact" class="self-start" label={descriptionOpen() ? "收起简介" : "展开简介"} selected={descriptionOpen()} onPress={() => descriptionOpen.update((open) => !open)} />
                  <If when={descriptionOpen()}>
                    <If when={work.description}><Text class="text-sm leading-relaxed text-muted-foreground">{work.description}</Text></If>
                    <If when={work.tags?.length}><Text class="text-xs leading-5 text-muted-foreground">{work.tags.join("  ")}</Text></If>
                  </If>
                </If>
              </Surface>
              <If when={work.parts.length > 1}>
                <Surface class="gap-1 p-2">
                  <View class="flex-row items-center justify-between px-2 pb-1">
                    <Text role="header" class="text-sm font-semibold text-foreground">{kind === "pgc" ? "分集" : "选集"}</Text>
                    <Text class="text-xs tabular-nums text-muted-foreground">{work.parts.findIndex((entry) => entry.id === part.id) + 1}/{work.parts.length}</Text>
                  </View>
                  <Each of={work.parts} key={(entry) => entry.id}>
                    {(entry) => {
                      const title = () => entry().title || `第 ${entry().index} 集`;
                      return (
                        <Button variant="row" size="compact" class="w-full min-w-0 justify-start" selected={entry().id === part.id} accessibilityLabel={title()} onPress={() => props.onSelectPart(entry().id)}>
                          <Text class="w-8 shrink-0 text-xs tabular-nums text-muted-foreground">{kind === "ugc" ? `P${entry().index}` : entry().index}</Text>
                          <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{title()}</Text>
                          <If when={entry().duration > 0}><Text class="shrink-0 text-xs tabular-nums text-muted-foreground">{formatMediaTime(entry().duration)}</Text></If>
                        </Button>
                      );
                    }}
                  </Each>
                </Surface>
              </If>
              <If when={work.related.length}>
                <Text role="header" class="px-1 pt-1 text-sm font-semibold text-foreground">相关视频</Text>
                <Each of={work.related} key={(entry) => `${entry.kind}:${entry.id}`}>
                  {(entry) => <Button variant="row" size="compact" class="h-auto min-h-16 min-w-0 justify-start p-1" accessibilityLabel={`打开 ${entry().title}`} onPress={() => {
                    const next = workRoute(entry().kind, entry().id);
                    if (next) props.onOpen(next);
                  }}>
                    <View class="h-[54px] w-24 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
                      <If when={videoCover(entry().cover)} else={<Icon name="video" size={16} tone="muted" />}>
                        {(cover) => <Image src={cover()} class="size-full object-cover" accessible={false} />}
                      </If>
                    </View>
                    <View class="min-w-0 flex-1 gap-1">
                      <Text class="line-clamp-2 text-sm font-medium leading-5 text-foreground">{entry().title}</Text>
                      <If when={entry().author}><Text class="truncate text-xs text-muted-foreground">{entry().author}</Text></If>
                    </View>
                  </Button>}
                </Each>
              </If>
            </Scroll>
          </If>
          </View>
        </If>
      </View>
      <If when={!props.immersive && (!props.compact || props.sidebar)}>
        <PlayerActionBar testID="video-playback-actions" leading={
          <If when={notice()}><Text accessibilityLiveRegion="polite" class="min-w-0 flex-1 truncate text-sm text-muted-foreground">{notice()}</Text></If>
        }>
          <If when={kind !== "acfun"}>
            <PlayerActionButton icon="download" label="下载当前集…" testID="video-download-current" disabled={!canDownload()} onPress={chooseDownload} />
          </If>
          <PlayerActionButton icon="link-2" label="复制链接" onPress={copyLink} />
          <PlayerActionButton icon="external-link" label="在浏览器中打开" onPress={openLink} />
        </PlayerActionBar>
      </If>
      <DownloadDialog open={download() !== null} target={download()} onOpenChange={(open) => { if (!open) download.set(null); }} onStarted={() => notice.set("已加入下载队列，可到关注页查看。")} />
    </View>
  );
}
