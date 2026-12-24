import { batch, cleanup, computed, effect, signal, untracked } from "nsh";
import type { Accessor } from "nsh";
import { LiveCaptions, Settings } from "rlive-native";
import type { LiveCaptionPreferences, LiveCaptionSnapshot } from "rlive-native";
import { patchCaptionTranslation, publishCaptionTranscript, releaseCaptionTranscript } from "./liveCaptionTranscript";
import { updateLiveCaptionPreferences } from "./liveCaptionPreferences";

const SNAPSHOT_INTERVAL_MS = 250;
const DEFAULT_FONT_SIZE = 20;
const MIN_FONT_SIZE = 12;
const MAX_FONT_SIZE = 48;
const TRANSLATION_BATCH_DELAY_MS = 300;
const TRANSLATION_BATCH_SIZE = 8;
const TRANSLATION_BATCH_CHAR_LIMIT = 20_000;
const TRANSLATION_CACHE_LIMIT = 160;

export type LiveCaptionPhase = "idle" | "waiting" | "preparing" | "listening" | "failed";

/** 当前会话的展示句子；定稿按 seq 保持身份，临时句不会进入转录历史。 */
export type LiveCaptionDisplayLine = {
  id: string;
  text: string;
  speakerId: number | null;
  translation?: string | null;
  partial?: boolean;
};

type TranslationTask = {
  line: LiveCaptionDisplayLine;
  generation: number;
  from: string;
  to: string;
};

