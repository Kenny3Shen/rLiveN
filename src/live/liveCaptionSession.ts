import { batch, cleanup, effect, signal } from "nsh";
import type { Accessor } from "nsh";
import { LiveCaptions } from "rlive-native";
import type { LiveCaptionSnapshot } from "rlive-native";

const SNAPSHOT_INTERVAL_MS = 250;
const DEFAULT_FONT_SIZE = 20;
const MIN_FONT_SIZE = 12;
const MAX_FONT_SIZE = 48;

let consentGranted = false;

export function hasLiveCaptionConsent(): boolean {
  return consentGranted;
}

export function grantLiveCaptionConsent(): void {
  consentGranted = true;
}

export type LiveCaptionPhase = "idle" | "waiting" | "preparing" | "listening" | "failed";

export type LiveCaptionSession = {
  enabled: Accessor<boolean>;
  phase: Accessor<LiveCaptionPhase>;
  text: Accessor<string | null>;
  message: Accessor<string | null>;
  speakerId: Accessor<number | null>;
  fontSize: Accessor<number>;
  enable: () => void;
  disable: () => void;
  retry: () => void;
};

type DesiredSession = { url: string };

type ActiveSession = {
  target: DesiredSession;
  sessionId: string;
};

function failureMessage(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message.trim();
    if (message) return message;
  }
  if (typeof error === "string" && error.trim()) return error.trim();
  return "请稍后重试。";
}

function normalizedFontSize(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_FONT_SIZE;
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(value)));
}

function normalizedSpeakerId(value: number | null): number | null {
  return Number.isInteger(value) && (value ?? 0) > 0 ? value : null;
}

export function createLiveCaptionSession(options: {
  playbackUrl: () => string | null;
  canRun: () => boolean;
}): LiveCaptionSession {
  const enabled = signal(false);
  const phase = signal<LiveCaptionPhase>("idle");
  const text = signal<string | null>(null);
  const message = signal<string | null>(null);
  const speakerId = signal<number | null>(null);
  const fontSize = signal(DEFAULT_FONT_SIZE);
  const retryRevision = signal(0);

  let disposed = false;
  let pumping = false;
  let desired: DesiredSession | null = null;
  let current: ActiveSession | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;

  function clearPoll() {
    if (pollTimer === undefined) return;
    clearTimeout(pollTimer);
    pollTimer = undefined;
  }

  function clearCaption() {
    batch(() => {
      text.set(null);
      message.set(null);
      speakerId.set(null);
    });
  }

  function resetCaption() {
    batch(() => {
      text.set(null);
      message.set(null);
      speakerId.set(null);
      fontSize.set(DEFAULT_FONT_SIZE);
    });
  }

  async function stopSession(sessionId: string) {
    try {
      await LiveCaptions.stop(sessionId);
    } catch {
      return;
    }
  }

  function applySnapshot(snapshot: LiveCaptionSnapshot): boolean {
    const state = typeof snapshot.state === "string" ? snapshot.state : "";
    const nextText = snapshot.text?.trim() || null;
    const nextMessage = snapshot.message?.trim() || null;
    const nextSpeakerId = normalizedSpeakerId(snapshot.speakerId ?? null);

    batch(() => {
      fontSize.set(normalizedFontSize(snapshot.fontSize));
      if (state === "failed") {
        phase.set("failed");
        text.set(null);
        speakerId.set(null);
        message.set(nextMessage ?? "语音字幕启动失败，请重试。");
        return;
      }
      if (state === "listening") {
        phase.set("listening");
        text.set(nextText);
        speakerId.set(nextText ? nextSpeakerId : null);
        message.set(null);
        return;
      }
      phase.set("preparing");
      text.set(null);
      speakerId.set(null);
      message.set(nextMessage ?? "正在准备语音字幕");
    });
    return state === "failed";
  }

  function startPolling(session: ActiveSession) {
    clearPoll();
    const isCurrent = () => !disposed && current === session && desired === session.target;

    const read = async () => {
      pollTimer = undefined;
      if (!isCurrent()) return;

      let snapshot: LiveCaptionSnapshot;
      try {
        snapshot = await LiveCaptions.snapshot(session.sessionId);
      } catch (error) {
        if (!isCurrent()) return;
        current = null;
        clearPoll();
        batch(() => {
          phase.set("failed");
          text.set(null);
          speakerId.set(null);
          message.set(`语音字幕读取失败：${failureMessage(error)}`);
        });
        void stopSession(session.sessionId);
        return;
      }

      if (!isCurrent()) return;
      if (applySnapshot(snapshot)) {
        current = null;
        clearPoll();
        void stopSession(session.sessionId);
        return;
      }
      pollTimer = setTimeout(() => void read(), SNAPSHOT_INTERVAL_MS);
    };

    void read();
  }

  async function pump() {
    if (disposed || pumping) return;
    pumping = true;
    try {
      while (!disposed) {
        const target = desired;
        if (current !== null) {
          if (target !== null && current.target === target) {
            return;
          }
          const sessionId = current.sessionId;
          current = null;
          clearPoll();
          clearCaption();
          phase.set(enabled() ? "waiting" : "idle");
          await stopSession(sessionId);
          continue;
        }

        if (target === null) {
          phase.set(enabled() ? "waiting" : "idle");
          return;
        }

        batch(() => {
          phase.set("preparing");
          text.set(null);
          speakerId.set(null);
          message.set(null);
        });

        let sessionId: string;
        try {
          sessionId = (await LiveCaptions.start(target.url)).trim();
        } catch (error) {
          if (disposed) return;
          if (desired !== target) continue;
          batch(() => {
            phase.set("failed");
            text.set(null);
            speakerId.set(null);
            message.set(`语音字幕启动失败：${failureMessage(error)}`);
          });
          return;
        }

        if (disposed) {
          if (sessionId) await stopSession(sessionId);
          return;
        }
        if (!sessionId) {
          if (desired !== target) continue;
          batch(() => {
            phase.set("failed");
            text.set(null);
            speakerId.set(null);
            message.set("语音字幕启动失败，请重试。");
          });
          return;
        }
        if (desired !== target) {
          await stopSession(sessionId);
          continue;
        }

        const session: ActiveSession = {
          target,
          sessionId,
        };
        current = session;
        startPolling(session);
        return;
      }
    } finally {
      pumping = false;
    }
  }

  function reconcile() {
    if (disposed) return;
    const active = enabled();
    const url = active && options.canRun() ? options.playbackUrl() : null;
    clearPoll();
    desired = url === null ? null : { url };

    if (!active) {
      resetCaption();
      phase.set("idle");
    } else if (url === null) {
      clearCaption();
      phase.set("waiting");
    } else {
      batch(() => {
        text.set(null);
        speakerId.set(null);
        message.set(null);
        phase.set("preparing");
      });
    }

    void pump().catch(() => undefined);
  }

  effect(() => {
    enabled();
    retryRevision();
    options.canRun();
    options.playbackUrl();
    reconcile();
  });

  cleanup(() => {
    disposed = true;
    desired = null;
    clearPoll();
    const session = current;
    current = null;
    if (session !== null) void stopSession(session.sessionId);
  });

  return {
    enabled,
    phase,
    text,
    message,
    speakerId,
    fontSize,
    enable() {
      if (!disposed) enabled.set(true);
    },
    disable() {
      if (!disposed) enabled.set(false);
    },
    retry() {
      if (!disposed && enabled()) retryRevision.update((value) => value + 1);
    },
  };
}
