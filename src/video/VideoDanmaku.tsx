import { cleanup, computed, effect, List, resource, signal, Text, View, type ListRef } from "nsh";
import { Settings, Video as NativeVideo, type DanmakuAppearance, type DanmakuFilter, type VideoDanmakuItem, type VideoDanmakuPage } from "rlive-native";
import type { PlaybackClock } from "../player/SeekablePlayer";
import { DEFAULT_DANMAKU_APPEARANCE } from "../settings/danmakuAppearance";
import { Button, EmptyState, IconButton, LoadingIndicator } from "../ui";
import { formatMediaTime } from "../ui/MediaTimeline";
import { danmakuIndexAt, danmakuKey } from "./videoDanmakuTimeline";
import { videoErrorText } from "./videoFeed";

export { danmakuIndexAt, danmakuKey } from "./videoDanmakuTimeline";

const SEGMENT_SECONDS = 360;

export function VideoDanmakuToggle(props: { visible: boolean; onToggle?: () => void }) {
  return <IconButton icon={props.visible ? "message-square-text" : "message-square-off"} label={props.visible ? "关闭飘屏" : "开启飘屏"}
    size="media" selected={props.visible} disabled={!props.onToggle} onPress={props.onToggle} />;
}

type DanmakuSource = { id: string; partId: string } | { loadSegment: (segment: number) => Promise<VideoDanmakuPage> };

export function createVideoDanmaku(props: DanmakuSource & {
  kind: string;
  clock: () => PlaybackClock;
  initialPosition: number;
  active: () => boolean;
}) {
  const segments = new Map<number, readonly VideoDanmakuItem[]>();
  const pending = new Set<number>();
  const errors = signal<ReadonlyMap<number, string>>(new Map());
  const revision = signal(0);
  const appearance = resource(() => Settings.getDanmakuAppearance());
  const filters = resource(() => Settings.getDanmakuFilter());
  const savedAppearance = signal<DanmakuAppearance | null>(null);
  const savedFilter = signal<DanmakuFilter | null>(null);
  let disposed = false;
  cleanup(() => { disposed = true; });

  const position = computed(() => props.clock().advanced ? props.clock().position : props.initialPosition);
  const segmentAt = (seconds: number) => props.kind === "acfun" ? 1 : Math.floor(seconds / SEGMENT_SECONDS) + 1;
  const currentSegment = computed(() => segmentAt(position()));
  const previousSegment = computed(() => currentSegment() > 1 && position() % SEGMENT_SECONDS < 20 ? currentSegment() - 1 : 0);
  const upcomingSegment = computed(() => {
    const end = currentSegment() * SEGMENT_SECONDS;
    return props.kind !== "acfun" && end < props.clock().duration && end - position() < 20 ? currentSegment() + 1 : 0;
  });

  function load(segment: number, refresh = false) {
    if (!segment || pending.has(segment) || (!refresh && (segments.has(segment) || errors().has(segment)))) return;
    pending.add(segment);
    if (errors().has(segment)) errors.update((current) => {
      const next = new Map(current);
      next.delete(segment);
      return next;
    });
    const page = "loadSegment" in props
      ? props.loadSegment(segment)
      : NativeVideo.danmaku(props.kind, props.id, props.partId, segment);
    void page.then(({ items }) => {
      if (disposed) return;
      segments.set(segment, items);
      revision.update((value) => value + 1);
    }).catch((error: unknown) => {
      if (!disposed && !segments.has(segment)) errors.update((current) => new Map(current).set(segment, videoErrorText(error, "请稍后重试。")));
    }).finally(() => { pending.delete(segment); });
  }

  effect(() => {
    if (!props.active()) return;
    const current = currentSegment();
    const previous = previousSegment();
    const upcoming = upcomingSegment();
    load(current);
    load(previous);
    load(upcoming);
  });

  const filter = () => savedFilter() ?? filters();
  const items = computed(() => {
    revision();
    const words = filter()?.shieldWords.map((word) => word.trim().toLowerCase()).filter(Boolean) ?? [];
    const unique = new Map<string, VideoDanmakuItem>();
    for (const segment of segments.values()) {
      for (const item of segment) {
        if (!item.content.trim() || item.mode < 1 || item.mode > 6) continue;
        if (words.length > 0) {
          const lower = item.content.toLowerCase();
          if (words.some((word) => lower.includes(word))) continue;
        }
        unique.set(danmakuKey(item), item);
      }
    }
    return [...unique.values()].sort((left, right) => left.progressMs - right.progressMs);
  });
  const status = computed(() => {
    revision();
    const segment = currentSegment();
    const error = errors().get(segment);
    if (error) return { error, loading: false };
    return { error: "", loading: !segments.has(segment) };
  });

  return {
    items, status,
    appearance: () => savedAppearance() ?? appearance() ?? DEFAULT_DANMAKU_APPEARANCE,
    setAppearance: savedAppearance.set,
    setFilter: savedFilter.set,
    retry: () => load(currentSegment(), true),
    refreshAt: (seconds: number) => load(segmentAt(seconds), true),
  };
}

