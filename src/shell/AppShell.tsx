import type { JSX } from "nsh";
import { signal, View } from "nsh";
import { currentWindow } from "nsh/desktop";
import type { FollowView } from "../follow/types";
import type { HistoryPageState } from "../history/historyModel";
import type { LiveRoomTarget } from "../live/types";
import { createRoomTransition, RoomReturnImage, RoomTransition, type RoomImage } from "../live/roomTransition";
import {
  createHomeEntryControls,
  type HomeEntryControls,
} from "../settings/homeEntryPreference";
import { createEntrance } from "../ui/motion";
import type { VideoRoute } from "../video/routes";
import { ShellTitleBar } from "./ShellTitleBar";
import { Sidebar } from "./Sidebar";
import type { ShellDestination } from "./navigation";

function RouteEnter(props: { children?: JSX.Element }) {
  const entrance = createEntrance("fade");
  return (
    <View style={entrance} class="min-h-0 min-w-0 flex-1 flex-col">
      {props.children}
    </View>
  );
}

export function AppShell(props: {
  guardNavigation?: (navigate: () => void) => void;
  onOpenIptv?: () => void;
  onOpeningRoom?: (target: LiveRoomTarget) => void;
  overlay?: (openRoom: (target: LiveRoomTarget) => void) => JSX.Element;
  history: (actions: {
    openLive: () => void;
    openRoom: (target: LiveRoomTarget, image?: RoomImage) => void;
    openVideo: (target: VideoRoute) => void;
    openVideoBrowse: () => void;
    state: () => HistoryPageState | null;
    rememberState: (state: HistoryPageState) => void;
  }) => JSX.Element;
  iptv: (actions: { onWindowFillChange: (filled: boolean) => void }) => JSX.Element;
  follow: (actions: {
    activeView: () => FollowView;
    selectView: (view: FollowView) => void;
    openIptv: () => void;
    openLive: () => void;
    openRoom: (target: LiveRoomTarget, image?: RoomImage) => void;
    openVideo: (target: VideoRoute) => void;
    openVideoBrowse: () => void;
    onWindowFillChange: (filled: boolean) => void;
  }) => JSX.Element;
  video?: (actions: {
    entry: () => VideoRoute | null;
    hasBack: () => boolean;
    back: () => void;
    onWindowFillChange: (filled: boolean) => void;
  }) => JSX.Element;
  multiRoom?: (actions: { onWindowFillChange: (filled: boolean) => void }) => JSX.Element;
  settings: (actions: {
    openHistory: () => void;
    onWindowFillChange: (filled: boolean) => void;
    homeEntry: HomeEntryControls;
  }) => JSX.Element;
  live: (
    target: () => LiveRoomTarget | null,
    openRoom: (target: LiveRoomTarget, image?: RoomImage) => void,
    back: () => void,
    browse: () => void,
    onWindowFillChange: (filled: boolean) => void,
  ) => JSX.Element;
}) {
  const liveWindow = currentWindow();
  const destination = signal<ShellDestination>("live");
  const roomTarget = signal<LiveRoomTarget | null>(null);
  const transition = createRoomTransition();
  const followView = signal<FollowView>("anchors");
  const roomOrigin = signal<"live" | "history" | "follow">("live");
  const historyState = signal<HistoryPageState | null>(null);
  const videoEntry = signal<VideoRoute | null>(null);
  const videoOrigin = signal<"history" | "follow" | "video">("video");
  const playerWindowFilled = signal(false);
  const homeEntry = createHomeEntryControls(Boolean(props.video));

  function nativeFullScreen() {
    return liveWindow.state()?.mode === "fullScreen";
  }

  function navigate(action: () => void) {
    if (props.guardNavigation) props.guardNavigation(action);
    else action();
  }

  function select(next: ShellDestination) {
    navigate(() => {
      if (next === "iptv") props.onOpenIptv?.();
      transition.reset();
      playerWindowFilled.set(false);
      roomTarget.set(null);
      historyState.set(null);
      videoEntry.set(null);
      videoOrigin.set("video");
      destination.set(next);
    });
  }

  function openRoom(target: LiveRoomTarget, origin: "live" | "history" | "follow", image?: RoomImage) {
    const current = roomTarget();
    if (current && current.siteId === target.siteId && current.roomId === target.roomId) return;
    navigate(() => {
      props.onOpeningRoom?.(target);
      transition.reset(image);
      playerWindowFilled.set(false);
      if (origin !== "history") historyState.set(null);
      roomOrigin.set(origin);
      roomTarget.set(target);
      destination.set("live");
    });
  }

  function backFromRoom() {
    navigate(() => {
      playerWindowFilled.set(false);
      const origin = roomOrigin();
      transition.back();
      roomTarget.set(null);
      if (origin !== "history") historyState.set(null);
      destination.set(origin);
    });
  }

  function openVideo(entry: VideoRoute | null, origin: "history" | "follow") {
    if (!props.video) return;
    navigate(() => {
      transition.reset();
      playerWindowFilled.set(false);
      videoEntry.set(entry);
      videoOrigin.set(origin);
      destination.set("video");
    });
  }

  function backFromVideo() {
    navigate(() => {
      playerWindowFilled.set(false);
      destination.set(videoOrigin());
      videoEntry.set(null);
    });
  }

  return (
    <RoomTransition.Provider value={transition}>
    <View class="flex-1 bg-background">
      <If when={!nativeFullScreen()}>
        <ShellTitleBar />
      </If>
      <View testID="shell-workspace" class="min-h-0 flex-1 flex-row">
        <If when={!nativeFullScreen() && !playerWindowFilled()}>
          <Sidebar
            destination={destination()}
            onSelect={select}
            homeEntry={homeEntry}
            multiRoomAvailable={Boolean(props.multiRoom)}
          />
        </If>
        <View testID={`${destination()}-route`} class="min-h-0 min-w-0 flex-1">
          <If when={destination() === "history"}>
            <RouteEnter>
              {props.history({
                openLive: () => select("live"),
                openRoom: (target, image) => openRoom(target, "history", image),
                openVideo: (target) => openVideo(target, "history"),
                openVideoBrowse: () => openVideo(null, "history"),
                state: historyState,
                rememberState: historyState.set,
              })}
            </RouteEnter>
          </If>
          <If when={destination() === "iptv"}>
            <RouteEnter>
              {props.iptv({ onWindowFillChange: playerWindowFilled.set })}
            </RouteEnter>
          </If>
          <If when={destination() === "follow"}>
            <RouteEnter>
              {props.follow({
                activeView: followView,
                selectView: (view) => { if (view !== followView()) navigate(() => followView.set(view)); },
                openIptv: () => select("iptv"),
                openLive: () => select("live"),
                openRoom: (target, image) => openRoom(target, "follow", image),
                openVideo: (target) => openVideo(target, "follow"),
                openVideoBrowse: () => openVideo(null, "follow"),
                onWindowFillChange: playerWindowFilled.set,
              })}
            </RouteEnter>
          </If>
          <If when={destination() === "video"}>
            <RouteEnter>
              {props.video?.({ entry: videoEntry, hasBack: () => videoOrigin() !== "video", back: backFromVideo, onWindowFillChange: playerWindowFilled.set })}
            </RouteEnter>
          </If>
          <If when={destination() === "multi-room"}>
            <RouteEnter>
              {props.multiRoom?.({ onWindowFillChange: playerWindowFilled.set })}
            </RouteEnter>
          </If>
          <If when={destination() === "settings"}>
            <RouteEnter>
              {props.settings({
                openHistory: () => select("history"),
                onWindowFillChange: playerWindowFilled.set,
                homeEntry,
              })}
            </RouteEnter>
          </If>
          <If when={destination() === "live"}>
            <RouteEnter>
              {props.live(
                roomTarget,
                (target, image) => openRoom(target, roomTarget() ? roomOrigin() : "live", image),
                backFromRoom,
                () => select("live"),
                playerWindowFilled.set,
              )}
            </RouteEnter>
          </If>
        </View>
      </View>
      <RoomReturnImage />
      {props.overlay?.((target) => openRoom(target, "live"))}
    </View>
    </RoomTransition.Provider>
  );
}
