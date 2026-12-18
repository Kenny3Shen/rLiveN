import type { JSX } from "nsh";
import { signal, View } from "nsh";
import type { LiveRoomPrefetch } from "../live/liveRoomPrefetch";
import type { RoomImage } from "../live/roomTransition";
import type { LiveRoomTarget } from "../live/types";
import { RecordingsPage } from "../recording/RecordingsPage";
import type { RecordingController } from "../recording/recordingController";
import { Icon, PageHeader, PageTab, PageTabs } from "../ui";
import { AnchorFollowPage } from "./AnchorFollowPage";
import type { AnchorFollowApi, AnchorFollowPageState, FollowView } from "./types";

export function FollowPage(props: {
  view: FollowView;
  onViewChange: (view: FollowView) => void;
  follows: AnchorFollowApi;
  recording?: RecordingController;
  prefetch?: LiveRoomPrefetch;
  onOpenRoom: (
    target: LiveRoomTarget,
    image?: RoomImage,
    state?: AnchorFollowPageState,
  ) => void;
  initialState?: () => AnchorFollowPageState | null;
  onBrowseLive?: () => void;
  iptv: (onPlayingChange: (playing: boolean) => void) => JSX.Element;
  video?: () => JSX.Element;
  downloads?: (onPlayingChange: (playing: boolean) => void) => JSX.Element;
}) {
  const iptvPlaying = signal(false);
  const recordingPlaying = signal(false);
  const downloadPlaying = signal(false);

  return (
    <View testID="follow-page" class="min-h-0 flex-1 flex-col bg-background">
      <If when={!iptvPlaying() && !recordingPlaying() && !downloadPlaying()}>
        <PageHeader>
          <PageTabs label="关注类型">
            <PageTab
              label="直播"
              icon={<Icon name="live" size={16} tone={props.view === "anchors" ? "foreground" : "muted"} />}
              selected={props.view === "anchors"}
              testID="follow-tab-anchors"
              onPress={() => props.onViewChange("anchors")}
            />
            <PageTab
              label="视频"
              icon={<Icon name="video" size={16} tone={props.view === "video" ? "foreground" : "muted"} />}
              selected={props.view === "video"}
              disabled={!props.video}
              testID="follow-tab-video"
              onPress={() => props.onViewChange("video")}
            />
            <PageTab
              label="IPTV"
              icon={<Icon name="iptv" size={16} tone={props.view === "iptv" ? "foreground" : "muted"} />}
              selected={props.view === "iptv"}
              testID="follow-tab-iptv"
              onPress={() => props.onViewChange("iptv")}
            />
            <If when={props.recording}>
              {(recording) => (
                <PageTab
                  label={recording().active().length ? `录制 (${recording().active().length})` : "录制"}
                  icon={<Icon name="cassette-tape" size={16} tone={props.view === "recording" ? "foreground" : "muted"} />}
                  selected={props.view === "recording"}
                  testID="follow-tab-recording"
                  onPress={() => props.onViewChange("recording")}
                />
              )}
            </If>
            <PageTab
              label="下载"
              icon={<Icon name="download" size={16} tone={props.view === "downloads" ? "foreground" : "muted"} />}
              selected={props.view === "downloads"}
              disabled={!props.downloads}
              testID="follow-tab-downloads"
              onPress={() => props.onViewChange("downloads")}
            />
          </PageTabs>
        </PageHeader>
      </If>

      <If when={props.view === "anchors"}>
        <AnchorFollowPage
          api={props.follows}
          recording={props.recording}
          prefetch={props.prefetch}
          onOpenRoom={props.onOpenRoom}
          initialState={props.initialState}
          onBrowse={props.onBrowseLive}
        />
      </If>
      <If when={props.view === "video"}>{() => props.video?.()}</If>
      <If when={props.view === "downloads"}>{() => props.downloads?.(downloadPlaying.set)}</If>
      <If when={props.view === "iptv"}>{() => props.iptv(iptvPlaying.set)}</If>
      <If when={props.view === "recording" ? props.recording : undefined}>
        {(recording) => <RecordingsPage controller={recording()} onPlayingChange={recordingPlaying.set} />}
      </If>
    </View>
  );
}
