import { batch, computed, effect, Image, keymap, linkedSignal, List, openUrl, reduceMotion, Scroll, signal, Text, untracked, View, type ScrollRef, type WheelEvent } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { BackHandler } from "nsh/mobile";
import { Video as NativeVideo, type VideoComment } from "rlive-native";
import { formatOnline } from "../live/liveModel";
import { Badge, Button, Dialog, EmptyState, Icon, IconButton, LoadingIndicator, SwapIcon } from "../ui";
import { InlineAction, InlineLink } from "../ui/InlineLink";
import { controlMotion, createEntrance, motionDuration } from "../ui/motion";
import { isMobile } from "../shell/device";
import { videoCover, VideoFeedFooter } from "./VideoCatalog";
import { CommentEmote } from "./CommentEmote";
import { createVideoFeed } from "./videoFeed";
import { videoCommentRuns } from "./videoCommentContent";

type Sort = "hot" | "time";
type ImageViewerState = { urls: string[]; index: number };

const maxImageZoom = 4;
const imageDecodeSize = `${maxImageZoom * 100}%` as const;

const datePart = (value: number) => String(value).padStart(2, "0");
const replyCount = (comment: VideoComment) => Math.max(comment.replyCount, comment.replies.length);

function CommentLinkedText(props: {
  content: string;
  emotes?: VideoComment["emotes"];
  author?: string;
  onSeek?: (seconds: number) => void;
  size: "comment" | "preview" | "parent";
  testID?: string;
}) {
  const emoteSize = () => props.size === "parent" ? 20 : props.size === "comment" ? 19 : 18;
  const textClass = () => props.size === "comment"
    ? "text-[13px] leading-[19.5px] text-foreground"
    : props.size === "parent"
      ? "text-sm leading-[21px] text-foreground"
      : "line-clamp-2 text-xs leading-[18px] text-muted-foreground";
  return (
    <View selectable testID={props.testID} class="min-w-0">
      <Text class={textClass()}>
        {props.author ? <Text class="font-medium text-foreground">{props.author}：</Text> : null}
        {videoCommentRuns(props.content, props.emotes, Boolean(props.onSeek)).map((run, index) => {
          if (run.emoteUrl) {
            return (
              <CommentEmote
                url={run.emoteUrl}
                text={run.text}
                size={emoteSize()}
                testID={props.testID ? `${props.testID}:emote:${index}` : undefined}
              />
            );
          }
          if (run.url) return <InlineLink url={run.url} label={run.text} />;
          const seconds = run.seconds;
          if (seconds === undefined) return run.text;
          return <InlineAction label={run.text} accessibilityLabel={`跳到 ${run.text}`} onPress={() => props.onSeek?.(seconds)} />;
        })}
      </Text>
    </View>
  );
}

export { parseVideoTime as parseCommentTime } from "./videoCommentTime";

function formatCommentDate(timestamp: number): string | undefined {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return undefined;
  const date = new Date(timestamp * 1000);
  if (!Number.isFinite(date.getTime())) return undefined;
  const diffSeconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSeconds >= 0 && diffSeconds < 60) return "刚刚";
  if (diffSeconds >= 60 && diffSeconds < 3600) return `${Math.floor(diffSeconds / 60)} 分钟前`;
  if (diffSeconds >= 3600 && diffSeconds < 86400) return `${Math.floor(diffSeconds / 3600)} 小时前`;
  const now = new Date();
  const monthDay = `${datePart(date.getMonth() + 1)}-${datePart(date.getDate())}`;
  if (date.getFullYear() === now.getFullYear()) return monthDay;
  return `${date.getFullYear()}-${monthDay}`;
}

function commentPictureUrls(comment: VideoComment): string[] {
  const urls: string[] = [];
  for (const raw of comment.pictures) {
    const resolved = videoCover(raw);
    if (resolved) urls.push(resolved);
  }
  return urls;
}

function imageWithRetry(url: string, attempt: number): string {
  if (!url || attempt <= 0) return url;
  const marker = `rlive-image-retry=${attempt}`;
  return `${url}${url.includes("#") ? "&" : "#"}${marker}`;
}

