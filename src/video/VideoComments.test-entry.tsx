import { mount, View } from "nsh";
import { VideoComments } from "./VideoComments";

function TestEntry() {
  return (
    <View class="min-h-0 flex-1 bg-background">
      <VideoComments kind="ugc" id="BV-link-test" />
    </View>
  );
}

mount(TestEntry);
