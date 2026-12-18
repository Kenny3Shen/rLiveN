import { computed, effect, keymap, signal, View } from "nsh";
import { ImageTransition, type VideoImage } from "../ui/imageTransition";
import { VideoArticlePage } from "./VideoArticlePage";
import { createVideoCatalog, VideoAuthorRoute, VideoCatalog } from "./VideoCatalog";
import { VideoShorts } from "./VideoShorts";
import type { VideoRoute } from "./routes";
import { VideoPlayback } from "./VideoPlayback";

export function VideoPage(props: {
  entry: VideoRoute | null;
  catalog?: ReturnType<typeof createVideoCatalog>;
  onExit?: () => void;
  onWindowFillChange: (filled: boolean) => void;
}) {
  const stack = signal<VideoRoute[]>(props.entry ? [props.entry] : []);
  const active = computed(() => stack().at(-1));
  const catalog = props.catalog ?? createVideoCatalog();

  const transition = ImageTransition();

  function open(target: VideoRoute, image?: VideoImage) {
    const current = active();
    if (target.kind === "shorts" && current?.kind === "ugc" && stack().at(-2)?.kind === "shorts"
      && current.id === target.id && current.partId === String(target.initial?.cid)) {
      back();
      return;
    }
    transition?.reset(image);
    stack.update((routes) => [...routes, target]);
  }

  function back() {
    const routes = stack();
    if ((routes.length === 0 || (routes.length === 1 && routes[0] === props.entry)) && props.onExit) props.onExit();
    else {
      transition?.back();
      stack.set(routes.slice(0, -1));
    }
  }

  function home() {
    transition?.reset();
    catalog.closeSearch();
    stack.set([]);
  }

  effect(() => {
    const current = active();
    if (!current || (current.kind !== "author" && current.kind !== "acfun-article")) return;
    return keymap.bind("escape", back, { when: "notEditing", scope: "window" });
  });

  return (
    <View class="min-h-0 flex-1 bg-background">
      <If when={!active()}><VideoCatalog catalog={catalog} onOpen={open} onBack={props.onExit ? back : undefined} /></If>
      <Each of={stack()}>
        {(route) => {
          const current = route();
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
    </View>
  );
}
