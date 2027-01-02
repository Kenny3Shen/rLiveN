import { batch, cleanup, Clipboard, computed, effect, openUrl, platform, resource, Scroll, signal, Text, untracked, View, type JSX, type ViewRef } from "nsh";
import { Video as NativeVideo, type VideoDetail, type VideoHistoryItem, type VideoPart, type VideoQuality } from "rlive-native";
import { DownloadDialog, type DownloadTarget } from "../downloads";
import { PlayerActionBar, PlayerActionButton } from "../player/PlayerActionBar";
import { PlayerAudioOnlyButton } from "../player/PlayerAudioOnly";
import { createPlayerFullscreen, isPortraitMediaSize } from "../player/fullscreen";
import { createPlayerSidebar, mobilePortrait, portraitStageHeight } from "../player/mobileLayout";
import { SeekablePlayer, type PlaybackClock } from "../player/SeekablePlayer";
import { playerAudioMuted, playerAudioVolume } from "../player/playerAudioPreference";
import { DanmakuAppearanceSettingsSection } from "../settings/DanmakuAppearanceSettingsSection";
import { DanmakuFilterSettingsSection } from "../settings/DanmakuFilterSettingsSection";
import { VideoDubbingSettingsSection } from "../settings/VideoDubbingSettingsSection";
import { Button, FeedbackToasts, Icon, IconButton, MediaActionTile, mediaIconSize, SwapIcon } from "../ui";
import { createDrawerMotion, createEntrance, createTabTransition, spinMotion } from "../ui/motion";
import { SwipePage, SwipePages } from "../ui/SwipePages";
import { ImageTransition } from "../ui/imageTransition";
import { MediaHoverMenu, MediaHoverPopover, MediaMenuHeading, MediaMenuOption, MediaMenuSeparator, MediaPanel, MediaPopoverOption } from "../ui/MediaPopup";
import { MediaSelect } from "../ui/MediaSelect";
import { VideoOverlays } from "./VideoOverlays";
import { createVideoSecondaryCaptions, readCaptionCues } from "./videoCaptions";
import { VideoComments } from "./VideoComments";
import { videoErrorText } from "./videoFeed";
import { VideoDanmakuList, VideoDanmakuToggle, createVideoDanmaku } from "./VideoDanmaku";
import { VideoDanmakuComposer } from "./VideoDanmakuComposer";
import { SIDEBAR_TABS, VideoRelatedPanel, VideoSidebarSkeleton, VideoSidebarTabs, type SidebarTab } from "./VideoPlaybackSidebar";
import { videoPageUrl, type VideoRoute, type VideoWorkKind } from "./routes";
import { useVideoFavorites } from "./videoFavorites";
import { isVideoFinished, savePlaybackProgress, shouldReportVideoProgress, videoLibrary } from "./videoLibrary";
import { isMobile } from "../shell/device";
import { createVideoDubbing, dubbingLanguages } from "./videoDubbing";

export type WorkRoute = { kind: VideoWorkKind; id: string; partId?: string };

const windowsCaptions = platform.os === "windows";
const CaptionPopup = windowsCaptions ? MediaHoverPopover : MediaHoverMenu;
const CaptionOption = windowsCaptions ? MediaPopoverOption : MediaMenuOption;

function VideoStageNotice(props: { message: string; failed: boolean; testID: string }) {
  return <If when={props.message}>
    {(message) => <View class="max-w-80 flex-row items-center gap-2 rounded-lg bg-media-popover px-3 py-2" testID={props.testID}>
      <If when={!props.failed}>
        <View class={`shrink-0 ${spinMotion}`}><Icon name="loader-circle" size={16} tone="media" /></View>
      </If>
      <Text accessibilityLiveRegion="polite" class={props.failed ? "min-w-0 text-sm text-destructive" : "min-w-0 text-sm text-media-controls-foreground"}>{message()}</Text>
    </View>}
  </If>;
}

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

function followingPart(work: VideoDetail, part: VideoPart) {
  const index = work.parts.findIndex((entry) => entry.id === part.id);
  const next = index < 0 ? undefined : work.parts[index + 1];
  if (next) return { part: next, collection: false };
  const collection = work.collection?.parts;
  const collectionIndex = collection?.findIndex((entry) => entry.bvid === work.id) ?? -1;
  const nextWork = collectionIndex < 0 ? undefined : collection?.[collectionIndex + 1];
  return nextWork ? { part: nextWork, collection: true } : undefined;
}

