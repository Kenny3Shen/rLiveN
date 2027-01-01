import { computed, effect, linkedSignal, signal } from "nsh";
import type { LiveRoomPlayback } from "./liveRoomPlayback";
import type { LiveChatMessage } from "./types";

const EMPTY_MESSAGES: readonly LiveChatMessage[] = [];
const MAX_PENDING_MESSAGES = 3_000;

export function createLiveDanmakuTimeline(options: {
  playback: LiveRoomPlayback;
  enabled: () => boolean;
  superChatSupported: () => boolean;
}) {
  const { playback } = options;
  const ready = computed(() =>
    options.enabled() && !playback.audioOnly() && !!playback.playableUrl() &&
    playback.pendingKind() === null && playback.playerError() === null && playback.playbackConfirmed(),
  );
  const playing = () => !playback.paused() && !playback.buffering();
  const danmakuVisible = computed(() => ready() && playing());
  const superChatVisible = computed(() => ready() && options.superChatSupported());
  const messages = linkedSignal(() => { danmakuVisible(); return EMPTY_MESSAGES; });
  const superChatMessages = linkedSignal(() => { superChatVisible(); return EMPTY_MESSAGES; });
  const pending: LiveChatMessage[] = [];
  const positionMs = signal(0);
  const generation = signal(0);
  let mediaTime: number | null = null;

  function clearPending() {
    pending.length = 0;
  }

  function enqueue(batch: readonly LiveChatMessage[]) {
    if (!danmakuVisible()) return;
    const now = Date.now();
    let unordered = false;
    for (const message of batch) {
      const ts = message.ts > 0 && message.ts <= now ? message.ts : now;
      if (mediaTime !== null && ts <= mediaTime) continue;
      if (pending.length && pending[pending.length - 1]!.ts > ts) unordered = true;
      pending.push(ts === message.ts ? message : { ...message, ts });
    }
    if (unordered) pending.sort((left, right) => left.ts - right.ts);
    if (pending.length > MAX_PENDING_MESSAGES) pending.splice(0, pending.length - MAX_PENDING_MESSAGES);
  }

  effect(() => {
    if (!danmakuVisible()) clearPending();
  });

  playback.onMediaProgress((unixMs, reset, position) => {
    if (reset) {
      clearPending();
      messages.set(EMPTY_MESSAGES);
      generation.update((previous) => previous + 1);
    }
    positionMs.set(position);
    mediaTime = unixMs;
    if (!pending.length || pending[0]!.ts > unixMs || !danmakuVisible()) return;
    const danmaku: LiveChatMessage[] = [];
    const superChats: LiveChatMessage[] = [];
    let count = 0;
    while (count < pending.length && pending[count]!.ts <= unixMs) {
      const message = pending[count++]!;
      if (message.kind === "super_chat") superChats.push(message);
      else danmaku.push(message);
    }
    pending.splice(0, count);
    if (danmaku.length) messages.set(danmaku);
    if (superChats.length && superChatVisible()) superChatMessages.set(superChats);
  });

  return {
    enqueue, clearPending, playing, danmakuReady: ready, danmakuVisible, superChatVisible, positionMs, generation,
    messages: () => messages(),
    superChatMessages: () => superChatMessages(),
  };
}
