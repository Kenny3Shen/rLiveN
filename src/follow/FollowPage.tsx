import type { JSX } from "nsh";
import { signal, View } from "nsh";
import type { LiveRoomPrefetch } from "../live/liveRoomPrefetch";
import type { RoomImage } from "../live/roomTransition";
import type { LiveRoomTarget } from "../live/types";
import { RecordingsPage } from "../recording/RecordingsPage";
import type { RecordingController } from "../recording/recordingController";
import { Downloads } from "../downloads";
import { Icon, indicatorCountLabel, PageHeader, PageTab, PageTabs } from "../ui";
import { createHorizontalSwipe } from "../ui/horizontalSwipe";
import { createTabTransition } from "../ui/motion";
import { AnchorFollowPage } from "./AnchorFollowPage";
import type { AnchorFollowApi, AnchorFollowPageState, FollowView } from "./types";
import { isMobile } from "../shell/device";

export function FollowPage(props: {
  onMobilePlayerChange?: (active: boolean) => void;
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
  onOpenHistory?: () => void;
  iptv: (onPlayingChange: (playing: boolean) => void) => JSX.Element;
  video?: () => JSX.Element;
  downloads?: (onPlayingChange: (playing: boolean) => void) => JSX.Element;
}) {
  const iptvPlaying = signal(false);
  const recordingPlaying = signal(false);
  const downloadPlaying = signal(false);
  const downloads = Downloads();
  const recordingActiveCount = () => props.recording?.active().length ?? 0;
  const downloadActiveCount = () => downloads?.activeCount() ?? 0;
  const mobileViews = (): readonly FollowView[] => [
    "anchors",
    "iptv",
    ...(props.recording ? ["recording" as const] : []),
    ...(props.downloads ? ["downloads" as const] : []),
  ];
  const tabSwipe = createHorizontalSwipe({
    enabled: () => isMobile && !iptvPlaying() && !recordingPlaying() && !downloadPlaying(),
    count: () => mobileViews().length,
    index: () => mobileViews().indexOf(props.view),
    onIndexChange: (index) => {
      const target = mobileViews()[index];
      if (target && target !== props.view) props.onViewChange(target);
    },
  });
  const tabTransition = createTabTransition(() => props.view);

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
            <If when={!isMobile && props.video !== undefined}>
              <PageTab
                label="视频"
                icon={<Icon name="video" size={16} tone={props.view === "video" ? "foreground" : "muted"} />}
                selected={props.view === "video"}
                testID="follow-tab-video"
                onPress={() => props.onViewChange("video")}
              />
            </If>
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
                  label="录制"
                  badge={recordingActiveCount() > 0 ? indicatorCountLabel(recordingActiveCount()) : undefined}
                  accessibilityDescription={recordingActiveCount() > 0 ? `${recordingActiveCount()} 个进行中的录制任务` : undefined}
                  icon={<Icon name="cassette-tape" size={16} tone={props.view === "recording" ? "foreground" : "muted"} />}
                  selected={props.view === "recording"}
                  testID="follow-tab-recording"
                  onPress={() => props.onViewChange("recording")}
                />
              )}
            </If>
            <If when={props.downloads !== undefined}>
              <PageTab
                label="下载"
                badge={downloadActiveCount() > 0 ? indicatorCountLabel(downloadActiveCount()) : undefined}
                accessibilityDescription={downloadActiveCount() > 0 ? `${downloadActiveCount()} 个进行中的下载任务` : undefined}
                icon={<Icon name="download" size={16} tone={props.view === "downloads" ? "foreground" : "muted"} />}
                selected={props.view === "downloads"}
                testID="follow-tab-downloads"
                onPress={() => props.onViewChange("downloads")}
              />
            </If>
          </PageTabs>
        </PageHeader>
      </If>

      <View {...tabSwipe} panActivation={tabSwipe.panActivation} style={tabTransition} class="min-h-0 flex-1 flex-col">
        <If when={props.view === "anchors"}>
          <AnchorFollowPage
            api={props.follows}
            recording={props.recording}
            prefetch={props.prefetch}
            onOpenRoom={props.onOpenRoom}
            initialState={props.initialState}
            onBrowse={props.onBrowseLive}
            onOpenHistory={props.onOpenHistory}
          />
        </If>
        <If when={!isMobile && props.view === "video"}>{() => props.video?.()}</If>
        <If when={props.view === "downloads"}>{() => props.downloads?.((active) => {
          downloadPlaying.set(active);
          props.onMobilePlayerChange?.(active);
        })}</If>
        <If when={props.view === "iptv"}>{() => props.iptv((active) => {
          iptvPlaying.set(active);
          props.onMobilePlayerChange?.(active);
        })}</If>
        <If when={props.view === "recording" ? props.recording : undefined}>
          {(recording) => <RecordingsPage controller={recording()} onPlayingChange={(active) => {
            recordingPlaying.set(active);
            props.onMobilePlayerChange?.(active);
          }} />}
        </If>
      </View>
    </View>
  );
}
