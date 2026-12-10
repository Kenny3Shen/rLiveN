export const DEFAULT_SLEEP_TIMER_MINUTES = 30;
export const MIN_SLEEP_TIMER_MINUTES = 1;
export const MAX_SLEEP_TIMER_MINUTES = 24 * 60;
export const SLEEP_TIMER_PRESETS = [15, 30, 60, 120] as const;

export function normalizeSleepTimerMinutes(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SLEEP_TIMER_MINUTES;
  return Math.min(
    MAX_SLEEP_TIMER_MINUTES,
    Math.max(MIN_SLEEP_TIMER_MINUTES, Math.round(value)),
  );
}

export function formatSleepTimer(seconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const remaining = safeSeconds % 60;
  return [hours, minutes, remaining]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}
