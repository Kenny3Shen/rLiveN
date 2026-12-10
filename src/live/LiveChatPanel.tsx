import {
  Clipboard,
  cleanup,
  effect,
  List,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import type { ListRef } from "nsh";
import {
  DANMAKU_PINNED_TOLERANCE_PX,
  isDanmakuViewportAtBottom,
} from "../features/room/danmaku/pinnedFollow";
import { Button, EmptyState, Icon, TooltipHint } from "../ui";
import { LiveChatRow } from "./LiveChatRow";
import type { LiveChatSession } from "./liveChatSession";
import { isHistoryDatabaseMissingError } from "./liveModel";
import type { LiveChatMessage } from "./types";

const CHAT_MAINTAIN_VISIBLE = {
  autoscrollToBottomThreshold: DANMAKU_PINNED_TOLERANCE_PX,
} as const;

type ChatScrollEvent = {
  offset: { y: number };
  contentSize: { height: number };
  size: { height: number };
};

export function LiveChatPanel(props: {
  connection: LiveChatSession;
  visible: boolean;
  onFavorite?: (content: string) => Promise<void>;
  onRepeat?: (content: string) => Promise<void>;
  repeatReady?: boolean;
  roomKey?: string;
  onBlock: (userName: string) => Promise<void>;
}) {
  const { state, messages, error, starting, retry, isBlocked } = props.connection;
  const selection = signal<{ id: number; rows: readonly LiveChatMessage[] } | null>(null);
  const following = signal(true);
  const unreadCount = signal(0);
  const blockPending = signal(false);
  const favoritePending = signal(false);
  const repeatPending = signal(false);
  const feedback = signal<{ text: string; failed: boolean } | null>(null);
  const unreadIds = new Set<number>();
  let lastSeenMessageId = 0;
  let lastScrollOffset: number | null = null;
  let lastDistanceToBottom: number | null = null;
  let listRef: ListRef | undefined;
  let feedbackTimer: number | undefined;
  let repeatSequence = 0;
  let repeatInFlight = false;
  let disposed = false;

  const waitingText = () =>
    state() === "reconnecting" ? "连接中断，正在重新连接" : "正在连接弹幕";
  const visibleMessages = () => selection()?.rows ?? messages();
  const scrollToBottomLabel = () => {
    const count = unreadCount();
    if (count === 0) return "滚动到底部";
    return count > 99
      ? "滚动到底部，99 条以上未读消息"
      : `滚动到底部，${count} 条未读消息`;
  };
  const unreadBadgeLabel = () => (unreadCount() > 99 ? "99+" : String(unreadCount()));

  function toggleMenu(id: number, open: boolean) {
    if (open) selection.set({ id, rows: visibleMessages() });
    else if (selection()?.id === id) selection.set(null);
  }

  function clearUnread() {
    unreadIds.clear();
    unreadCount.set(0);
  }

  function resetReadingState() {
    selection.set(null);
    following.set(true);
    clearUnread();
    resetRepeatState();
    lastSeenMessageId = 0;
    lastScrollOffset = null;
    lastDistanceToBottom = null;
  }

  function resetRepeatState() {
    repeatSequence++;
    repeatInFlight = false;
    repeatPending.set(false);
  }

  function scrollToBottom() {
    following.set(true);
    clearUnread();
    listRef?.scrollToEnd({ animated: false });
  }

  function handleScroll(event: ChatScrollEvent) {
    const offset = event.offset.y;
    const distanceToBottom = event.contentSize.height - offset - event.size.height;
    const previousOffset = lastScrollOffset;
    const previousDistance = lastDistanceToBottom;
    lastScrollOffset = offset;
    lastDistanceToBottom = distanceToBottom;

    // 首帧的钉底命令和内容测高都会改变 offset，不能当成用户上滚。
    if (previousOffset === null || previousDistance === null || !props.visible) return;

    // 用户上滚时 offset 变小且离底更远；测高夹取只改变 offset，不会让离底距离
    // 同量增加。两者分开判断，避免初始布局或自动补偿错误解除跟随。
    const movedUpByUser =
      offset < previousOffset - 1 &&
      distanceToBottom > previousDistance + 1;

    if (following()) {
      if (!movedUpByUser) return;
      if (!isDanmakuViewportAtBottom(distanceToBottom, true)) following.set(false);
      return;
    }

    if (
      offset > previousOffset &&
      distanceToBottom < previousDistance &&
      isDanmakuViewportAtBottom(distanceToBottom, false)
    ) {
      scrollToBottom();
    }
  }

  function report(text: string, failed = false) {
    if (disposed) return;
    clearTimeout(feedbackTimer);
    feedback.set({ text, failed });
    feedbackTimer = setTimeout(() => feedback.set(null), 4_000);
  }

  async function copy(text: string) {
    try {
      const result = await Clipboard.writeText(text);
      if (result === "written") report("弹幕已复制");
      else if (result === "requested") report("复制请求已发送，请确认剪贴板内容");
      else report("复制弹幕失败，请重试。", true);
    } catch {
      report("复制弹幕失败，请重试。", true);
    }
  }

  function canFavorite(message: LiveChatMessage) {
    return !!props.onFavorite && !favoritePending() && message.kind === "chat" && !!message.text.trim();
  }

  function canRepeat(message: LiveChatMessage) {
    return (
      !!props.onRepeat
      && props.repeatReady === true
      && !repeatPending()
      && !repeatInFlight
      && message.kind === "chat"
      && message.text.trim().length > 0
    );
  }

  function repeatAccessibleName(message: LiveChatMessage) {
    if (message.kind !== "chat" || !message.text.trim()) return "当前消息不支持发送";
    if (repeatPending() || repeatInFlight) return "正在发送弹幕";
    if (!props.onRepeat) return "当前平台不支持发送弹幕";
    if (props.repeatReady !== true) return "当前暂不能发送弹幕";
    return "发送相同弹幕";
  }

  async function repeat(message: LiveChatMessage) {
    const onRepeat = props.onRepeat;
    if (!onRepeat || !canRepeat(message) || repeatInFlight) return;

    const content = message.text;
    const roomKey = props.roomKey;
    const request = ++repeatSequence;
    repeatInFlight = true;
    repeatPending.set(true);
    const isCurrent = () =>
      !disposed && request === repeatSequence && props.roomKey === roomKey;
    try {
      await onRepeat(content);
      if (!isCurrent()) return;
      report("平台已接受弹幕");
    } catch {
      if (!isCurrent()) return;
      report("弹幕发送失败，请重试。", true);
    } finally {
      if (isCurrent()) {
        repeatInFlight = false;
        repeatPending.set(false);
      }
    }
  }

  async function favorite(message: LiveChatMessage) {
    if (!canFavorite(message) || !props.onFavorite) return;
    favoritePending.set(true);
    try {
      await props.onFavorite(message.text);
      report("弹幕已收藏");
    } catch (error) {
      report(isHistoryDatabaseMissingError(error) ? "请先在历史页创建本机数据库。" : "收藏未保存，请重试。", true);
    } finally {
      if (!disposed) favoritePending.set(false);
    }
  }

  function canBlock(userName: string) {
    return !!userName && !blockPending() && !isBlocked(userName);
  }

  async function block(userName: string) {
    if (!canBlock(userName)) return;
    blockPending.set(true);
    try {
      await props.onBlock(userName);
      report("已屏蔽该用户，其新消息不再显示");
    } catch {
      report("屏蔽未保存，请重试。", true);
    } finally {
      if (!disposed) blockPending.set(false);
    }
  }

  effect(() => {
    const current = messages();
    if (current.length === 0) {
      resetReadingState();
      return;
    }

    const latestId = current.at(-1)?.id ?? 0;
    // 换房或重连会从新的消息序号开始；空列表之外再兜底一次。
    if (latestId < lastSeenMessageId) resetReadingState();

    const followingNow = untracked(following);
    if (!followingNow) {
      for (const message of current) {
        if (message.id > lastSeenMessageId) unreadIds.add(message.id);
      }
    }
    lastSeenMessageId = latestId;

    // 只保留仍在 200 条显示窗口内的未读 ID，避免窗口淘汰后计数虚高；
    // 不能用数组长度差，列表满 200 条后长度不再变化。
    const displayedIds = new Set(current.map((message) => message.id));
    for (const id of unreadIds) {
      if (!displayedIds.has(id)) unreadIds.delete(id);
    }
    if (followingNow) unreadIds.clear();
    unreadCount.set(unreadIds.size);
  });

  let previousVisible = props.visible;
  effect(() => {
    const visible = props.visible;
    if (visible === previousVisible) return;
    previousVisible = visible;
    if (!visible) {
      selection.set(null);
    } else if (untracked(following)) {
      listRef?.scrollToEnd({ animated: false });
    }
  });

  let currentRoomKey = props.roomKey;
  effect(() => {
    const nextRoomKey = props.roomKey;
    if (nextRoomKey === currentRoomKey) return;
    currentRoomKey = nextRoomKey;
    resetRepeatState();
    clearTimeout(feedbackTimer);
    feedback.set(null);
  });

  cleanup(() => {
    disposed = true;
    repeatSequence++;
    repeatInFlight = false;
    clearTimeout(feedbackTimer);
  });

  return (
    <View
      testID="live-chat-panel"
      accessibilityLabel="直播弹幕"
      class={`absolute inset-0 min-h-0 flex-col overflow-hidden ${props.visible ? "" : "invisible"}`}
      accessibilityElementsHidden={!props.visible}
    >
      <If when={feedback()}>
        {(current) => (
          <Text testID="live-chat-action-feedback" accessibilityLiveRegion="polite"
            role={current().failed ? "alert" : undefined}
            class={`px-3 py-2 text-sm ${current().failed ? "text-destructive" : "text-muted-foreground"}`}>
            {current().text}
          </Text>
        )}
      </If>

      <If when={state() === "reconnecting" && messages().length > 0}>
        <View
          testID="live-chat-connection"
          accessibilityLiveRegion="polite"
          class="border-b border-border px-3 py-2"
        >
          <Text class="text-sm text-muted-foreground">{waitingText()}</Text>
        </View>
      </If>

      <If when={error()}>
        {(message) => (
          <View
            testID="live-chat-error"
            class="flex-row items-start gap-2 border-b border-border px-3 py-2"
          >
            <Text
              role="alert"
              accessibilityLiveRegion="polite"
              class="min-w-0 flex-1 text-sm text-destructive"
            >
              {message()}
            </Text>
            <Button
              label="重试"
              variant="ghost"
              size="sm"
              disabled={starting()}
              accessibilityLabel="重新连接直播弹幕"
              testID="live-chat-retry"
              onPress={retry}
            />
          </View>
        )}
      </If>

      <If when={error() === null && state() === "closed"}>
        <View
          testID="live-chat-ended"
          class="flex-row items-center gap-2 border-b border-border px-3 py-2"
        >
          <Text class="min-w-0 flex-1 text-sm text-muted-foreground">弹幕连接已结束</Text>
          <Button
            label="重试"
            variant="ghost"
            size="sm"
            disabled={starting()}
            accessibilityLabel="重新连接直播弹幕"
            testID="live-chat-retry"
            onPress={retry}
          />
        </View>
      </If>

      <View class="min-h-0 flex-1">
        <If when={messages().length > 0}>
          <List
            testID="live-chat-messages"
            accessibilityLabel="直播聊天消息"
            ref={(node) => (listRef = node)}
            each={visibleMessages()}
            keyExtractor={(message) => String(message.id)}
            estimatedItemSize={35}
            initialScrollAtEnd
            maintainVisibleContentPosition={following() ? CHAT_MAINTAIN_VISIBLE : undefined}
            onScroll={handleScroll}
            class="min-h-0 flex-1"
            contentClass="gap-0.5 px-2.5 py-2"
          >
            {(message) => (
              <LiveChatRow
                message={message()}
                open={selection()?.id === message().id}
                canBlock={canBlock(message().userName)}
                canFavorite={canFavorite(message())}
                canRepeat={canRepeat(message())}
                repeatAccessibleName={repeatAccessibleName(message())}
                onOpenChange={(open) => toggleMenu(message().id, open)}
                onCopy={() => void copy(message().text)}
                onFavorite={() => void favorite(message())}
                onRepeat={() => void repeat(message())}
                onBlock={() => void block(message().userName)}
              />
            )}
          </List>
        </If>

        <If when={messages().length === 0 && state() === "connected"}>
          <EmptyState
            testID="live-chat-empty"
            title="暂无消息"
            description="新的公开聊天消息会显示在这里。"
          />
        </If>

        <If
          when={messages().length === 0 && (state() === "connecting" || state() === "reconnecting")}
        >
          <View class="flex-1 items-center justify-center px-6">
            <Text
              accessibilityLiveRegion="polite"
              class="text-center text-sm text-muted-foreground"
            >
              {waitingText()}
            </Text>
          </View>
        </If>
      </View>

      <If when={props.visible && !following()}>
        <View class="absolute bottom-2.5 right-2.5 z-10">
          <Button
            variant="secondary"
            size="icon"
            class="size-10 rounded-full shadow-lg"
            accessibilityLabel={scrollToBottomLabel()}
            tooltip={<TooltipHint label={scrollToBottomLabel()} placement="left" />}
            testID="live-chat-scroll-to-bottom"
            onPress={scrollToBottom}
          >
            <Icon name="arrow-down-to-line" size={18} tone="foreground" />
            <If when={unreadCount() > 0}>
              <View
                accessible={false}
                accessibilityElementsHidden
                testID="live-chat-unread-count"
                class="absolute -right-1.5 -top-1.5 h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary px-1"
              >
                <Text class="text-[10px] font-semibold leading-[18px] text-primary-foreground tabular-nums">
                  {unreadBadgeLabel()}
                </Text>
              </View>
            </If>
          </Button>
        </View>
      </If>
    </View>
  );
}
