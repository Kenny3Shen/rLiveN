import { signal, Text, View } from "nsh";
import { Slider } from "nsh/base";
import { Button } from "./Button";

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
}) {
  const showTotal = signal(false);
  const endTime = () => formatMediaTime(showTotal() ? props.duration : props.duration - props.position);
  return (
    <View class="h-7 min-w-0 flex-row items-center gap-2" testID="seekable-timeline-row">
      <Text class="shrink-0 text-xs tabular-nums text-media-controls-foreground">{formatMediaTime(props.position)}</Text>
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
