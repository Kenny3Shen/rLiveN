import type { Accessor } from "nsh";
import { batch, cleanup, computed, effect, linkedSignal, signal, Text, untracked, View } from "nsh";
import { Input, Switch } from "nsh/base";
import {
  AUTO_DANMAKU_SEND_DEFAULT_INTERVAL_SECONDS,
  AUTO_DANMAKU_SEND_MAX_INTERVAL_SECONDS,
  AUTO_DANMAKU_SEND_MIN_INTERVAL_SECONDS,
  nextAutoDanmakuSegmentIndex,
  normalizeAutoDanmakuSendIntervalSeconds,
  remainingAutoDanmakuSendDelay,
  splitAutoDanmakuText,
} from "../features/room/danmaku/autoSend";
import { isMobile } from "../shell/device";
import { Icon } from "../ui";
import { colorMotion, thumbMotion } from "../ui/motion";
import { errorMessage } from "./liveModel";

export type LiveAutoDanmakuSendPhase = "off" | "waiting" | "sending" | "paused";

/** `LiveDanmakuSendSession` 可直接传入；`busy` 与 `ready` 必须保持分离。 */
export type LiveAutoDanmakuSendSender = {
  ready: () => boolean;
  busy: () => boolean;
  availabilityMessage: () => string;
  maxLength: () => number;
  send: (message: string) => Promise<void>;
};

export type LiveAutoDanmakuSend = {
  text: Accessor<string>;
  intervalSeconds: Accessor<number>;
  enabled: Accessor<boolean>;
  phase: Accessor<LiveAutoDanmakuSendPhase>;
  canEnable: Accessor<boolean>;
  availabilityMessage: Accessor<string>;
  validationMessage: Accessor<string | null>;
  statusMessage: Accessor<string>;
  segmentCount: Accessor<number>;
  currentSegmentIndex: Accessor<number | null>;
  setText: (value: string) => void;
  setIntervalSeconds: (seconds: number) => void;
  setEnabled: (enabled: boolean) => void;
  stop: () => void;
};

function immediateSendMessage(index: number, count: number): string {
  return `第 ${index + 1}/${count} 段将立即发送。`;
}

function waitingMessage(index: number, count: number, intervalMs: number): string {
  return `正在等待第 ${index + 1}/${count} 段；发送起始至少相隔 ${intervalMs / 1_000} 秒。`;
}

/**
 * 房间级自动发送任务。面板卸载或工具浮层收起不会停止它；
 * 只有用户关闭、编辑内容、切房或离页才停止。状态只存在会话内。
 */