export function VideoPlayback(props: {
  route: WorkRoute;
  active?: boolean;
  onBack: () => void;
  onHome: () => void;
  onOpen: (route: VideoRoute) => void;
  onWindowFillChange: (filled: boolean) => void;
}) {
  const isActive = () => props.active !== false;
  const transition = ImageTransition();
  const selectedWork = signal<WorkRoute | null>(null);
  const activeWork = computed(() => selectedWork() ?? props.route);
  const detail = resource(activeWork, async (route) => {
    const work = await NativeVideo.detail(route.kind, route.id);
    const history = await videoLibrary.get(route.kind, work.id).catch(() => null);
    const first = selectPart(work, route, history);
    if (!first) throw new Error("平台未提供可播放的分集。");
    return { route, work, first, history };
  });
  const partId = signal<string | null>(null);
  const preferredQuality = signal<string | null>(null);
  const autoNext = signal(true);
  const repeat = signal(false);
  const { open: sidebar, set: setSidebar, defaultOpen: defaultSidebar } = createPlayerSidebar();
  const showDanmaku = signal(true);
  const audioOnly = signal(false);
  const panel = signal<SidebarTab>("related");
  const partsOpen = signal(!isMobile);
  const collectionOpen = signal<boolean | null>(null);
  const windowFill = signal(false);
  const popupOpen = signal(false);
  const mediaSize = signal<{ width: number; height: number } | null>(null);
  const fullscreen = createPlayerFullscreen({
    canEnter: isActive,
    popupOpen: () => !isActive() || popupOpen(),
    onEscape: () => windowFill() ? setWindowFill(false) : back(),
    canEscapeWindowed: isActive,
    mobileOrientation: () => (isPortraitMediaSize(mediaSize()) ? "portrait" : "landscape"),
  });
  const immersive = () => fullscreen.fullScreen() || windowFill();
  const sidebarVisible = () => sidebar() && (!immersive() || (isMobile && !mobilePortrait()));

  function back() {
    if (isMobile && !mobilePortrait() && sidebar()) setSidebar(false);
    else if (fullscreen.fullScreen()) fullscreen.restoreWindowMode(true);
    else if (isMobile && sidebar() !== defaultSidebar()) setSidebar(defaultSidebar());
    else props.onBack();
  }

  function setWindowFill(filled: boolean) {
    windowFill.set(filled);
    props.onWindowFillChange(filled);
  }

  cleanup(() => { if (windowFill()) props.onWindowFillChange(false); });
  const currentPart = computed(() => {
    if (detail.state() !== "ready") return [];
    const ready = detail();
    if (!ready || ready.route !== activeWork()) return [];
    const part = ready.work.parts.find((part) => part.id === partId()) ?? ready.first;
    return [{ work: ready.work, part, resume: resumePosition(part, ready.history) }];
  });

  function selectCollectionPart(part: VideoPart) {
    if (!part.bvid || part.bvid === currentPart()[0]?.work.id) return;
    const id = part.bvid;
    batch(() => {
      if (isActive()) transition?.reset();
      partId.set(null);
      selectedWork.set({ kind: "ugc", id, partId: part.id });
    });
  }

  function selectPartById(part: VideoPart) {
    if (part.id === currentPart()[0]?.part.id) return;
    if (isActive()) transition?.reset();
    partId.set(part.id);
  }

  function nextPart() {
    const current = currentPart()[0];
    const next = current && followingPart(current.work, current.part);
    if (!next) return;
    if (next.collection) selectCollectionPart(next.part);
    else selectPartById(next.part);
  }

  return (
    <View
      class="min-h-0 flex-1"
      style={{ display: isActive() ? "flex" : "none" }}
      accessibilityElementsHidden={!isActive()}
      testID="video-playback"
    >
      <If when={!currentPart().length}>
        <View class="min-h-0 flex-1 bg-player-page">
          <View class={mobilePortrait() ? "min-h-0 flex-1 flex-col" : "min-h-0 flex-1 flex-row"}>
            <VideoStageFrame stacked={sidebarVisible() && mobilePortrait() && detail.state() !== "errored"}>
              <SeekablePlayer
                controls="video"
                title=""
                active={isActive()}
                loadingLabel="正在加载视频资料"
                error={detail.state() === "errored" ? videoErrorText(detail.error(), "无法获取视频资料。") : null}
                onBack={back} onRetry={() => void detail.refetch()}
                fullscreen={fullscreen} windowFill={windowFill()} onWindowFillChange={setWindowFill}
                hudLeading={<VideoHomeButton onPress={props.onHome} />}
                hudActions={<VideoHudActions kind={activeWork().kind} audioOnly={audioOnly()} />}
                centerAction={activeWork().kind !== "acfun" ? <VideoDanmakuComposer /> : undefined}
                overlayAction={<VideoOverlayActions bilibili={activeWork().kind !== "acfun"} showDanmaku={showDanmaku()} />}
                panelAction={<If when={isMobile || !immersive()}><VideoSidebarToggle visible={sidebar()} fullScreen={fullscreen.fullScreen()} onPress={() => setSidebar(!sidebar())} onToggleFullScreen={fullscreen.toggleFullScreen} /></If>}
              />
            </VideoStageFrame>
            <If when={(!isMobile || detail.state() !== "errored") && (sidebarVisible() || (isMobile && !mobilePortrait()))}>
              <VideoSidebarFrame visible={sidebarVisible()} onClose={() => setSidebar(false)}>
                <If when={detail.state() !== "errored"}><VideoSidebarSkeleton /></If>
              </VideoSidebarFrame>
            </If>
          </View>
          <If when={!isMobile && !immersive()}><VideoPlaybackActions kind={props.route.kind} /></If>
        </View>
      </If>
      <Each of={currentPart()} key={(entry) => `${entry.work.kind}:${entry.work.id}:${entry.part.id}`}>
        {(data) => <VideoPartPlayback
          detail={data().work} part={data().part} kind={props.route.kind} resume={data().resume}
          active={isActive()} fullscreen={fullscreen} windowFill={windowFill()} immersive={immersive()}
          onBack={back} onHome={props.onHome} onOpen={props.onOpen} onWindowFillChange={setWindowFill}
          onPopupChange={popupOpen.set} onMediaSize={mediaSize.set}
          onNextPart={followingPart(data().work, data().part) ? nextPart : undefined}
          onSelectPart={selectPartById} onSelectCollectionPart={selectCollectionPart}
          partsOpen={partsOpen()} collectionOpen={collectionOpen() ?? (!isMobile && data().work.parts.length <= 1)}
          onPartsOpenChange={partsOpen.set} onCollectionOpenChange={collectionOpen.set}
          selectedQuality={preferredQuality()} onQuality={preferredQuality.set}
          repeat={repeat()} onRepeat={() => repeat.update((value) => !value)}
          autoNext={autoNext()} onAutoNext={() => autoNext.update((value) => !value)}
          showDanmaku={showDanmaku()} onDanmaku={() => showDanmaku.update((value) => !value)}
          sidebar={sidebarVisible()} onSidebar={() => setSidebar(!sidebar())}
          onDanmakuSettings={() => batch(() => { setSidebar(true); panel.set("settings"); })}
          audioOnly={audioOnly()} onAudioOnly={() => audioOnly.update((value) => !value)}
          panel={panel()} onPanel={panel.set}
        />}
      </Each>
    </View>
  );
}

