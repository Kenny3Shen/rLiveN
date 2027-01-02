import type { JSX } from "nsh";
import { computed, signal, View } from "nsh";
import type { LiveRoomPrefetch } from "../live/liveRoomPrefetch";
import type { RoomImage } from "../live/roomTransition";
import type { LiveRoomTarget } from "../live/types";
import { RecordingsPage } from "../recording/RecordingsPage";
import type { RecordingController } from "../recording/recordingController";
import { Downloads } from "../downloads";
import {
  ChipTab,
  ChipTabs,
  CollectionFilterHeader,
  Icon,
  IconButton,
  indicatorCountLabel,
  PageHeader,
  PageTab,
  PageTabs,
  type CollectionFilterHeaderEntry,
  type CollectionFilterHeaderSlot,
} from "../ui";
import { SwipePage, SwipePages } from "../ui/SwipePages";
import { createTabTransition } from "../ui/motion";
import { browseWidthClass } from "../ui/styles";
import { AnchorFollowPage } from "./AnchorFollowPage";
import type { AnchorFollowApi, AnchorFollowPageState, FollowView } from "./types";
import { isMobile } from "../shell/device";

const sections = [
  { id: "anchors", label: "直播", icon: "live", categories: ["anchors", "recording"] },
  { id: "video", label: "视频", icon: "video", categories: ["video", "downloads", "favorites"] },
  { id: "iptv", label: "IPTV", icon: "iptv", categories: ["iptv", "iptv-recording"] },
] as const;

const categoryLabels: Record<FollowView, string> = {
  anchors: "主播", recording: "录制", iptv: "频道", "iptv-recording": "录制",
  video: "UP 主", downloads: "下载", favorites: "收藏",
};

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
  favorites?: () => JSX.Element;
  downloads?: (onPlayingChange: (playing: boolean) => void) => JSX.Element;
}) {
  const playing = signal(false);
  function onPlayingChange(active: boolean) {
    playing.set(active);
    props.onMobilePlayerChange?.(active);
  }
  const downloads = Downloads();
  const tabs = computed(() => sections.filter((section) => section.id !== "video" || props.video));
  const current = computed(() => sections.find((section) => section.categories.some((view) => view === props.view))!);
  const filters = sections.map(() => signal<CollectionFilterHeaderEntry | null>(null));
  const headerFilter = () => filters[sections.indexOf(current())]();
  function filterSlot(section: typeof sections[number]): CollectionFilterHeaderSlot {
    const filter = filters[sections.indexOf(section)];
    return {
      register(entry) {
        filter.set(entry);
        return () => { if (filter() === entry) filter.set(null); };
      },
    };
  }
  const categories = computed(() => current().categories.filter((view) => {
    if (view === "recording" || view === "iptv-recording") return Boolean(props.recording);
    if (view === "downloads") return Boolean(props.downloads);
    if (view === "favorites") return Boolean(props.favorites);
    return true;
  }));
  function selectTab(section: typeof sections[number]) {
    if (section !== current()) props.onViewChange(section.id);
  }
  const tabIndex = () => tabs().indexOf(current());
  const tabTransition = createTabTransition(() => props.view, () => [tabIndex(), categories().indexOf(props.view)]);

  return (
    <View testID="follow-page" class="min-h-0 flex-1 flex-col overflow-hidden">
      <If when={!playing()}>
        <PageHeader
          trailing={isMobile && headerFilter() ? (
            <If when={headerFilter()}>
              {(filter) => {
                const highlighted = () => filter().open() || Boolean(filter().summary());
                return (
                  <IconButton
                    icon="list-filter"
                    size="touchIcon"
                    tone="foreground"
                    selected={highlighted()}
                    label={`筛选与分组：${filter().summary() || filter().label()}`}
                    testID={filter().triggerTestID()}
                    onPress={() => filter().onOpen()}
                  />
                );
              }}
            </If>
          ) : undefined}
        >
          <PageTabs label="关注类型">
            <Each of={tabs()} key={(section) => section.id}>
              {(section) => {
                const selected = () => section() === current();
                const count = computed(() => section().id === "video"
                  ? downloads?.activeCount() ?? 0
                  : props.recording?.activeCount(section().id === "iptv" ? "iptv" : "live") ?? 0);
                return (
                  <PageTab
                    label={section().label}
                    icon={<Icon name={section().icon} size={16} tone={selected() ? "foreground" : "muted"} />}
                    selected={selected()}
                    badge={count() > 0 ? indicatorCountLabel(count()) : undefined}
                    accessibilityDescription={count() > 0 ? `${count()} 个进行中的${section().id === "video" ? "下载" : "录制"}任务` : undefined}
                    testID={`follow-tab-${section().id}`}
                    onPress={() => selectTab(section())}
                  />
                );
              }}
            </Each>
          </PageTabs>
        </PageHeader>
        <If when={categories().length > 1}>
          <View testID="follow-category-bar" class={`${browseWidthClass} h-10 shrink-0 flex-row items-center border-b border-border-subtle ${isMobile ? "px-4" : "px-5"}`}>
            <ChipTabs label="关注分类" align={isMobile ? "start" : "center"} compact>
              <Each of={categories()}>
                {(view) => (
                  <ChipTab
                    label={categoryLabels[view()]}
                    fitLabel={isMobile}
                    selected={props.view === view()}
                    testID={`follow-category-${view()}`}
                    onPress={() => props.onViewChange(view())}
                  />
                )}
              </Each>
            </ChipTabs>
          </View>
        </If>
      </If>

      <SwipePages index={tabIndex()} count={tabs().length} enabled={!playing()} transition={tabTransition}
        onIndexChange={(index) => selectTab(tabs()[index])}>
        <Each of={tabs()} key={(section) => section.id}>
          {(section, index) => {
            const selected = () => section() === current();
            const view = () => selected() ? props.view : section().id;
            const slot = isMobile ? filterSlot(section()) : undefined;
            return (
              <SwipePage index={index()}>
                <CollectionFilterHeader.Provider value={slot}>
                  <If when={view() === "anchors"}>
                    <AnchorFollowPage
                      api={props.follows}
                      recording={props.recording}
                      prefetch={selected() ? props.prefetch : undefined}
                      onOpenRoom={props.onOpenRoom}
                      initialState={selected() ? props.initialState : undefined}
                      onBrowse={props.onBrowseLive}
                      onOpenHistory={props.onOpenHistory}
                    />
                  </If>
                  <If when={view() === "video"}>{() => props.video?.()}</If>
                  <If when={view() === "favorites"}>{() => props.favorites?.()}</If>
                  <If when={view() === "downloads"}>{() => props.downloads?.(onPlayingChange)}</If>
                  <If when={view() === "iptv"}>{() => props.iptv((active) => { if (selected()) onPlayingChange(active); })}</If>
                  <If when={view() === "recording" || view() === "iptv-recording" ? props.recording : undefined}>
                    {(recording) => <RecordingsPage controller={recording()} source={view() === "iptv-recording" ? "iptv" : "live"} onPlayingChange={onPlayingChange} />}
                  </If>
                </CollectionFilterHeader.Provider>
              </SwipePage>
            );
          }}
        </Each>
      </SwipePages>
    </View>
  );
}
