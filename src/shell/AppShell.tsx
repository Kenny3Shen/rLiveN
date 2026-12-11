import type { JSX } from "nsh";
import { signal, View } from "nsh";
import { currentWindow } from "nsh/desktop";
import type { FollowView } from "../follow/types";
import type { HistoryPageState } from "../history/historyModel";
import type { LiveRoomTarget } from "../live/types";
import {
  createHomeEntryControls,
  type HomeEntryControls,
} from "../settings/homeEntryPreference";
import { ShellTitleBar } from "./ShellTitleBar";
import { Sidebar } from "./Sidebar";
import type { ShellDestination } from "./navigation";

export function AppShell(props: {
  guardNavigation?: (navigate: () => void) => void;
  onOpeningRoom?: (target: LiveRoomTarget) => void;
  overlay?: (openRoom: (target: LiveRoomTarget) => void) => JSX.Element;
  history: (actions: {
    openLive: () => void;
    openRoom: (target: LiveRoomTarget) => void;
    state: () => HistoryPageState | null;
    rememberState: (state: HistoryPageState) => void;
  }) => JSX.Element;
  iptv: (actions: { onWindowFillChange: (filled: boolean) => void }) => JSX.Element;
  follow: (actions: {
    activeView: () => FollowView;
    selectView: (view: FollowView) => void;
    openIptv: () => void;
    openLive: () => void;
    openRoom: (target: LiveRoomTarget) => void;
    onWindowFillChange: (filled: boolean) => void;
  }) => JSX.Element;
  settings: (actions: {
    openHistory: () => void;
    onWindowFillChange: (filled: boolean) => void;
    homeEntry: HomeEntryControls;
  }) => JSX.Element;
  live: (
    target: () => LiveRoomTarget | null,
    openRoom: (target: LiveRoomTarget) => void,
    back: () => void,
    browse: () => void,
    onWindowFillChange: (filled: boolean) => void,
  ) => JSX.Element;
}) {
  const liveWindow = currentWindow();
  const destination = signal<ShellDestination>("live");
  const roomTarget = signal<LiveRoomTarget | null>(null);
  const followView = signal<FollowView>("anchors");
  const roomOrigin = signal<"live" | "history" | "follow">("live");
  const historyState = signal<HistoryPageState | null>(null);
  const playerWindowFilled = signal(false);
  const homeEntry = createHomeEntryControls();

  function nativeFullScreen() {
    return liveWindow.state()?.mode === "fullScreen";
  }

  function navigate(action: () => void) {
    if (props.guardNavigation) props.guardNavigation(action);
    else action();
  }

  function select(next: ShellDestination) {
    navigate(() => {
      playerWindowFilled.set(false);
      roomTarget.set(null);
      historyState.set(null);
      destination.set(next);
    });
  }

  function openRoom(target: LiveRoomTarget, origin: "live" | "history" | "follow") {
    const current = roomTarget();
    if (current && current.siteId === target.siteId && current.roomId === target.roomId) return;
    navigate(() => {
      props.onOpeningRoom?.(target);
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
      roomTarget.set(null);
      if (origin !== "history") historyState.set(null);
      destination.set(origin);
    });
  }

  return (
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
          />
        </If>
        <View testID={`${destination()}-route`} class="min-h-0 min-w-0 flex-1">
          <If when={destination() === "history"}>
            {props.history({
              openLive: () => select("live"),
              openRoom: (target) => openRoom(target, "history"),
              state: historyState,
              rememberState: historyState.set,
            })}
          </If>
          <If when={destination() === "iptv"}>
            {props.iptv({ onWindowFillChange: playerWindowFilled.set })}
          </If>
          <If when={destination() === "follow"}>
            {props.follow({
              activeView: followView,
              selectView: (view) => { if (view !== followView()) navigate(() => followView.set(view)); },
              openIptv: () => select("iptv"),
              openLive: () => select("live"),
              openRoom: (target) => openRoom(target, "follow"),
              onWindowFillChange: playerWindowFilled.set,
            })}
          </If>
          <If when={destination() === "settings"}>
            {props.settings({
              openHistory: () => select("history"),
              onWindowFillChange: playerWindowFilled.set,
              homeEntry,
            })}
          </If>
          <If when={destination() === "live"}>
            {props.live(
              roomTarget,
              (target) => openRoom(target, roomTarget() ? roomOrigin() : "live"),
              backFromRoom,
              () => select("live"),
              playerWindowFilled.set,
            )}
          </If>
        </View>
      </View>
      {props.overlay?.((target) => openRoom(target, "live"))}
    </View>
  );
}
