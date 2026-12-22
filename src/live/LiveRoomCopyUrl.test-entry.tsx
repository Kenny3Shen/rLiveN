import { host, mount, signal, Text, View } from "nsh";
import { Button } from "../ui";
import { LiveRoomView } from "./LiveRoomView";
import type { LiveApi, LiveChatApi, LiveRoomSession, LiveRoomTarget } from "./types";

const PUBLIC_ONLINE_URL = "https://live.example.com/rooms/100?from=public";
const PUBLIC_OFFLINE_URL = "https://live.example.com/rooms/100/offline?from=public";
const RELAY_URL = "https://relay.example.com/private/live.m3u8";

type Scenario = "online" | "offline" | "missing";

function sessionFor(scenario: Scenario): LiveRoomSession {
  return {
    room: {
      roomId: "100",
      title: "复制房间链接测试",
      userName: "测试主播",
      cover: "",
      online: scenario === "online" ? 1 : 0,
      liveStatus: scenario === "online",
    },
    chatRoomId: scenario === "online" ? "100" : null,
    roomUrl:
      scenario === "online"
        ? PUBLIC_ONLINE_URL
        : scenario === "offline"
          ? PUBLIC_OFFLINE_URL
          : null,
    qualities: [],
    selectedQuality: null,
    sources: [],
    selectedSourceId: null,
    playbackUrl: scenario === "offline" ? null : RELAY_URL,
  };
}

function TestEntry() {
  const { openDelayMs = 0, chat: withChat = false, direct } = host.params as {
    openDelayMs?: number;
    chat?: boolean;
    direct?: "public" | "relay";
  };
  const scenario = signal<Scenario>("online");
  const target = signal<LiveRoomTarget>({ siteId: "twitch", roomId: "online" });

  function switchScenario(next: Scenario) {
    scenario.set(next);
    target.set({ siteId: "twitch", roomId: next });
  }

  const chat: LiveChatApi | undefined = withChat ? {
    start: async () => "live-copy-url-chat",
    poll: () => ({ state: "connected", messages: [] }),
    stop: () => {},
  } : undefined;

  const api: LiveApi = {
    browse: async () => ({ items: [], hasMore: false }),
    categories: async () => [],
    categoryRooms: async () => ({ items: [], hasMore: false }),
    openRoom: async (roomTarget) => {
      if (openDelayMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, openDelayMs));
      const session = sessionFor(
        roomTarget.roomId === "online"
          ? "online"
          : roomTarget.roomId === "offline"
            ? "offline"
            : scenario(),
      );
      return { ...session, canCopyPlaybackUrl: !!direct };
    },
    playbackLink: (url) => direct === "public" ? "https://live.example.com/public.m3u8" : url,
    closeRoom: () => {},
    recordWatch: async () => {},
    chat,
  };

  return (
    <View class="min-h-0 flex-1 flex-col">
      <View class="flex-row items-center gap-2 border-b border-border px-5 py-2">
        <Text testID="live-copy-test-scenario" class="min-w-0 flex-1 text-sm text-muted-foreground">
          当前场景：{scenario()}
        </Text>
        <Button
          label="在播"
          size="sm"
          testID="live-copy-test-online"
          onPress={() => switchScenario("online")}
        />
        <Button
          label="下播"
          size="sm"
          testID="live-copy-test-offline"
          onPress={() => switchScenario("offline")}
        />
        <Button
          label="缺地址"
          size="sm"
          testID="live-copy-test-missing"
          onPress={() => switchScenario("missing")}
        />
      </View>
      <LiveRoomView api={api} target={() => target()} onBack={() => {}} />
    </View>
  );
}

mount(() => <TestEntry />);