export function VideoDanmakuList(props: {
  danmaku: ReturnType<typeof createVideoDanmaku>;
  clock: () => PlaybackClock;
  onSeek: (seconds: number) => void;
}) {
  const list = signal<ListRef | null>(null);
  const following = signal(true);
  const items = () => props.danmaku.items();
  const current = computed(() => {
    const clock = props.clock();
    if (!clock.advanced || clock.seeking) return -1;
    return danmakuIndexAt(items(), clock.position * 1000 + 1) - 1;
  });

  effect(() => {
    const index = current();
    if (following() && index >= 0) list()?.scrollToIndex({ index, animated: false, viewPosition: 0.25 });
  });

  return (
    <View class="min-h-0 flex-1" testID="video-danmaku-list">
      <View class="h-10 shrink-0 flex-row items-center justify-between border-b border-border-subtle px-3">
        <Text class="text-xs font-medium text-muted-foreground">时间</Text>
        <Button size="compact" variant="ghost" class="h-7 px-2" accessibilityLabel="跟随播放" selected={following()} onPress={() => following.update((value) => !value)}>
          <Text class="text-xs font-medium text-foreground">跟随播放</Text>
        </Button>
      </View>
      <List ref={list.set} each={items()} estimatedItemSize={32} keyExtractor={danmakuKey} class="min-h-0 flex-1" contentClass="px-2 py-1"
        onWheel={({ delta }) => { if (delta.y && following()) following.set(false); }}
        empty={() => <If when={!props.danmaku.status().loading && !props.danmaku.status().error}><EmptyState title="当前时段暂无弹幕" collection /></If>}
      >
        {(item, index) => <Button variant="row" size="compact" class="w-full justify-start" selected={index() === current()}
          accessibilityLabel={`跳到 ${formatMediaTime(item().progressMs / 1000)}：${item().content}`} disabled={!props.clock().advanced}
          onPress={() => props.onSeek(item().progressMs / 1000)}>
          <Text class="w-14 shrink-0 font-mono text-xs text-muted-foreground">{formatMediaTime(item().progressMs / 1000)}</Text>
          <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{item().content}</Text>
        </Button>}
      </List>
      <If when={props.danmaku.status().loading}>
        <LoadingIndicator class="my-2" label="正在加载当前时段的弹幕" />
      </If>
      <If when={props.danmaku.status().error}>
        {(error) => <View class="shrink-0 gap-1 border-t border-border-subtle p-2">
          <Text role="alert" class="text-xs text-muted-foreground">{error()}</Text>
          <Button label="重试加载弹幕" size="compact" class="self-end" onPress={props.danmaku.retry} />
        </View>}
      </If>
    </View>
  );
}
