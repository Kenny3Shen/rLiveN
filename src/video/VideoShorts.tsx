import { cleanup, computed, effect, resource, signal, Text, untracked, View, type ViewRef } from "nsh";
import { Video as NativeVideo, type VideoCard } from "rlive-native";
import { AnchorAvatar } from "../follow/AnchorAvatar";
import { formatOnline } from "../live/liveModel";
import { createPlayerFullscreen } from "../player/fullscreen";
import { SeekablePlayer, type PlaybackClock } from "../player/SeekablePlayer";
import { Button, IconButton, LoadingIndicator, Tab, Tabs } from "../ui";
import { createEntrance } from "../ui/motion";
import { createShortsFeed } from "./shortsFeed";
import type { VideoRoute } from "./routes";
import { VideoComments } from "./VideoComments";
import { createVideoDanmaku } from "./VideoDanmaku";
import { VideoDanmakuComposer } from "./VideoDanmakuComposer";
import { VideoOverlays } from "./VideoOverlays";
import { videoErrorText } from "./videoFeed";
import { isVideoProgressWorthKeeping, savePlaybackProgress, shouldReportVideoProgress } from "./videoLibrary";

export function VideoShorts(props: {
  active: boolean;
  route: Extract<VideoRoute, { kind: "shorts" }>;
  onBack: () => void;
  onOpen: (route: VideoRoute) => void;
}) {
  const comments = signal(false);
  const dialog = signal(false);
  const popup = signal(false);
  const info = signal(true);
  const showDanmaku = signal(false);
  let refreshDanmaku: ((seconds: number) => void) | undefined;
  const canStep = () => props.active && !comments() && !popup();
  const initial = props.route.initial;
  const portrait = signal(!initial || initial.orientation === "portrait");
  const vertical = createShortsFeed(props.route.id, () => portrait() && canStep(), {
    initial: portrait() ? initial : undefined, portraitOnly: true,
  });
  const mixed = createShortsFeed(props.route.id, () => !portrait() && canStep(), {
    initial: portrait() ? undefined : initial, portraitOnly: false,
  });
  const feed = () => portrait() ? vertical : mixed;
  const card = computed(() => feed().current());
  const entries = computed(() => card() ? [card()!] : []);
  const clock = signal<PlaybackClock>({ position: 0, duration: 0, advanced: false, running: false, seeking: false, rate: 1 });
  const resume = signal(props.route.resume ?? 0);
  let seek: ((position: number) => void) | undefined;
  let commentTrigger: ViewRef | null = null;
  let sessionId: string | undefined;
  let disposed = false;
  let lastReport: number | null = null;
  let savedPosition = -1;
  let watch: { item: VideoCard; clock: PlaybackClock } | undefined;

  function closeComments() {
    comments.set(false);
    commentTrigger?.focus();
  }

  function back() {
    if (comments()) closeComments();
    else props.onBack();
  }

  const fullscreen = createPlayerFullscreen({
    canEnter: () => props.active,
    popupOpen: () => !props.active || popup() || dialog(),
    onEscape: back,
  });

  effect(() => {
    canStep();
    portrait();
    untracked(() => { vertical.start(); mixed.start(); });
  });

  function saveProgress() {
    if (!watch || Math.abs(watch.clock.position - savedPosition) < 0.1) return;
    const { item, clock: current } = watch;
    lastReport = Date.now();
    savedPosition = current.position;
    savePlaybackProgress({
      kind: "ugc", oid: item.id, title: item.title, cover: item.cover, author: item.author,
      partTitle: item.title, bvid: item.id, cid: item.cid ?? 0, aid: item.aid ?? "", epId: "", partId: "",
      progress: current.position, duration: current.duration, watchedAt: lastReport,
    });
  }

  function closeSession() {
    if (sessionId) NativeVideo.close(sessionId);
    sessionId = undefined;
  }

  const lease = resource(card, async (item, { signal: abort }) => {
    closeSession();
    const playback = await NativeVideo.open("ugc", item.id, item.cid ? String(item.cid) : null, null);
    if (disposed || abort.aborted || card() !== item) NativeVideo.close(playback.sessionId);
    else sessionId = playback.sessionId;
    return { item, playback };
  });
  const playback = () => lease.state() === "ready" && lease()?.item === card() ? lease()?.playback : undefined;
  const started = computed(() => clock().advanced && playback() ? card() : undefined);
  const meta = resource(started, async (item) => ({
    item, meta: await NativeVideo.playerMeta("ugc", item.id, item.cid ? String(item.cid) : null),
  }));

  function onClock(current: PlaybackClock) {
    clock.set(current);
    const item = card();
    if (!props.active || !item || !playback() || !current.advanced || current.seeking || !isVideoProgressWorthKeeping(current.position)) return;
    watch = { item, clock: current };
    if (shouldReportVideoProgress(current.position, lastReport)) saveProgress();
  }

  let previous = props.route.initial;
  effect(() => {
    const item = card();
    if (previous === item) return;
    if (!item) closeSession();
    previous = item;
    saveProgress();
    lastReport = null;
    watch = undefined;
    savedPosition = -1;
    resume.set(0);
  });
  cleanup(() => {
    disposed = true;
    closeSession();
    saveProgress();
  });

  function retry(position: number) {
    if (!card()) return feed().retry();
    if (clock().advanced) resume.set(position);
    void lease.refetch();
  }

  function detail() {
    const item = card();
    if (!item) return;
    saveProgress();
    props.onOpen({ kind: "ugc", id: item.id, partId: item.cid ? String(item.cid) : undefined });
  }

  function step(direction: -1 | 1) {
    if (!canStep() || !card()) return;
    if (direction < 0) feed().previous();
    else feed().next();
  }

  return (
    <View testID="video-shorts" class="min-h-0 flex-1 flex-row bg-media-stage" style={{ display: props.active ? "flex" : "none" }} accessibilityElementsHidden={!props.active}>
      <SeekablePlayer controls="shorts" title="" itemKey={card()?.id} active={props.active} fullscreen={fullscreen} repeat
        src={playback()?.url} duration={card()?.duration} resume={resume()} loadingLabel="正在加载短视频"
        error={!card() ? feed().error() : lease.state() === "errored" ? videoErrorText(lease.error(), "无法获取视频流。") : null}
        hudActions={
          <Tabs accessibilityLabel="短视频画幅" orientation="horizontal" class="bg-media-stage/60 p-0.5" indicatorClass="inset-y-0.5 bg-media-control-hover">
            <Tab accessibilityLabel="竖屏" selected={portrait()} testID="shorts-portrait" disabled={comments()} onPress={() => portrait.set(true)}
              class="min-h-7 hover:bg-media-control-hover active:bg-media-control-hover">
              <Text class="text-sm font-medium text-media-controls-foreground/70 group-selected:text-media-controls-foreground">竖屏</Text>
            </Tab>
            <Tab accessibilityLabel="混合" selected={!portrait()} testID="shorts-mixed" disabled={comments()} onPress={() => portrait.set(false)}
              class="min-h-7 hover:bg-media-control-hover active:bg-media-control-hover">
              <Text class="text-sm font-medium text-media-controls-foreground/70 group-selected:text-media-controls-foreground">混合</Text>
            </Tab>
          </Tabs>
        }
        onBack={back} onRetry={retry} onStep={step} onClock={onClock} onSeekReady={(jump) => { seek = jump; }}
        dialogOpen={dialog()} onDialogOpenChange={popup.set}
        chapters={meta()?.item === card() ? meta()?.meta.chapters : undefined}
        stageActions={
          <If when={card() && !comments()}>
            <View class="absolute inset-y-0 right-4 justify-center gap-3" style={{ pointerEvents: "box-none" }}>
              <IconButton icon="chevron-up" label="上一条短视频" tooltip="上一条短视频 (↑)" size="media" placement="left" class="bg-media-stage/50" disabled={!feed().hasPrevious()} onPress={() => step(-1)} />
              <IconButton icon="chevron-down" label="下一条短视频" tooltip="下一条短视频 (↓)" size="media" placement="left" class="bg-media-stage/50" disabled={feed().waiting()} onPress={() => step(1)} />
            </View>
            <If when={feed().waiting() || feed().error()}>
              <View class="absolute inset-x-0 top-14 items-center" style={{ pointerEvents: "box-none" }}>
                <View class="max-w-md flex-row items-center gap-2 rounded-lg bg-media-popover px-3 py-2">
                  <If when={feed().waiting()} else={<>
                    <Text role="alert" class="min-w-0 shrink text-sm text-media-controls-foreground">{feed().error()}</Text>
                    <Button variant="media" size="sm" label="重试" onPress={() => feed().retry()} />
                  </>}><LoadingIndicator tone="media" label="正在加载下一条短视频" /></If>
                </View>
              </View>
            </If>
          </If>
        }
        mediaInfo={
          <If when={info() && card()}>
            <Each of={entries()} key={(item) => item.id}>
              {(item) => <ShortsInfo item={item()} />}
            </Each>
          </If>
        }
        renderOverlay={(mediaClock) => <If when={showDanmaku() && started() && props.active}>
          <Each of={entries()} key={(item) => item.id}>
            {(item) => <ShortsDanmaku item={item()} clock={mediaClock} onReady={(refresh) => { refreshDanmaku = refresh; }} />}
          </Each>
        </If>}
        centerAction={
          <Each of={entries()} key={(item) => item.id}>
            {(item) => <VideoDanmakuComposer playback={item().aid && item().cid ? {
              aid: item().aid!, cid: item().cid!, clock, onSent: (seconds) => refreshDanmaku?.(seconds),
            } : null} />}
          </Each>
        }
        overlayAction={<>
          <IconButton icon={showDanmaku() ? "message-square-text" : "message-square-off"} label={showDanmaku() ? "关闭飘屏" : "开启飘屏"} size="media" disabled={!card()} selected={showDanmaku()} onPress={() => showDanmaku.update((shown) => !shown)} />
          <IconButton icon="info" label={info() ? "隐藏视频信息" : "显示视频信息"} size="media" disabled={!card()} selected={info()} onPress={() => info.update((shown) => !shown)} />
          <Button variant="media" size="sm" label={card()?.commentCount ? `评论 ${formatOnline(card()!.commentCount!)}` : "评论"} accessibilityLabel={comments() ? "收起评论" : "查看评论"}
            disabled={!card()} selected={comments()} viewRef={(node) => { commentTrigger = node; }} onPress={() => comments() ? closeComments() : comments.set(true)} />
          <Button variant="media" size="sm" label="视频详情" disabled={!card()} onPress={detail} />
        </>}
      />
      <If when={comments() && card()}>
        <ShortsComments item={card()!} onSeek={(seconds) => seek?.(seconds)} onDialogOpenChange={dialog.set} onClose={closeComments} />
      </If>
    </View>
  );
}

