import type { JSX } from "nsh";
import { batch, computed, effect, keyboardFrame, keymap, safeArea, signal, View } from "nsh";
import { currentWindow } from "nsh/desktop";
import { BackHandler, Icon as TabBarIcon, TabBar } from "nsh/mobile";
import type { AnchorFollowPageState, FollowView } from "../follow/types";
import type { HistoryPageState } from "../history/historyModel";
import type { LiveRoomTarget } from "../live/types";
import type { RoomImage } from "../live/roomTransition";
import { createImageTransition, ReturnImage, ImageTransition, type VideoImage } from "../ui/imageTransition";
import {
  createHomeEntryControls,
  type HomeEntryControls,
} from "../settings/homeEntryPreference";
import { createEntrance } from "../ui/motion";
import type { VideoRoute } from "../video/routes";
import { ShellTitleBar } from "./ShellTitleBar";
import { Sidebar } from "./Sidebar";
import type { ShellDestination } from "./navigation";
import { isMobile } from "./device";
import { mobileFullscreenActive } from "../player/fullscreen";
import type { StartupRead } from "../settings/startupPreferences";
import { mobileTabIcons, visibleMobileTabs } from "./mobileTabs";

function RouteEnter(props: { children?: JSX.Element }) {
  const entrance = createEntrance("fade");
  return (
    <View style={entrance} class="min-h-0 min-w-0 flex-1 flex-col">
      {props.children}
    </View>
  );
}

