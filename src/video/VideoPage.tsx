import { cleanup, computed, effect, keymap, resource, signal, View } from "nsh";
import { Video as NativeVideo, type VideoCard } from "rlive-native";
import { Button, EmptyState, IconButton, LoadingIndicator } from "../ui";
import { VideoArticlePage } from "./VideoArticlePage";
import { createVideoCatalog, VideoAuthorRoute, VideoCatalog, videoErrorText } from "./VideoCatalog";
import type { VideoRoute } from "./routes";
import { VideoPlayback } from "./VideoPlayback";

export function VideoPage(props: {
  catalog?: ReturnType<typeof createVideoCatalog>;
  entry: VideoRoute | null;
  onExit?: () => void;
  onWindowFillChange: (filled: boolean) => void;
}) {
  const stack = signal<VideoRoute[]>(props.entry ? [props.entry] : []);
  const active = computed(() => stack().at(-1));
  const catalog = props.catalog ?? createVideoCatalog();

  function open(target: VideoRoute) {
    stack.update((current) => [...current, target]);
  }

  function back() {
    const routes = stack();
    if ((routes.length === 0 || (routes.length === 1 && routes[0] === props.entry)) && props.onExit) props.onExit();
    else stack.set(routes.slice(0, -1));
  }

  function home() {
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
            return <VideoShorts active={active() === current} seed={current.id} onBack={back} onHome={home} onOpen={open} onWindowFillChange={props.onWindowFillChange} />;
          }
          return <VideoPlayback active={active() === current} route={{ kind: current.kind, id: current.id, partId: current.partId }} onBack={back} onHome={home} onOpen={open} onWindowFillChange={props.onWindowFillChange} />;
        }}
      </Each>
    </View>
  );
}

function VideoShorts(props: {
  active: boolean;
  seed: string;
  onBack: () => void;
  onHome: () => void;
  onOpen: (route: VideoRoute) => void;
  onWindowFillChange: (filled: boolean) => void;
}) {
  const selected = signal(0);
  const more = signal<VideoCard[]>([]);
  const pending = signal(false);
  const error = signal("");
  let disposed = false;
  let hasMore = true;
  const feed = resource(() => NativeVideo.shorts("bilibili", props.seed || null, false));
  const entries = computed(() => {
    const unique = new Map<string, VideoCard>();
    for (const card of [...(feed()?.items ?? []), ...more()]) {
      if (card.kind === "ugc" && card.id && !unique.has(card.id)) unique.set(card.id, card);
    }
    return [...unique.values()];
  });
  const card = () => entries()[selected()];
  cleanup(() => { disposed = true; });

  async function next() {
    if (selected() + 1 < entries().length) { selected.update((index) => index + 1); error.set(""); return; }
    if (pending() || !hasMore) return;
    pending.set(true);
    error.set("");
    try {
      const response = await NativeVideo.shorts("bilibili", card()?.id || props.seed || null, true);
      if (disposed) return;
      const prior = entries().length;
      more.update((items) => [...items, ...response.items]);
      if (entries().length > prior) selected.set(prior);
      else error.set("没有更多短视频了。");
      hasMore = response.hasMore && entries().length > prior;
    } catch (problem) { if (!disposed) error.set(videoErrorText(problem, "无法加载下一条短视频。")); }
    finally { if (!disposed) pending.set(false); }
  }

  return (
    <View class="min-h-0 flex-1 bg-media-stage" style={{ display: props.active ? "flex" : "none" }} accessibilityElementsHidden={!props.active}>
      <If when={feed.loading()}>
        <View class="flex-1 bg-background">
          <View class="p-2"><IconButton icon="arrow-left" label="返回" onPress={props.onBack} /></View>
          <View class="flex-1 items-center justify-center"><LoadingIndicator label="正在加载短视频" /></View>
        </View>
      </If>
      <If when={feed.state() === "errored" || (feed.state() === "ready" && !entries().length)}>
        <View class="flex-1 bg-background"><EmptyState title="没有可播放的短视频" description={videoErrorText(feed.error(), "可返回视频首页或稍后重试。")} action={
          <View class="flex-row gap-2"><Button label="返回" onPress={props.onBack} /><Button label="重试" onPress={() => void feed.refetch()} /></View>
        } /></View>
      </If>
      <Each of={card() ? [card()!] : []} key={(entry) => entry.id}>
        {(entry) => <VideoPlayback compact active={props.active} route={{ kind: "ugc", id: entry().id }} onBack={props.onBack} onHome={props.onHome} onOpen={props.onOpen} onWindowFillChange={props.onWindowFillChange} onPrevShort={selected() ? () => { error.set(""); selected.update((index) => index - 1); } : undefined} onNextShort={() => void next()} />}
      </Each>
      <If when={pending() || error()}>
        <View class="absolute bottom-16 right-3 rounded-md bg-card p-2">
          <If when={pending()} else={<Button size="sm" label={error()} onPress={() => error.set("")} />}>
            <LoadingIndicator label="正在加载下一条短视频" />
          </If>
        </View>
      </If>
    </View>
  );
}