export type LiveCaptionSession = {
  enabled: Accessor<boolean>;
  phase: Accessor<LiveCaptionPhase>;
  text: Accessor<string | null>;
  displayLines: Accessor<LiveCaptionDisplayLine[]>;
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
  displayId: number;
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

function sameDisplayLine(
  current: LiveCaptionDisplayLine | null,
  next: LiveCaptionDisplayLine | null,
) {
  return current === null
    ? next === null
    : next !== null &&
      current.id === next.id &&
      current.text === next.text &&
      current.speakerId === next.speakerId &&
      current.partial === next.partial;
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
  const finalizedLines = signal<LiveCaptionDisplayLine[]>([]);
  const currentPartial = signal<LiveCaptionDisplayLine | null>(null);
  const fallbackLine = signal<LiveCaptionDisplayLine | null>(null);
  // 展示只读本会话的两条定稿，不从可跨房间保留的全局转录反推。
  const displayLines = computed(() => {
    const pending = currentPartial();
    const finalized = finalizedLines();
    if (pending) return [...finalized.slice(-1), pending];
    if (finalized.length) return finalized;
    const fallback = fallbackLine();
    return fallback ? [fallback] : [];
  });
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
  let displaySessionId = 0;
  const transcriptIds = new Map<string, number>();
  const translationCache = new Map<string, string>();
  let translationRequests = new Set<string>();
  let translationQueue: TranslationTask[] = [];
  let translationTimer: ReturnType<typeof setTimeout> | undefined;
  let translationWorker = false;
  let translationRateLimited = false;

  function syncLegacyTranslation() {
    const latest = finalizedLines().at(-1);
    // 旧接口只返回与 text 完全对应的定稿译文，不能将上一句译文配给 partial。
    translation.set(latest && latest.text === text() ? latest.translation || null : null);
  }

  function resetTranslation() {
    translationGeneration++;
    if (translationTimer !== undefined) clearTimeout(translationTimer);
    translationTimer = undefined;
    translationQueue = [];
    translationRequests = new Set();
    translationRateLimited = false;
    batch(() => {
      finalizedLines.update((lines) => lines.map((line) => ({ ...line, translation: null })));
      translation.set(null);
      translationMessage.set(null);
    });
  }

  function translationCacheKey(text: string, from: string, to: string) {
    return `${from}\u0000${to}\u0000${text}`;
  }

  function cachedTranslation(key: string): string | undefined {
    const result = translationCache.get(key);
    if (result === undefined) return undefined;
    translationCache.delete(key);
    translationCache.set(key, result);
    return result;
  }

  function rememberTranslation(key: string, result: string) {
    translationCache.delete(key);
    translationCache.set(key, result);
    if (translationCache.size > TRANSLATION_CACHE_LIMIT) {
      const oldest = translationCache.keys().next().value;
      if (oldest !== undefined) translationCache.delete(oldest);
    }
  }

  function applyTranslationResults(tasks: TranslationTask[], results: string[]) {
    const translatedById = new Map(tasks.map(({ line }, index) => [line.id, results[index]]));
    batch(() => {
      for (const { line } of tasks) {
        const transcriptId = transcriptIds.get(line.id);
        const result = translatedById.get(line.id);
        if (transcriptId !== undefined && result !== undefined) patchCaptionTranslation(transcriptId, result);
      }
      finalizedLines.update((lines) => lines.map((line) => {
        const result = translatedById.get(line.id);
        return result === undefined ? line : { ...line, translation: result || null };
      }));
      syncLegacyTranslation();
      translationMessage.set(null);
    });
  }

  function scheduleTranslationWorker(delay = TRANSLATION_BATCH_DELAY_MS) {
    if (translationTimer !== undefined || translationWorker || !translationQueue.length || translationRateLimited) return;
    translationTimer = setTimeout(() => {
      translationTimer = undefined;
      void runTranslationBatch();
    }, delay);
  }

  async function runTranslationBatch() {
    if (disposed || translationWorker || translationRateLimited || !translationQueue.length) return;
    const first = translationQueue[0];
    const tasks: typeof translationQueue = [];
    let totalChars = 0;
    while (translationQueue.length && tasks.length < TRANSLATION_BATCH_SIZE) {
      const next = translationQueue[0];
      const nextChars = next.line.text.length;
      if (next.generation !== first.generation || (tasks.length > 0 && totalChars + nextChars > TRANSLATION_BATCH_CHAR_LIMIT)) break;
      tasks.push(translationQueue.shift()!);
      totalChars += nextChars;
    }
    translationWorker = true;
    try {
      const uniqueTasks: TranslationTask[] = [];
      const uniqueIndexes = new Map<string, number>();
      for (const task of tasks) {
        const key = translationCacheKey(task.line.text, task.from, task.to);
        if (uniqueIndexes.has(key)) continue;
        uniqueIndexes.set(key, uniqueTasks.length);
        uniqueTasks.push(task);
      }
      const uniqueResults = await LiveCaptions.translateBatch(
        uniqueTasks.map(({ line }) => line.text),
        first.from,
        first.to,
      );
      if (uniqueResults.length !== uniqueTasks.length) throw new Error("Google 翻译返回的字幕数量不匹配");
      if (disposed || !enabled() || first.generation !== translationGeneration) return;
      const resultByKey = new Map<string, string>();
      uniqueTasks.forEach((task, index) => {
        const key = translationCacheKey(task.line.text, task.from, task.to);
        const result = uniqueResults[index];
        resultByKey.set(key, result);
        rememberTranslation(key, result);
      });
      applyTranslationResults(
        tasks,
        tasks.map((task) => resultByKey.get(translationCacheKey(task.line.text, task.from, task.to)) ?? ""),
      );
    } catch (error) {
      if (disposed || !enabled() || first.generation !== translationGeneration) return;
      const message = failureMessage(error);
      translationMessage.set(`字幕翻译失败：${message}`);
      if (message.includes("请求过于频繁") || message.includes("HTTP 429")) {
        translationRateLimited = true;
        translationQueue = [];
      }
    } finally {
      translationWorker = false;
      scheduleTranslationWorker(0);
    }
  }

  function enqueueTranslations(lines: LiveCaptionDisplayLine[]) {
    const settings = preferences();
    if (disposed || !enabled() || !settings?.translationEnabled || translationRateLimited) return;
    const cachedTasks: TranslationTask[] = [];
    const cachedResults: string[] = [];
    for (const line of lines) {
      if (line.partial || translationRequests.has(line.id)) continue;
      translationRequests.add(line.id);
      const task = {
        line,
        generation: translationGeneration,
        from: settings.translationFrom,
        to: settings.translationTo,
      };
      const cached = cachedTranslation(translationCacheKey(line.text, task.from, task.to));
      if (cached !== undefined) {
        cachedTasks.push(task);
        cachedResults.push(cached);
      } else {
        translationQueue.push(task);
      }
    }
    if (cachedTasks.length) applyTranslationResults(cachedTasks, cachedResults);
    scheduleTranslationWorker();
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
      if (enabled() && value.translationEnabled) enqueueTranslations(finalizedLines());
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
    return publishCaptionTranscript({
      owner: transcriptOwner,
      sourceKey: options.sourceKey(),
      sourceTitle: options.sourceTitle(),
      active: enabled(),
      partial,
      notice: message() ?? translationMessage(),
      fontSize: fontSize(),
      segments,
    });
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
    resetTranslation();
    transcriptIds.clear();
    finalizedLines.set([]);
    currentPartial.set(null);
    fallbackLine.set(null);
    partial.set(null);
    batch(() => {
      text.set(null);
      message.set(null);
      speakerId.set(null);
    });
  }

  function resetCaption() {
    resetTranslation();
    transcriptIds.clear();
    finalizedLines.set([]);
    currentPartial.set(null);
    fallbackLine.set(null);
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
        message.set(nextMessage);
        if (!nextText) translation.set(null);
        return;
      }
      phase.set("preparing");
      text.set(null);
      speakerId.set(null);
      message.set(nextMessage ?? "正在准备语音字幕");
    });
    if (state !== "listening") {
      clearCaption();
      message.set(nextMessage ?? (state === "failed" ? "语音字幕启动失败，请重试。" : "正在准备语音字幕"));
      publish();
      return state === "failed";
    }
    // 快照会重复带回有限历史；按提交序号排序去重，而非按文本去重。
    const segments = (snapshot.segments ?? [])
      .filter((segment) => Number.isInteger(segment.seq) && segment.seq > session.lastSequence)
      .sort((left, right) => left.seq - right.seq)
      .filter((segment, index, all) => index === 0 || segment.seq !== all[index - 1].seq);
    const entries = publish(segments, snapshot.partial ?? null);
    const incoming = segments.map((segment, index): LiveCaptionDisplayLine => {
      const id = `${session.displayId}:seq:${segment.seq}`;
      if (entries[index]) transcriptIds.set(id, entries[index].id);
      return { id, text: segment.text, speakerId: normalizedSpeakerId(segment.speakerId ?? null), translation: null, partial: false };
    });
    if (segments.length) session.lastSequence = segments[segments.length - 1].seq;
    const pending = snapshot.partial?.trim() || null;
    const nextPartial = pending ? {
      id: `${session.displayId}:partial:${session.lastSequence}`,
      text: pending, speakerId: nextSpeakerId, partial: true,
    } : null;
    const nextFallback = nextText && !session.lastSequence && !pending ? {
      id: `${session.displayId}:fallback`, text: nextText, speakerId: nextSpeakerId, partial: true,
    } : null;
    batch(() => {
      if (incoming.length) finalizedLines.update((lines) => [...lines, ...incoming].slice(-2));
      if (!sameDisplayLine(untracked(currentPartial), nextPartial)) currentPartial.set(nextPartial);
      if (!sameDisplayLine(untracked(fallbackLine), nextFallback)) fallbackLine.set(nextFallback);
      syncLegacyTranslation();
    });
    enqueueTranslations(incoming);
    return false;
  }

  function startPolling(session: ActiveSession) {
    clearPoll();
    const isCurrent = () => !disposed && current === session && desired === session.target;

    const read = async () => {
      pollTimer = undefined;
      if (!isCurrent()) return;

      let snapshot: LiveCaptionSnapshot;
      try {
        snapshot = await LiveCaptions.snapshot(session.sessionId, session.lastSequence);
      } catch (error) {
        if (!isCurrent()) return;
        current = null;
        clearPoll();
        batch(() => {
          phase.set("failed");
          clearCaption();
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
          displayId: ++displaySessionId,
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
    clearCaption();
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
    untracked(reconcile);
  });

  effect(() => {
    if (!enabled()) {
      untracked(() => releaseCaptionTranscript(transcriptOwner));
      return;
    }
    options.sourceKey();
    options.sourceTitle();
    phase();
    message();
    translationMessage();
    fontSize();
    const partialText = partial();
    untracked(() => publish([], partialText));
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
    displayLines,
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