function commentImageErrorText(code?: string): string {
  switch (code) {
    case "ERR_ACCESS_DENIED":
      return "网络访问被拒绝，请检查应用权限。";
    case "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM":
      return "当前平台无法显示这张图片。";
    default:
      return "请检查网络连接，或稍后重试。";
  }
}

function authorInitial(author: string): string {
  const trimmed = author.trim();
  return trimmed ? Array.from(trimmed)[0] : "?";
}

export function VideoComments(props: {
  kind: string;
  id: string;
  onSeek?: (seconds: number) => void;
  onDialogOpenChange?: (open: boolean) => void;
  onRepliesOpenChange?: (open: boolean, back: (() => void) | null) => void;
}) {
  const order = signal<Sort>("hot");
  const sortLabel = () => order() === "hot" ? "最热" : "最新";
  const threads = signal<VideoComment | null>(null);
  const viewer = signal<ImageViewerState | null>(null);
  const viewerOpen = computed(() => viewer() !== null);
  let rootOffset = 0;
  const root = createVideoFeed(async (page, cursor) => {
    const result = await NativeVideo.comments(props.kind, props.id, cursor ? Number(cursor) : page, order());
    return { ...result, nextCursor: result.nextPage?.toString() };
  }, "请稍后重试。", (comment) => comment.id);
  const replies = createVideoFeed(async (page, cursor) => {
    const comment = threads();
    if (!comment) return { items: [], hasMore: false };
    const result = await NativeVideo.commentReplies(props.kind, props.id, comment.id, cursor ? Number(cursor) : page);
    return { ...result, nextCursor: result.nextPage?.toString() };
  }, "请稍后重试。", (comment) => comment.id);
  const current = () => threads() ? replies : root;
  const state = () => current().state();
  const label = () => threads() ? "回复" : "评论";
  const comments = () => state().items;

  effect(() => {
    if (root.state().status === "idle") untracked(root.loadFirst);
  });
  effect(() => {
    const open = viewerOpen();
    untracked(() => props.onDialogOpenChange?.(open));
  });
  effect(() => {
    const open = threads() !== null;
    untracked(() => props.onRepliesOpenChange?.(open, open ? () => threads.set(null) : null));
  });
  effect(() => {
    if (!isMobile || !threads()) return;
    const back = () => threads.set(null);
    const stopEscape = keymap.bind("escape", back, { scope: "app" });
    const stopBack = BackHandler.on("press", () => {
      if (!threads()) return false;
      back();
      return true;
    });
    return () => { stopEscape(); stopBack(); };
  });

  function toggleSort() {
    rootOffset = 0;
    batch(() => {
      order.update((current) => current === "hot" ? "time" : "hot");
      root.invalidate();
    });
  }

  function openReplies(comment: VideoComment) {
    batch(() => { threads.set(comment); replies.invalidate(); replies.loadFirst(); });
  }

  function openImage(urls: string[], index: number) {
    if (!urls.length) return;
    const clamped = Math.max(0, Math.min(index, urls.length - 1));
    viewer.set({ urls, index: clamped });
  }

  return (
    <View class="min-h-0 flex-1" testID="video-comments">
      <View class="shrink-0 gap-2 border-b border-border-subtle px-3 py-1">
        <If when={threads()} else={
          <View class="h-9 flex-row items-center justify-between gap-2">
            <Text testID="comment-sort-title" class="min-w-0 truncate text-sm font-semibold text-foreground">
              {`${sortLabel()}评论`}
            </Text>
            <Button
              testID="comment-sort-toggle"
              size="compact"
              class="h-7 gap-1 px-2"
              accessibilityLabel={`切换评论排序，当前为${sortLabel()}`}
              onPress={toggleSort}
            >
              <SwapIcon name={order() === "hot" ? "flame" : "clock-3"} size={14} tone="foreground" />
              <Text class="text-xs font-medium text-foreground">{sortLabel()}</Text>
            </Button>
          </View>
        }>{(comment) => (
          <View class="flex-row items-center justify-between gap-2">
            <Button size="compact" variant="ghost" accessibilityLabel="返回评论" class="px-1.5" onPress={() => threads.set(null)}>
              <Icon name="arrow-left" size={16} tone="foreground" />
              <Text class="text-sm font-medium text-foreground">返回评论</Text>
            </Button>
            <Text class="text-xs tabular-nums text-muted-foreground">共 {formatOnline(replyCount(comment()))} 条回复</Text>
          </View>
        )}</If>
      </View>
      <If when={!threads() && state().status === "loading"}><View class="flex-1 items-center justify-center"><LoadingIndicator label="正在加载评论" /></View></If>
      <If when={!threads() && state().status === "error"}>
        <EmptyState title="评论加载失败" description={state().error} action={<Button label="重试" size="sm" onPress={root.retry} />} />
      </If>
      <If when={threads() || comments().length > 0 || state().status === "ready"}>
        <Each of={[threads()?.id ?? "root"]} key={(id) => id}>
          {(id) => {
            const isRoot = id() === "root";
            const entrance = isRoot ? undefined : createEntrance("forward");
            return (
              <List each={comments()} keyExtractor={(comment) => comment.id} estimatedItemSize={120} class="min-h-0 flex-1" contentClass="gap-0 px-3 py-1"
                testID={isRoot ? "video-comment-list" : "video-reply-list"} style={entrance}
                contentOffset={{ y: isRoot ? rootOffset : 0 }}
                onScroll={(event) => { if (isRoot && !threads()) rootOffset = event.offset.y; }}
                header={() => <If when={threads()}>{(parent) => (
                  <View>
                    <CommentRow comment={parent()} mode="parent" onSeek={props.onSeek} onOpenImage={openImage} />
                    <View class="flex-row items-center gap-3 pt-2">
                      <Text role="header" class="text-sm font-medium leading-5 text-foreground">全部回复</Text>
                      <View class="h-px flex-1 bg-border-subtle" />
                    </View>
                  </View>
                )}</If>}
                empty={() => (
                  <View>
                    <If when={state().status === "loading"}>
                      <View class="items-center py-8"><LoadingIndicator label="正在加载回复" /></View>
                    </If>
                    <If when={state().status === "error"}>
                      <EmptyState collection title="回复加载失败" description={state().error} action={<Button label="重试" size="sm" onPress={replies.retry} />} />
                    </If>
                    <If when={state().status === "ready"}><EmptyState title={`暂时没有${label()}`} collection /></If>
                  </View>
                )}
                onLoadMore={() => current().loadMore()} loadMoreThreshold={0.25}
                footer={() => <If when={comments().length}><VideoFeedFooter state={state} label={label()} onRetry={() => current().retry()} /></If>}
              >
                {(comment) => <CommentRow comment={comment()} mode={isRoot ? "root" : "reply"} parentAuthorId={threads()?.authorId} onReplies={() => openReplies(comment())} onSeek={props.onSeek} onOpenImage={openImage} />}
              </List>
            );
          }}
        </Each>
      </If>
      <CommentImageViewer state={viewer()} onChange={(index) => viewer.update((prev) => prev ? { ...prev, index } : null)} onClose={() => viewer.set(null)} />
    </View>
  );
}

