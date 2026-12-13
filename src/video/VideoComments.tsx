import { batch, effect, Image, keymap, List, openUrl, signal, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { Video as NativeVideo, type VideoComment } from "rlive-native";
import { formatOnline } from "../live/liveModel";
import { Badge, Button, Dialog, EmptyState, Icon, IconButton, LoadingIndicator } from "../ui";
import { InlineLink } from "../ui/InlineLink";
import { colorMotion, controlMotion } from "../ui/motion";
import { videoCover, VideoFeedFooter } from "./VideoCatalog";
import { createVideoFeed } from "./videoFeed";
import { videoTextLinks } from "./videoTextLinks";
import { parseVideoTime } from "./videoCommentTime";

type Sort = "hot" | "time";
type ImageViewerState = { urls: string[]; index: number };

const datePart = (value: number) => String(value).padStart(2, "0");

function CommentLinkedText(props: {
  content: string;
  author?: string;
  size: "comment" | "preview" | "parent";
  testID?: string;
}) {
  const textClass = () => props.size === "comment"
    ? "text-[13px] leading-[19.5px] text-foreground"
    : props.size === "parent"
      ? "line-clamp-4 text-xs leading-5 text-foreground"
      : "line-clamp-2 text-xs leading-[18px] text-muted-foreground";
  return (
    <View selectable testID={props.testID} class="min-w-0">
      <Text class={textClass()}>
        {props.author ? <Text class="font-medium text-foreground">{props.author}：</Text> : null}
        {videoTextLinks(props.content).map((run) => run.url
          ? <InlineLink url={run.url} label={run.text} />
          : run.text)}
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

function authorInitial(author: string): string {
  const trimmed = author.trim();
  return trimmed ? Array.from(trimmed)[0] : "?";
}

export function VideoComments(props: {
  kind: string;
  id: string;
  onSeek?: (seconds: number) => void;
  onDialogOpenChange?: (open: boolean) => void;
}) {
  const order = signal<Sort>("hot");
  const threads = signal<VideoComment | null>(null);
  const viewer = signal<ImageViewerState | null>(null);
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

  effect(() => { if (root.state().status === "idle") root.loadFirst(); });
  effect(() => { props.onDialogOpenChange?.(viewer() !== null); });

  function selectSort(sort: Sort) {
    if (sort === order()) return;
    rootOffset = 0;
    batch(() => { order.set(sort); root.invalidate(); });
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
      <View class="shrink-0 gap-2 border-b border-border-subtle px-3 py-2">
        <If when={threads()} else={
          <View class="flex-row items-center gap-1.5">
            <Button size="compact" variant="ghost" label="最热" selected={order() === "hot"} onPress={() => selectSort("hot")} />
            <Button size="compact" variant="ghost" label="最新" selected={order() === "time"} onPress={() => selectSort("time")} />
          </View>
        }>{(comment) => (
          <View class="gap-2">
            <View class="flex-row items-center gap-1.5">
              <Button size="compact" variant="ghost" class="px-1.5" onPress={() => threads.set(null)}>
                <Icon name="arrow-left" size={14} tone="foreground" />
                <Text class="text-xs font-medium text-foreground">返回评论</Text>
              </Button>
              <If when={comment().replyCount > 0}>
                <Text class="ml-auto text-xs tabular-nums text-muted-foreground">共 {formatOnline(comment().replyCount)} 条回复</Text>
              </If>
            </View>
            <View class="gap-1.5 rounded-xl border border-border-subtle bg-card/75 px-2.5 py-2">
              <View class="flex-row items-center gap-2">
                <CommentAvatar avatar={comment().avatar} author={comment().author} size="sm" />
                <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{comment().author || "评论用户"}</Text>
                <If when={comment().isUploader}><Badge label="UP" tone="primary" pill class="h-4 px-1.5" /></If>
                <If when={formatCommentDate(comment().createdAt)}>
                  {(date) => <Text class="shrink-0 text-[11px] tabular-nums text-muted-foreground">{date()}</Text>}
                </If>
              </View>
              <CommentLinkedText content={comment().content} size="parent" testID="video-comment-parent-content" />
              <CommentPictures urls={commentPictureUrls(comment())} onOpen={openImage} />
            </View>
          </View>
        )}</If>
      </View>
      <If when={state().status === "loading"}><View class="flex-1 items-center justify-center"><LoadingIndicator label={`正在加载${label()}`} /></View></If>
      <If when={state().status === "error"}>
        <EmptyState title={`${label()}加载失败`} description={state().error} action={<Button label="重试" size="sm" onPress={() => current().retry()} />} />
      </If>
      <If when={comments().length > 0 || state().status === "ready"}>
        <Each of={[threads()?.id ?? "root"]} key={(id) => id}>
          {(id) => <List each={comments()} keyExtractor={(comment) => comment.id} estimatedItemSize={120} class="min-h-0 flex-1" contentClass="gap-0 px-3 py-1"
            contentOffset={{ y: id() === "root" ? rootOffset : 0 }}
            onScroll={(event) => { if (id() === "root" && !threads()) rootOffset = event.offset.y; }}
            empty={() => <EmptyState title={`暂时没有${label()}`} collection />}
            onLoadMore={() => current().loadMore()} loadMoreThreshold={0.25}
            footer={() => <If when={comments().length}><VideoFeedFooter state={state} label={label()} onRetry={() => current().retry()} /></If>}
          >
            {(comment) => <CommentRow comment={comment()} showReplies={!threads()} onReplies={() => openReplies(comment())} onSeek={props.onSeek} onOpenImage={openImage} />}
          </List>}
        </Each>
      </If>
      <CommentImageViewer state={viewer()} onChange={(index) => viewer.update((prev) => prev ? { ...prev, index } : null)} onClose={() => viewer.set(null)} />
    </View>
  );
}

function CommentAvatar(props: { avatar?: string | null; author: string; size?: "sm" | "md" }) {
  const src = () => videoCover(props.avatar ?? "");
  const dim = () => props.size === "sm" ? "size-5" : "size-7";
  const textSize = () => props.size === "sm" ? "text-[10px]" : "text-xs";
  return (
    <View class={`relative shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted ring-1 ring-border-subtle ${dim()}`} accessible={false}>
      <If when={src()} else={<Text class={`font-medium text-muted-foreground ${textSize()}`}>{authorInitial(props.author || "评")}</Text>}>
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
          <Each of={props.urls.slice(0, 9)} key={(url) => url}>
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

function CommentRow(props: {
  comment: VideoComment;
  showReplies: boolean;
  onReplies: () => void;
  onSeek?: (seconds: number) => void;
  onOpenImage: (urls: string[], index: number) => void;
}) {
  const timestamp = () => props.onSeek ? parseVideoTime(props.comment.content) : null;
  const date = () => formatCommentDate(props.comment.createdAt);
  const pictures = () => commentPictureUrls(props.comment);
  const replyTotal = () => Math.max(props.comment.replyCount, props.comment.replies.length);
  const hasFooter = () => props.comment.likeCount > 0 || Boolean(timestamp());

  return (
    <View class="flex-row items-start gap-2.5 border-b border-border-subtle/70 py-3">
      <CommentAvatar avatar={props.comment.avatar} author={props.comment.author} />
      <View class="min-w-0 flex-1 gap-1.5">
        <View class="flex-row items-center gap-1.5">
          <Text class="min-w-0 shrink truncate text-[13px] font-medium leading-5 text-foreground">{props.comment.author || "评论用户"}</Text>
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
            size="comment"
            testID={`video-comment-content-${props.comment.id}`}
          />
        </If>
        <CommentPictures urls={pictures()} onOpen={props.onOpenImage} />
        <If when={hasFooter()}>
          <View class="flex-row items-center gap-2.5 pt-0.5">
            <If when={props.comment.likeCount > 0}>
              <View accessible role="text" accessibilityLabel={`${props.comment.likeCount} 次点赞`} class="flex-row items-center gap-1">
                <Icon name="heart-filled" size={12} tone="muted" />
                <Text class="text-[11px] leading-4 tabular-nums text-muted-foreground">{formatOnline(props.comment.likeCount)}</Text>
              </View>
            </If>
            <If when={timestamp()}>
              {(target) => (
                <BaseButton
                  accessibilityLabel={`跳到 ${target().label}`}
                  class={`flex-row items-center gap-1 rounded-md bg-primary/10 px-2 py-0.5 outline-none hover:bg-primary/15 active:bg-primary/20 focus-visible:ring-2 focus-visible:ring-ring ${colorMotion}`}
                  onPress={() => props.onSeek?.(target().seconds)}
                >
                  <Icon name="play" size={12} tone="primary" />
                  <Text class="text-[11px] font-medium leading-4 tabular-nums text-primary">{target().label}</Text>
                </BaseButton>
              )}
            </If>
          </View>
        </If>
        <If when={props.showReplies && replyTotal() > 0}>
          <View class="mt-0.5 gap-1.5 rounded-xl border border-border-subtle/80 bg-muted/45 px-2.5 py-2">
            <Each of={props.comment.replies.slice(0, 2)} key={(reply) => reply.id}>
              {(reply) => (
                <CommentLinkedText
                  content={reply().content}
                  author={reply().author || "评论用户"}
                  size="preview"
                  testID={`video-comment-reply-preview-${reply().id}`}
                />
              )}
            </Each>
            <BaseButton
              accessibilityLabel={`查看全部 ${replyTotal()} 条回复`}
              class={`flex-row items-center gap-0.5 self-start rounded-md px-1 py-0.5 outline-none hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring ${colorMotion}`}
              onPress={props.onReplies}
            >
              <Text class="text-xs font-medium text-primary">查看全部 {formatOnline(replyTotal())} 条回复</Text>
              <Icon name="chevron-right" size={12} tone="primary" />
            </BaseButton>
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
  const open = () => props.state !== null;
  const urls = () => props.state?.urls ?? [];
  const index = () => props.state?.index ?? 0;
  const currentUrl = () => urls()[index()] ?? "";
  const total = () => urls().length;
  const hasPrev = () => index() > 0;
  const hasNext = () => index() + 1 < total();

  function prev() {
    if (hasPrev()) props.onChange(index() - 1);
  }

  function next() {
    if (hasNext()) props.onChange(index() + 1);
  }

  effect(() => {
    if (!open() || total() <= 1) return;
    return keymap.bind({ left: prev, right: next }, { when: "notEditing", scope: "window" });
  });

  return (
    <Dialog
      testID="comment-image-viewer"
      open={open()}
      accessibilityLabel="查看评论图片"
      closeOnBackdropPress
      closeOnEscape
      backdropClass="bg-media-stage/80"
      class="absolute left-1/2 top-1/2 h-[82%] max-h-[760px] w-[88%] max-w-[960px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-popover shadow-2xl"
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
        <If when={currentUrl()}>
          {(url) => (
            <Image
              testID="comment-image-preview"
              src={url()}
              class="size-full object-contain"
              accessibilityLabel={`评论图片 ${index() + 1} / ${total()}`}
            />
          )}
        </If>
        <If when={total() > 1}>
          <IconButton
            icon="chevron-left"
            label="上一张"
            size="media"
            tone="media"
            disabled={!hasPrev()}
            testID="comment-image-prev"
            class="absolute left-3 top-1/2 -translate-y-1/2 bg-media-popover/85"
            onPress={prev}
          />
          <IconButton
            icon="chevron-right"
            label="下一张"
            size="media"
            tone="media"
            disabled={!hasNext()}
            testID="comment-image-next"
            class="absolute right-3 top-1/2 -translate-y-1/2 bg-media-popover/85"
            onPress={next}
          />
        </If>
      </View>
      <If when={total() > 1}>
        <View class="shrink-0 flex-row items-center justify-center gap-2 border-t border-border-subtle bg-popover px-4 py-2.5">
          <Each of={urls()} key={(url) => url}>
            {(url, itemIndex) => (
              <BaseButton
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
