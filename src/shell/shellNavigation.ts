import { batch, computed, signal } from "nsh";
import type { AnchorFollowPageState, FollowView } from "../follow/types";
import type { HistoryPageState } from "../history/historyModel";
import type { RoomImage } from "../live/roomTransition";
import type { LiveRoomTarget } from "../live/types";
import type { createImageTransition, VideoImage } from "../ui/imageTransition";
import type { VideoRoute } from "../video/routes";
import type { ShellDestination } from "./navigation";

type ListOrigin = "history" | "follow";
type ShellRoute =
  | { kind: "page"; destination: ShellDestination }
  | { kind: "room"; target: LiveRoomTarget; origin: "live" | ListOrigin }
  | { kind: "video"; entry: VideoRoute | null; origin: ListOrigin };

export type ShellNavigationOptions = {
  guardNavigation?: (navigate: () => void) => void;
  onOpenIptv?: () => void;
  onOpeningRoom?: (target: LiveRoomTarget) => void;
  activeRecordingCount?: () => number;
  activeDownloadCount?: () => number;
};

export function createShellNavigation(
  options: ShellNavigationOptions,
  transition: Pick<ReturnType<typeof createImageTransition>, "reset" | "back">,
) {
  const route = signal<ShellRoute>({ kind: "page", destination: "live" });
  const destination = computed(() => {
    const current = route();
    if (current.kind === "page") return current.destination;
    return current.kind === "room" ? "live" : "video";
  });
  const roomTarget = computed(() => {
    const current = route();
    return current.kind === "room" ? current.target : null;
  });
  const videoEntry = computed(() => {
    const current = route();
    return current.kind === "video" ? current.entry : null;
  });
  const followView = signal<FollowView>("anchors");
  const historyState = signal<HistoryPageState | null>(null);
  const playerWindowFilled = signal(false);
  const mobilePagePlayerActive = signal(false);
  let historyOrigin: "follow" | "settings" = "settings";
  let followState: AnchorFollowPageState | null = null;

  function navigate(action: () => void) {
    const update = () => batch(action);
    if (options.guardNavigation) options.guardNavigation(update);
    else update();
  }

  function selectFollowViewForActiveTasks() {
    const recordings = options.activeRecordingCount?.() ?? 0;
    const downloads = options.activeDownloadCount?.() ?? 0;
    const current = followView();
    const currentActive = (current === "recording" && recordings > 0) || (current === "downloads" && downloads > 0);
    if (currentActive) return;
    if (recordings > 0 && downloads === 0) followView.set("recording");
    else if (downloads > 0 && recordings === 0) followView.set("downloads");
  }

  function select(next: ShellDestination) {
    const enteringFollow = next === "follow" && destination() !== "follow";
    navigate(() => {
      if (next === "history") historyOrigin = destination() === "follow" ? "follow" : "settings";
      if (next === "iptv") options.onOpenIptv?.();
      transition.reset();
      playerWindowFilled.set(false);
      mobilePagePlayerActive.set(false);
      historyState.set(null);
      followState = null;
      if (enteringFollow) selectFollowViewForActiveTasks();
      route.set({ kind: "page", destination: next });
    });
  }

  function selectFollowView(view: FollowView) {
    if (view === followView()) return;
    navigate(() => {
      followState = null;
      followView.set(view);
    });
  }

  function takeFollowState() {
    const state = followState;
    followState = null;
    return state;
  }

  function openRoom(
    target: LiveRoomTarget,
    origin: "live" | ListOrigin,
    image?: RoomImage,
    state?: AnchorFollowPageState,
  ) {
    const current = roomTarget();
    if (current?.siteId === target.siteId && current.roomId === target.roomId) return;
    navigate(() => {
      options.onOpeningRoom?.(target);
      transition.reset(image?.room.siteId === target.siteId && image.room.roomId === target.roomId ? image : undefined);
      playerWindowFilled.set(false);
      if (origin !== "history") historyState.set(null);
      if (origin !== "follow") followState = null;
      else if (state) followState = state;
      route.set({ kind: "room", target, origin });
    });
  }

  function openFromLive(target: LiveRoomTarget, image?: RoomImage) {
    const current = route();
    openRoom(target, current.kind === "room" ? current.origin : "live", image);
  }

  function openVideo(entry: VideoRoute | null, origin: ListOrigin, image?: VideoImage) {
    navigate(() => {
      transition.reset(image);
      playerWindowFilled.set(false);
      route.set({ kind: "video", entry, origin });
    });
  }

  function backToOrigin() {
    const current = route();
    if (current.kind === "page") return;
    navigate(() => {
      transition.back();
      playerWindowFilled.set(false);
      if (current.kind === "video") mobilePagePlayerActive.set(false);
      route.set({ kind: "page", destination: current.origin });
    });
  }

  return {
    destination, roomTarget, videoEntry,
    hasVideoBack: () => route().kind === "video",
    followView: () => followView(),
    historyState: () => historyState(),
    rememberHistoryState: historyState.set,
    playerWindowFilled: () => playerWindowFilled(),
    mobilePagePlayerActive: () => mobilePagePlayerActive(),
    onWindowFillChange: playerWindowFilled.set,
    onMobilePlayerChange: mobilePagePlayerActive.set,
    select, selectFollowView, takeFollowState, openRoom, openFromLive, openVideo, backToOrigin,
    backFromHistory: () => select(historyOrigin),
  };
}
