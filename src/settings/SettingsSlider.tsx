import { signal, Text, View } from "nsh";
import { Slider } from "../ui";
import { isMobile } from "../shell/device";

const RAIL_WIDTH = 140;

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
  const thumbRadius = () => (isMobile ? 10 : 6);
  const progressWidth = () => {
    const fraction = (props.value - props.min) / (props.max - props.min);
    return (
      thumbRadius() +
      Math.min(1, Math.max(0, fraction)) * (railWidth() - thumbRadius() * 2)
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
        <View
          accessible={false}
          class={`pointer-events-none absolute inset-x-0 h-1 overflow-hidden rounded-full bg-muted ${
            isMobile ? "top-1/2 -translate-y-1/2" : "top-2.5"
          }`}
        >
          <View class="h-full bg-control-range" style={{ width: progressWidth() }} />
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
          trackClass={`${isMobile ? "h-12" : "h-6"} w-full justify-center px-1.5`}
          indicatorClass="h-1"
          rangeClass="rounded-full bg-control-range"
          thumbClass={`${isMobile ? "size-5" : "size-3"} rounded-full border border-muted-foreground/70 bg-background hover:ring-3 hover:ring-muted-foreground/20 focus-visible:ring-2 focus-visible:ring-ring`}
          onChange={({ value }) => { if (typeof value === "number") props.onPreview(value); }}
          onChangeEnd={({ value }) => { if (typeof value === "number") props.onCommit(value); }}
        />
      </View>
      <View testID={`${props.testID}-value`} class={`${isMobile ? "min-h-9 w-16" : "h-5 w-14"} shrink-0 items-center justify-center rounded-full bg-secondary`}>
        <Text class={`${isMobile ? "text-sm" : "text-xs"} font-medium leading-4 text-secondary-foreground tabular-nums`}>{props.displayValue}</Text>
      </View>
    </View>
  );
}
