import { computed, linkedSignal, resource } from "nsh";
import { Settings } from "rlive-native";
import { supportsLiveSuperChat } from "../shared/superChat";
import { createLiveAutoDanmakuSend } from "./LiveAutoDanmakuSend";
import { createLiveChatSession } from "./liveChatSession";
import { createLiveDanmakuSendSession } from "./liveDanmakuSendSession";
import type { LiveRoomPlayback } from "./liveRoomPlayback";
import type { LiveApi, LiveChatMessage, LiveSiteId } from "./types";

const EMPTY_MESSAGES: readonly LiveChatMessage[] = [];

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
  const overlayReady = computed(() =>
    danmakuOpen() && !playback.audioOnly() && !!playableUrl() &&
    playback.pendingKind() === null && playback.playerError() === null &&
    (playback.mediaLoaded() || playback.playbackConfirmed()),
  );
  const playing = () => !playback.paused() && !playback.buffering();
  const danmakuVisible = computed(() => overlayReady() && playing());
  const superChatVisible = computed(() => overlayReady() && superChatSupported());
  const messages = linkedSignal(() => { danmakuVisible(); return EMPTY_MESSAGES; });
  const superChatMessages = linkedSignal(() => { superChatVisible(); return EMPTY_MESSAGES; });

  const session = createLiveChatSession({
    api: api.chat,
    siteId,
    chatRoomId,
    publicRoomId: () => currentRoom()?.roomId,
    enabled: () => available() && (options.sidebarOpen() || danmakuOpen()),
    loadFilter: () => Settings.getDanmakuFilter(),
    onDanmaku: (batch) => { if (danmakuVisible()) messages.set(batch); },
    onSuperChats: (batch) => { if (superChatVisible()) superChatMessages.set(batch); },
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
    danmakuVisible,
    superChatSupported,
    superChatVisible,
    playing,
    messages: () => messages(),
    superChatMessages: () => superChatMessages(),
    appearance: () => appearance(),
    setAppearance: appearance.mutate,
    addFavorite: favorites ? (content: string) => favorites.add(siteId(), content) : undefined,
    blockUser,
    toggleDanmaku,
  };
}
