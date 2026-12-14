import { computed, Image, signal, Text, View, type ViewRef } from "nsh";
import { Slider } from "nsh/base";
import type { VideoChapter, VideoTimelinePreview } from "rlive-native";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { fadeMotion, thumbMotion } from "./motion";
import { MediaHoverMenu, MediaMenuOption } from "./MediaPopup";

export function timelineChapters(chapters: readonly VideoChapter[], duration: number) {
  const limit = duration > 0 ? duration : Infinity;
  return chapters.flatMap((chapter, index) => {
    const endTime = Math.min(chapter.endTime, limit, chapters[index + 1]?.startTime ?? Infinity);
    return chapter.startTime < endTime ? [{ ...chapter, endTime }] : [];
  });
}

export function chapterAt(chapters: readonly VideoChapter[], seconds: number) {
  return chapters.find((chapter) => chapter.startTime <= seconds && seconds < chapter.endTime);
}

export function timelineFrameAt(preview: VideoTimelinePreview, seconds: number, chapter?: VideoChapter): number {
  let low = 0;
  let high = preview.times.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (preview.times[middle] <= seconds) low = middle + 1;
    else high = middle;
  }
  let frame = Math.max(0, low - 1);
  if (chapter && preview.times[frame] < chapter.startTime) frame++;
  if (frame >= preview.times.length || (chapter && preview.times[frame] >= chapter.endTime)) return -1;
  return frame;
}

