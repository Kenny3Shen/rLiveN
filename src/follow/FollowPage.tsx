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
import { createHorizontalSwipe } from "../ui/horizontalSwipe";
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
  const headerFilter = signal<CollectionFilterHeaderEntry | null>(null);
  const filterHeaderSlot: CollectionFilterHeaderSlot = {
    register(entry) {
      headerFilter.set(entry);
      return () => {
        if (headerFilter() === entry) headerFilter.set(null);
      };
    },
  };
  const tabs = computed(() => sections.filter((section) => section.id !== "video" || props.video));
  const current = computed(() => sections.find((section) => section.categories.some((view) => view === props.view))!);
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
  const tabSwipe = createHorizontalSwipe({
    enabled: () => isMobile && !playing(),
    count: () => tabs().length,
    index: tabIndex,
    onIndexChange: (index) => selectTab(tabs()[index]),
  });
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

      <CollectionFilterHeader.Provider value={isMobile ? filterHeaderSlot : undefined}>
        <View {...tabSwipe} panActivation={tabSwipe.panActivation} style={tabTransition()} class="min-h-0 flex-1 flex-col">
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
          <If when={props.view === "video"}>{() => props.video?.()}</If>
          <If when={props.view === "favorites"}>{() => props.favorites?.()}</If>
          <If when={props.view === "downloads"}>{() => props.downloads?.(onPlayingChange)}</If>
          <If when={props.view === "iptv"}>{() => props.iptv(onPlayingChange)}</If>
          <If when={props.view === "recording" || props.view === "iptv-recording" ? props.recording : undefined}>
            {(recording) => <RecordingsPage controller={recording()} source={props.view === "iptv-recording" ? "iptv" : "live"} onPlayingChange={onPlayingChange} />}
          </If>
        </View>
      </CollectionFilterHeader.Provider>
    </View>
  );
}
