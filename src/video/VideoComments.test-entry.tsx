import { mount, signal, Text, View } from "nsh";
import { VideoComments } from "./VideoComments";

function TestEntry() {
  const targets = signal<number[]>([]);
  return (
    <View class="min-h-0 flex-1 bg-background">
      <VideoComments kind="ugc" id="BV-link-test" onSeek={(seconds) => targets.update((items) => [...items, seconds])} />
      <Text testID="comment-targets">{targets().join(",")}</Text>
    </View>
  );
}

mount(TestEntry);
