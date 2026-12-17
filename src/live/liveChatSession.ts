import { batch, cleanup, effect, signal, untracked } from "nsh";
import type { Accessor } from "nsh";
import type { DanmakuFilter } from "rlive-native";
import { DANMAKU_MERGE_WINDOW_SECONDS_DEFAULT } from "../shared/danmakuAggregation";
import {
  createBlockedUserMatcher,
  createShieldMatcher,
  shouldShowValidatedInDanmakuPanel,
} from "../shared/danmakuFilter";
import { supportsLiveSuperChat } from "../shared/superChat";
import { errorMessage } from "./liveModel";
import type {
  LiveChatApi,
  LiveChatMessage,
  LiveChatSnapshot,
  LiveChatState,
  LiveSiteId,
} from "./types";

const CHAT_POLL_INTERVAL_MS = 1_000;
const MAX_CHAT_MESSAGES = 200;
const NO_MESSAGES: readonly LiveChatMessage[] = [];

function appendMessageWindow(
  previous: readonly LiveChatMessage[],
  incoming: readonly LiveChatMessage[],
) {
  if (incoming.length > MAX_CHAT_MESSAGES) return incoming.slice(-MAX_CHAT_MESSAGES);
  if (previous.length === 0 || incoming.length === MAX_CHAT_MESSAGES) return incoming;
  const next = previous.slice(incoming.length - MAX_CHAT_MESSAGES);
  next.push(...incoming);
  return next;
}

function createMessageFilter(filter: DanmakuFilter) {
  const blocked = createBlockedUserMatcher(filter.blockedUsers);
  const shielded = createShieldMatcher(filter.shieldWords);
  return ({ kind, userName, text }: LiveChatMessage) => {
    if (kind !== "chat" && kind !== "gift" && kind !== "super_chat") return false;
    const event = { kind, user: userName, content: text } as const;
    return shouldShowValidatedInDanmakuPanel(event, filter.filterGifts)
      && !blocked(event) && !shielded(event);
  };
}

export type LiveChatSession = {
  state: Accessor<LiveChatState>;
  messages: Accessor<readonly LiveChatMessage[]>;
  error: Accessor<string | null>;
  starting: Accessor<boolean>;
  mergeWindowSeconds: Accessor<number>;
  isBlocked: (userName: string) => boolean;
  updateFilter: (filter: DanmakuFilter) => void;
  retry: () => void;
};

