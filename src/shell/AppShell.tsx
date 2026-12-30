import type { JSX } from "nsh";
import { computed, effect, keyboardFrame, keymap, safeArea, View } from "nsh";
import { currentWindow } from "nsh/desktop";
import { BackHandler, Icon as TabBarIcon, TabBar } from "nsh/mobile";
import type { AnchorFollowPageState, FollowView } from "../follow/types";
import type { HistoryPageState } from "../history/historyModel";
import type { LiveRoomTarget } from "../live/types";
import type { RoomImage } from "../live/roomTransition";
import { createImageTransition, ReturnImage, ImageTransition, type VideoImage } from "../ui/imageTransition";
import { indicatorCountLabel } from "../ui/IndicatorBadge";
import {
  createHomeEntryControls,
  type HomeEntryControls,
} from "../settings/homeEntryPreference";
import { hasWindowBackdrop } from "../settings/windowBackdrop";
import { createEntrance } from "../ui/motion";
import type { VideoRoute } from "../video/routes";
import type { VideoFavoriteView } from "../video/videoFavorites";
import { ShellTitleBar } from "./ShellTitleBar";
import { Sidebar } from "./Sidebar";
import { createShellNavigation, type ShellNavigationOptions } from "./shellNavigation";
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

export function AppShell(props: ShellNavigationOptions & {
  startup?: StartupRead;
  updateAvailable?: boolean;
  expiredCookieDescription?: string;
  onOpenUpdate?: () => void;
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
    favoriteView: () => VideoFavoriteView | undefined;
    openVideo: (target: VideoRoute, image?: VideoImage, view?: VideoFavoriteView) => void;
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
  const transition = createImageTransition();
  const navigation = createShellNavigation(props, transition);
  const { destination, roomTarget, select, backFromHistory, onWindowFillChange, onMobilePlayerChange } = navigation;
  const activeTaskCount = () => (props.activeRecordingCount?.() ?? 0) + (props.activeDownloadCount?.() ?? 0);
  const followBadge = () => {
    const count = activeTaskCount();
    return count > 0 ? indicatorCountLabel(count) : undefined;
  };
  const settingsDescription = computed(() =>
    [props.updateAvailable ? "发现新版本" : undefined, props.expiredCookieDescription].filter(Boolean).join("；") || undefined,
  );
  const homeEntry = createHomeEntryControls(Boolean(props.video), props.startup);
  const tabs = computed(() => visibleMobileTabs(homeEntry.video?.visible() ?? false, homeEntry.iptv.visible()));
  const mobileSelectedIndex = computed(() => {
    const index = tabs().findIndex((tab) => tab.destination === destination());
    return index < 0 ? tabs().length : index;
  });
  const showMobileTabs = computed(() => isMobile && !nativeFullScreen() && !mobileFullscreenActive() && !navigation.playerWindowFilled() &&
    !roomTarget() && !navigation.mobilePagePlayerActive() && destination() !== "history" && keyboardFrame().height === 0);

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

  function openVideo(entry: VideoRoute | null, origin: "history" | "follow", image?: VideoImage, view?: VideoFavoriteView) {
    if (props.video) navigation.openVideo(entry, origin, image, view);
  }

  return (
    <ImageTransition.Provider value={transition}>
    <View class={`flex-1 ${mobileFullscreenActive() ? "bg-media-stage" : hasWindowBackdrop() ? "bg-background/20" : "bg-background"}`}>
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
        <If when={!isMobile && !nativeFullScreen() && !navigation.playerWindowFilled()}>
          <Sidebar
            destination={destination()}
            onSelect={select}
            homeEntry={homeEntry}
            multiRoomAvailable={Boolean(props.multiRoom)}
            updateAvailable={props.updateAvailable}
            settingsDescription={settingsDescription()}
            recordingActiveCount={props.activeRecordingCount}
            downloadActiveCount={props.activeDownloadCount}
            onOpenUpdate={props.onOpenUpdate}
          />
        </If>
        <View testID={`${destination()}-route`} class="min-h-0 min-w-0 flex-1">
          <If when={destination() === "history"}>
            <RouteEnter>
              {props.history({
                back: isMobile ? backFromHistory : undefined,
                openLive: () => select("live"),
                openRoom: (target, image) => navigation.openRoom(target, "history", image),
                openVideo: (target, image) => openVideo(target, "history", image),
                openVideoBrowse: () => openVideo(null, "history"),
                state: navigation.historyState,
                rememberState: navigation.rememberHistoryState,
              })}
            </RouteEnter>
          </If>
          <If when={destination() === "iptv"}>
            <RouteEnter>
              {props.iptv({
                onWindowFillChange,
                onMobilePlayerChange,
              })}
            </RouteEnter>
          </If>
          <If when={destination() === "follow"}>
            <RouteEnter>
              {props.follow({
                onMobilePlayerChange: isMobile ? onMobilePlayerChange : undefined,
                activeView: navigation.followView,
                selectView: navigation.selectFollowView,
                openIptv: () => select("iptv"),
                openHistory: () => select("history"),
                openLive: () => select("live"),
                openRoom: (target, image, state) => navigation.openRoom(target, "follow", image, state),
                initialState: navigation.takeFollowState,
                favoriteView: navigation.favoriteView,
                openVideo: (target, image, view) => openVideo(target, "follow", image, view),
                openVideoBrowse: () => openVideo(null, "follow"),
                onWindowFillChange,
              })}
            </RouteEnter>
          </If>
          <If when={destination() === "video"}>
            <RouteEnter>
              {props.video?.({
                onMobilePlayerChange: isMobile ? onMobilePlayerChange : undefined,
                entry: navigation.videoEntry,
                hasBack: navigation.hasVideoBack,
                back: navigation.backToOrigin,
                onWindowFillChange,
              })}
            </RouteEnter>
          </If>
          <If when={destination() === "multi-room"}>
            <RouteEnter>
              {props.multiRoom?.({ onWindowFillChange })}
            </RouteEnter>
          </If>
          <If when={destination() === "settings"}>
            <RouteEnter>
              {props.settings({
                onMobilePlayerChange: isMobile ? onMobilePlayerChange : undefined,
                openHistory: () => select("history"),
                onWindowFillChange,
                homeEntry,
              })}
            </RouteEnter>
          </If>
          <If when={destination() === "live"}>
            <RouteEnter>
              {props.live(
                roomTarget,
                navigation.openFromLive,
                navigation.backToOrigin,
                () => select("live"),
                onWindowFillChange,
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
              badge: tab.destination === "follow"
                ? followBadge()
                : tab.destination === "settings" && settingsDescription()
                  ? ""
                  : undefined,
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
      {props.overlay?.((target) => navigation.openRoom(target, "live"))}
    </View>
    </ImageTransition.Provider>
  );
}