function VideoHomeButton(props: { onPress: () => void }) {
  if (isMobile) return null;
  return <IconButton icon="home" label="返回视频首页" placement="bottom" size="media" tone="media" onPress={props.onPress} />;
}

function VideoHudActions(props: {
  kind: VideoWorkKind;
  audioOnly: boolean;
  onAudioOnly?: () => void;
  onOpenShorts?: () => void;
  favorite?: boolean;
  favoriteBusy?: boolean;
  onFavorite?: () => void;
  children?: JSX.Element;
}) {
  const favoriteButton = () => (
    <IconButton icon={props.favorite ? "star-filled" : "star"} label={props.favorite ? "取消收藏" : "收藏视频"}
      placement="bottom" size="media" selected={props.favorite} disabled={!props.onFavorite || props.favoriteBusy}
      testID="video-favorite-toggle" onPress={props.onFavorite} />
  );
  return <>
    <If when={isMobile} else={<PlayerAudioOnlyButton active={props.audioOnly} disabled={!props.onAudioOnly} testID="video-audio-only" onPress={() => props.onAudioOnly?.()} />}>
      {favoriteButton()}
    </If>
    <If when={props.kind === "ugc"}>
      <IconButton icon="smartphone" label="看短视频" placement="bottom" size="media" disabled={!props.onOpenShorts} onPress={props.onOpenShorts} />
    </If>
    <If when={!isMobile}>{favoriteButton()}</If>
    {props.children ?? <IconButton icon="ellipsis" label="更多播放操作" placement="bottom" size="media" disabled testID="video-more-actions" />}
  </>;
}

function VideoOverlayActions(props: {
  bilibili: boolean;
  showDanmaku: boolean;
  onDanmaku?: () => void;
  children?: JSX.Element;
}) {
  return <>
    <If when={props.bilibili}>
      {props.children ?? <IconButton icon="captions-off" label="平台字幕" size="media" disabled testID="video-captions-toggle" />}
    </If>
    <VideoDanmakuToggle visible={props.showDanmaku} onToggle={props.onDanmaku} />
  </>;
}

function VideoSidebarToggle(props: { visible: boolean; fullScreen: boolean; onPress: () => void; onToggleFullScreen: () => void }) {
  if (isMobile) return (
    <If when={mobilePortrait()} else={
      <IconButton
        icon={props.visible ? "panel-right-close" : "panel-right-open"}
        label={props.visible ? "隐藏视频详情" : "显示视频详情"}
        testID="video-sidebar-toggle" size="media" tone="media" onPress={props.onPress}
      />
    }>
      <IconButton
        icon={props.fullScreen ? "minimize-2" : "maximize-2"}
        label={props.fullScreen ? "退出全屏" : "全屏观看"}
        testID="video-sidebar-toggle" size="media" tone="media" onPress={props.onToggleFullScreen}
      />
    </If>
  );
  return <IconButton icon={props.visible ? "panel-right-close" : "panel-right-open"} label={props.visible ? "隐藏侧栏" : "显示侧栏"} testID="video-sidebar-toggle" size="media" tone="media" selected={props.visible} onPress={props.onPress} />;
}

