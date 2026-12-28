import { mount, signal, Text, View } from "nsh";
import { createDownloadsSession, Downloads } from "../downloads";
import { Button } from "../ui";
import { createRecordingController } from "../recording/recordingController";
import { FollowPage } from "./FollowPage";
import type { AnchorFollowApi, FollowView } from "./types";

const follows: AnchorFollowApi = {
  list: async () => [],
  refreshStatuses: async () => ({ attempted: 0, refreshed: 0 }),
  add: async () => {},
  remove: async () => {},
  listTags: async () => [],
  saveTag: async (name) => ({ id: "tag", name }),
  removeTag: async () => {},
  setTags: async () => {},
};

function TestEntry() {
  const view = signal<FollowView>("iptv");
  const recording = createRecordingController();
  const downloads = createDownloadsSession();
  return (
    <Downloads.Provider value={downloads}>
      <View class="min-h-0 flex-1 flex-col">
        <FollowPage
          view={view()}
          onViewChange={view.set}
          follows={follows}
          recording={recording}
          onOpenRoom={() => {}}
          video={() => <Text>视频关注</Text>}
          downloads={() => (
            <View testID="badge-downloads-stub">
              <Text>下载占位</Text>
            </View>
          )}
          iptv={() => (
            <View testID="badge-iptv-stub">
              <Text>IPTV 占位</Text>
            </View>
          )}
        />
        <Button
          label="开始录制"
          testID="badge-test-start-recording"
          onPress={() => void recording.start({ kind: "live", room: { siteId: "twitch", roomId: "alpha" } })}
        />
      </View>
    </Downloads.Provider>
  );
}

mount(() => <TestEntry />);
