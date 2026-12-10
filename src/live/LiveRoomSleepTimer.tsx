import { batch, cleanup, computed, effect, signal, Text, untracked, View } from "nsh";
import type { Accessor } from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
import {
  DEFAULT_SLEEP_TIMER_MINUTES,
  formatSleepTimer,
  MAX_SLEEP_TIMER_MINUTES,
  MIN_SLEEP_TIMER_MINUTES,
  normalizeSleepTimerMinutes,
  SLEEP_TIMER_PRESETS,
} from "../shared/sleepTimer";
import { Icon } from "../ui";

const TIMER_TICK_MS = 1_000;

export type LiveRoomSleepTimer = {
  active: Accessor<boolean>;
  durationMinutes: Accessor<number>;
  remainingSeconds: Accessor<number>;
  start: (minutes: number) => void;
  cancel: () => void;
};

/**
 * 房间级倒计时。截止时间存为绝对时间戳；房间键变化或组件离页时取消，
 * 因此全屏形态切换只要控制器仍由房间页持有，就不会重置。
 */
export function createLiveRoomSleepTimer(props: {
  roomKey: () => string;
  onExpire: () => void;
}): LiveRoomSleepTimer {
  const deadline = signal<number | null>(null);
  const durationMinutes = signal(DEFAULT_SLEEP_TIMER_MINUTES);
  const now = signal(Date.now());

  let disposed = false;
  let currentRoomKey: string | null = null;

  const active = computed(() => deadline() !== null);
  const remainingSeconds = computed(() => {
    const end = deadline();
    return end === null ? 0 : Math.max(0, Math.ceil((end - now()) / 1_000));
  });

  function cancel() {
    batch(() => {
      deadline.set(null);
      now.set(Date.now());
    });
  }

  function start(minutes: number) {
    if (disposed) return;
    const normalized = normalizeSleepTimerMinutes(minutes);
    const startedAt = Date.now();
    batch(() => {
      durationMinutes.set(normalized);
      now.set(startedAt);
      deadline.set(startedAt + normalized * 60_000);
    });
  }

  effect(() => {
    const nextRoomKey = props.roomKey();
    if (currentRoomKey === null) {
      currentRoomKey = nextRoomKey;
      return;
    }
    if (nextRoomKey === currentRoomKey) return;
    currentRoomKey = nextRoomKey;
    batch(() => {
      deadline.set(null);
      durationMinutes.set(DEFAULT_SLEEP_TIMER_MINUTES);
      now.set(Date.now());
    });
  });

  effect(() => {
    const end = deadline();
    if (end === null) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      if (disposed || deadline() !== end) return;

      const current = Date.now();
      const remaining = end - current;
      now.set(current);
      if (remaining > 0) {
        timer = setTimeout(tick, Math.min(TIMER_TICK_MS, remaining));
        return;
      }

      deadline.set(null);
      untracked(() => props.onExpire());
    };
    tick();

    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  });

  cleanup(() => {
    disposed = true;
    cancel();
  });

  return { active, durationMinutes, remainingSeconds, start, cancel };
}

function presetClass(selected: boolean): string {
  const state = selected
    ? "bg-media-controls-foreground/18 text-media-controls-foreground"
    : "text-media-controls-foreground hover:bg-media-control-hover";
  return `h-7 min-w-0 flex-1 flex-row items-center justify-center rounded-[9.6px] border border-transparent px-0.5 outline-none transition-colors duration-150 motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring ${state}`;
}

