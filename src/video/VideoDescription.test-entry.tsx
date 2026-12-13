import { mount, signal, Text, View } from "nsh";
import type { VideoDescriptionSpan } from "rlive-native";
import { VideoDescriptionBody } from "./VideoDescription";

const description = "开场 00：12，资料 https://example.com/raw 。";
const spans: VideoDescriptionSpan[] = [
  { kind: "text", text: description, url: "" },
  { kind: "link", text: "扩展阅读", url: "https://example.com/extended" },
];

function TestEntry() {
  const calls = signal<string[]>([]);
  const record = (call: string) => calls.update((current) => [...current, call]);
  return (
    <View class="gap-2 p-4">
      <VideoDescriptionBody
        description={description}
        spans={spans}
        onSeek={(seconds) => record(`seek:${seconds}`)}
        onOpenUrl={(url) => record(`open:${url}`)}
      />
      <Text testID="description-calls" class="text-sm text-foreground">{calls().join(",")}</Text>
    </View>
  );
}

mount(TestEntry);
