import type { JSX } from "nsh";
import { signal, Text, View } from "nsh";
import { Tab, Tabs } from "nsh/base";
import type { LiveRoomTarget } from "../live/types";
import { RecordingsPage } from "../recording/RecordingsPage";
import type { RecordingController } from "../recording/recordingController";
import { AnchorFollowPage } from "./AnchorFollowPage";
import type { AnchorFollowApi, FollowView } from "./types";

export function FollowPage(props: {
  view: FollowView;
  onViewChange: (view: FollowView) => void;
  follows: AnchorFollowApi;
  recording?: RecordingController;
  onOpenRoom: (target: LiveRoomTarget) => void;
  iptv: (onPlayingChange: (playing: boolean) => void) => JSX.Element;
}) {
  const iptvPlaying = signal(false);
  const iptv = props.iptv(iptvPlaying.set);

  return (
    <View testID="follow-page" class="min-h-0 flex-1 flex-col bg-background">
      <If when={!iptvPlaying()}>
        <View class="mx-auto w-full max-w-6xl px-5 pt-3">
          <Tabs
            accessibilityLabel="关注类型"
            orientation="horizontal"
            class="flex-row gap-1 border-b border-border"
            indicatorClass="bottom-0 h-0.5 rounded-full bg-primary"
          >
            <FollowTab
              selected={props.view === "anchors"}
              testID="follow-tab-anchors"
              onPress={() => props.onViewChange("anchors")}
            >
              主播
            </FollowTab>
            <FollowTab
              selected={props.view === "iptv"}
              testID="follow-tab-iptv"
              onPress={() => props.onViewChange("iptv")}
            >
              IPTV
            </FollowTab>
            <If when={props.recording}>
              {(recording) => (
                <FollowTab
                  selected={props.view === "recording"}
                  testID="follow-tab-recording"
                  onPress={() => props.onViewChange("recording")}
                >
                  {recording().active().length ? `录制 (${recording().active().length})` : "录制"}
                </FollowTab>
              )}
            </If>
          </Tabs>
        </View>
      </If>

      <If when={props.view === "anchors"}>
        <AnchorFollowPage api={props.follows} recording={props.recording} onOpenRoom={props.onOpenRoom} />
      </If>
      <If when={props.view === "iptv"}>{iptv}</If>
      <If when={props.view === "recording" ? props.recording : undefined}>
        {(recording) => <RecordingsPage controller={recording()} />}
      </If>
    </View>
  );
}

function FollowTab(props: {
  selected: boolean;
  testID: string;
  onPress: () => void;
  children: string;
}) {
  return (
    <Tab
      selected={props.selected}
      onPress={props.onPress}
      testID={props.testID}
      class="group h-9 flex-row items-center rounded-t-(--radius) px-3 transition-colors duration-150 hover:bg-muted/60 active:bg-muted focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
    >
      <Text class="text-sm font-medium text-muted-foreground group-selected:text-foreground">
        {props.children}
      </Text>
    </Tab>
  );
}
