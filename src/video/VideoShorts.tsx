import { cleanup, Clipboard, computed, effect, linkedSignal, resource, signal, Text, token, untracked, View, type ViewRef } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { Video as NativeVideo, type VideoCard } from "rlive-native";
import { AnchorAvatar } from "../follow/AnchorAvatar";
import { formatOnline } from "../live/liveModel";
import { createPlayerFullscreen } from "../player/fullscreen";
import type { PlaybackClock } from "../player/SeekablePlayer";
import { Button, Icon, IconButton, LoadingIndicator, SwapIcon, Tab, Tabs, type IconName } from "../ui";
import { createEntrance, iconMotion } from "../ui/motion";
import { createShortsFeed } from "./shortsFeed";
import { ShortsStage } from "./ShortsStage";
import { videoPageUrl, type VideoRoute } from "./routes";
import { VideoComments } from "./VideoComments";
import { createVideoDanmaku } from "./VideoDanmaku";
import { VideoDanmakuComposer } from "./VideoDanmakuComposer";
import { VideoOverlays } from "./VideoOverlays";
import { videoErrorText } from "./videoFeed";
import { isVideoProgressWorthKeeping, savePlaybackProgress, shouldReportVideoProgress, videoLibrary } from "./videoLibrary";

export function VideoShorts(props: {
  active: boolean;
  route: Extract<VideoRoute, { kind: "shorts" }>;
  onBack: () => void;
  onOpen: (route: VideoRoute) => void;
}) {
  const comments = signal(false);
  const dialog = signal(false);
  const popup = signal(false);
  const clean = signal(false);
  const showDanmaku = signal(false);
  const followedIds = signal<Set<string>>(new Set());
  const followBusy = signal(false);
  const notice = signal<string | null>(null);

  let refreshDanmaku: ((seconds: number) => void) | undefined;
  let triggerStageStep: ((direction: -1 | 1) => void) | undefined;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;

  const canStep = () => props.active && !popup();
  const initial = props.route.initial;
  const portrait = signal(!initial || initial.orientation === "portrait");
  const vertical = createShortsFeed(props.route.id, () => portrait() && canStep(), {
    initial: portrait() ? initial : undefined,
    portraitOnly: true,
  });
  const mixed = createShortsFeed(props.route.id, () => !portrait() && canStep(), {
    initial: portrait() ? undefined : initial,
    portraitOnly: false,
  });
  const feed = () => portrait() ? vertical : mixed;
  const card = computed(() => feed().current());
  const prevCard = computed(() => feed().previousItem());
  const nextCard = computed(() => feed().nextItem());
  const entries = computed(() => card() ? [card()!] : []);
  const clock = signal<PlaybackClock>({ position: 0, duration: 0, advanced: false, running: false, seeking: false, rate: 1 });
  const resume = linkedSignal(() => {
    const item = card();
    return item === props.route.initial ? props.route.resume ?? 0 : 0;
  });

  let seek: ((position: number) => void) | undefined;
  let commentTrigger: ViewRef | null = null;
  let sessionId: string | undefined;
  let disposed = false;
  let lastReport: number | null = null;
  let savedPosition = -1;
  let watch: { item: VideoCard; clock: PlaybackClock } | undefined;

  function showNotice(text: string) {
    if (noticeTimer !== undefined) clearTimeout(noticeTimer);
    notice.set(text);
    noticeTimer = setTimeout(() => {
      noticeTimer = undefined;
      notice.set(null);
    }, 2400);
  }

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

  // 加载本机已关注 UP 主集合
  effect(() => {
    if (!props.active) return;
    void videoLibrary.load().then(({ follows }) => {
      if (disposed) return;
      followedIds.set(new Set(follows.map((item) => item.mid)));
    }).catch(() => {});
  });

  effect(() => {
    canStep();
    portrait();
    untracked(() => {
      vertical.start();
      mixed.start();
    });
  });

  function saveProgress() {
    if (!watch || Math.abs(watch.clock.position - savedPosition) < 0.1) return;
    const { item, clock: current } = watch;
    lastReport = Date.now();
    savedPosition = current.position;
    savePlaybackProgress({
      kind: "ugc",
      oid: item.id,
      title: item.title,
      cover: item.cover,
      author: item.author,
      partTitle: item.title,
      bvid: item.id,
      cid: item.cid ?? 0,
      aid: item.aid ?? "",
      epId: "",
      partId: "",
      progress: current.position,
      duration: current.duration,
      watchedAt: lastReport,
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
  });

  cleanup(() => {
    disposed = true;
    if (noticeTimer !== undefined) clearTimeout(noticeTimer);
    closeSession();
    saveProgress();
  });

  function retry(position: number) {
    if (!card()) return feed().retry();
    if (clock().advanced) resume.set(position);
    void lease.refetch();
  }

  function openDetail() {
    const item = card();
    if (!item) return;
    saveProgress();
    props.onOpen({ kind: "ugc", id: item.id, partId: item.cid ? String(item.cid) : undefined });
  }

  function openAuthor(item: VideoCard) {
    if (!item.authorId) return;
    saveProgress();
    props.onOpen({ kind: "author", id: item.authorId, title: item.author });
  }

  async function toggleFollow(item: VideoCard) {
    if (!item.authorId || followBusy()) return;
    const mid = item.authorId;
    const wasFollowed = followedIds().has(mid);
    followBusy.set(true);
    try {
      if (wasFollowed) {
        await videoLibrary.remove(mid);
        if (disposed) return;
        const next = new Set(followedIds());
        next.delete(mid);
        followedIds.set(next);
        showNotice(`已取消关注 ${item.author}`);
      } else {
        await videoLibrary.upsert({ mid, name: item.author, face: item.authorAvatar ?? null, groupId: null });
        if (disposed) return;
        const next = new Set(followedIds());
        next.add(mid);
        followedIds.set(next);
        showNotice(`已关注 ${item.author}`);
      }
    } catch {
      if (!disposed) showNotice(wasFollowed ? "取消关注失败，请稍后重试" : "关注失败，请稍后重试");
    } finally {
      if (!disposed) followBusy.set(false);
    }
  }

  async function copyLink(item: VideoCard) {
    try {
      const result = await Clipboard.writeText(videoPageUrl("ugc", item.id));
      if (result === "failed") showNotice("复制链接失败");
      else showNotice("已复制视频链接");
    } catch {
      showNotice("复制链接失败");
    }
  }

  function commitStep(direction: -1 | 1) {
    if (!canStep() || !card()) return;
    if (direction < 0) feed().previous();
    else feed().next();
  }

  function requestStep(direction: -1 | 1) {
    if (!canStep() || !card()) return;
    if (triggerStageStep) triggerStageStep(direction);
    else commitStep(direction);
  }

  const currentFollowed = () => {
    const mid = card()?.authorId;
    return Boolean(mid && followedIds().has(mid));
  };

  return (
    <View
      testID="video-shorts"
      class="min-h-0 flex-1 flex-row bg-media-stage"
      style={{ display: props.active ? "flex" : "none" }}
      accessibilityElementsHidden={!props.active}
    >
      <ShortsStage
        active={props.active}
        currentItem={card()}
        previousItem={prevCard()}
        nextItem={nextCard()}
        hasPrevious={feed().hasPrevious()}
        src={playback()?.url}
        resume={resume()}
        loadingLabel="正在加载短视频"
        error={!card() ? feed().error() : lease.state() === "errored" ? videoErrorText(lease.error(), "无法获取视频流。") : null}
        clean={clean()}
        onToggleClean={() => clean.update((value) => !value)}
        fullscreen={fullscreen}
        dialogOpen={dialog()}
        onDialogOpenChange={popup.set}
        onBack={back}
        onRetry={retry}
        onStep={commitStep}
        onStepReady={(fn) => { triggerStageStep = fn; }}
        onClock={onClock}
        onSeekReady={(jump) => { seek = jump; }}
        hudActions={
          <Tabs
            accessibilityLabel="短视频画幅"
            orientation="horizontal"
            class="rounded-full bg-media-stage/55 p-0.5"
            indicatorClass="inset-y-0.5 rounded-full bg-media-control-hover"
          >
            <Tab
              accessibilityLabel="竖屏"
              selected={portrait()}
              testID="shorts-portrait"
              onPress={() => portrait.set(true)}
              class="min-h-7 rounded-full px-3 hover:bg-media-control-hover active:bg-media-control-hover"
            >
              <Text class="text-xs font-medium text-media-controls-foreground/75 group-selected:text-media-controls-foreground">竖屏</Text>
            </Tab>
            <Tab
              accessibilityLabel="混合"
              selected={!portrait()}
              testID="shorts-mixed"
              onPress={() => portrait.set(false)}
              class="min-h-7 rounded-full px-3 hover:bg-media-control-hover active:bg-media-control-hover"
            >
              <Text class="text-xs font-medium text-media-controls-foreground/75 group-selected:text-media-controls-foreground">混合</Text>
            </Tab>
          </Tabs>
        }
        statusBanner={
          <If when={notice() || feed().waiting() || feed().error()}>
            <View class="absolute inset-x-0 top-14 z-30 items-center" style={{ pointerEvents: "box-none" }}>
              <View class="max-w-md flex-row items-center gap-2 rounded-full bg-media-popover px-3.5 py-1.5 shadow-lg">
                <If when={notice()} else={
                  <If when={feed().waiting()} else={
                    <>
                      <Text role="alert" class="min-w-0 shrink text-xs text-media-controls-foreground">{feed().error()}</Text>
                      <Button variant="media" size="compact" label="重试" onPress={() => feed().retry()} />
                    </>
                  }>
                    <LoadingIndicator tone="media" label="正在加载下一条短视频" />
                  </If>
                }>
                  {(text) => <Text accessibilityLiveRegion="polite" class="text-xs font-medium text-media-controls-foreground">{text()}</Text>}
                </If>
              </View>
            </View>
          </If>
        }
        mediaInfo={
          <If when={card()}>
            <Each of={entries()} key={(item) => item.id}>
              {(item) => <ShortsInfo item={item()} onOpenAuthor={() => openAuthor(item())} />}
            </Each>
          </If>
        }
        actionRail={
          <If when={card()}>
            {(item) => (
              <View testID="shorts-action-rail" class="items-center gap-3.5" style={{ pointerEvents: "box-none" }}>
                {/* 1. 作者头像 + 快捷关注角标 */}
                <View class="relative pb-2.5 items-center">
                  <BaseButton
                    testID="shorts-author-avatar"
                    accessibilityLabel={item().authorId ? `查看 ${item().author} 的投稿` : item().author}
                    disabled={!item().authorId}
                    onPress={() => openAuthor(item())}
                    class={`rounded-full border-2 border-media-controls-foreground/85 ${iconMotion} focus-visible:ring-2 focus-visible:ring-ring`}
                  >
                    <AnchorAvatar class="size-11" name={() => item().author} face={() => item().authorAvatar} />
                  </BaseButton>
                  <If when={item().authorId}>
                    <BaseButton
                      testID="shorts-follow-button"
                      accessibilityLabel={currentFollowed() ? `取消关注 ${item().author}` : `关注 ${item().author}`}
                      disabled={followBusy()}
                      onPress={() => void toggleFollow(item())}
                      class={`absolute bottom-0 size-5 items-center justify-center rounded-full border border-media-stage shadow-sm ${iconMotion} focus-visible:ring-2 focus-visible:ring-ring ${
                        currentFollowed() ? "bg-card" : "bg-site-accent-bilibili"
                      }`}
                    >
                      <Icon
                        name={currentFollowed() ? "check" : "plus"}
                        size={12}
                        tone={currentFollowed() ? "success" : "media"}
                      />
                    </BaseButton>
                  </If>
                </View>

                {/* 2. 评论 */}
                <ShortsRailButton
                  testID="shorts-comment-button"
                  icon="scroll-text"
                  label={item().commentCount ? formatOnline(item().commentCount!) : "评论"}
                  accessibilityLabel={comments() ? "收起评论" : "查看评论"}
                  selected={comments()}
                  viewRef={(node) => { commentTrigger = node; }}
                  onPress={() => comments() ? closeComments() : comments.set(true)}
                />

                {/* 3. 飘屏弹幕 */}
                <ShortsRailButton
                  testID="shorts-danmaku-button"
                  icon={showDanmaku() ? "message-square-text" : "message-square-off"}
                  swap
                  label={showDanmaku() ? "弹幕开" : "弹幕"}
                  accessibilityLabel={showDanmaku() ? "关闭飘屏" : "开启飘屏"}
                  selected={showDanmaku()}
                  onPress={() => showDanmaku.update((shown) => !shown)}
                />

                {/* 4. 复制链接（分享位） */}
                <ShortsRailButton
                  testID="shorts-share-button"
                  icon="share-2"
                  label="复制链接"
                  accessibilityLabel="复制视频链接"
                  onPress={() => void copyLink(item())}
                />

                {/* 5. 视频详情 */}
                <ShortsRailButton
                  testID="shorts-detail-button"
                  icon="external-link"
                  label="详情"
                  accessibilityLabel="打开视频详情"
                  onPress={openDetail}
                />
              </View>
            )}
          </If>
        }
        stepControls={
          <If when={card()}>
            <View
              testID="shorts-step-capsule"
              class="gap-1 rounded-full border border-media-controls-foreground/15 bg-media-stage/55 p-1"
            >
              <IconButton
                icon="chevron-up"
                label="上一条短视频"
                tooltip="上一条短视频 (↑)"
                size="media"
                placement="left"
                disabled={!feed().hasPrevious()}
                onPress={() => requestStep(-1)}
              />
              <IconButton
                icon="chevron-down"
                label="下一条短视频"
                tooltip="下一条短视频 (↓)"
                size="media"
                placement="left"
                disabled={feed().waiting()}
                onPress={() => requestStep(1)}
              />
            </View>
          </If>
        }
        renderOverlay={(mediaClock) => (
          <If when={showDanmaku() && started() && props.active}>
            <Each of={entries()} key={(item) => item.id}>
              {(item) => <ShortsDanmaku item={item()} clock={mediaClock} onReady={(refresh) => { refreshDanmaku = refresh; }} />}
            </Each>
          </If>
        )}
        centerAction={
          <Each of={entries()} key={(item) => item.id}>
            {(item) => (
              <VideoDanmakuComposer
                playback={item().aid && item().cid ? {
                  aid: item().aid!,
                  cid: item().cid!,
                  clock,
                  onSent: (seconds) => refreshDanmaku?.(seconds),
                } : null}
              />
            )}
          </Each>
        }
      />

      <If when={comments() && card() && !fullscreen.fullScreen()}>
        <ShortsComments
          entries={entries()}
          onSeek={(seconds) => seek?.(seconds)}
          onDialogOpenChange={dialog.set}
          onClose={closeComments}
        />
      </If>
    </View>
  );
}

function ShortsRailButton(props: {
  icon: IconName;
  swap?: boolean;
  label: string;
  accessibilityLabel: string;
  selected?: boolean;
  testID?: string;
  viewRef?: (node: ViewRef | null) => void;
  onPress: () => void;
}) {
  return (
    <View class="items-center gap-1">
      <BaseButton
        testID={props.testID}
        ref={props.viewRef}
        accessibilityLabel={props.accessibilityLabel}
        accessibilityState={{ selected: Boolean(props.selected) }}
        onPress={props.onPress}
        class={`size-11 items-center justify-center rounded-full border border-media-controls-foreground/15 bg-media-stage/45 hover:bg-media-control-hover active:bg-media-control-hover selected:bg-media-control-hover focus-visible:ring-2 focus-visible:ring-ring ${iconMotion}`}
      >
        <If when={props.swap} else={<Icon name={props.icon} size={20} tone="media" />}>
          <SwapIcon name={props.icon} size={20} tone="media" />
        </If>
      </BaseButton>
      <Text
        class="text-xs font-medium text-media-controls-foreground/90"
        style={{ textShadow: [{ x: 0, y: 1, blur: 3, color: token("media-title-shadow") }] }}
      >
        {props.label}
      </Text>
    </View>
  );
}

function ShortsInfo(props: { item: VideoCard; onOpenAuthor: () => void }) {
  const reveal = createEntrance("up");
  return (
    <View testID="shorts-info" class="max-w-xl gap-1.5" style={reveal}>
      <View class="flex-row flex-wrap items-center gap-2">
        <BaseButton
          testID="shorts-author-name"
          accessibilityLabel={props.item.authorId ? `查看 ${props.item.author} 的投稿` : props.item.author}
          disabled={!props.item.authorId}
          onPress={props.onOpenAuthor}
          class="rounded-md hover:opacity-85 active:opacity-70 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Text
            class="text-base font-semibold text-media-controls-foreground"
            style={{ textShadow: [{ x: 0, y: 1, blur: 4, color: token("media-title-shadow") }] }}
          >
            {`@${props.item.author}`}
          </Text>
        </BaseButton>
        <If when={props.item.playCount > 0}>
          <Text
            class="text-xs text-media-controls-foreground/80"
            style={{ textShadow: [{ x: 0, y: 1, blur: 3, color: token("media-title-shadow") }] }}
          >
            {`${formatOnline(props.item.playCount)} 次播放`}
          </Text>
        </If>
        <If when={props.item.badge}>
          {(badge) => (
            <View class="rounded-full bg-media-stage/55 px-2 py-0.5">
              <Text class="text-xs font-medium text-media-controls-foreground/90">{badge()}</Text>
            </View>
          )}
        </If>
        <If when={props.item.reason}>
          {(reason) => (
            <View class="rounded-full bg-media-stage/55 px-2 py-0.5">
              <Text class="text-xs text-media-controls-foreground/85">{reason()}</Text>
            </View>
          )}
        </If>
      </View>
      <Text
        accessibilityLiveRegion="polite"
        class="line-clamp-2 text-sm leading-5 text-media-controls-foreground/95"
        style={{ textShadow: [{ x: 0, y: 1, blur: 4, color: token("media-title-shadow") }] }}
      >
        {props.item.title}
      </Text>
    </View>
  );
}

function ShortsDanmaku(props: { item: VideoCard; clock: () => PlaybackClock; onReady: (refresh?: (seconds: number) => void) => void }) {
  const danmaku = createVideoDanmaku({
    kind: "ugc",
    id: props.item.id,
    partId: String(props.item.cid ?? ""),
    initialPosition: 0,
    clock: props.clock,
    active: () => true,
  });
  props.onReady(danmaku.refreshAt);
  cleanup(() => props.onReady());
  return <VideoOverlays clock={props.clock} danmaku={danmaku.items()} appearance={danmaku.appearance()} captions={[]} />;
}

function ShortsComments(props: {
  entries: VideoCard[];
  onSeek: (seconds: number) => void;
  onDialogOpenChange: (open: boolean) => void;
  onClose: () => void;
}) {
  const reveal = createEntrance("forward");
  return (
    <View
      testID="shorts-comments"
      role="region"
      accessibilityLabel="短视频评论"
      style={reveal}
      class="min-h-0 w-80 shrink-0 border-l border-border-subtle bg-sidebar xl:w-[340px]"
    >
      <View class="h-11 flex-row items-center justify-between border-b border-border-subtle px-3">
        <Text role="header" class="text-sm font-semibold text-foreground">评论</Text>
        <IconButton icon="x" label="关闭评论" size="iconSm" onPress={props.onClose} />
      </View>
      <Each of={props.entries} key={(item) => item.id}>
        {(item) => (
          <VideoComments
            kind="ugc"
            id={item().aid || item().id}
            onSeek={props.onSeek}
            onDialogOpenChange={props.onDialogOpenChange}
          />
        )}
      </Each>
    </View>
  );
}
