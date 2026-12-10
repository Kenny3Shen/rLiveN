import { signal, Text, View } from "nsh";
import { Slider } from "nsh/base";

const RAIL_WIDTH = 140;
const THUMB_RADIUS = 6;

export function SettingsSlider(props: {
  testID: string;
  label: string;
  displayValue: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  onPreview: (value: number) => void;
  onCommit: (value: number) => void;
  compact?: boolean;
}) {
  const measuredRailWidth = signal(0);
  const railWidth = () =>
    props.compact ? measuredRailWidth() || RAIL_WIDTH : RAIL_WIDTH;
  const progressWidth = () => {
    const fraction = (props.value - props.min) / (props.max - props.min);
    return (
      THUMB_RADIUS +
      Math.min(1, Math.max(0, fraction)) * (railWidth() - THUMB_RADIUS * 2)
    );
  };
  return (
    <View
      class={`flex-row items-center gap-3 ${props.compact ? "min-w-0" : "shrink-0"}`}
      style={props.compact ? { flexGrow: 0, flexShrink: 1, flexBasis: "50%" } : undefined}
    >
      <View
        class={props.compact ? "relative min-w-0 flex-1" : "relative shrink-0"}
        style={props.compact ? undefined : { width: RAIL_WIDTH }}
        onLayout={props.compact ? ({ bounds }) => measuredRailWidth.set(bounds.size.width) : undefined}
      >
        <View accessible={false} class="pointer-events-none absolute inset-x-0 top-2.5 h-1 overflow-hidden rounded-full bg-muted">
          <View class="h-full bg-primary" style={{ width: progressWidth() }} />
        </View>
        <Slider
          testID={props.testID}
          accessibilityLabel={props.label}
          value={props.value}
          min={props.min}
          max={props.max}
          step={props.step ?? 1}
          disabled={props.disabled}
          class="w-full"
          trackClass="h-6 w-full justify-center px-1.5"
          indicatorClass="h-1"
          thumbClass="size-3 rounded-full border border-ring bg-primary-foreground hover:ring-3 hover:ring-ring/50 focus-visible:ring-2 focus-visible:ring-ring"
          onChange={({ value }) => { if (typeof value === "number") props.onPreview(value); }}
          onChangeEnd={({ value }) => { if (typeof value === "number") props.onCommit(value); }}
        />
      </View>
      <View testID={`${props.testID}-value`} class="h-5 w-14 shrink-0 items-center justify-center rounded-full bg-secondary">
        <Text class="text-xs font-medium leading-4 text-secondary-foreground tabular-nums">{props.displayValue}</Text>
      </View>
    </View>
  );
}
