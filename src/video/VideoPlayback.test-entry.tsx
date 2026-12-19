import { mount, View } from "nsh";
import { VideoPlayback } from "./VideoPlayback";

function TestEntry() {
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