function CommentAvatar(props: { avatar?: string | null; author: string }) {
  const src = () => videoCover(props.avatar ?? "");
  return (
    <View class="relative size-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted ring-1 ring-border-subtle" accessible={false}>
      <If when={src()} else={<Text class="text-xs font-medium text-muted-foreground">{authorInitial(props.author || "评")}</Text>}>
        {(avatar) => <Image src={avatar()} class="size-full object-cover" accessible={false} />}
      </If>
    </View>
  );
}

function CommentPictures(props: { urls: string[]; onOpen: (urls: string[], index: number) => void }) {
  const count = () => props.urls.length;
  return (
    <If when={count() > 0}>
      <If when={count() === 1} else={
        <View class="grid grid-cols-3 gap-1.5 pt-0.5">
          <Each of={props.urls.slice(0, 9)} key="index">
            {(url, index) => (
              <BaseButton
                testID={`comment-image-${index()}`}
                accessibilityLabel={`查看第 ${index() + 1} 张评论图片`}
                class={`aspect-square overflow-hidden rounded-lg border border-border-subtle bg-muted outline-none hover:border-primary/60 hover:opacity-95 active:opacity-85 focus-visible:ring-2 focus-visible:ring-ring ${controlMotion}`}
                onPress={() => props.onOpen(props.urls, index())}
              >
                <Image src={url()} class="size-full object-cover" accessible={false} />
              </BaseButton>
            )}
          </Each>
        </View>
      }>
        <BaseButton
          testID="comment-image-0"
          accessibilityLabel="查看评论图片"
          class={`h-32 w-44 max-w-full self-start overflow-hidden rounded-lg border border-border-subtle bg-muted outline-none hover:border-primary/60 hover:opacity-95 active:opacity-85 focus-visible:ring-2 focus-visible:ring-ring ${controlMotion}`}
          onPress={() => props.onOpen(props.urls, 0)}
        >
          <Image src={props.urls[0]} class="size-full object-cover" accessible={false} />
        </BaseButton>
      </If>
    </If>
  );
}