export function createLiveAutoDanmakuSend(props: {
  roomKey: () => string;
  sender: LiveAutoDanmakuSendSender;
}): LiveAutoDanmakuSend {
  const text = signal("");
  const intervalSeconds = signal(AUTO_DANMAKU_SEND_DEFAULT_INTERVAL_SECONDS);
  const enabled = signal(false);
  const phase = signal<LiveAutoDanmakuSendPhase>("off");
  const currentSegmentIndex = signal<number | null>(null);
  const status = signal("已关闭。");
  // 异步发送收尾后显式推进一步，即使只有一段、索引没有变化也能重新调度。
  const scheduleRevision = signal(0);

  const validation = computed(() => splitAutoDanmakuText(text(), props.sender.maxLength()));
  const availabilityMessage = computed(() => props.sender.availabilityMessage());
  const canEnable = computed(() => props.sender.ready() && validation().error === null);
  const statusMessage = computed(() => {
    if (phase() !== "off") return status();
    if (!props.sender.ready()) return availabilityMessage();
    return validation().error ?? "已关闭。";
  });

  let disposed = false;
  let currentRoomKey: string | null = null;
  let generation = 0;
  let lastSendStartedAt: number | null = null;
  let timer: number | undefined;
  let inFlight = false;

  function clearTimer() {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  }

  function invalidate() {
    generation++;
    clearTimer();
  }

  function halt(nextPhase: LiveAutoDanmakuSendPhase, message: string) {
    invalidate();
    batch(() => {
      enabled.set(false);
      phase.set(nextPhase);
      currentSegmentIndex.set(null);
      status.set(message);
    });
  }

  function stop() {
    if (disposed) return;
    halt("off", "已关闭。");
  }

  function setText(value: string) {
    if (disposed || value === text()) return;
    const wasEnabled = enabled();
    if (wasEnabled) invalidate();
    batch(() => {
      text.set(value);
      if (!wasEnabled) return;
      enabled.set(false);
      phase.set("paused");
      currentSegmentIndex.set(null);
      status.set("已暂停：编辑内容后请重新开启自动发送。");
    });
  }

  function setIntervalSeconds(seconds: number) {
    if (disposed) return;
    const next = normalizeAutoDanmakuSendIntervalSeconds(seconds);
    if (next !== intervalSeconds()) intervalSeconds.set(next);
  }

  function setEnabled(next: boolean) {
    if (disposed) return;
    if (!next) {
      stop();
      return;
    }
    if (enabled()) return;

    const result = validation();
    if (!props.sender.ready()) {
      halt("paused", `已暂停：${availabilityMessage().trim() || "当前暂时无法自动发送弹幕。"}`);
      return;
    }
    if (result.error !== null || result.segments.length === 0) {
      halt("paused", `已暂停：${result.error ?? "请输入要自动发送的弹幕内容。"}`);
      return;
    }

    // 首次启用是全新序列，第一条不受上一轮间隔影响。
    invalidate();
    lastSendStartedAt = null;
    batch(() => {
      enabled.set(true);
      phase.set("waiting");
      currentSegmentIndex.set(0);
      status.set(immediateSendMessage(0, result.segments.length));
    });
  }

  async function sendSegment(segmentIndex: number, run: number) {
    if (disposed || generation !== run || !enabled()) return;

    const result = splitAutoDanmakuText(text(), props.sender.maxLength());
    if (!props.sender.ready()) {
      halt(
        "paused",
        `已暂停：${props.sender.availabilityMessage().trim() || "当前暂时无法自动发送弹幕。"}`,
      );
      return;
    }
    if (result.error !== null || result.segments.length === 0) {
      halt("paused", `已暂停：${result.error ?? "请输入要自动发送的弹幕内容。"}`);
      return;
    }

    const segments = result.segments;
    const index = segmentIndex >= 0 && segmentIndex < segments.length ? segmentIndex : 0;
    const message = segments[index];
    if (message === undefined) return;

    if (inFlight) return;
    if (props.sender.busy()) {
      batch(() => {
        phase.set("waiting");
        currentSegmentIndex.set(index);
        status.set("正在等待上一条弹幕发送完成。");
      });
      return;
    }

    inFlight = true;
    const startedAt = performance.now();
    lastSendStartedAt = startedAt;
    batch(() => {
      phase.set("sending");
      currentSegmentIndex.set(index);
      status.set(`正在发送第 ${index + 1}/${segments.length} 段。`);
    });

    try {
      await props.sender.send(message);
      if (disposed || generation !== run || !enabled()) return;

      const nextIndex = nextAutoDanmakuSegmentIndex(index, segments.length);
      inFlight = false;
      batch(() => {
        phase.set("waiting");
        currentSegmentIndex.set(nextIndex);
        status.set(waitingMessage(nextIndex, segments.length, intervalSeconds() * 1_000));
      });
    } catch (error) {
      if (disposed || generation !== run) return;
      halt("paused", `自动发送已暂停。${errorMessage(error, "弹幕发送失败，请稍后重试。")}`);
    } finally {
      inFlight = false;
      // 旧请求收尾时，用户可能已显式开启新序列；只唤醒仍启用的当前序列，
      // 绝不因迟到结果自行启用。
      if (!disposed && enabled()) {
        scheduleRevision.update((value) => value + 1);
      }
    }
  }

  effect(() => {
    const roomKey = props.roomKey();
    if (currentRoomKey === null) {
      currentRoomKey = roomKey;
    } else if (roomKey !== currentRoomKey) {
      currentRoomKey = roomKey;
      invalidate();
      lastSendStartedAt = null;
      untracked(() => {
        batch(() => {
          text.set("");
          intervalSeconds.set(AUTO_DANMAKU_SEND_DEFAULT_INTERVAL_SECONDS);
          enabled.set(false);
          phase.set("paused");
          currentSegmentIndex.set(null);
          status.set("已暂停：已切换直播间。");
        });
      });
      return;
    }

    if (!enabled()) {
      clearTimer();
      return;
    }

    const ready = props.sender.ready();
    const busy = props.sender.busy();
    const result = validation();
    const intervalMs = intervalSeconds() * 1_000;
    scheduleRevision();
    const scheduledIndex = currentSegmentIndex() ?? 0;

    if (!ready) {
      const reason = availabilityMessage().trim() || "当前暂时无法自动发送弹幕。";
      untracked(() => halt("paused", `已暂停：${reason}`));
      return;
    }
    if (result.error !== null || result.segments.length === 0) {
      untracked(() => halt("paused", `已暂停：${result.error ?? "请输入要自动发送的弹幕内容。"}`));
      return;
    }

    const segments = result.segments;
    const index = scheduledIndex >= 0 && scheduledIndex < segments.length ? scheduledIndex : 0;

    if (busy || inFlight) {
      clearTimer();
      if (!inFlight) {
        untracked(() => {
          batch(() => {
            phase.set("waiting");
            currentSegmentIndex.set(index);
            status.set("正在等待上一条弹幕发送完成。");
          });
        });
      }
      return;
    }

    const delay = remainingAutoDanmakuSendDelay(lastSendStartedAt, performance.now(), intervalMs);
    untracked(() => {
      batch(() => {
        phase.set("waiting");
        currentSegmentIndex.set(index);
        status.set(
          delay === 0
            ? immediateSendMessage(index, segments.length)
            : waitingMessage(index, segments.length, intervalMs),
        );
      });
    });

    clearTimer();
    const run = generation;
    timer = setTimeout(() => {
      timer = undefined;
      void sendSegment(index, run);
    }, delay);

    return () => {
      clearTimer();
    };
  });

  cleanup(() => {
    disposed = true;
    invalidate();
  });

  return {
    text,
    intervalSeconds,
    enabled,
    phase,
    canEnable,
    availabilityMessage,
    validationMessage: computed(() => validation().error),
    statusMessage,
    segmentCount: computed(() => validation().segments.length),
    currentSegmentIndex,
    setText,
    setIntervalSeconds,
    setEnabled,
    stop,
  };
}

