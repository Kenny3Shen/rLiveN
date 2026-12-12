import { batch, cleanup, effect, signal } from "nsh";
import type { Accessor } from "nsh";
import { LiveCaptions, Settings } from "rlive-native";
import type { LiveCaptionPreferences, LiveCaptionSnapshot } from "rlive-native";
import { patchCaptionTranslation, publishCaptionTranscript, releaseCaptionTranscript, type CaptionTranscriptEntry } from "./liveCaptionTranscript";
import { updateLiveCaptionPreferences } from "./liveCaptionPreferences";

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
  preferences: Accessor<LiveCaptionPreferences | null>;
  preferenceError: Accessor<string | null>;
  preferencesSaving: Accessor<boolean>;
  translation: Accessor<string | null>;
  translationMessage: Accessor<string | null>;
  setPreferences: (patch: Partial<LiveCaptionPreferences>) => Promise<void>;
  applyPreferences: (preferences: LiveCaptionPreferences) => void;
  enable: () => void;
  disable: () => void;
  retry: () => void;
  setFontSize: (value: number) => Promise<void>;
  applyFontSize: (value: number) => void;
};

type DesiredSession = { url: string };

type ActiveSession = {
  target: DesiredSession;
  sessionId: string;
  lastSequence: number;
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
  sourceKey: () => string;
  sourceTitle: () => string;
}): LiveCaptionSession {
  const enabled = signal(false);
  const phase = signal<LiveCaptionPhase>("idle");
  const text = signal<string | null>(null);
  const message = signal<string | null>(null);
  const speakerId = signal<number | null>(null);
  const fontSize = signal(DEFAULT_FONT_SIZE);
  const partial = signal<string | null>(null);
  const preferences = signal<LiveCaptionPreferences | null>(null);
  const preferenceError = signal<string | null>(null);
  const preferencesSaving = signal(false);
  const translation = signal<string | null>(null);
  const translationMessage = signal<string | null>(null);
  const retryRevision = signal(0);
  const transcriptOwner = {};
  let fontSizeOverride = false;
  let preferenceRevision = 0;
  let translationGeneration = 0;
  let latestEntry: CaptionTranscriptEntry | null = null;
  let translationRunning = false;
  let translationQueue: CaptionTranscriptEntry[] = [];

  function resetTranslation() {
    translationGeneration++;
    translationQueue = [];
    translation.set(null);
    translationMessage.set(null);
  }

  async function translateEntry(entry: CaptionTranscriptEntry) {
    const settings = preferences();
    if (disposed || !enabled() || !settings?.translationEnabled) return;
    const generation = translationGeneration;
    try {
      const result = await LiveCaptions.translate(entry.text, settings.translationFrom, settings.translationTo);
      if (disposed || generation !== translationGeneration) return;
      patchCaptionTranslation(entry.id, result);
      if (latestEntry?.id === entry.id && text()) translation.set(result || null);
      translationMessage.set(null);
    } catch (error) {
      if (disposed || generation !== translationGeneration) return;
      translationMessage.set(`字幕翻译失败：${failureMessage(error)}`);
    }
  }

  function enqueueTranslations(entries: CaptionTranscriptEntry[]) {
    if (!entries.length) return;
    latestEntry = entries[entries.length - 1];
    translation.set(null);
    if (!preferences()?.translationEnabled) return;
    translationQueue = [...translationQueue, ...entries].slice(-64);
    void translateQueued();
  }

  async function translateQueued() {
    if (translationRunning || disposed) return;
    translationRunning = true;
    try {
      while (!disposed && translationQueue.length) {
        const entry = translationQueue.shift();
        if (entry) await translateEntry(entry);
      }
    } finally {
      translationRunning = false;
    }
  }

  function applyPreferences(value: LiveCaptionPreferences) {
    const previous = preferences();
    preferenceRevision++;
    preferences.set(value);
    fontSizeOverride = true;
    fontSize.set(normalizedFontSize(value.fontSize));
    const languageChanged = previous?.translationFrom !== value.translationFrom || previous?.translationTo !== value.translationTo;
    if (previous?.translationEnabled !== value.translationEnabled || languageChanged) {
      resetTranslation();
      if (enabled() && latestEntry && value.translationEnabled) {
        enqueueTranslations([latestEntry]);
      }
    }
  }

  async function loadPreferences() {
    const revision = preferenceRevision;
    try {
      const value = await Settings.getLiveCaptionPreferences();
      if (!disposed && revision === preferenceRevision) {
        applyPreferences(value);
        preferenceError.set(null);
      }
    } catch {
      if (!disposed) preferenceError.set("字幕设置读取失败，请重新开启字幕重试。");
    }
  }

  function publish(segments: { text: string; speakerId?: number | null }[] = [], partial: string | null = null) {
    const entries = publishCaptionTranscript({
      owner: transcriptOwner,
      sourceKey: options.sourceKey(),
      sourceTitle: options.sourceTitle(),
      active: enabled(),
      partial,
      notice: message() ?? translationMessage(),
      fontSize: fontSize(),
      segments,
    });
    enqueueTranslations(entries);
  }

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
    latestEntry = null;
    resetTranslation();
    partial.set(null);
    batch(() => {
      text.set(null);
      message.set(null);
      speakerId.set(null);
    });
  }

  function resetCaption() {
    latestEntry = null;
    resetTranslation();
    partial.set(null);
    fontSizeOverride = false;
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

  function applySnapshot(snapshot: LiveCaptionSnapshot, session: ActiveSession): boolean {
    const state = typeof snapshot.state === "string" ? snapshot.state : "";
    const nextText = snapshot.text?.trim() || null;
    const nextMessage = snapshot.message?.trim() || null;
    const nextSpeakerId = normalizedSpeakerId(snapshot.speakerId ?? null);

    batch(() => {
      partial.set(state === "listening" ? snapshot.partial ?? null : null);
      if (!fontSizeOverride) fontSize.set(normalizedFontSize(snapshot.fontSize));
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
        if (!nextText) translation.set(null);
        return;
      }
      phase.set("preparing");
      text.set(null);
      speakerId.set(null);
      message.set(nextMessage ?? "正在准备语音字幕");
    });
    const segments = (snapshot.segments ?? []).filter((segment) => segment.seq > session.lastSequence);
    if (segments.length) session.lastSequence = segments[segments.length - 1].seq;
    publish(segments, state === "listening" ? snapshot.partial ?? null : null);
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
      if (applySnapshot(snapshot, session)) {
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
          lastSequence: 0,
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
    options.sourceKey();
    reconcile();
  });

  effect(() => {
    if (!enabled()) {
      releaseCaptionTranscript(transcriptOwner);
      return;
    }
    options.sourceKey();
    options.sourceTitle();
    phase();
    message();
    translationMessage();
    fontSize();
    publish([], partial());
  });

  cleanup(() => {
    disposed = true;
    resetTranslation();
    releaseCaptionTranscript(transcriptOwner);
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
    preferences,
    preferenceError,
    preferencesSaving,
    translation,
    translationMessage,
    applyPreferences,
    async setPreferences(patch) {
      if (preferencesSaving()) return;
      preferencesSaving.set(true);
      preferenceError.set(null);
      try {
        const previous = preferences();
        const saved = await updateLiveCaptionPreferences(patch);
        if (disposed) return;
        applyPreferences(saved);
        if (previous?.speakerEnabled !== saved.speakerEnabled && enabled()) retryRevision.update((value) => value + 1);
      } catch (error) {
        if (!disposed) preferenceError.set("字幕设置保存失败，请重试。");
        throw error;
      } finally {
        if (!disposed) preferencesSaving.set(false);
      }
    },
    applyFontSize(value) {
      fontSizeOverride = true;
      fontSize.set(normalizedFontSize(value));
    },
    async setFontSize(value) {
      const previous = fontSize();
      const next = normalizedFontSize(value);
      fontSizeOverride = true;
      fontSize.set(next);
      try {
        const saved = await updateLiveCaptionPreferences({ fontSize: next });
        if (!disposed) applyPreferences(saved);
      } catch (error) {
        if (fontSize() === next) fontSize.set(previous);
        throw error;
      }
    },
    enable() {
      if (!disposed) {
        enabled.set(true);
        void loadPreferences();
      }
    },
    disable() {
      if (!disposed) enabled.set(false);
    },
    retry() {
      if (!disposed && enabled()) retryRevision.update((value) => value + 1);
    },
  };
}
