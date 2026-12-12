import { mount, signal, Text, View } from "nsh";
import { HistoryPage } from "./HistoryPage";
import type { LiveRoomTarget } from "../live/types";

function CallbackEntry() {
  const opened = signal("");
  const prefetchCalls = signal<string[]>([]);
  function record(call: string) {
    prefetchCalls.update((current) => [...current, call]);
  }
  const prefetch = {
    schedule(target: LiveRoomTarget) {
      record(`schedule:${target.siteId}:${target.roomId}`);
    },
    cancel(target?: LiveRoomTarget) {
      record(target ? `cancel:${target.siteId}:${target.roomId}` : "cancel:*");
    },
    retain(target: LiveRoomTarget) {
      record(`retain:${target.siteId}:${target.roomId}`);
    },
    take(_target: LiveRoomTarget) {
      return undefined;
    },
  };
  function openRoom(siteId: string, roomId: string) {
    const target = { siteId, roomId } as LiveRoomTarget;
    prefetch.retain(target);
    opened.set(`room:${siteId}:${roomId}`);
  }
  return (
    <View class="min-h-0 flex-1">
      <HistoryPage
        prefetch={prefetch}
        onOpenRoom={openRoom}
        onOpenVideo={(item) => opened.set(`video:${item.kind}:${item.oid}`)}
        onOpenLive={() => opened.set("live")}
        onOpenVideoLibrary={() => opened.set("video-library")}
      />
      <Text testID="callback-result" class="px-5 py-2 text-sm text-foreground">
        {opened()}
      </Text>
      <Text testID="prefetch-calls" style={{ numberOfLines: 1 }} class="px-5 py-2 text-sm text-foreground">
        {prefetchCalls().join(" || ")}
      </Text>
    </View>
  );
}

mount(() => <CallbackEntry />);