export function AppShell(props: {
  startup?: StartupRead;
  guardNavigation?: (navigate: () => void) => void;
  onOpenIptv?: () => void;
  onOpeningRoom?: (target: LiveRoomTarget) => void;
  overlay?: (openRoom: (target: LiveRoomTarget) => void) => JSX.Element;
  history: (actions: {
    back?: () => void;
    openLive: () => void;
    openRoom: (target: LiveRoomTarget, image?: RoomImage) => void;
    openVideo: (target: VideoRoute, image?: VideoImage) => void;
    openVideoBrowse: () => void;
    state: () => HistoryPageState | null;
    rememberState: (state: HistoryPageState) => void;
  }) => JSX.Element;
  iptv: (actions: {
    onWindowFillChange: (filled: boolean) => void;
    onMobilePlayerChange?: (active: boolean) => void;
  }) => JSX.Element;
  follow: (actions: {
    onMobilePlayerChange?: (active: boolean) => void;
    activeView: () => FollowView;
    selectView: (view: FollowView) => void;
    openHistory: () => void;
    openIptv: () => void;
    openLive: () => void;
    openRoom: (
      target: LiveRoomTarget,
      image?: RoomImage,
      state?: AnchorFollowPageState,
    ) => void;
    initialState: () => AnchorFollowPageState | null;
    openVideo: (target: VideoRoute) => void;
    openVideoBrowse: () => void;
    onWindowFillChange: (filled: boolean) => void;
  }) => JSX.Element;
  video?: (actions: {
    onMobilePlayerChange?: (active: boolean) => void;
    entry: () => VideoRoute | null;
    hasBack: () => boolean;
    back: () => void;
    onWindowFillChange: (filled: boolean) => void;
  }) => JSX.Element;
  multiRoom?: (actions: { onWindowFillChange: (filled: boolean) => void }) => JSX.Element;
  settings: (actions: {
    onMobilePlayerChange?: (active: boolean) => void;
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
  const transition = createImageTransition();
  const followView = signal<FollowView>("anchors");
  const roomOrigin = signal<"live" | "history" | "follow">("live");
  const historyState = signal<HistoryPageState | null>(null);
  let followState: AnchorFollowPageState | null = null;
  const videoEntry = signal<VideoRoute | null>(null);
  const videoOrigin = signal<"history" | "follow" | "video">("video");
  const playerWindowFilled = signal(false);
  const mobilePagePlayerActive = signal(false);
  const homeEntry = createHomeEntryControls(Boolean(props.video), props.startup);
  const tabs = computed(() => visibleMobileTabs(homeEntry.video?.visible() ?? false, homeEntry.iptv.visible()));
  const mobileSelectedIndex = computed(() => {
    const index = tabs().findIndex((tab) => tab.destination === destination());
    return index < 0 ? tabs().length : index;
  });
  const showMobileTabs = computed(() => isMobile && !nativeFullScreen() && !mobileFullscreenActive() && !playerWindowFilled() &&
    !roomTarget() && !mobilePagePlayerActive() && destination() !== "history" && keyboardFrame().height === 0);

  let historyOrigin: "follow" | "settings" = "settings";
  function backFromHistory() {
    select(historyOrigin);
  }

  if (isMobile) {
    effect(() => {
      if (destination() !== "history") return;
      const stopEscape = keymap.bind("escape", backFromHistory, { scope: "app" });
      const stopBack = BackHandler.on("press", () => {
        backFromHistory();
        return true;
      });
      return () => { stopEscape(); stopBack(); };
    });
  }

  function nativeFullScreen() {
    return liveWindow.state()?.mode === "fullScreen";
  }

  function navigate(action: () => void) {
    const update = () => batch(action);
    if (props.guardNavigation) props.guardNavigation(update);
    else update();
  }

  function select(next: ShellDestination) {
    navigate(() => {
      if (isMobile && next === "history") historyOrigin = destination() === "follow" ? "follow" : "settings";
      if (next === "iptv") props.onOpenIptv?.();
      transition.reset();
      playerWindowFilled.set(false);
      mobilePagePlayerActive.set(false);
      roomTarget.set(null);
      historyState.set(null);
      followState = null;
      videoEntry.set(null);
      videoOrigin.set("video");
      destination.set(next);
    });
  }

  function openRoom(
    target: LiveRoomTarget,
    origin: "live" | "history" | "follow",
    image?: RoomImage,
    state?: AnchorFollowPageState,
  ) {
    const current = roomTarget();
    if (current && current.siteId === target.siteId && current.roomId === target.roomId) return;
    navigate(() => {
      props.onOpeningRoom?.(target);
      transition.reset(image?.room.siteId === target.siteId && image.room.roomId === target.roomId ? image : undefined);
      playerWindowFilled.set(false);
      if (origin !== "history") historyState.set(null);
      if (origin === "follow" && state) followState = state;
      else if (origin !== "follow") followState = null;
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

  function openVideo(entry: VideoRoute | null, origin: "history" | "follow", image?: VideoImage) {
    if (!props.video) return;
    navigate(() => {
      transition.reset(image);
      playerWindowFilled.set(false);
      videoEntry.set(entry);
      videoOrigin.set(origin);
      destination.set("video");
    });
  }

  function backFromVideo() {
    navigate(() => {
      transition.back();
      mobilePagePlayerActive.set(false);
      playerWindowFilled.set(false);
      destination.set(videoOrigin());
      videoEntry.set(null);
    });
  }

  return (
    <ImageTransition.Provider value={transition}>
    <View class={`flex-1 ${mobileFullscreenActive() ? "bg-media-stage" : "bg-background"}`}>
      <If when={!isMobile && !nativeFullScreen()}>
        <ShellTitleBar />
      </If>
      <View
        testID="shell-workspace"
        class={`min-h-0 flex-1 ${isMobile ? "flex-col" : "flex-row"}`}
        style={isMobile ? (mobileFullscreenActive() ? {
          paddingTop: 0,
          paddingLeft: 0,
          paddingRight: 0,
          paddingBottom: keyboardFrame().height,
        } : {
          paddingTop: safeArea().top,
          paddingLeft: safeArea().left,
          paddingRight: safeArea().right,
          paddingBottom: showMobileTabs() ? 0 : Math.max(safeArea().bottom, keyboardFrame().height),
        }) : undefined}
      >
        <If when={!isMobile && !nativeFullScreen() && !playerWindowFilled()}>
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
                back: isMobile ? backFromHistory : undefined,
                openLive: () => select("live"),
                openRoom: (target, image) => openRoom(target, "history", image),
                openVideo: (target, image) => openVideo(target, "history", image),
                openVideoBrowse: () => openVideo(null, "history"),
                state: historyState,
                rememberState: historyState.set,
              })}
            </RouteEnter>
          </If>
          <If when={destination() === "iptv"}>
            <RouteEnter>
              {props.iptv({
                onWindowFillChange: playerWindowFilled.set,
                onMobilePlayerChange: mobilePagePlayerActive.set,
              })}
            </RouteEnter>
          </If>
          <If when={destination() === "follow"}>
            <RouteEnter>
              {props.follow({
                onMobilePlayerChange: isMobile ? mobilePagePlayerActive.set : undefined,
                activeView: followView,
                selectView: (view) => {
                  if (view !== followView()) navigate(() => {
                    followState = null;
                    followView.set(view);
                  });
                },
                openIptv: () => select("iptv"),
                openHistory: () => select("history"),
                openLive: () => select("live"),
                openRoom: (target, image, state) => openRoom(target, "follow", image, state),
                initialState: () => {
                  const state = followState;
                  followState = null;
                  return state;
                },
                openVideo: (target) => openVideo(target, "follow"),
                openVideoBrowse: () => openVideo(null, "follow"),
                onWindowFillChange: playerWindowFilled.set,
              })}
            </RouteEnter>
          </If>
          <If when={destination() === "video"}>
            <RouteEnter>
              {props.video?.({
                onMobilePlayerChange: isMobile ? mobilePagePlayerActive.set : undefined,
                entry: videoEntry,
                hasBack: () => videoOrigin() !== "video",
                back: backFromVideo,
                onWindowFillChange: playerWindowFilled.set,
              })}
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
                onMobilePlayerChange: isMobile ? mobilePagePlayerActive.set : undefined,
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
        <If when={showMobileTabs()}>
          <TabBar
            testID="mobile-tabs"
            class="shrink-0 bg-card"
            items={tabs().map((tab) => ({
              title: tab.title,
              icon: <TabBarIcon svg={mobileTabIcons[tab.icon]} />,
            }))}
            selectedIndex={mobileSelectedIndex()}
            onChange={({ index }) => {
              const tab = tabs()[index];
              if (tab) select(tab.destination);
            }}
          />
        </If>
      </View>
      <ReturnImage />
      {props.overlay?.((target) => openRoom(target, "live"))}
    </View>
    </ImageTransition.Provider>
  );
}
