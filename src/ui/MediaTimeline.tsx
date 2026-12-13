import { Image, signal, Text, View } from "nsh";
import { Slider } from "nsh/base";
import { Button } from "./Button";
import type { VideoTimelinePreview } from "rlive-native";

export function timelineFrameAt(preview: VideoTimelinePreview, seconds: number): number {
  let low = 0;
  let high = preview.times.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (preview.times[middle] <= seconds) low = middle + 1;
    else high = middle;
  }
  return Math.max(0, low - 1);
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
  timelinePreview?: VideoTimelinePreview | null;
}) {
  const showTotal = signal(false);
  const hoverTime = signal<number | null>(null);
  const hoverOffset = signal(0);
  const trackWidth = signal(0);
  const frame = () => props.timelinePreview && hoverTime() !== null ? timelineFrameAt(props.timelinePreview, hoverTime()!) : -1;
  const image = () => frame() < 0 || !props.timelinePreview ? -1 : Math.floor(frame() / (props.timelinePreview.columns * props.timelinePreview.rows));
  const cell = () => frame() < 0 || !props.timelinePreview ? -1 : frame() % (props.timelinePreview.columns * props.timelinePreview.rows);
  const time = () => hoverTime() ?? 0;
  const hasPreview = () => Boolean(props.timelinePreview?.images.length && props.timelinePreview.times.length && props.timelinePreview.columns > 0 && props.timelinePreview.rows > 0);
  function previewAt(x: number) {
    const ratio = Math.max(0, Math.min(1, x));
    hoverOffset.set(ratio);
    hoverTime.set(ratio * props.duration);
  }
  const endTime = () => formatMediaTime(showTotal() ? props.duration : props.duration - props.position);
  return (
    <View class="h-7 min-w-0 flex-row items-center gap-2" testID="seekable-timeline-row">
      <Text class="shrink-0 text-xs tabular-nums text-media-controls-foreground">{formatMediaTime(props.position)}</Text>
      <View class="group relative min-w-16 flex-1" onMouseMove={(event) => {
        if (!hasPreview() || props.duration <= 0) return;
        const width = trackWidth();
        if (width > 0) previewAt(event.position.x / width);
      }} onMouseLeave={() => hoverTime.set(null)} onLayout={({ bounds }) => trackWidth.set(bounds.size.width)}>
      <Slider
        testID="media-timeline"
        accessibilityLabel="播放进度"
        class="group min-w-16 flex-1"
        trackClass="h-7 w-full justify-center"
        indicatorClass="h-1 rounded-full bg-media-controls-foreground/25"
        rangeClass="rounded-full bg-media-controls-foreground/80"
        thumbClass="size-3 rounded-full bg-media-controls-foreground opacity-0 group-hover:opacity-100 active:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
        min={0}
        max={Math.max(0.1, props.duration)}
        value={props.position}
        step={0.1}
        disabled={props.disabled || props.duration <= 0}
        onChange={({ value }) => { if (typeof value === "number") props.onPreview(value); }}
        onChangeEnd={({ value }) => { if (typeof value === "number") props.onSeek(value); }}
      />
      {hasPreview() && hoverTime() !== null && image() >= 0 && props.timelinePreview ? (
        <View class="absolute bottom-7 z-30 w-40 overflow-hidden rounded-md border border-media-controls-foreground/30 bg-media-popover shadow-lg" style={{ left: `${Math.max(0, Math.min(1, hoverOffset())) * 100}%`, translate: "-50% 0", pointerEvents: "none" }} accessible={false}>
          <View class="relative aspect-video overflow-hidden bg-media-stage">
            <Image
              src={props.timelinePreview.images[image()]}
              class="absolute left-0 top-0"
              style={{
                objectFit: "fill",
                width: `${props.timelinePreview.columns * 100}%`,
                height: `${props.timelinePreview.rows * 100}%`,
                translate: `${-(cell() % props.timelinePreview.columns) * 100 / props.timelinePreview.columns}% ${-Math.floor(cell() / props.timelinePreview.columns) * 100 / props.timelinePreview.rows}%`,
              }}
              accessible={false}
            />
          </View>
          <Text class="px-2 py-1 text-center text-xs tabular-nums text-media-controls-foreground">{formatMediaTime(time())}</Text>
        </View>
      ) : null}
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
  );
}