export function LiveRoomSleepTimerPanel(props: { timer: LiveRoomSleepTimer }) {
  const minutesDraft = signal(String(props.timer.durationMinutes()));
  const draftError = signal<string | null>(null);

  effect(() => {
    minutesDraft.set(String(props.timer.durationMinutes()));
    draftError.set(null);
  });

  function choosePreset(minutes: number) {
    minutesDraft.set(String(minutes));
    draftError.set(null);
  }

  function startTimer() {
    const minutes = Number(minutesDraft());
    if (!Number.isFinite(minutes) || minutes < MIN_SLEEP_TIMER_MINUTES) {
      draftError.set(`请输入 ${MIN_SLEEP_TIMER_MINUTES}–${MAX_SLEEP_TIMER_MINUTES} 分钟。`);
      return;
    }

    const normalized = normalizeSleepTimerMinutes(minutes);
    minutesDraft.set(String(normalized));
    draftError.set(null);
    props.timer.start(normalized);
  }

  return (
    <View
      testID="live-room-sleep-timer"
      class="mt-2 w-full min-w-0 flex-col gap-3 rounded-[12px] border border-media-controls-foreground/10 p-3"
    >
      <View class="flex-row items-center gap-2">
        <Icon name="timer" size={16} tone="media" />
        <Text role="header" class="text-sm font-semibold leading-5 text-media-controls-foreground">
          定时关闭
        </Text>
      </View>

      <If when={props.timer.active()}>
        <View class="flex-row items-center justify-between gap-3" accessibilityLiveRegion="polite">
          <View class="min-w-0">
            <Text
              testID="live-room-sleep-timer-remaining"
              class="font-mono text-xl font-semibold tracking-tight text-media-controls-foreground tabular-nums"
            >
              {formatSleepTimer(props.timer.remainingSeconds())}
            </Text>
            <Text class="mt-1 text-xs leading-4 text-media-controls-foreground/65">
              结束后自动退出应用
            </Text>
          </View>
          <BaseButton
            testID="live-room-sleep-timer-cancel"
            accessibilityLabel="取消定时关闭"
            class="h-6 shrink-0 flex-row items-center justify-center rounded-[9.6px] border border-transparent bg-transparent px-2 outline-none text-media-controls-foreground/70 transition-colors duration-150 hover:bg-media-control-hover hover:text-media-controls-foreground focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
            onPress={props.timer.cancel}
          >
            <Text class="text-xs font-medium leading-4">取消</Text>
          </BaseButton>
        </View>
      </If>

      <If when={!props.timer.active()}>
        <View class="gap-2">
          <View
            class="flex-row items-center gap-1.5"
            role="group"
            accessibilityLabel="快速设置定时"
          >
            {SLEEP_TIMER_PRESETS.map((minutes) => {
              const selected = () => minutesDraft() === String(minutes);
              return (
                <BaseButton
                  testID={`live-room-sleep-timer-preset-${minutes}`}
                  accessibilityLabel={`${minutes} 分钟`}
                  selected={selected()}
                  class={presetClass(selected())}
                  onPress={() => choosePreset(minutes)}
                >
                  <Text class="text-xs font-medium leading-4">{minutes} 分钟</Text>
                </BaseButton>
              );
            })}
          </View>

          <View class="flex-row items-start gap-2">
            <View
              class={`h-8 min-w-0 flex-1 flex-row items-center rounded-lg border bg-black/15 px-2.5 focus-within:ring-2 focus-within:ring-ring ${
                draftError() ? "border-destructive/60" : "border-media-controls-foreground/15"
              }`}
            >
              <Input
                testID="live-room-sleep-timer-minutes"
                accessibilityLabel="自定义定时分钟数"
                value={minutesDraft()}
                keyboardType="numeric"
                maxLength={4}
                placeholder="自定义"
                onChange={({ value }) => {
                  minutesDraft.set(value.replace(/\D/g, ""));
                  draftError.set(null);
                }}
                onSubmit={startTimer}
                class="h-full min-w-0 flex-1 bg-transparent text-sm text-media-controls-foreground placeholder:text-media-controls-foreground/45 focus-visible:outline-none"
              />
              <Text class="shrink-0 text-sm font-medium leading-5 text-media-controls-foreground/65">
                分钟
              </Text>
            </View>
            <BaseButton
              testID="live-room-sleep-timer-start"
              accessibilityLabel="开始定时关闭"
              class="h-7 shrink-0 flex-row items-center justify-center rounded-[9.6px] border border-transparent bg-primary px-2.5 outline-none transition-colors duration-150 hover:bg-primary/85 active:bg-primary/75 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
              onPress={startTimer}
            >
              <Text class="text-[12.8px] font-medium leading-[19.2px] text-primary-foreground">
                开始
              </Text>
            </BaseButton>
          </View>

          <If when={draftError()}>
            <Text role="alert" class="text-xs leading-4 text-destructive">
              {draftError()}
            </Text>
          </If>
        </View>
      </If>
    </View>
  );
}
