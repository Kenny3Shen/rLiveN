import { createVideoDanmakuClock, planVideoDanmakuRamp } from "../video/videoDanmakuClock";

export type RecordedDanmakuClockSample = {
  mediaTime: number;
  seekRevision: number;
  playing: boolean;
  rate: number;
  reducedMotion: boolean;
};

export type RecordedDanmakuClockUpdate =
  | { readonly kind: "hold"; readonly positionMs: number }
  | {
      readonly kind: "ramp";
      /** 跳转或首次采样：调用方应先把原生时间轴对齐到 `fromMs`。 */
      readonly anchor: boolean;
      readonly fromMs: number;
      readonly targetMs: number;
      readonly durationMs: number;
    };

export function createRecordedDanmakuClock() {
  let sampleClock = createVideoDanmakuClock();
  let seekRevision: number | undefined;
  let fromMs = 0;
  let targetMs = 0;
  let rampStartedAtMs = 0;
  let rampDurationMs = 0;

  function positionAt(nowMs: number): number {
    if (rampDurationMs <= 0) return Math.max(0, targetMs);
    const progress = Math.min(1, Math.max(0, (nowMs - rampStartedAtMs) / rampDurationMs));
    return Math.max(0, fromMs + (targetMs - fromMs) * progress);
  }

  function hold(positionMs: number) {
    targetMs = positionMs;
    rampDurationMs = 0;
  }

  function holdUpdate(positionMs: number): RecordedDanmakuClockUpdate {
    hold(Math.max(0, positionMs));
    return { kind: "hold", positionMs: targetMs };
  }

  function update(
    sample: RecordedDanmakuClockSample,
    nowMs: number,
  ): RecordedDanmakuClockUpdate | undefined {
    if (!Number.isFinite(sample.mediaTime)) return;
    let anchored = false;
    if (seekRevision !== sample.seekRevision) {
      sampleClock = createVideoDanmakuClock();
      seekRevision = sample.seekRevision;
      hold(Math.max(0, sample.mediaTime * 1_000));
      anchored = true;
      if (!sample.playing) return { kind: "hold", positionMs: targetMs };
    }

    const displayedMs = positionAt(nowMs);
    const next = sampleClock({
      position: sample.mediaTime,
      duration: 0,
      rate: sample.rate,
      advanced: true,
      running: sample.playing,
      seeking: false,
    }, sample.reducedMotion, nowMs);
    if (!next) return;
    if (next.kind === "clear") {
      return holdUpdate(0);
    }
    if (next.kind === "snap") {
      return holdUpdate(next.positionMs);
    }
    if (next.kind === "freeze") {
      return holdUpdate(displayedMs);
    }

    const from = next.anchorMs ?? displayedMs;
    const ramp = planVideoDanmakuRamp(next, from, nowMs);
    if (!ramp) {
      return holdUpdate(from);
    }
    fromMs = from;
    targetMs = ramp.targetMs;
    rampStartedAtMs = nowMs;
    rampDurationMs = Math.max(1, ramp.durationMs);
    return {
      kind: "ramp",
      anchor: anchored || next.anchorMs !== undefined,
      fromMs,
      targetMs,
      durationMs: rampDurationMs,
    };
  }

  return {
    positionAt,
    /** 当前动画段的终点，绘制器据此提前收集即将入场的弹幕。 */
    projectedMs: () => targetMs,
    update,
  };
}
