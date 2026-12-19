import { cleanup, signal } from "nsh";

export function createPlayerTouchFeedback() {
  const message = signal<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clearTimer() {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  }

  function hold(text: string) {
    clearTimer();
    message.set(text);
  }

  function flash(text: string, duration = 1_100) {
    clearTimer();
    message.set(text);
    timer = setTimeout(() => {
      timer = undefined;
      message.set(null);
    }, duration);
  }

  function dismiss() {
    clearTimer();
    message.set(null);
  }

  cleanup(clearTimer);
  return { message, hold, flash, dismiss };
}