export function createLiveChatSession(props: {
  api?: LiveChatApi;
  siteId: () => LiveSiteId;
  chatRoomId: () => string | null;
  publicRoomId: () => string | undefined;
  enabled: () => boolean;
  loadFilter: () => Promise<DanmakuFilter>;
  onDanmaku?: (messages: readonly LiveChatMessage[]) => void;
  onSuperChats?: (messages: readonly LiveChatMessage[]) => void;
}): LiveChatSession {
  const state = signal<LiveChatState>("connecting");
  const messages = signal<readonly LiveChatMessage[]>(NO_MESSAGES);
  const error = signal<string | null>(null);
  const starting = signal(true);
  const mergeWindowSeconds = signal(DANMAKU_MERGE_WINDOW_SECONDS_DEFAULT);
  const blockedUsers = signal(new Set<string>());

  let disposed = false;
  let sequence = 0;
  let sessionId: string | null = null;
  let sessionKey: string | null = null;
  let cursor = 0;
  let pollTimer: number | undefined;
  let filterRevision = 0;
  let accept: ReturnType<typeof createMessageFilter> = () => false;
  let superChatEnabled = true;

  function updateFilter(filter: DanmakuFilter) {
    if (disposed) return;
    filterRevision++;
    accept = createMessageFilter(filter);
    superChatEnabled = filter.superChatEnabled ?? true;
    batch(() => {
      mergeWindowSeconds.set(filter.mergeWindowSeconds);
      blockedUsers.set(new Set(filter.blockedUsers));
    });
  }

  function clearPollTimer() {
    if (pollTimer !== undefined) {
      clearTimeout(pollTimer);
      pollTimer = undefined;
    }
  }

  function stopSession() {
    clearPollTimer();
    const current = sessionId;
    sessionId = null;
    if (current === null) return;
    try {
      props.api?.stop(current);
    } catch {
      return;
    }
  }

  function schedulePoll(
    current: () => boolean,
    delay: number,
  ) {
    clearPollTimer();
    pollTimer = setTimeout(() => {
      pollTimer = undefined;
      poll(current);
    }, delay);
  }

  function poll(current: () => boolean) {
    const api = props.api;
    const currentSessionId = sessionId;
    if (
      api === undefined ||
      currentSessionId === null ||
      !current()
    ) {
      return;
    }

    let snapshot: LiveChatSnapshot;
    try {
      snapshot = api.poll(currentSessionId, cursor);
    } catch (pollError) {
      if (!current()) {
        return;
      }
      stopSession();
      batch(() => {
        starting.set(false);
        state.set("closed");
        error.set(`弹幕连接中断：${errorMessage(pollError, "请稍后重试。")}`);
      });
      return;
    }

    if (!current()) {
      return;
    }

    cursor = snapshot.messages.at(-1)?.id ?? cursor;
    const newMessages = snapshot.messages.length ? snapshot.messages.filter(accept) : NO_MESSAGES;
    let danmaku = newMessages;
    let superChats: readonly LiveChatMessage[] = NO_MESSAGES;
    if (newMessages.some((message) => message.kind === "super_chat")) {
      danmaku = newMessages.filter((message) => message.kind !== "super_chat");
      if (superChatEnabled && supportsLiveSuperChat(props.siteId())) {
        superChats = newMessages.filter((message) => message.kind === "super_chat");
      }
    }
    batch(() => {
      state.set(snapshot.state);
      if (snapshot.state === "connected") error.set(null);
      else if (snapshot.state === "closed" && snapshot.error) error.set(snapshot.error);
      if (newMessages.length > 0) {
        messages.update((previous) => appendMessageWindow(previous, newMessages));
      }
    });
    if (current() && newMessages.length > 0) {
      untracked(() => {
        if (danmaku.length > 0) props.onDanmaku?.(danmaku);
        if (superChats.length > 0) props.onSuperChats?.(superChats);
      });
    }
    if (!current()) return;

    if (snapshot.state === "closed") {
      stopSession();
      return;
    }
    schedulePoll(current, CHAT_POLL_INTERVAL_MS);
  }

  function begin() {
    if (disposed || !props.enabled()) return;

    const sequenceAtStart = ++sequence;
    const api = props.api;
    const siteId = props.siteId();
    const roomId = props.chatRoomId();
    const publicRoomId = siteId === "douyin" ? props.publicRoomId() : undefined;
    stopSession();

    if (api === undefined || roomId === null) {
      sessionKey = null;
      batch(() => {
        starting.set(false);
        state.set("closed");
        error.set("当前房间未提供可用的弹幕标识。");
      });
      return;
    }

    const key = `${siteId}:${roomId}`;
    sessionKey = key;
    cursor = 0;
    batch(() => {
      messages.set(NO_MESSAGES);
      error.set(null);
      state.set("connecting");
      starting.set(true);
    });

    const current = () => !disposed && sequenceAtStart === sequence && sessionKey === key
      && props.enabled() && props.siteId() === siteId && props.chatRoomId() === roomId;
    const fail = (message: string) => {
      if (!current()) return;
      batch(() => {
        starting.set(false);
        state.set("closed");
        error.set(message);
      });
    };

    const connect = async () => {
      const requestedFilterRevision = filterRevision;
      try {
        const filter = await props.loadFilter();
        if (!current()) return;
        if (filterRevision === requestedFilterRevision) updateFilter(filter);
      } catch {
        if (!current()) return;
        if (filterRevision === requestedFilterRevision) {
          fail("无法读取消息过滤设置，请重试。");
          return;
        }
      }
      let nextSessionId: string;
      try {
        nextSessionId = (await api.start(siteId, roomId, publicRoomId)).trim();
      } catch (startError) {
        fail(`弹幕连接失败：${errorMessage(startError, "请稍后重试。")}`);
        return;
      }
      if (!nextSessionId) {
        fail("弹幕连接未返回会话，请重试。");
        return;
      }
      if (!current()) {
        try { api.stop(nextSessionId); } catch { return; }
        return;
      }
      sessionId = nextSessionId;
      starting.set(false);
      schedulePoll(current, 0);
    };
    void connect();
  }

  effect(() => {
    const siteId = props.siteId();
    const roomId = props.chatRoomId();
    const enabled = props.enabled();
    untracked(() => {
      if (!enabled) {
        sequence++;
        stopSession();
        sessionKey = null;
        return;
      }
      if (roomId === null) {
        begin();
        return;
      }
      const key = `${siteId}:${roomId}`;
      if (key !== sessionKey) begin();
    });
  });

  cleanup(() => {
    disposed = true;
    sequence++;
    stopSession();
  });

  return {
    state, messages, error, starting, mergeWindowSeconds,
    isBlocked: (userName) => blockedUsers().has(userName),
    updateFilter, retry: begin,
  };
}
