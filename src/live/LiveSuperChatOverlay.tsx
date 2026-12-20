import {
  Canvas,
  Clipboard,
  cleanup,
  computed,
  effect,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import type { Signal, ViewStyle } from "nsh";
import { Button, MenuItem } from "nsh/base";
import type { DanmakuAppearance } from "rlive-native";
import {
  MAX_SUPER_CHAT_DEDUPE_KEYS,
  superChatAmountColor,
  superChatDedupeKeyFrom,
  superChatDisplayText,
  superChatDurationMs,
} from "../shared/superChat";
import { DEFAULT_DANMAKU_APPEARANCE } from "../settings/danmakuAppearance";
import { reserveFixedTrack } from "./danmakuTracks";
import { Icon } from "../ui";
import { MediaMenu } from "../ui/MediaPopup";
import { isMobile } from "../shell/device";
import {
  danmakuCanvasFont,
  danmakuTextStyle,
  fitCanvasText,
  paintCanvasText,
} from "./danmakuCanvasText";
import type { LiveChatMessage } from "./types";

const SUPER_CHAT_PIN_MS = 20_000;
const SUPER_CHAT_MAX_LATENCY_MS = 3_000;
const TIMER_INTERVAL_MS = 100;

const overlayStyle: ViewStyle = {
  position: "absolute",
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  zIndex: 2,
  overflow: "hidden",
  pointerEvents: "box-none",
};

type SuperChatItem = {
  key: string;
  message: LiveChatMessage;
  displayText: string;
  color: string;
  remainingMs: number;
  pinDeadline: number | null;
  textWidth: Signal<number>;
  lane: number | null;
  queuedAt: number;
};

function superChatInfo(message: LiveChatMessage) {
  return message.superChat ?? null;
}

export function LiveSuperChatOverlay(props: {
  fixedTracks: Set<number>;
  messages: () => readonly LiveChatMessage[];
  appearance: () => DanmakuAppearance | undefined;
  playing: () => boolean;
  onMenuOpenChange?: (open: boolean) => void;
}) {
  const active: SuperChatItem[] = [];
  const pending: SuperChatItem[] = [];
  const items = signal<readonly SuperChatItem[]>([]);
  const stageHeight = signal(0);
  const openKey = signal<string | null>(null);
  const seenKeys = new Set<string>();
  const seenOrder: string[] = [];
  const appearance = () => props.appearance() ?? DEFAULT_DANMAKU_APPEARANCE;
  const trackHeight = () => Math.max(16, Math.round(appearance().fontSize * 1.4));
  const laneCount = () => {
    const height = stageHeight();
    const track = trackHeight();
    return height > 0 && track > 0 ? Math.max(1, Math.floor(height / track)) : 0;
  };
  const textStyle = computed(() => danmakuTextStyle(appearance().fontSize));

  let disposed = false;
  let timer: number | undefined;
  let lastTickAt = 0;
  let wasPlaying = props.playing();
  let assignedLaneCount = -1;

  function rememberKey(key: string) {
    seenKeys.add(key);
    seenOrder.push(key);
    while (seenOrder.length > MAX_SUPER_CHAT_DEDUPE_KEYS) {
      const oldest = seenOrder.shift();
      if (oldest !== undefined) seenKeys.delete(oldest);
    }
  }

  function pendingCapacity() {
    return Math.max(4, laneCount() * 2);
  }

  function expirePending(now: number) {
    while (pending.length > 0 && now - pending[0]!.queuedAt > SUPER_CHAT_MAX_LATENCY_MS) {
      pending.shift();
    }
  }

  function trimPending() {
    const capacity = pendingCapacity();
    while (pending.length > capacity) pending.shift();
  }

  function admitPending() {
    expirePending(performance.now());
    const count = laneCount();
    if (count <= 0) return false;
    let admitted = false;
    while (pending.length > 0) {
      const lane = reserveFixedTrack(props.fixedTracks, count);
      if (lane === null) break;
      const item = pending.shift()!;
      item.lane = lane;
      active.push(item);
      admitted = true;
    }
    return admitted;
  }

  function syncLanes() {
    const count = laneCount();
    if (count === assignedLaneCount) return;
    assignedLaneCount = count;
    trimPending();
    if (admitPending()) items.set([...active]);
  }

  function handleLayout(bounds: { size: { height: number } }) {
    const height = Number.isFinite(bounds.size.height) ? Math.max(0, bounds.size.height) : 0;
    if (Math.abs(height - stageHeight()) < 0.5) return;
    stageHeight.set(height);
    syncLanes();
  }

  function ingest(batch: readonly LiveChatMessage[]) {
    const now = performance.now();
    for (const message of batch) {
      if (message.kind !== "super_chat") continue;
      const info = superChatInfo(message);
      const displayText = superChatDisplayText(message.text);
      if (!displayText) continue;
      const key = superChatDedupeKeyFrom({
        ts: message.ts,
        user: message.userName,
        content: message.text,
        superChat: info,
      });
      if (seenKeys.has(key)) continue;
      rememberKey(key);
      pending.push({
        key,
        message,
        displayText,
        color: superChatAmountColor(info),
        remainingMs: superChatDurationMs(info),
        pinDeadline: null,
        textWidth: signal(0),
        lane: null,
        queuedAt: now,
      });
      trimPending();
    }
    if (admitPending()) items.set([...active]);
    if (timer === undefined && (active.length > 0 || pending.length > 0)) {
      lastTickAt = now;
      wasPlaying = props.playing();
      timer = setInterval(tick, TIMER_INTERVAL_MS);
    }
  }

  function setMenu(key: string | null) {
    const previous = openKey();
    if (previous === key) return;
    const previousItem = previous === null ? null : active.find((item) => item.key === previous);
    if (previousItem) previousItem.pinDeadline = null;
    const nextItem = key === null ? null : active.find((item) => item.key === key);
    if (key !== null && !nextItem) return;
    if (nextItem) nextItem.pinDeadline = performance.now() + SUPER_CHAT_PIN_MS;
    openKey.set(key);
    if (previous === null && key !== null) props.onMenuOpenChange?.(true);
    else if (previous !== null && key === null) props.onMenuOpenChange?.(false);
  }

  function tick() {
    if (disposed) return;
    const now = performance.now();
    const elapsed = Math.max(0, now - lastTickAt);
    lastTickAt = now;
    const playingNow = props.playing();
    const counted = wasPlaying && playingNow;
    wasPlaying = playingNow;

    let changed = false;
    const opened = openKey();
    if (opened !== null) {
      const openedItem = active.find((item) => item.key === opened);
      if (!openedItem) {
        setMenu(null);
        changed = true;
      } else if (openedItem.pinDeadline !== null && now >= openedItem.pinDeadline) {
        setMenu(null);
        changed = true;
      }
    }

    const openedKey = openKey();
    let removed = false;
    for (const item of active) {
      if (openedKey === item.key) continue;
      if (counted) item.remainingMs -= elapsed;
      if (item.remainingMs <= 0) {
        if (item.lane !== null) props.fixedTracks.delete(item.lane);
        removed = true;
      }
    }
    if (removed) {
      active.splice(
        0,
        active.length,
        ...active.filter((item) => item.key === openedKey || item.remainingMs > 0),
      );
    }
    const admitted = admitPending();
    if (removed || admitted || changed) {
      items.set([...active]);
    }
    if (timer !== undefined && active.length === 0 && pending.length === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  effect(() => {
    const batch = props.messages();
    if (batch.length > 0) untracked(() => ingest(batch));
  });

  let layoutFontSize: number | null = null;
  effect(() => {
    const fontSize = appearance().fontSize;
    if (layoutFontSize === fontSize) return;
    layoutFontSize = fontSize;
    untracked(syncLanes);
  });

  cleanup(() => {
    disposed = true;
    if (timer !== undefined) clearInterval(timer);
    if (openKey() !== null) props.onMenuOpenChange?.(false);
    for (const item of active) {
      if (item.lane !== null) props.fixedTracks.delete(item.lane);
    }
    active.length = 0;
    pending.length = 0;
  });

  async function copy(text: string) {
    try {
      await Clipboard.writeText(text);
    } catch {
      // 复制失败不改变固定车道；没有发送或收藏等替代路径。
    }
  }

  return (
    <View
      testID="live-super-chat-overlay"
      style={overlayStyle}
      onLayout={({ bounds }) => handleLayout(bounds)}
    >
      <Each of={items()} key={(item) => item.key}>
        {(item) => {
          const current = item();
          const stroke = () => appearance().fontStroke;
          const width = current.textWidth;
          return (
            <View
              style={{
                position: "absolute",
                top: (current.lane ?? 0) * trackHeight(),
                left: 0,
                right: 0,
                height: trackHeight(),
                alignItems: "center",
                pointerEvents: appearance().opacity > 0 ? "box-none" : "none",
              }}
            >
              <MediaMenu
                open={openKey() === current.key}
                onOpenChange={({ open }) => {
                  if (open) setMenu(current.key);
                  else if (openKey() === current.key) setMenu(null);
                }}
                placement="bottom"
                align="center"
                offset={6}
                radiusClass="rounded-xl"
                popupClass="w-40 p-1"
                trigger={
                  <Button
                    testID={`live-super-chat-item:${current.message.id}`}
                    accessibilityLabel="醒目留言"
                    accessibilityHint={current.displayText}
                    hasPopup
                    expanded={openKey() === current.key}
                    onContextMenu={() => setMenu(current.key)}
                    class="relative flex-row items-center outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    style={{
                      height: trackHeight(),
                      maxWidth: "100%",
                      opacity: appearance().opacity,
                      pointerEvents: appearance().opacity > 0 ? "auto" : "none",
                    }}
                  >
                    <Text
                      style={[
                        textStyle(),
                        {
                          color: current.color,
                          maxWidth: "100%",
                          flexShrink: 1,
                          minWidth: 0,
                        },
                        stroke() > 0 ? { opacity: 0 } : null,
                      ]}
                      onLayout={({ bounds }) => width.set(bounds.size.width)}
                    >
                      {current.displayText}
                    </Text>
                    <If when={stroke() > 0}>
                      <Canvas
                        accessible={false}
                        style={{
                          position: "absolute",
                          left: -stroke(),
                          top: 0,
                          width: Math.max(0, width() + stroke() * 2),
                          height: trackHeight(),
                          pointerEvents: "none",
                        }}
                        draw={(context) => {
                          const strokeWidth = stroke();
                          const availableWidth = width();
                          if (strokeWidth <= 0 || availableWidth <= 0) return;
                          const height = trackHeight();
                          context.font = danmakuCanvasFont(appearance().fontSize);
                          context.textBaseline = "middle";
                          context.lineCap = "round";
                          context.lineJoin = "round";
                          paintCanvasText(
                            context,
                            fitCanvasText(context, current.displayText, availableWidth),
                            strokeWidth,
                            height / 2,
                            strokeWidth,
                            current.color,
                          );
                        }}
                      />
                    </If>
                  </Button>
                }
              >
                <MenuItem
                  class={`${isMobile ? "min-h-12" : "h-7"} flex-row items-center gap-1 rounded-[9.6px] border border-transparent pl-1.5 pr-2.5 hover:bg-media-control-hover focus:bg-media-control-hover focus-visible:ring-2 focus-visible:ring-ring`}
                  accessibilityLabel="复制醒目留言"
                  onSelect={() => void copy(current.message.text)}
                >
                  <Icon name="copy" size={14} tone="media" />
                  <Text class="text-[12.8px] font-medium leading-[18.3px] text-media-controls-foreground">
                    复制
                  </Text>
                </MenuItem>
              </MediaMenu>
            </View>
          );
        }}
      </Each>
    </View>
  );
}