const SWITCH_STYLE = {
  class: "shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring",
  hitSlop: { left: 12, right: 12, top: 8, bottom: 8 },
  trackClass:
    `h-[18.4px] w-8 rounded-full bg-media-controls-foreground/20 checked:bg-primary disabled:opacity-50 ${colorMotion}`,
  thumbClass:
    `size-4 translate-x-[1.2px] rounded-full bg-media-controls-foreground checked:bg-primary-foreground checked:translate-x-[15px] ${thumbMotion}`,
};

export function LiveAutoDanmakuSendPanel(props: { autoSend: LiveAutoDanmakuSend }) {
  const intervalDraft = linkedSignal(() => {
    return String(props.autoSend.intervalSeconds());
  });

  function commitInterval() {
    const seconds = normalizeAutoDanmakuSendIntervalSeconds(Number(intervalDraft()));
    props.autoSend.setIntervalSeconds(seconds);
    intervalDraft.set(String(seconds));
  }

  const segmentLabel = () => {
    const count = props.autoSend.segmentCount();
    const index = props.autoSend.currentSegmentIndex();
    return index === null || count === 0 ? `${count} 段` : `${index + 1}/${count} 段`;
  };
  const statusIsError = () => props.autoSend.phase() === "paused";

  return (
    <View
      testID="live-auto-danmaku-panel"
      class="mt-2 w-full min-w-0 flex-col gap-3 rounded-[12px] border border-media-controls-foreground/10 p-3"
    >
      <View class="flex-row items-center gap-2">
        <Icon name="message-square-text" size={16} tone="media" />
        <Text
          role="header"
          class="min-w-0 flex-1 text-sm font-semibold leading-5 text-media-controls-foreground"
        >
          自动发送弹幕
        </Text>
        <Text
          testID="live-auto-danmaku-segments"
          class="shrink-0 rounded-full bg-media-controls-foreground/10 px-2 py-0.5 text-xs leading-4 text-media-controls-foreground/75 tabular-nums"
        >
          {segmentLabel()}
        </Text>
      </View>

      <View class="gap-1.5">
        <Text class="text-xs font-medium leading-4 text-media-controls-foreground/75">
          发送内容
        </Text>
        <View class="h-20 min-w-0 rounded-lg border border-media-controls-foreground/15 bg-black/15 px-2.5 py-1.5 focus-within:ring-2 focus-within:ring-ring">
          <Input
            testID="live-auto-danmaku-text"
            accessibilityLabel="自动发送的弹幕内容"
            value={props.autoSend.text()}
            multiline
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect={false}
            placeholder="输入要循环发送的普通弹幕"
            onChange={({ value }) => props.autoSend.setText(value)}
            class="h-full w-full min-w-0 bg-transparent text-sm text-media-controls-foreground placeholder:text-media-controls-foreground/45 focus-visible:outline-none"
          />
        </View>
      </View>

      <View class="flex-row items-center justify-between gap-3">
        <Text class="text-xs font-medium leading-4 text-media-controls-foreground/75">
          发送间隔
        </Text>
        <View class={`${isMobile ? "h-12" : "h-8"} w-28 shrink-0 flex-row items-center rounded-lg border border-media-controls-foreground/15 bg-black/15 px-2.5 focus-within:ring-2 focus-within:ring-ring`}>
          <Input
            testID="live-auto-danmaku-interval"
            accessibilityLabel="自动发送间隔秒数"
            value={intervalDraft()}
            keyboardType="numeric"
            maxLength={4}
            returnKeyType="done"
            autoComplete="off"
            autoCorrect={false}
            onChange={({ value }) => intervalDraft.set(value.replace(/\D/g, ""))}
            onSubmit={commitInterval}
            onBlur={commitInterval}
            class="h-full min-w-0 flex-1 bg-transparent text-sm text-media-controls-foreground tabular-nums focus-visible:outline-none"
          />
          <Text class="shrink-0 text-sm font-medium leading-5 text-media-controls-foreground/65">
            秒
          </Text>
        </View>
      </View>

      <View class="min-h-5 flex-row items-center gap-3 border-t border-media-controls-foreground/10 pt-3">
        <Text
          testID="live-auto-danmaku-status"
          accessibilityLiveRegion="polite"
          class={`min-w-0 flex-1 text-sm leading-5 ${
            statusIsError() ? "text-destructive" : "text-media-controls-foreground/75"
          }`}
        >
          {props.autoSend.statusMessage()}
        </Text>
        <Switch
          {...SWITCH_STYLE}
          testID="live-auto-danmaku-toggle"
          accessibilityLabel="自动发送弹幕"
          accessibilityHint={`每 ${AUTO_DANMAKU_SEND_MIN_INTERVAL_SECONDS} 到 ${AUTO_DANMAKU_SEND_MAX_INTERVAL_SECONDS} 秒发送一段`}
          checked={props.autoSend.enabled()}
          disabled={!props.autoSend.enabled() && !props.autoSend.canEnable()}
          onChange={({ checked }) => props.autoSend.setEnabled(checked)}
        />
      </View>
    </View>
  );
}