function UpLikeBadge() {
  return <Badge label="up主觉得很赞" tone="primary" pill class="self-start" />;
}

function CommentRow(props: {
  comment: VideoComment;
  mode: "root" | "parent" | "reply";
  parentAuthorId?: string | null;
  onReplies?: () => void;
  onSeek?: (seconds: number) => void;
  onOpenImage: (urls: string[], index: number) => void;
}) {
  const date = () => formatCommentDate(props.comment.createdAt);
  const pictures = () => commentPictureUrls(props.comment);
  const replyTotal = () => replyCount(props.comment);
  const parent = () => props.mode === "parent";
  const byParent = () => parent() || (props.mode === "reply" && !!props.parentAuthorId && props.parentAuthorId !== "0" && props.comment.authorId === props.parentAuthorId);

  return (
    <View class={parent() ? "py-3" : "flex-row items-start gap-2.5 border-b border-border-subtle/70 py-3"}>
      <If when={!parent()}><CommentAvatar avatar={props.comment.avatar} author={props.comment.author} /></If>
      <View class={parent() ? "gap-2.5" : "min-w-0 flex-1 gap-1.5"}>
        <View class="flex-row items-center gap-1.5">
          <If when={parent()}><CommentAvatar avatar={props.comment.avatar} author={props.comment.author} /></If>
          <Text class="min-w-0 shrink truncate text-[13px] font-medium leading-5 text-foreground">{props.comment.author || "评论用户"}</Text>
          <If when={byParent()}><Badge label="楼主" tone="secondary" pill class="shrink-0 px-1.5" /></If>
          <If when={props.comment.isUploader}>
            <Badge label="UP" tone="primary" pill class="h-4 px-1.5" />
          </If>
          <If when={date()}>
            {(text) => <Text class="ml-auto shrink-0 text-[11px] leading-4 tabular-nums text-muted-foreground">{text()}</Text>}
          </If>
        </View>
        <If when={props.comment.content}>
          <CommentLinkedText
            content={props.comment.content}
            emotes={props.comment.emotes}
            onSeek={props.onSeek}
            size={parent() ? "parent" : "comment"}
            testID={parent() ? "video-comment-parent-content" : `video-comment-content-${props.comment.id}`}
          />
        </If>
        <CommentPictures urls={pictures()} onOpen={props.onOpenImage} />
        <If when={props.comment.likeCount > 0 || props.comment.likedByUp}>
          <View class="flex-row items-center gap-1.5 pt-0.5">
            <If when={props.comment.likeCount > 0}>
              <View accessible role="text" accessibilityLabel={`${props.comment.likeCount} 次点赞`} class="flex-row items-center gap-1">
                <Icon name="heart-filled" size={12} tone="muted" />
                <Text class="text-[11px] leading-4 tabular-nums text-muted-foreground">{formatOnline(props.comment.likeCount)}</Text>
              </View>
            </If>
            <If when={props.comment.likedByUp}><UpLikeBadge /></If>
          </View>
        </If>
        <If when={props.mode === "root" && replyTotal() > 0}>
          <View class="mt-0.5 rounded-xl border border-border-subtle/80 bg-muted/45">
            <Each of={props.comment.replies.slice(0, 2)} key={(reply) => reply.id}>
              {(reply) => (
                <Button
                  variant="row"
                  size="sm"
                  class="w-full flex-col items-stretch gap-1 py-1"
                  accessibilityHint="查看这条评论的全部回复"
                  onPress={props.onReplies}
                >
                  <CommentLinkedText
                    content={reply().content}
                    emotes={reply().emotes}
                    onSeek={props.onSeek}
                    author={reply().author || "评论用户"}
                    size="preview"
                    testID={`video-comment-reply-preview-${reply().id}`}
                  />
                  <If when={reply().likedByUp}><UpLikeBadge /></If>
                </Button>
              )}
            </Each>
            <Button
              variant="row"
              size="sm"
              class="w-full justify-start gap-0.5"
              accessibilityLabel={`查看全部 ${replyTotal()} 条回复`}
              onPress={props.onReplies}
            >
              <Text class="text-xs font-medium text-primary">查看全部 {formatOnline(replyTotal())} 条回复</Text>
              <Icon name="chevron-right" size={12} tone="primary" />
            </Button>
          </View>
        </If>
      </View>
    </View>
  );
}

