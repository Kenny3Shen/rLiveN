import { Text, View } from "nsh";
import { Slider } from "nsh/base";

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
  return (
    <View class="min-w-0 flex-1 flex-row items-center gap-2">
      <Text class="font-mono text-xs text-media-controls-foreground">{formatMediaTime(props.position)}</Text>
      <Slider
        testID="media-timeline"
        accessibilityLabel="播放进度"
        class="min-w-0 flex-1"
        trackClass="h-6 justify-center"
        indicatorClass="h-1 rounded-full bg-media-controls-foreground/30"
        rangeClass="rounded-full bg-media-controls-foreground"
        thumbClass="size-3 rounded-full bg-media-controls-foreground hover:opacity-80 active:opacity-60 focus-visible:ring-2 focus-visible:ring-ring"
        min={0}
        max={Math.max(0.1, props.duration)}
        value={props.position}
        step={0.1}
        disabled={props.disabled || props.duration <= 0}
        onChange={({ value }) => { if (typeof value === "number") props.onPreview(value); }}
        onChangeEnd={({ value }) => { if (typeof value === "number") props.onSeek(value); }}
      />
      <Text class="font-mono text-xs text-media-controls-foreground">{formatMediaTime(props.duration)}</Text>
    </View>
  );
}
