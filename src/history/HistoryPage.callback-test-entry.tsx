import { mount, signal, Text, View } from "nsh";
import { HistoryPage } from "./HistoryPage";

function CallbackEntry() {
  const opened = signal("");
  return (
    <View class="min-h-0 flex-1">
      <HistoryPage
        onOpenRoom={(siteId, roomId) => opened.set(`room:${siteId}:${roomId}`)}
        onOpenVideo={(item) => opened.set(`video:${item.kind}:${item.oid}`)}
        onOpenLive={() => opened.set("live")}
        onOpenVideoLibrary={() => opened.set("video-library")}
      />
      <Text testID="callback-result" class="px-5 py-2 text-sm text-foreground">
        {opened()}
      </Text>
    </View>
  );
}

mount(() => <CallbackEntry />);