function CommentImageViewer(props: {
  state: ImageViewerState | null;
  onChange: (index: number) => void;
  onClose: () => void;
}) {
  const open = computed(() => props.state !== null);
  const urls = computed(() => props.state?.urls ?? []);
  const index = () => props.state?.index ?? 0;
  const currentUrl = () => urls()[index()] ?? "";
  const total = () => urls().length;
  const hasPrev = () => index() > 0;
  const hasNext = () => index() + 1 < total();
  let lastHorizontal = 0;
  let horizontalDistance = 0;
  let switched = false;

  function prev() {
    if (hasPrev()) props.onChange(index() - 1);
  }

  function next() {
    if (hasNext()) props.onChange(index() + 1);
  }

  function horizontalWheel(distance: number, precise: boolean) {
    const now = Date.now();
    if (!precise || now - lastHorizontal > 180 || distance * horizontalDistance < 0) {
      horizontalDistance = 0;
      switched = false;
    }
    lastHorizontal = now;
    horizontalDistance += distance;
    if (switched || (precise && Math.abs(horizontalDistance) < 48)) return;
    switched = true;
    if (distance > 0) next();
    else prev();
  }

  effect(() => {
    if (!open() || total() <= 1) return;
    return keymap.bind({ left: prev, right: next }, { when: "notEditing" });
  });

  return (
    <Dialog
      testID="comment-image-viewer"
      open={open()}
      accessibilityLabel="查看评论图片"
      closeOnBackdropPress
      closeOnEscape
      backdropClass="bg-media-stage/80"
      class="m-auto h-[760px] max-h-[82%] w-[88%] max-w-[960px] flex-col overflow-hidden rounded-2xl border border-border bg-popover shadow-2xl"
      onOpenChange={({ open: nextOpen }) => { if (!nextOpen) props.onClose(); }}
    >
      <View class="h-12 shrink-0 flex-row items-center justify-between gap-2 border-b border-border-subtle px-4">
        <View class="flex-row items-center gap-2">
          <Text role="header" class="text-sm font-semibold text-foreground">评论图片</Text>
          <If when={total() > 1}>
            <Text class="text-xs tabular-nums text-muted-foreground">{index() + 1} / {total()}</Text>
          </If>
        </View>
        <View class="flex-row items-center gap-1">
          <If when={currentUrl()}>
            {(url) => (
              <IconButton
                icon="external-link"
                label="在浏览器中打开原图"
                size="iconSm"
                testID="comment-image-open-external"
                onPress={() => void openUrl(url()).catch(() => {})}
              />
            )}
          </If>
          <IconButton
            icon="x"
            label="关闭图片查看"
            size="iconSm"
            testID="comment-image-close"
            onPress={props.onClose}
          />
        </View>
      </View>
      <View class="relative min-h-0 flex-1 items-center justify-center bg-media-stage p-4">
        <If when={open()}>
          <CommentImageCanvas
            url={currentUrl()}
            label={`评论图片 ${index() + 1} / ${total()}`}
            onHorizontalWheel={horizontalWheel}
            onPrevious={prev}
            onNext={next}
          />
        </If>
        <If when={hasPrev()}>
          <IconButton
            icon="chevron-left"
            label="上一张"
            placement="right"
            size="media"
            tone="media"
            testID="comment-image-prev"
            class="absolute left-3 top-1/2 z-20 -translate-y-1/2 bg-media-popover/85"
            onPress={prev}
          />
        </If>
        <If when={hasNext()}>
          <IconButton
            icon="chevron-right"
            label="下一张"
            placement="left"
            size="media"
            tone="media"
            testID="comment-image-next"
            class="absolute right-3 top-1/2 z-20 -translate-y-1/2 bg-media-popover/85"
            onPress={next}
          />
        </If>
      </View>
      <If when={total() > 1}>
        <View class="shrink-0 flex-row items-center justify-center gap-2 border-t border-border-subtle bg-popover px-4 py-2.5">
          <Each of={urls()} key="index">
            {(url, itemIndex) => (
              <BaseButton
                testID={`comment-image-thumb-${itemIndex()}`}
                accessibilityLabel={`切换到第 ${itemIndex() + 1} 张图片`}
                selected={itemIndex() === index()}
                class={`size-11 overflow-hidden rounded-lg border-2 bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring ${itemIndex() === index() ? "border-primary opacity-100" : "border-transparent opacity-60 hover:opacity-100"} ${controlMotion}`}
                onPress={() => props.onChange(itemIndex())}
              >
                <Image src={url()} class="size-full object-cover" accessible={false} />
              </BaseButton>
            )}
          </Each>
        </View>
      </If>
    </Dialog>
  );
}