function VideoSidebarFrame(props: { visible: boolean; children: JSX.Element; onClose: () => void; settings?: boolean; canCloseSwipe?: boolean }) {
  const reveal = isMobile ? undefined : createEntrance("forward");
  const drawer = () => isMobile && !mobilePortrait();
  const motion = isMobile ? createDrawerMotion({
    enabled: drawer,
    visible: () => props.visible,
    canSwipe: () => !props.settings && props.canCloseSwipe !== false,
    onClose: () => props.onClose(),
  }) : undefined;
  return (
    <If when={!drawer() || motion?.rendered()}>
      <View style={{ pointerEvents: props.visible ? "auto" : "none" }} class={drawer() ? "absolute inset-0 z-30 flex-row justify-end" : mobilePortrait() ? "min-h-0 flex-1" : "shrink-0"}>
        <If when={drawer()}>
          <View
            testID="video-sidebar-backdrop"
            class="absolute inset-0 bg-media-stage/45"
            style={{ ...motion?.backdropStyle(), pointerEvents: props.visible ? "auto" : "none" }}
            accessible={false}
            onPress={props.onClose}
          />
        </If>
        <View role={drawer() ? "dialog" : "region"} accessibilityLabel={isMobile ? "视频详情" : "视频侧栏"} testID="video-playback-sidebar"
          style={drawer() ? { ...motion?.style(), pointerEvents: props.visible ? "auto" : "none" } : mobilePortrait() ? undefined : reveal}
          accessibilityElementsHidden={drawer() && !props.visible}
          importantForAccessibility={drawer() && !props.visible ? "no-hide-descendants" : "auto"}
          pan={motion?.pan()}
          panActivation={motion?.panActivation()}
          onPanEnd={motion?.onPanEnd()}
          class={`min-h-0 overflow-hidden border-border-subtle bg-sidebar ${drawer() ? "w-[88%] max-w-[360px] rounded-l-2xl border-l shadow-xl" : mobilePortrait() ? "w-full flex-1 border-t" : "w-80 flex-1 border-l xl:w-[340px]"}`}>
          {props.children}
        </View>
      </View>
    </If>
  );
}

function VideoStageFrame(props: { stacked: boolean; children: JSX.Element }) {
  return (
    <View class={props.stacked ? "relative w-full shrink-0" : "relative min-h-0 min-w-0 flex-1"}
      style={props.stacked ? { height: portraitStageHeight() } : undefined}>
      {props.children}
    </View>
  );
}

function VideoPlaybackActions(props: {
  kind: VideoWorkKind;
  notice?: string;
  onDownload?: () => void;
  onCopy?: () => void;
  onOpenLink?: () => void;
}) {
  return (
    <PlayerActionBar testID="video-playback-actions" leading={
      <If when={props.notice}><Text accessibilityLiveRegion="polite" class="min-w-0 flex-1 truncate text-sm text-muted-foreground">{props.notice}</Text></If>
    }>
      <If when={props.kind !== "acfun"}>
        <PlayerActionButton icon="download" label="下载当前集" testID="video-download-current" disabled={!props.onDownload} onPress={() => props.onDownload?.()} />
      </If>
      <PlayerActionButton icon="link-2" label="复制链接" disabled={!props.onCopy} onPress={() => props.onCopy?.()} />
      <PlayerActionButton icon="external-link" label="在浏览器中打开" disabled={!props.onOpenLink} onPress={() => props.onOpenLink?.()} />
    </PlayerActionBar>
  );
}

