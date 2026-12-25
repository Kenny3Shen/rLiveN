import { host, mount, View } from "nsh";
import { VideoPage } from "./VideoPage";
import { VideoPlayback } from "./VideoPlayback";

function TestEntry() {
  if (host.params?.catalog) return <VideoPage entry={null} onWindowFillChange={() => {}} />;
  return (
    <View class="min-h-0 flex-1 bg-background">
      <VideoPlayback
        route={{ kind: "ugc", id: "BV1test" }}
        onBack={() => {}}
        onHome={() => {}}
        onOpen={() => {}}
        onWindowFillChange={() => {}}
      />
    </View>
  );
}

mount(() => <TestEntry />);