export function formatMediaTime(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const minutes = Math.floor(total / 60);
  const hours = Math.floor(minutes / 60);
  const tail = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes % 60).padStart(2, "0")}:${tail}`
    : `${minutes}:${tail}`;
}

export function MediaTimeline(props: {
  position: number;
  duration: number;
  disabled: boolean;
  onPreview: (seconds: number) => void;
  onSeek: (seconds: number) => void;
  chapters?: readonly VideoChapter[];
  chaptersOpen: boolean;
  onChaptersOpenChange: (open: boolean) => void;
  timelinePreview?: VideoTimelinePreview | null;
}) {
  let trigger: ViewRef | null = null;
  const chapters = computed(() => timelineChapters(props.chapters ?? [], props.duration));
  const current = computed(() => chapterAt(chapters(), props.position));
  const boundaries = computed(() => [...new Set(chapters().flatMap(({ startTime, endTime }) => [startTime, endTime]))]
    .filter((seconds) => seconds > 0 && seconds < props.duration));
  const segmented = () => chapters().length > 0 && props.duration > 0;
  const showTotal = signal(false);
  const hoverOffset = signal<number | null>(null);
  const trackWidth = signal(0);
  const time = () => (hoverOffset() ?? 0) * props.duration;
  const hovered = computed(() => hoverOffset() === null ? undefined : chapterAt(chapters(), time()));
  const thumbnail = computed(() => {
    const preview = props.timelinePreview;
    if (!preview || hoverOffset() === null || preview.columns <= 0 || preview.rows <= 0) return null;
    const frame = timelineFrameAt(preview, time(), hovered());
    const capacity = preview.columns * preview.rows;
    const src = preview.images[Math.floor(frame / capacity)];
    if (!src) return null;
    const cell = frame % capacity;
    return { src, columns: preview.columns, rows: preview.rows, column: cell % preview.columns, row: Math.floor(cell / preview.columns) };
  });
  const percent = (seconds: number): `${number}%` => `${seconds / props.duration * 100}%`;
  const endTime = () => formatMediaTime(showTotal() ? props.duration : props.duration - props.position);
  return (
    <>
    <If when={chapters().length}>
      <View class="self-start" testID="video-chapters">
        <MediaHoverMenu
          presentation="popover" placement="top" align="start" offset={6} margin={8}
          accessibilityLabel="视频章节" radiusClass="rounded-xl" popupClass="w-72 p-1"
          onCancel={() => trigger?.focus()}
          onOpenChange={({ open }) => props.onChaptersOpenChange(open)}
          trigger={(events) => (
            <Button {...events} variant="media" size="compact" testID="video-chapters-toggle"
              accessibilityLabel="视频章节" accessibilityDescription={current()?.title ?? `共 ${chapters().length} 章`}
              viewRef={(node) => { trigger = node; }}
              class={`max-w-72 gap-1 ${props.chaptersOpen ? "bg-media-control-hover" : "bg-media-stage/50"}`}>
              <Text class="min-w-0 shrink truncate text-sm font-medium text-media-controls-foreground">{current()?.title ?? "视频章节"}</Text>
              <Icon name="chevron-down" class={`${thumbMotion} ${props.chaptersOpen ? "" : "rotate-180"}`} size={14} tone="media" />
            </Button>
          )}
        >
          <View testID="video-chapters-list">
            <Each of={chapters()} key={(chapter) => chapter.startTime}>
              {(chapter) => <MediaMenuOption size="compact" testID={`video-chapter-${chapter().startTime}`}
                label={`${formatMediaTime(chapter().startTime)}  ${chapter().title}`}
                checked={current() === chapter()} onSelect={() => props.onSeek(chapter().startTime)} />}
            </Each>
          </View>
        </MediaHoverMenu>
      </View>
    </If>
    <View class="h-7 min-w-0 flex-row items-center gap-2" testID="seekable-timeline-row">
      <Text class="shrink-0 text-xs tabular-nums text-media-controls-foreground">{formatMediaTime(props.position)}</Text>
      <View class="group relative min-w-16 flex-1" onMouseMove={(event) => {
        if ((!props.timelinePreview?.images.length && !chapters().length) || props.duration <= 0) return;
        const width = trackWidth();
        if (width > 0) hoverOffset.set(Math.max(0, Math.min(1, event.position.x / width)));
      }} onMouseLeave={() => hoverOffset.set(null)} onLayout={({ bounds }) => trackWidth.set(bounds.size.width)}>
      <If when={segmented()}>
        <View class="absolute inset-x-0 top-3 h-1 overflow-hidden rounded-full bg-media-controls-foreground/25" style={{ pointerEvents: "none" }} accessibilityElementsHidden>
          <View class="absolute h-full rounded-full bg-media-controls-foreground/80"
            style={{ width: percent(Math.min(props.duration, Math.max(0, props.position))) }} />
          <If when={hovered()}>
            {(chapter) => <View class="absolute h-full bg-media-controls-foreground/30"
              style={{ left: percent(chapter().startTime), width: percent(chapter().endTime - chapter().startTime) }} />}
          </If>
          <Each of={boundaries()}>
            {(seconds) => <View testID={`timeline-boundary-${seconds()}`} class="absolute h-full w-0.5 bg-media-stage"
              style={{ left: percent(seconds()), translate: "-50% 0" }} />}
          </Each>
        </View>
      </If>
      <Slider
        testID="media-timeline"
        accessibilityLabel="播放进度"
        class="group min-w-16 flex-1"
        trackClass="h-7 w-full justify-center"
        indicatorClass={segmented() ? "h-1" : "h-1 rounded-full bg-media-controls-foreground/25"}
        rangeClass={segmented() ? undefined : "rounded-full bg-media-controls-foreground/80"}
        thumbClass={`size-3 rounded-full bg-media-controls-foreground opacity-0 group-hover:opacity-100 active:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring ${fadeMotion}`}
        min={0}
        max={Math.max(0.1, props.duration)}
        value={props.position}
        step={0.1}
        disabled={props.disabled || props.duration <= 0}
        onChange={({ value }) => { if (typeof value === "number") props.onPreview(value); }}
        onChangeEnd={({ value }) => { if (typeof value === "number") props.onSeek(value); }}
      />
      <If when={thumbnail() || hovered()}>
        <View testID="timeline-preview" class={`absolute ${segmented() ? "bottom-16" : "bottom-7"} z-30 w-40 overflow-hidden rounded-md border border-media-controls-foreground/30 bg-media-popover shadow-lg`}
          style={{ left: Math.max(0, Math.min(trackWidth() - 160, (hoverOffset() ?? 0) * trackWidth() - 80)), pointerEvents: "none" }} accessibilityElementsHidden>
          <If when={thumbnail()}>
            {(image) => <View class="relative aspect-video overflow-hidden bg-media-stage">
              <Image src={image().src} class="absolute left-0 top-0" accessible={false}
                style={{
                  objectFit: "fill",
                  width: `${image().columns * 100}%`,
                  height: `${image().rows * 100}%`,
                  translate: `${-image().column * 100 / image().columns}% ${-image().row * 100 / image().rows}%`,
                }} />
            </View>}
          </If>
          <If when={hovered()}>
            {(chapter) => <Text testID="timeline-preview-chapter" class="truncate px-2 pt-1 text-center text-xs font-medium text-media-controls-foreground">{chapter().title}</Text>}
          </If>
          <Text class="px-2 py-1 text-center text-xs tabular-nums text-media-controls-foreground">{formatMediaTime(time())}</Text>
        </View>
      </If>
      </View>
      <Button
        variant="media"
        size="compact"
        class="px-0"
        testID="seekable-time-display"
        accessibilityLabel={showTotal() ? `总时长 ${endTime()}，显示剩余时间` : `剩余时间 ${endTime()}，显示总时长`}
        disabled={props.duration <= 0}
        onPress={() => showTotal.update((value) => !value)}
      >
        <Text class="text-xs tabular-nums text-media-controls-foreground/80">{showTotal() ? "" : "−"}{endTime()}</Text>
      </Button>
    </View>
    </>
  );
}
