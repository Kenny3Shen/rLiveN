import { cleanup, computed, effect, keymap, signal, untracked, View } from "nsh";
import { BackHandler } from "nsh/mobile";
import { ImageTransition, type VideoImage } from "../ui/imageTransition";
import { createPageTransition } from "../ui/motion";
import { VideoArticlePage } from "./VideoArticlePage";
import { createVideoCatalog, VideoAuthorRoute, VideoCatalog, VideoFavoritesRoute } from "./VideoCatalog";
import { createVideoFavorites, VideoFavorites } from "./videoFavorites";
import { VideoShorts } from "./VideoShorts";
import type { VideoRoute } from "./routes";
import { VideoPlayback } from "./VideoPlayback";
import { isMobile } from "../shell/device";
import { loadBlockedVideoAuthors, videoAuthorBlockLoadFailed } from "./blockedVideoAuthors";
import { FeedbackToasts, useFeedback } from "../ui";

type VideoPageProps = {
  entry: VideoRoute | null;
  catalog?: ReturnType<typeof createVideoCatalog>;
  onExit?: () => void;
  onMobilePlayerChange?: (active: boolean) => void;
  onWindowFillChange: (filled: boolean) => void;
};

export function VideoPage(props: VideoPageProps) {
  return <FeedbackToasts><VideoRoutes {...props} /></FeedbackToasts>;
}

function VideoRoutes(props: VideoPageProps) {
  const favorites = createVideoFavorites();
  const stack = signal<VideoRoute[]>(props.entry ? [props.entry] : []);
  const active = computed(() => stack().at(-1));
  const catalog = props.catalog ?? createVideoCatalog();
  const notify = useFeedback("video-blocks-load");
  effect(() => untracked(() => { void loadBlockedVideoAuthors(); }));
  effect(() => notify(videoAuthorBlockLoadFailed() ? {
    kind: "error", text: "无法读取 UP 主屏蔽名单，暂时显示全部作品。", retry: () => void loadBlockedVideoAuthors(),
  } : null));

  const transition = ImageTransition();
  const navigation = isMobile ? createPageTransition() : undefined;
  let restoreFavoritesFocus = false;

  function open(target: VideoRoute, image?: VideoImage) {
    const current = active();
    if (target.kind === "shorts" && current?.kind === "ugc" && stack().at(-2)?.kind === "shorts"
      && current.id === target.id && current.partId === String(target.initial?.cid)) {
      back();
      return;
    }
    transition?.reset(image);
    if (!image) navigation?.play("forward");
    stack.update((routes) => [...routes, target]);
  }

  function back() {
    const routes = stack();
    if ((routes.length === 0 || (routes.length === 1 && routes[0] === props.entry)) && props.onExit) props.onExit();
    else {
      transition?.back();
      if (!transition?.returning()) navigation?.play("back");
      restoreFavoritesFocus = active()?.kind === "favorites";
      stack.set(routes.slice(0, -1));
    }
  }

  function home() {
    transition?.reset();
    catalog.closeSearch();
    stack.set([]);
  }

  function handlesBack() {
    const kind = active()?.kind;
    return kind === "favorites" || kind === "author" || kind === "acfun-article";
  }

  effect(() => {
    if (!handlesBack()) return;
    return keymap.bind("escape", back, { when: "notEditing", scope: isMobile ? "app" : "window" });
  });

  if (isMobile) {
    const nested = computed(() => Boolean(active()) || catalog.view() === "search" || Boolean(props.onExit));
    effect(() => {
      const hidden = nested();
      untracked(() => props.onMobilePlayerChange?.(hidden));
    });
    cleanup(() => props.onMobilePlayerChange?.(false));
  }

  effect(() => {
    if (!isMobile) return;
    if (!handlesBack()) return;
    return BackHandler.on("press", () => {
      if (active() === undefined) return false;
      back();
      return true;
    });
  });

  return (
    <View class="min-h-0 flex-1 bg-background" style={navigation?.style}>
      <VideoFavorites.Provider value={favorites}>
      <If when={!active()}><VideoCatalog catalog={catalog} onOpen={open} onBack={props.onExit ? back : undefined} restoreFavoritesFocus={restoreFavoritesFocus} /></If>
      <Each of={stack()}>
        {(route) => {
          const current = route();
          if (current.kind === "favorites") return <VideoFavoritesRoute active={active() === current} onBack={back} onOpen={open} />;
          if (current.kind === "search") {
            const search = createVideoCatalog(current);
            return <If when={active() === current}><VideoCatalog catalog={search} onOpen={open} onSearchBack={back} /></If>;
          }
          if (current.kind === "author") return <VideoAuthorRoute active={active() === current} mid={current.id} title={current.title} onBack={back} onOpen={open} />;
          if (current.kind === "acfun-article") {
            return <If when={active() === current}><VideoArticlePage id={current.id} onBack={back} /></If>;
          }
          if (current.kind === "shorts") {
            return <VideoShorts active={active() === current} route={current} onBack={back} onOpen={open} />;
          }
          return <VideoPlayback active={active() === current} route={{ kind: current.kind, id: current.id, partId: current.partId }} onBack={back} onHome={home} onOpen={open} onWindowFillChange={props.onWindowFillChange} />;
        }}
      </Each>
      </VideoFavorites.Provider>
    </View>
  );
}