function CommentImageCanvas(props: {
  url: string;
  label: string;
  onHorizontalWheel: (distance: number, precise: boolean) => void;
  onPrevious: () => void;
  onNext: () => void;
}) {
  const url = computed(() => props.url);
  const retry = linkedSignal(() => { url(); return 0; });
  const source = computed(() => imageWithRetry(url(), retry()));
  const displayed = signal<string>();
  const imageError = linkedSignal(() => { source(); return ""; });
  const loading = computed(() => !imageError() && source() !== displayed());
  const showLoading = linkedSignal(() => { source(); return !displayed(); });
  const layers = computed(() => {
    const previous = displayed();
    const target = source();
    return previous && previous !== target ? [previous, target] : [target];
  });
  const zoom = linkedSignal(() => { url(); return 1; });
  let canvas: ScrollRef | undefined;
  let viewport = { width: 0, height: 0 };
  let offset = { x: 0, y: 0 };
  let drag: { x: number; y: number; left: number; top: number; scale: number } | undefined;

  effect(() => {
    url();
    drag = undefined;
    offset = { x: 0, y: 0 };
    canvas?.zoomTo({ scale: 1, animated: false });
  });

  effect(() => {
    if (!loading() || !displayed()) return;
    source();
    const timer = setTimeout(() => showLoading.set(true), motionDuration.slow);
    return () => clearTimeout(timer);
  });

  function zoomBy(delta: number) {
    const scale = Math.max(1, Math.min(maxImageZoom, zoom() + delta));
    canvas?.zoomTo({ scale, animated: !reduceMotion() });
  }

  function wheel({ delta, deltaMode, position, modifiers }: WheelEvent) {
    const precise = deltaMode === "points";
    const horizontal = modifiers.shift && !delta.x ? delta.y : delta.x;
    if (horizontal && (modifiers.shift || Math.abs(horizontal) > Math.abs(delta.y))) {
      if (zoom() === 1) props.onHorizontalWheel(horizontal, precise);
      else canvas?.scrollTo({ x: offset.x + horizontal * (precise ? 1 : 16), animated: false });
      return;
    }
    if (!delta.y || !displayed()) return;
    const current = zoom();
    const steps = precise ? -delta.y / 48 : -Math.sign(delta.y);
    const scale = Math.max(1, Math.min(maxImageZoom, current + steps * 0.25));
    if (scale === current) return;
    const factor = scale - current;
    canvas?.zoomTo({
      scale,
      x: (offset.x + viewport.width / 2 + position.x * factor) / scale,
      y: (offset.y + viewport.height / 2 + position.y * factor) / scale,
      animated: false,
    });
  }

  return (
    <View class="relative size-full">
      <Scroll
        ref={canvas}
        class="size-full"
        minimumZoomScale={1}
        maximumZoomScale={maxImageZoom}
        centerContent
        accessibilityLabel="评论图片画布，可缩放"
        onLayout={({ bounds }) => { viewport = bounds.size; }}
        onScroll={(event) => {
          offset = event.offset;
          zoom.set(event.zoomScale);
        }}
      >
        <View
          testID="comment-image-preview"
          accessible
          role="image"
          accessibilityLabel={props.label}
          accessibilityState={{ busy: loading() }}
          class="relative size-full overflow-hidden"
          onWheel={wheel}
          onTouchStart={(event) => {
            drag = event.touches.length === 1
              ? { x: event.pageX, y: event.pageY, left: offset.x, top: offset.y, scale: zoom() }
              : undefined;
          }}
          onTouchMove={(event) => {
            if (!drag || drag.scale <= 1 || event.pointerType !== "mouse") return;
            canvas?.scrollTo({ x: drag.left + drag.x - event.pageX, y: drag.top + drag.y - event.pageY, animated: false });
          }}
          onTouchCancel={() => { drag = undefined; }}
          onTouchEnd={(event) => {
            const start = drag;
            drag = undefined;
            if (!start || start.scale !== 1 || zoom() !== 1) return;
            const distance = event.pageX - start.x;
            if (Math.abs(distance) < 60 || Math.abs(distance) <= Math.abs(event.pageY - start.y)) return;
            if (distance < 0) props.onNext();
            else props.onPrevious();
          }}
        >
          <Each of={layers()}>
            {(layer) => (
              <Image
                testID={layer() === source() ? "comment-image-target" : undefined}
                src={layer()}
                class="absolute left-0 top-0 object-contain"
                style={{
                  width: imageDecodeSize,
                  height: imageDecodeSize,
                  transformOrigin: "top left",
                  scale: 1 / maxImageZoom,
                  opacity: layer() === displayed() ? 1 : 0,
                }}
                fadeDuration={0}
                accessible={false}
                onLoad={() => {
                  if (layer() === source()) displayed.set(layer());
                }}
                onError={(error) => {
                  if (layer() !== source()) return;
                  imageError.set(commentImageErrorText(error.code));
                  displayed.set(undefined);
                }}
              />
            )}
          </Each>
        </View>
      </Scroll>
      <If when={loading() && showLoading()}>
        <View class="pointer-events-none absolute inset-0 items-center justify-center">
          <LoadingIndicator label="正在加载评论图片" tone="media" />
        </View>
      </If>
      <If when={imageError()}>
        <View class="absolute inset-0 z-20 items-center justify-center px-5" style={{ pointerEvents: "box-none" }}>
          <View testID="comment-image-error" class="w-[260px] max-w-full gap-3 rounded-2xl border border-media-controls-foreground/10 bg-media-popover p-3 shadow-lg">
            <Text role="alert" class="text-sm text-media-controls-foreground">图片加载失败</Text>
            <Text class="text-sm leading-5 text-media-controls-foreground/80">{imageError()}</Text>
            <View class="flex-row justify-end">
              <Button variant="primary" size="sm" class="rounded-full" label="重试" testID="comment-image-retry" onPress={() => retry.update((value) => value + 1)} />
            </View>
          </View>
        </View>
      </If>
      <If when={displayed()}>
        <View class="absolute bottom-0 right-0 flex-row items-center gap-1 rounded-full bg-media-popover/85 p-1">
          <IconButton
            icon="minus"
            label="缩小图片"
            size="mediaCompact"
            disabled={zoom() <= 1}
            testID="comment-image-zoom-out"
            onPress={() => zoomBy(-0.5)}
          />
          <Text class="w-10 text-center text-xs tabular-nums text-media-controls-foreground">{Math.round(zoom() * 100)}%</Text>
          <IconButton
            icon="plus"
            label="放大图片"
            size="mediaCompact"
            disabled={zoom() >= maxImageZoom}
            testID="comment-image-zoom-in"
            onPress={() => zoomBy(0.5)}
          />
        </View>
      </If>
    </View>
  );
}
