import { linkedSignal, resource } from "nsh";
import { Settings } from "rlive-native";
import { supportsLiveSuperChat } from "../shared/superChat";
import { createLiveAutoDanmakuSend } from "./LiveAutoDanmakuSend";
import { createLiveChatSession } from "./liveChatSession";
import { createLiveDanmakuTimeline } from "./liveDanmakuTimeline";
import { createLiveDanmakuSendSession } from "./liveDanmakuSendSession";
import type { LiveRoomPlayback } from "./liveRoomPlayback";
import type { LiveApi, LiveSiteId } from "./types";

export function createLiveRoomChat(options: {
  api: Pick<LiveApi, "chat" | "danmakuSend" | "danmakuFavorites" | "danmakuSendHistory">;
  playback: LiveRoomPlayback;
  siteId: () => LiveSiteId;
  roomKey: () => string;
  sidebarOpen: () => boolean;
}) {
  const { api, playback, siteId, roomKey } = options;
  const { currentRoom, isCurrentTarget, playableUrl } = playback;
  const chatRoomId = () => playback.details()?.chatRoomId?.trim() || null;
  const live = () => isCurrentTarget(roomKey()) && currentRoom()?.liveStatus === true;
  const available = () => !!api.chat && live() && chatRoomId() !== null;
  const danmakuAvailable = () => available() && !!playableUrl();
  const danmakuOpen = linkedSignal(() => playback.target() !== null);
  const appearance = resource(danmakuOpen, () => Settings.getDanmakuAppearance());
  const superChatSupported = () => supportsLiveSuperChat(siteId());
  const timeline = createLiveDanmakuTimeline({
    playback,
    enabled: danmakuOpen,
    superChatSupported,
  });

  const session = createLiveChatSession({
    api: api.chat,
    siteId,
    chatRoomId,
    publicRoomId: () => currentRoom()?.roomId,
    enabled: () => available() && (options.sidebarOpen() || danmakuOpen()),
    loadFilter: () => Settings.getDanmakuFilter(),
    onOverlay: timeline.enqueue,
    clearPending: timeline.clearPending,
  });

  function sendRoomId() {
    const room = currentRoom();
    if (!room || !isCurrentTarget(roomKey())) return null;
    switch (siteId()) {
      case "bilibili": return chatRoomId();
      case "douyu":
      case "huya":
      case "douyin": return room.roomId.trim() || null;
      default: return null;
    }
  }

  const sender = createLiveDanmakuSendSession({
    api: api.danmakuSend,
    siteId,
    roomKey,
    roomId: sendRoomId,
    live,
    roomTitle: () => currentRoom()?.title ?? "",
    roomUserName: () => currentRoom()?.userName ?? "",
  });
  const autoSend = createLiveAutoDanmakuSend({ roomKey, sender });
  const { danmakuFavorites: favorites, danmakuSendHistory: history } = api;
  const picker = history && { favorites, listHistory: history.list, clearHistory: history.clear };

  async function blockUser(userName: string) {
    session.updateFilter(await Settings.blockDanmakuUser(userName));
  }

  function toggleDanmaku() {
    if (danmakuOpen() || danmakuAvailable()) danmakuOpen.update((open) => !open);
  }

  return {
    session,
    sender,
    autoSend,
    picker,
    available,
    danmakuAvailable,
    danmakuOpen: () => danmakuOpen(),
    danmakuReady: timeline.danmakuReady,
    danmakuVisible: timeline.danmakuVisible,
    superChatSupported,
    superChatVisible: timeline.superChatVisible,
    playing: timeline.playing,
    positionMs: timeline.positionMs,
    generation: timeline.generation,
    messages: timeline.messages,
    superChatMessages: timeline.superChatMessages,
    appearance: () => appearance(),
    setAppearance: appearance.mutate,
    addFavorite: favorites ? (content: string) => favorites.add(siteId(), content) : undefined,
    blockUser,
    toggleDanmaku,
  };
}
