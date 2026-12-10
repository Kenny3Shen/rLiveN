import { host, mount, signal, Text, View } from "nsh";
import { LiveRoomView } from "./LiveRoomView";
import type { LiveApi, LiveRoomSession, LiveRoomTarget } from "./types";

const TARGET: LiveRoomTarget = { siteId: "twitch", roomId: "100" };
const OLD_PLAYBACK_URL = "https://example.com/live-old.m3u8";
const NEW_PLAYBACK_URL = "https://example.com/live-new.m3u8";
const QUALITIES = ["720p", "1080p"];

function sessionFor(
  playbackUrl: string | null,
  liveStatus: boolean,
  selectedQuality: string | null,
  qualities: string[],
): LiveRoomSession {
  return {
    room: {
      roomId: "100",
      title: "可访问性测试直播间",
      userName: "测试主播",
      cover: "",
      online: 1,
      liveStatus,
    },
    qualities,
    chatRoomId: "100",
    selectedQuality,
    sources: [],
    selectedSourceId: null,
    playbackUrl,
  };
}

function TestEntry() {
  const params = host.params as { composer?: boolean; mediaUrl?: string };
  const target: LiveRoomTarget = params.composer ? { ...TARGET, siteId: "bilibili" } : TARGET;
  const calls = signal<string[]>([]);
  const attempt = signal(0);

  function record(call: string) {
    calls.update((current) => [...current, call]);
  }

  const api: LiveApi = {
    browse: async () => ({ items: [], hasMore: false }),
    categories: async () => [],
    categoryRooms: async () => ({ items: [], hasMore: false }),
    openRoom: async (_target, quality) => {
      const next = attempt() + 1;
      attempt.set(next);
      record(`open:${quality ?? "initial"}:${next}`);
      if (next === 1) {
        return sessionFor(params.mediaUrl ?? OLD_PLAYBACK_URL, true, "720p", QUALITIES);
      }
      if (next === 2) {
        return sessionFor(null, false, null, []);
      }
      return sessionFor(
        NEW_PLAYBACK_URL,
        true,
        quality ?? "1080p",
        QUALITIES,
      );
    },
    closeRoom: (playbackUrl) => record(`close:${playbackUrl}`),
    recordWatch: async () => {},
    danmakuSend: params.composer ? {
      status: async () => ({ available: true, message: "可发送" }),
      send: async (_siteId, _roomId, message) => record(`send:${message}`),
    } : undefined,
    danmakuFavorites: params.composer ? {
      list: async () => [{ content: "收藏样例", addedAt: 1 }],
      add: async (_siteId, content) => record(`favorite:${content}`),
      remove: async () => {},
    } : undefined,
    danmakuSendHistory: params.composer ? {
      list: async () => [{ ...target, roomTitle: "", roomUserName: "", content: "历史样例", sentAt: 1 }],
      clear: async () => record("clear-history"),
    } : undefined,
  };

  return (
    <View class="min-h-0 flex-1 flex-col">
      <Text
        testID="live-quality-test-calls"
        class="px-5 py-2 text-sm text-muted-foreground"
      >
        {calls().join(" || ")}
      </Text>
      <LiveRoomView
        api={api}
        target={() => target}
        onBack={() => {}}
      />
    </View>
  );
}

mount(() => <TestEntry />);