function VideoPartPlayback(props: {
  detail: VideoDetail;
  part: VideoPart;
  kind: VideoWorkKind;
  resume: number;
  active: boolean;
  fullscreen: ReturnType<typeof createPlayerFullscreen>;
  immersive: boolean;
  windowFill: boolean;
  onWindowFillChange: (filled: boolean) => void;
  onPopupChange: (open: boolean) => void;
  onMediaSize?: (size: { width: number; height: number } | null) => void;
  onBack: () => void;
  onHome: () => void;
  onOpen: (route: VideoRoute) => void;
  onNextPart?: () => void;
  onSelectPart: (part: VideoPart) => void;
  onSelectCollectionPart: (part: VideoPart) => void;
  partsOpen: boolean;
  collectionOpen: boolean;
  onPartsOpenChange: (open: boolean) => void;
  onCollectionOpenChange: (open: boolean) => void;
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
  const favorites = useVideoFavorites();
  const favorite = () => favorites.has(work);
  const toggleFavorite = () => favorites.toggle({
    kind, id: work.id, title: work.title, cover: work.cover,
    author: work.author, authorId: work.authorId ?? null,
    duration: work.parts.length === 1 ? work.parts[0].duration : 0,
  });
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
  const captionSelectOpen = signal(false);
  let captionOffButton: ViewRef | null = null;
  let focusCaptionOptions = false;
  const actionsOpen = signal(false);
  let afterActionsClose: (() => void) | undefined;
  const filterOpen = signal(false);
  const commentDialogOpen = signal(false);
  const selectedCaption = signal<string | null>(null);
  effect(() => {
    if (props.active) return;
    untracked(() => {
      afterActionsClose = undefined;
      actionsOpen.set(false);
      captionOpen.set(false);
    });
  });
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
  const playerMeta = resource(
    () => work.siteId === "bilibili" ? `${work.id}:${part.id}` : undefined,
    () => NativeVideo.playerMeta(kind, work.id, part.id),
  );
  const captions = () => playerMeta()?.subtitles ?? [];
  const captionsDisabled = () => !props.active || (!captions().length && playerMeta.state() !== "errored");
  const primaryCaptionTrack = computed(() => captions().find((track) => track.lan === selectedCaption()));
  const captionSource = () => primaryCaptionTrack()?.url;
  const captionCues = resource(captionSource, async (url) => readCaptionCues(await NativeVideo.subtitle(url)));
  const primaryCaptionCues = () => captionSource() && captionCues.state() === "ready" ? captionCues() : undefined;
  const secondaryCaption = createVideoSecondaryCaptions({
    enabled: windowsCaptions,
    active: () => props.active && !props.audioOnly,
    tracks: captions,
    primaryTrack: primaryCaptionTrack,
    primaryCues: primaryCaptionCues,
    position: () => clock().advanced ? clock().position : resume(),
  });
  const dubbing = createVideoDubbing({
    tracks: captions,
    active: () => props.active,
    clock,
    volume: () => playerAudioMuted() ? 0 : playerAudioVolume(),
    playbackSession: () => lease.state() === "ready" ? lease()?.sessionId ?? "" : "",
    position: () => clock().advanced ? clock().position : resume(),
  });
  const timelinePreview = resource(
    () => work.siteId === "bilibili" && Boolean(part.cid) && Boolean(part.bvid || work.id) ? `${part.bvid ?? work.id}:${part.aid ?? work.id}:${part.cid}` : undefined,
    async () => NativeVideo.timelinePreview(part.bvid ?? (work.id.startsWith("BV") ? work.id : ""), part.aid ?? (work.id.startsWith("BV") ? "" : work.id.replace(/^av/, "")), part.cid ?? 0),
  );
  const danmaku = createVideoDanmaku({ kind, id: work.id, partId: part.id, clock,
    initialPosition: props.resume, active: () => props.active && ((props.showDanmaku && !props.audioOnly) || (props.sidebar && props.panel === "danmaku")),
  });
  const sidebarStats = resource(() => kind === "ugc" && (part.cid ?? 0) > 0, () =>
    NativeVideo.sidebarStats(work.id, part.cid ?? 0, work.authorId).catch(() => undefined));
  const follows = resource(() => kind === "ugc" && Boolean(work.authorId), () => videoLibrary.load());
  const followed = () => follows()?.follows.some((value) => value.mid === work.authorId) ?? false;
  const savingFollow = signal(false);

  function selectCaption(language: string | null) {
    if (selectedCaption() === language) return;
    batch(() => {
      selectedCaption.set(language);
      secondaryCaption.select(null);
    });
  }

  function captionAction(action: () => void) {
    action();
    if (windowsCaptions) captionOpen.set(false);
  }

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
    dubbing.update();
    if (!props.active || !next.advanced || next.seeking || next.position < 3) return;
    watch = next;
    if (shouldReportVideoProgress(next.position, lastReport)) saveClock(next);
  }

  function openShorts() {
    if (watch) saveClock(watch);
    if (props.windowFill) props.onWindowFillChange(false);
    if (isMobile) props.fullscreen.restoreWindowMode();
    const dimension = work.dimension;
    const portrait = dimension && (dimension.rotate % 2 === 0 ? dimension.height > dimension.width : dimension.width > dimension.height);
    props.onOpen({
      kind: "shorts", id: work.id, resume: clock().advanced ? clock().position : resume(),
      initial: {
        kind: "ugc", siteId: work.siteId, id: work.id, cid: part.cid, aid: part.aid,
        title: work.title, cover: work.cover, author: work.author, authorId: work.authorId,
        authorAvatar: work.authorAvatar, duration: part.duration, publishedAt: work.publishedAt,
        playCount: work.playCount, commentCount: work.commentCount, dimension: work.dimension,
        orientation: portrait ? "portrait" : "unknown",
      },
    });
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

  function openDescriptionLink(url: string) {
    void openUrl(url).then((result) => {
      if (!result.opened) notice.set("没有可用的浏览器打开此链接。");
    }).catch(() => notice.set("无法打开浏览器。"));
  }

  function moreAction(action: () => void) {
    if (!actionsOpen()) return;
    afterActionsClose = action;
    actionsOpen.set(false);
  }

  function finishAction() {
    const action = afterActionsClose;
    afterActionsClose = undefined;
    if (!closed && props.active && !actionsOpen()) action?.();
  }

  const canDownload = () => kind !== "acfun" && lease.state() === "ready";
  const sidebarTabIndex = () => SIDEBAR_TABS.findIndex((tab) => tab.id === props.panel);
  const sidebarTabTransition = createTabTransition(() => props.panel, sidebarTabIndex);

  cleanup(() => {
    closed = true;
    seek = undefined;
    props.onPopupChange(false);
    if (sessionId) NativeVideo.close(sessionId);
    if (watch) saveClock(watch);
  });

  return (
    <View class="min-h-0 flex-1 bg-player-page">
      <View class={mobilePortrait() ? "relative min-h-0 flex-1 flex-col" : "relative min-h-0 flex-1 flex-row"}>
        <VideoStageFrame stacked={mobilePortrait() && props.sidebar}>
        <SeekablePlayer
          controls="video"
          title={clock().advanced ? (work.parts.length > 1 ? `${work.title}  ${part.title}` : work.title) : ""}
          mediaArtist={work.author}
          mediaAlbum={work.siteId === "acfun" ? "AcFun" : "哔哩哔哩"}
          active={props.active}
          outputVolume={dubbing.gain()}
          src={lease.state() === "ready" ? lease()?.url : undefined}
          error={lease.state() === "errored" ? videoErrorText(lease.error(), "无法获取视频流。") : null}
          resume={resume()} duration={part.duration}
          chapters={playerMeta()?.chapters}
          timelinePreview={timelinePreview() && timelinePreview.state() === "ready" ? timelinePreview() : null}
          onBack={props.onBack} onRetry={retry} onClock={onClock} onMediaSize={props.onMediaSize} onEnded={onEnded}
          onSeekReady={(jump) => { seek = jump; }} repeat={props.repeat}
          fullscreen={props.fullscreen} windowFill={props.windowFill} onWindowFillChange={props.onWindowFillChange}
          onNext={props.onNextPart} audioOnly={props.audioOnly}
          dialogOpen={download() !== null || actionsOpen() || captionOpen() || filterOpen() || commentDialogOpen()}
          onDialogOpenChange={props.onPopupChange}
          renderOverlay={(mediaClock) => <VideoOverlays clock={mediaClock} danmaku={props.showDanmaku ? danmaku.items() : []} appearance={danmaku.appearance()} captions={primaryCaptionCues() ?? []} secondaryCaptions={secondaryCaption.cues()} />}
          stageActions={
            <If when={platform.os === "windows" && props.active && (secondaryCaption.notice() || dubbing.notice())}>
              <View class="absolute inset-x-3 top-14 items-end gap-2" style={{ pointerEvents: "none" }}>
                <VideoStageNotice message={secondaryCaption.notice()} failed={secondaryCaption.failed()} testID="video-caption-notice" />
                <VideoStageNotice message={dubbing.notice()} failed={dubbing.status().failed} testID="video-dubbing-notice" />
              </View>
            </If>
          }
          hudLeading={<VideoHomeButton onPress={props.onHome} />}
          hudActions={<VideoHudActions kind={kind} audioOnly={props.audioOnly}
            favorite={favorite()} favoriteBusy={favorites.busy()} onFavorite={toggleFavorite}
            onAudioOnly={clock().advanced ? props.onAudioOnly : undefined} onOpenShorts={openShorts}>
            <MediaPanel title="播放操作" open={actionsOpen()} onClose={finishAction} onOpenChange={(open) => {
              if (open) afterActionsClose = undefined;
              actionsOpen.set(open);
            }} placement="bottom" popupClass="w-[512px] p-1.5"
              trigger={(onPress) => <IconButton icon="ellipsis" label="更多播放操作" placement="bottom" size="media" tone="media" selected={actionsOpen()} class={actionsOpen() ? "bg-media-control-hover" : undefined} testID="video-more-actions" onPress={onPress} />}>
              <View testID="video-more-actions-menu" accessibilityLabel="播放操作" class="flex-col">
                <If when={!isMobile}><Text role="header" class="text-sm font-semibold leading-5 text-media-controls-foreground">播放操作</Text></If>
                <View role="group" accessibilityLabel="播放操作" class={isMobile ? "mt-2 grid w-full grid-cols-3 gap-1" : kind === "acfun" ? "mt-2 grid w-full grid-cols-4 gap-1.5" : "mt-2 grid w-full grid-cols-5 gap-1.5"}>
                  <If when={isMobile} else={
                    <MediaActionTile icon="star" label={favorite() ? "取消收藏" : "收藏视频"} accessibleName={favorite() ? "取消收藏" : "收藏视频"} selected={favorite()} disabled={favorites.busy()} testID="video-more-favorite" onPress={() => moreAction(toggleFavorite)} />
                  }>
                    <MediaActionTile icon={props.audioOnly ? "headphones" : "video-off"} label={props.audioOnly ? "恢复画面" : "仅播声音"}
                      accessibleName={props.audioOnly ? "恢复画面" : "仅播声音"} selected={props.audioOnly} disabled={!clock().advanced}
                      testID="video-more-audio-only" onPress={() => moreAction(props.onAudioOnly)} />
                  </If>
                  <MediaActionTile icon="settings" label="弹幕设置" accessibleName="弹幕设置" disabled={props.immersive} testID="video-more-danmaku-settings" onPress={() => moreAction(props.onDanmakuSettings)} />
                  <If when={kind !== "acfun"}><MediaActionTile icon="download" label="下载当前集" accessibleName="下载当前集" disabled={!canDownload()} testID="video-more-download" onPress={() => moreAction(chooseDownload)} /></If>
                  <MediaActionTile icon="link-2" label="复制链接" accessibleName="复制链接" testID="video-more-copy-link" onPress={() => moreAction(copyLink)} />
                  <MediaActionTile icon="external-link" label="在浏览器中打开" accessibleName="在浏览器中打开" testID="video-more-open-link" onPress={() => moreAction(openLink)} />
                </View>
              </View>
            </MediaPanel>
          </VideoHudActions>}
          centerAction={work.siteId === "bilibili" ? (
            <VideoDanmakuComposer playback={part.aid && part.cid ? { aid: part.aid, cid: part.cid, clock, onSent: danmaku.refreshAt } : null} />
          ) : undefined}
          playbackQualities={
            <If when={confirmedQualities().length}>
              <MediaMenuHeading label="清晰度" />
              <Each of={confirmedQualities()} key={(quality) => quality.id}>
                {(quality) => <MediaMenuOption size="compact" label={quality().label} checked={lease()?.quality === quality().id} disabled={!quality().available || lease.loading()} onSelect={() => {
                  if (lease()?.quality !== quality().id) batch(() => { resume.set(clock().position); props.onQuality(quality().id); });
                }} />}
              </Each>
              <MediaMenuSeparator />
            </If>
          }
          playbackOptions={<>
            <MediaMenuHeading label="播放选项" />
            <MediaMenuOption size="compact" label="循环播放" checked={props.repeat} toggle onSelect={props.onRepeat} />
            <If when={work.parts.length > 1 || work.collection?.parts.length}><MediaMenuOption size="compact" label="自动切集" checked={props.autoNext} toggle onSelect={props.onAutoNext} /></If>
          </>}
          overlayAction={<VideoOverlayActions bilibili={work.siteId === "bilibili"} showDanmaku={props.showDanmaku} onDanmaku={props.onDanmaku}>
              <CaptionPopup
                open={captionOpen()}
                {...(windowsCaptions ? { keepOpen: captionSelectOpen() } : {})}
                disabled={captionsDisabled}
                glass={false}
                placement="top" align="end" offset={6} margin={8}
                radiusClass="rounded-xl" popupClass={windowsCaptions ? "w-52 p-1" : "w-44 p-1"}
                accessibilityLabel="平台字幕菜单"
                onOpenChange={({ open, reason }) => {
                  focusCaptionOptions = open && reason === "triggerPress";
                  captionOpen.set(open);
                }}
                onOpen={() => {
                  if (focusCaptionOptions) captionOffButton?.focus();
                }}
                trigger={(events) => (
                  <Button {...events} variant="media" size="media" accessibilityLabel="平台字幕" disabled={captionsDisabled()}
                    selected={selectedCaption() !== null} testID="video-captions-toggle"
                    class={captionOpen() ? "bg-media-control-hover" : undefined}>
                    <SwapIcon name={selectedCaption() ? "captions" : "captions-off"} size={mediaIconSize()} tone="media" />
                  </Button>
                )}
              >
                  <MediaMenuHeading label="字幕" />
                  <CaptionOption label="关闭字幕" checked={selectedCaption() === null} testID="video-captions-off"
                    viewRef={(node) => { captionOffButton = node; }} onSelect={() => captionAction(() => selectCaption(null))} />
                  <If when={windowsCaptions && captions().length > 0}>
                    <View class="gap-1.5 px-2.5 py-1">
                      <View class="flex-row items-center gap-2">
                        <Text class="text-sm text-media-controls-foreground">主字幕</Text>
                        <View class="min-w-0 flex-1">
                          <MediaSelect fullWidth label="主字幕" testID="video-captions-primary-select" placeholder="未选择"
                            onOpenChange={captionSelectOpen.set}
                            items={captions().map((track) => ({ value: track.lan, title: track.label }))}
                            value={selectedCaption()} onChange={selectCaption} />
                        </View>
                      </View>
                      <View class="flex-row items-center gap-2">
                        <Text class="text-sm text-media-controls-foreground">副字幕</Text>
                        <View class="min-w-0 flex-1">
                          <MediaSelect fullWidth label="副字幕" testID="video-captions-secondary-select"
                            onOpenChange={captionSelectOpen.set}
                            disabled={secondaryCaption.options().length === 0}
                            items={[{ value: "", title: "关闭副字幕" }, ...secondaryCaption.options().map((option) => ({ value: option.language, title: option.label }))]}
                            value={secondaryCaption.selected() ?? ""}
                            onChange={(value) => secondaryCaption.select(secondaryCaption.options().find((option) => option.language === value) ?? null)} />
                        </View>
                      </View>
                    </View>
                  </If>
                  <If when={!windowsCaptions}>
                    <Each of={captions()} key={(track) => track.lan}>
                      {(track) => <MediaMenuOption label={track().label} checked={selectedCaption() === track().lan}
                        onSelect={() => selectCaption(track().lan)} />}
                    </Each>
                  </If>
                  <If when={playerMeta.state() === "errored"}>
                    <CaptionOption label="重试读取字幕列表" onSelect={() => captionAction(() => void playerMeta.refetch())} />
                  </If>
                  <If when={captionSource() && captionCues.state() === "errored"}>
                    <CaptionOption label="重试加载字幕" onSelect={() => captionAction(() => void captionCues.refetch())} />
                  </If>
                  <If when={secondaryCaption.failed()}>
                    <CaptionOption label="重试加载副字幕" onSelect={() => captionAction(secondaryCaption.retry)} />
                  </If>
                  <If when={windowsCaptions && captions().length > 0}>
                    <MediaMenuSeparator />
                    <MediaMenuHeading label="AI 配音" />
                    <View class="flex-row items-center gap-2 px-2.5 py-1">
                      <Text class="text-sm text-media-controls-foreground">语言</Text>
                      <View class="min-w-0 flex-1">
                        <MediaSelect fullWidth label="配音语言" testID="video-dubbing-language"
                          onOpenChange={captionSelectOpen.set} items={dubbingLanguages}
                          value={dubbing.language()} onChange={(value) => captionAction(() => dubbing.select(value))} />
                      </View>
                    </View>
                  </If>
              </CaptionPopup>
          </VideoOverlayActions>}
          panelAction={
            <If when={isMobile || !props.immersive}>
              <VideoSidebarToggle visible={props.sidebar} fullScreen={props.fullscreen.fullScreen()} onPress={props.onSidebar} onToggleFullScreen={props.fullscreen.toggleFullScreen} />
            </If>
          }
        />
        </VideoStageFrame>
        <If when={(isMobile || props.immersive) && notice()}>
          {(message) => <View class="absolute right-3 top-14 max-w-80 rounded-lg bg-media-popover px-3 py-2" style={{ pointerEvents: "none" }}>
            <Text accessibilityLiveRegion="polite" class="text-sm text-media-controls-foreground">{message()}</Text>
          </View>}
        </If>
        <If when={(isMobile && !mobilePortrait()) || props.sidebar}>
          <VideoSidebarFrame visible={props.sidebar} onClose={props.onSidebar} settings={props.panel === "settings"} canCloseSwipe={props.panel === "related"}>
            <VideoSidebarTabs panel={props.panel} onPanel={props.onPanel} onClose={props.onSidebar} commentCount={work.commentCount} danmakuCount={danmaku.items().length || undefined} />
            <SwipePages index={sidebarTabIndex()} count={SIDEBAR_TABS.length} transition={sidebarTabTransition}
              enabled={props.active && props.sidebar && !commentDialogOpen() && !filterOpen()}
              direction={isMobile && !mobilePortrait() && props.panel === "related" ? "left" : undefined}
              onIndexChange={(index) => props.onPanel(SIDEBAR_TABS[index].id)}>
              <SwipePage index={1} keepMounted>
                <VideoComments kind={kind} id={kind === "acfun" ? work.id : part.aid || work.id} onSeek={(seconds) => seek?.(seconds)} onDialogOpenChange={commentDialogOpen.set} />
              </SwipePage>
              <SwipePage index={2}>
                <VideoDanmakuList danmaku={danmaku} clock={clock} onSeek={(seconds) => seek?.(seconds)} />
              </SwipePage>
              <SwipePage index={3}>
                <FeedbackToasts>
                  <Scroll class="min-h-0 flex-1" contentClass="gap-4 p-3">
                    <If when={platform.os === "windows"}>
                      <VideoDubbingSettingsSection compact />
                    </If>
                    <DanmakuAppearanceSettingsSection title="视频飘屏" compact onSaved={danmaku.setAppearance} />
                    <DanmakuFilterSettingsSection compact video onSaved={danmaku.setFilter} onDialogOpenChange={filterOpen.set} />
                  </Scroll>
                </FeedbackToasts>
              </SwipePage>
              <SwipePage index={0}>
                <VideoRelatedPanel work={work} part={part} kind={kind} stats={sidebarStats()} followed={followed()}
                  followDisabled={follows.loading() || follows.state() === "errored"} following={savingFollow()}
                  onFollow={() => void changeFollow()} onOpen={props.onOpen} onSelectPart={props.onSelectPart} onSelectCollectionPart={props.onSelectCollectionPart}
                  onSeek={(seconds) => seek?.(seconds)} onOpenUrl={openDescriptionLink}
                  partsOpen={props.partsOpen} collectionOpen={props.collectionOpen}
                  onPartsOpenChange={props.onPartsOpenChange} onCollectionOpenChange={props.onCollectionOpenChange} />
              </SwipePage>
            </SwipePages>
          </VideoSidebarFrame>
        </If>
      </View>
      <If when={!isMobile && !props.immersive}>
        <VideoPlaybackActions kind={kind} notice={notice()} onDownload={canDownload() ? chooseDownload : undefined} onCopy={copyLink} onOpenLink={openLink} />
      </If>
      <DownloadDialog open={download() !== null} target={download()} onOpenChange={(open) => { if (!open) download.set(null); }} onStarted={() => notice.set("已加入下载队列，可到关注页查看。")} />
    </View>
  );
}
