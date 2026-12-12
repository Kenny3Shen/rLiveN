import type { PlaybackClock } from "../player/SeekablePlayer";

const PREDICTION_MS = 500;
const CLOCK_JUMP_MS = 1_000;

type Follow = {
  kind: "follow";
  anchorMs?: number;
  projectionMs: number;
  durationLimitMs: number;
  deadlineMs: number;
  rate: number;
  retime: boolean;
};

type ClockUpdate = Follow | { kind: "clear" } | { kind: "freeze" } | { kind: "snap"; positionMs: number; reset: boolean };

export function createVideoDanmakuClock() {
  let previous: { positionMs: number; rate: number; running: boolean; reduced: boolean; deadlineMs: number } | undefined;

  return (clock: PlaybackClock | undefined, reduced: boolean, nowMs: number): ClockUpdate | undefined => {
    const before = previous;
    if (!clock?.advanced || clock.seeking || !Number.isFinite(clock.position) || (clock.duration > 0 && clock.position >= clock.duration)) {
      previous = undefined;
      return before ? { kind: "clear" } : undefined;
    }

    const sampleMs = Math.max(0, clock.position * 1000);
    const rate = Number.isFinite(clock.rate) && clock.rate > 0 ? clock.rate : 1;
    const deltaMs = sampleMs - (before?.positionMs ?? sampleMs);
    const jump = deltaMs < -CLOCK_JUMP_MS || deltaMs > CLOCK_JUMP_MS + 2 * PREDICTION_MS * Math.max(rate, before?.rate ?? rate);
    const reset = !before || before.reduced !== reduced || jump;
    const fresh = reset || deltaMs > 0;
    const positionMs = fresh ? sampleMs : before.positionMs;
    const following = clock.running && !reduced;
    const deadlineMs = following ? fresh ? nowMs + PREDICTION_MS : before.deadlineMs : 0;
    previous = { positionMs, rate, running: clock.running, reduced, deadlineMs };

    if (!following) {
      if (reset || (reduced && clock.running && fresh)) return { kind: "snap", positionMs, reset };
      if (!reduced && before?.running) return { kind: "freeze" };
      return;
    }

    const retime = !fresh && before.rate !== rate;
    if (!fresh && !(retime && deadlineMs > nowMs)) return;
    const durationLimitMs = clock.duration > 0 ? clock.duration * 1000 : Infinity;
    return {
      kind: "follow",
      anchorMs: reset ? positionMs : undefined,
      projectionMs: positionMs + PREDICTION_MS * rate,
      durationLimitMs, deadlineMs, rate, retime,
    };
  };
}

export function planVideoDanmakuRamp(update: Follow, positionMs: number, nowMs: number) {
  const durationMs = update.deadlineMs - nowMs;
  const projectionMs = update.retime ? positionMs + update.rate * durationMs : update.projectionMs;
  const targetMs = Math.min(update.durationLimitMs, projectionMs);
  if (durationMs <= 0 || targetMs <= positionMs) return null;
  return { targetMs, durationMs: durationMs * ((targetMs - positionMs) / (projectionMs - positionMs)) };
}
