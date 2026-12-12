import { batch, effect, Image, List, Text, View, signal } from "nsh";
import { Video as NativeVideo, type VideoComment } from "rlive-native";
import { Button, EmptyState, LoadingIndicator } from "../ui";
import { videoCover, VideoFeedFooter } from "./VideoCatalog";
import { createVideoFeed } from "./videoFeed";

type Sort = "hot" | "time";

function commentTime(content: string) {
  const matched = /(?:^|[\s(（])((?:\d{1,2}[:：])?\d{1,3}[:：][0-5]\d)(?![:：\d])/.exec(content);
  if (!matched) return null;
  const label = matched[1];
  const seconds = label.split(/[:：]/).reduce((total, part) => total * 60 + Number(part), 0);
  return { label, seconds };
}

export function VideoComments(props: { kind: string; id: string; onSeek?: (seconds: number) => void }) {
  const order = signal<Sort>("hot");
  const threads = signal<VideoComment | null>(null);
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

  function selectSort(sort: Sort) {
    if (sort === order()) return;
    rootOffset = 0;
    batch(() => { order.set(sort); root.invalidate(); });
  }

  function openReplies(comment: VideoComment) {
    batch(() => { threads.set(comment); replies.invalidate(); replies.loadFirst(); });
  }

  return (
    <View class="min-h-0 flex-1">
      <View class="shrink-0 gap-2 border-b border-border-subtle p-2">
        <If when={threads()} else={
          <View class="flex-row items-center gap-1">
            <Button size="compact" variant="ghost" label="最热" selected={order() === "hot"} onPress={() => selectSort("hot")} />
            <Button size="compact" variant="ghost" label="最新" selected={order() === "time"} onPress={() => selectSort("time")} />
          </View>
        }>{(comment) => <>
          <Button size="compact" variant="ghost" label="返回评论" onPress={() => threads.set(null)} />
          <Text class="line-clamp-3 text-sm text-foreground">{comment().content}</Text>
        </>}</If>
      </View>
      <If when={state().status === "loading"}><View class="flex-1 items-center justify-center"><LoadingIndicator label={`正在加载${label()}`} /></View></If>
      <If when={state().status === "error"}>
        <EmptyState title={`${label()}加载失败`} description={state().error} action={<Button label="重试" size="sm" onPress={() => current().retry()} />} />
      </If>
      <If when={comments().length > 0 || state().status === "ready"}>
        <Each of={[threads()?.id ?? "root"]} key={(id) => id}>
          {(id) => <List each={comments()} keyExtractor={(comment) => comment.id} estimatedItemSize={104} class="min-h-0 flex-1" contentClass="gap-2 p-3"
            contentOffset={{ y: id() === "root" ? rootOffset : 0 }}
            onScroll={(event) => { if (id() === "root" && !threads()) rootOffset = event.offset.y; }}
            empty={() => <EmptyState title={`暂时没有${label()}`} collection />}
            onLoadMore={() => current().loadMore()} loadMoreThreshold={0.25}
            footer={() => <If when={comments().length}><VideoFeedFooter state={state} label={label()} onRetry={() => current().retry()} /></If>}
          >
            {(comment) => <CommentRow comment={comment()} showReplies={!threads()} onReplies={() => openReplies(comment())} onSeek={props.onSeek} />}
          </List>}
        </Each>
      </If>
    </View>
  );
}

function CommentRow(props: { comment: VideoComment; showReplies: boolean; onReplies: () => void; onSeek?: (seconds: number) => void }) {
  const timestamp = () => props.onSeek ? commentTime(props.comment.content) : null;
  return (
    <View class="gap-2 border-b border-border-subtle pb-3">
      <View class="flex-row items-center gap-2">
        <If when={videoCover(props.comment.avatar ?? "")}>
          {(avatar) => <Image src={avatar()} class="size-6 shrink-0 rounded-full bg-muted object-cover" accessible={false} />}
        </If>
        <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{props.comment.author || "评论用户"}</Text>
        <If when={props.comment.isUploader}><Text class="text-xs font-medium text-primary">作者</Text></If>
      </View>
      <Text class="text-sm leading-relaxed text-foreground">{props.comment.content}</Text>
      <Each of={props.comment.pictures.slice(0, 3)} key={(url) => url}>
        {(url) => <Image src={videoCover(url())} class="aspect-video w-full rounded-lg bg-muted object-contain" accessibilityLabel="评论配图" />}
      </Each>
      <If when={timestamp()}>
        {(target) => <Button variant="row" size="compact" label={`跳到 ${target().label}`} class="self-start" onPress={() => props.onSeek?.(target().seconds)} />}
      </If>
      <If when={props.showReplies && (props.comment.replyCount > 0 || props.comment.replies.length > 0)}>
        <View class="gap-1 rounded-lg bg-muted/50 p-2">
          <Each of={props.comment.replies.slice(0, 2)} key={(reply) => reply.id}>
            {(reply) => <Text class="line-clamp-2 text-xs leading-5 text-muted-foreground">{reply().author}：{reply().content}</Text>}
          </Each>
          <Button variant="ghost" size="compact" label={`查看 ${Math.max(props.comment.replyCount, props.comment.replies.length)} 条回复`} class="self-start" onPress={props.onReplies} />
        </View>
      </If>
    </View>
  );
}
