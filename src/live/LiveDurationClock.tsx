import { computed, effect, linkedSignal, Text } from "nsh";
import {
  formatLiveDurationClock,
  formatLiveDurationLabel,
  liveDurationTickDelayMs,
} from "../shared/liveDuration";
import { TooltipHint } from "../ui";

/**
 * 直播时长秒表：只读读数，按真实秒边界刷新。
 *
 * 心跳放在叶子组件里，避免父级控制栏每秒重渲染。每拍都重算
 * 「现在 − 开播时间」，不累加计时器，因此后台节流后也能在下一拍补齐。
 */
export function LiveDurationClock(props: {
  liveStartedAt: number | null | undefined;
}) {
  const now = linkedSignal(() => { props.liveStartedAt; return Date.now(); });

  effect(() => {
    const liveStartedAt = props.liveStartedAt;
    if (
      liveStartedAt == null ||
      !Number.isFinite(liveStartedAt) ||
      liveStartedAt <= 0
    ) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const current = Date.now();
      now.set(current);
      timer = setTimeout(tick, liveDurationTickDelayMs(current));
    };
    timer = setTimeout(tick, liveDurationTickDelayMs(Date.now()));

    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  });

  const clock = computed(() => formatLiveDurationClock(props.liveStartedAt, now()));
  const label = computed(() => formatLiveDurationLabel(props.liveStartedAt, now()));

  return (
    <If when={clock() !== null && label() !== null}>
      <Text
        testID="live-duration-clock"
        role="timer"
        accessibilityLabel={label() ?? undefined}
        accessibilityLiveRegion="none"
        tooltip={<TooltipHint label={label() ?? ""} />}
        class="min-w-0 shrink truncate text-sm text-media-controls-foreground tabular-nums"
        style={{ lineHeight: 32.4 }}
      >
        {clock()}
      </Text>
    </If>
  );
}