function ShortsInfo(props: { item: VideoCard }) {
  const reveal = createEntrance("up");
  return <View testID="shorts-info" class="flex-row items-center gap-3 py-1" style={reveal}>
    <AnchorAvatar class="size-10" name={() => props.item.author} face={() => props.item.authorAvatar} />
    <View class="min-w-0 flex-1 gap-1">
      <View class="flex-row items-center gap-3">
        <Text class="min-w-0 shrink truncate text-sm font-medium text-media-controls-foreground">{props.item.author}</Text>
        <If when={props.item.playCount > 0}><Text class="text-xs text-media-controls-foreground/80">{`${formatOnline(props.item.playCount)} 次播放`}</Text></If>
      </View>
      <Text accessibilityLiveRegion="polite" class="line-clamp-2 text-base font-semibold text-media-controls-foreground">{props.item.title}</Text>
    </View>
  </View>;
}

function ShortsDanmaku(props: { item: VideoCard; clock: () => PlaybackClock; onReady: (refresh?: (seconds: number) => void) => void }) {
  const danmaku = createVideoDanmaku({ kind: "ugc", id: props.item.id, partId: String(props.item.cid ?? ""),
    initialPosition: 0, clock: props.clock, active: () => true });
  props.onReady(danmaku.refreshAt);
  cleanup(() => props.onReady());
  return <VideoOverlays clock={props.clock} danmaku={danmaku.items()} appearance={danmaku.appearance()} captions={[]} />;
}

function ShortsComments(props: { item: VideoCard; onSeek: (seconds: number) => void; onDialogOpenChange: (open: boolean) => void; onClose: () => void }) {
  const reveal = createEntrance("forward");
  return <View testID="shorts-comments" role="region" accessibilityLabel="短视频评论" style={reveal} class="min-h-0 w-80 shrink-0 bg-sidebar xl:w-[340px]">
    <View class="h-11 flex-row items-center justify-between border-b border-border-subtle px-3">
      <Text role="header" class="text-sm font-semibold text-foreground">评论</Text>
      <IconButton icon="x" label="关闭评论" size="iconSm" onPress={props.onClose} />
    </View>
    <VideoComments kind="ugc" id={props.item.aid || props.item.id} onSeek={props.onSeek} onDialogOpenChange={props.onDialogOpenChange} />
  </View>;
}
