import { computed, Image, List, Scroll, signal, Text, View } from "nsh";
import type { VideoCard, VideoDetail, VideoDescriptionSpan, VideoPart, VideoSidebarStats } from "rlive-native";
import { AnchorAvatar } from "../follow/AnchorAvatar";
import { isMobile } from "../shell/device";
import { cardMetaClass } from "../ui/styles";
import { mobilePortrait } from "../player/mobileLayout";
import { formatOnline } from "../live/liveModel";
import { Button, FollowButton, Icon, IconButton, PageTab, PageTabs } from "../ui";
import { formatMediaTime } from "../ui/MediaTimeline";
import {
  mediaSidebarCoverCardHeight,
  mediaSidebarStackClass,
  SidebarCoverCard,
  SidebarDisclosure,
  SidebarInfoCard,
  SidebarMetric,
  SidebarSelectionList,
  SidebarSelectionRow,
  SidebarSkeletonBlock,
  SidebarTag,
} from "../ui/MediaSidebar";
import { workRoute, type VideoRoute, type VideoWorkKind } from "./routes";
import { videoCover } from "./VideoCatalog";
import { visibleVideoCards } from "./blockedVideoAuthors";
import { createVideoCardActions, VideoCardMenu } from "./VideoCardMenu";
import { VideoDescriptionBody } from "./VideoDescription";

export const SIDEBAR_TABS = [
  { id: "related", label: "相关视频" },
  { id: "comments", label: "评论" },
  { id: "danmaku", label: "弹幕" },
  { id: "settings", label: "设置" },
] as const;

export type SidebarTab = (typeof SIDEBAR_TABS)[number]["id"];

type VideoInfoCardProps = {
  work: VideoDetail;
  part: VideoPart;
  kind: VideoWorkKind;
  stats?: VideoSidebarStats;
  onSeek?: (seconds: number) => void;
  onOpenUrl?: (url: string) => void;
  followed: boolean;
  followDisabled: boolean;
  following: boolean;
  onFollow: () => void;
  onOpen: (route: VideoRoute) => void;
};

type VideoRelatedPanelProps = VideoInfoCardProps & {
  onSelectPart: (part: VideoPart) => void;
  onSelectCollectionPart: (part: VideoPart) => void;
  partsOpen: boolean;
  collectionOpen: boolean;
  onPartsOpenChange: (open: boolean) => void;
  onCollectionOpenChange: (open: boolean) => void;
};

type VideoDescriptionParts = { description: string; spans: readonly VideoDescriptionSpan[] };

const SKELETON_CARDS = [1, 2, 3];
const datePart = (value: number) => String(value).padStart(2, "0");

function publishedDate(timestamp: number, showTime = false): string | undefined {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return undefined;
  const date = new Date(timestamp * 1000);
  if (!Number.isFinite(date.getTime())) return undefined;
  const day = `${date.getFullYear()}-${datePart(date.getMonth() + 1)}-${datePart(date.getDate())}`;
  return showTime ? `${day} ${datePart(date.getHours())}:${datePart(date.getMinutes())}` : day;
}

function visibleCount(count: number | null | undefined): number | undefined {
  return typeof count === "number" && Number.isFinite(count) && count >= 0 ? count : undefined;
}

function displayCount(count: number | undefined): string | undefined {
  return count === undefined ? undefined : formatOnline(count);
}

export function VideoSidebarTabs(props: {
  panel: SidebarTab;
  onPanel: (panel: SidebarTab) => void;
  onClose?: () => void;
  commentCount?: number | null;
  danmakuCount?: number | null;
}) {
  return (
    <View class={`relative flex-row items-stretch shrink-0 ${isMobile ? "h-12" : "h-11"}`} testID="video-sidebar-tabs">
      <View class="absolute inset-x-0 bottom-0 h-px bg-border/80" />
      <View class="min-w-0 flex-1">
      <PageTabs label="视频侧栏" equalWidth>
        <Each of={SIDEBAR_TABS} key={(tab) => tab.id}>
          {(tab) => {
            const count = () => visibleCount(
              tab().id === "comments" ? props.commentCount : tab().id === "danmaku" ? props.danmakuCount : undefined,
            );
            return <PageTab
              equalWidth
              label={tab().label}
              count={isMobile && !mobilePortrait() ? undefined : displayCount(count())}
              accessibilityDescription={count() === undefined ? undefined : `${count()} 条${tab().label}`}
              testID={`video-sidebar-${tab().id}`}
              selected={props.panel === tab().id}
              onPress={() => props.onPanel(tab().id)}
            />;
          }}
        </Each>
      </PageTabs>
      </View>
      <If when={isMobile && !mobilePortrait() && props.onClose}>
        <View class="w-12 shrink-0 justify-center">
          <IconButton icon="x" label="关闭视频详情" size="iconSm" testID="video-sidebar-close" onPress={() => props.onClose?.()} />
        </View>
      </If>
    </View>
  );
}

function VideoInfoStats(props: { work: VideoDetail; episodeTitle?: string; online?: string | null }) {
  const published = computed(() => publishedDate(props.work.publishedAt, true));
  return (
    <View class="min-w-0">
      <If when={props.episodeTitle}>
        <Text class="min-h-5 truncate text-sm leading-5 text-muted-foreground">{props.episodeTitle}</Text>
      </If>
      <View class="mt-0.5 min-h-4 min-w-0 flex-row items-center gap-2">
        <If when={props.work.playCount > 0}>
          <SidebarMetric label="播放" icon="play" value={formatOnline(props.work.playCount)} />
        </If>
        <If when={props.work.commentCount > 0}>
          <SidebarMetric label="评论" icon="message-square-text" value={formatOnline(props.work.commentCount)} />
        </If>
        <If when={published()}>
          {(date) => <SidebarMetric label="发布时间" icon="calendar-days" value={date()} />}
        </If>
        <If when={props.online}>
          {(online) => <SidebarMetric label="当前在线" icon="eye" value={online()} />}
        </If>
      </View>
    </View>
  );
}

function VideoInfoCard(props: VideoInfoCardProps & VideoDescriptionParts) {
  const expandedWork = signal<string | null>(null);
  const expanded = () => expandedWork() === props.work.id;
  const authorId = () => props.kind === "ugc" ? props.work.authorId?.trim() : undefined;
  const descriptionBody = () => props.description.trim();
  const descriptionSpans = () => props.spans;
  const hasDescription = () => Boolean(descriptionBody() || descriptionSpans().some((span) => span.text.trim() || span.url));
  const tags = computed(() => [...new Set((props.work.tags ?? []).map((tag) => tag.trim()).filter(Boolean))]);
  const episodeTitle = () => props.kind === "pgc" && props.part.title !== props.work.title ? props.part.title : undefined;
  const stats = () => <VideoInfoStats work={props.work} episodeTitle={episodeTitle()} online={props.stats?.onlineTotal} />;
  const followers = () => displayCount(visibleCount(props.stats?.followerCount));
  const archives = () => displayCount(visibleCount(props.stats?.archiveCount));
  const byline = () => <>
    <View class="shrink-0" accessibilityElementsHidden>
      <AnchorAvatar name={() => props.work.author || "视频作者"} face={() => props.work.authorAvatar} class="size-10" />
    </View>
    <View class="min-w-0 flex-1 pt-0.5">
      <Text class="truncate text-sm font-semibold leading-5 text-foreground">{props.work.author || "查看投稿"}</Text>
      <View class="min-h-4 min-w-0 flex-row items-center gap-2">
        <If when={followers()}>{(count) => <SidebarMetric label="粉丝" icon="users" value={count()} />}</If>
        <If when={archives()}>{(count) => <SidebarMetric label="投稿" icon="video-camera" value={count()} />}</If>
      </View>
    </View>
  </>;

  return (
    <SidebarInfoCard testID="video-info-card">
      <If when={props.work.author || authorId()}>
        <View class="mb-1.5 min-h-10 min-w-0 flex-row items-center gap-2.5">
          <If when={authorId()} else={<View class="min-w-0 flex-1 flex-row items-start gap-2.5">{byline()}</View>}>
            {(id) => <>
              <Button variant="card" size="compact" class="h-10 min-w-0 flex-1 shrink items-start justify-start gap-2.5 rounded-md px-0" accessibilityLabel={`查看 ${props.work.author || "作者"} 的投稿`} onPress={() => props.onOpen({ kind: "author", id: id(), title: props.work.author || id() })}>
                {byline()}
              </Button>
              <FollowButton
                size="sidebar"
                label={props.followed ? "取消关注作者" : "关注作者"}
                followed={props.followed}
                disabled={props.followDisabled}
                busy={props.following}
                testID="video-follow-author"
                onPress={props.onFollow}
              />
            </>}
          </If>
        </View>
      </If>
      <If when={hasDescription() || tags().length > 0} else={<>
        <Text role="header" class="min-h-6 truncate text-sm font-medium leading-6 text-foreground">{props.work.title}</Text>
        {stats()}
      </>}>
        <SidebarDisclosure
          variant="title"
          label={props.work.title}
          accessibilityDescription="视频简介"
          open={expanded()}
          onOpenChange={(open) => expandedWork.set(open ? props.work.id : null)}
          testID="video-description-toggle"
          summary={stats()}
        >
          <View class="gap-2 pt-2">
            <If when={hasDescription()}>
              <VideoDescriptionBody
                description={descriptionBody()}
                spans={descriptionSpans()}
                onSeek={(seconds) => props.onSeek?.(seconds)}
                onOpenUrl={(url) => props.onOpenUrl?.(url)}
              />
            </If>
            <If when={tags().length > 0}>
              <View class="min-w-0 flex-row flex-wrap gap-1.5">
                <Each of={tags()}>
                  {(tag) => <SidebarTag
                    label={tag()}
                    onPress={() => props.onOpen({ kind: "search", site: props.kind === "acfun" ? "acfun" : "bilibili", keyword: tag() })}
                  />}
                </Each>
              </View>
            </If>
          </View>
        </SidebarDisclosure>
      </If>
    </SidebarInfoCard>
  );
}

function collectionKey(part: VideoPart) {
  return `${part.bvid ?? ""}:${part.id}`;
}

function VideoSelectionSection(props: {
  id: "parts" | "collection";
  label: string;
  title?: string;
  parts: VideoPart[];
  currentIndex: number;
  open: boolean;
  numberedParts?: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (part: VideoPart) => void;
}) {
  const count = () => props.parts.length;
  return (
    <SidebarDisclosure
      variant="section"
      label={props.label}
      title={props.title}
      count={props.currentIndex < 0 ? `共 ${count()} 项` : `${props.currentIndex + 1}/${count()}`}
      accessibilityDescription={`${props.currentIndex < 0 ? "" : `当前第 ${props.currentIndex + 1} 项，`}共 ${count()} 项`}
      open={props.open}
      onOpenChange={props.onOpenChange}
      testID={`video-${props.id}-toggle`}
    >
      <SidebarSelectionList
        items={props.parts}
        itemKey={props.id === "collection" ? collectionKey : (part) => part.id}
        currentIndex={props.currentIndex}
        open={props.open}
        label={props.title || props.label}
        testID={`video-${props.id}-list`}
      >
        {(part, index) => {
          const number = () => props.numberedParts ? `P${part().index || index() + 1}` : String(index() + 1);
          return <SidebarSelectionRow
            number={number()}
            title={part().title || (props.numberedParts ? number() : `第 ${index() + 1} 集`)}
            duration={part().duration > 0 ? formatMediaTime(part().duration) : undefined}
            selected={index() === props.currentIndex}
            disabled={!props.open}
            testID={`video-${props.id}-${props.id === "collection" ? collectionKey(part()) : part().id}`}
            onPress={() => props.onSelect(part())}
          />;
        }}
      </SidebarSelectionList>
    </SidebarDisclosure>
  );
}

function RelatedVideoCard(props: { item: VideoCard; onOpen: (route: VideoRoute) => void }) {
  const route = computed(() => workRoute(props.item.kind, props.item.id));
  const cover = computed(() => videoCover(props.item.cover));
  const date = computed(() => publishedDate(props.item.publishedAt));
  const views = () => props.item.playCount > 0 ? formatOnline(props.item.playCount) : undefined;
  const danmaku = () => visibleCount(props.item.danmakuCount);
  const readout = () => [
    props.item.author,
    date() ? `发布于 ${date()}` : "",
    views() ? `${props.item.playCount} 次播放` : "",
    danmaku() === undefined ? "" : `${danmaku()} 条弹幕`,
    props.item.duration > 0 ? `时长 ${formatMediaTime(props.item.duration)}` : "",
  ].filter(Boolean).join("，");

  return (
    <SidebarCoverCard
      title={props.item.title || "未命名视频"}
      duration={props.item.duration > 0 ? formatMediaTime(props.item.duration) : undefined}
      accessibilityDescription={readout()}
      onPress={route() ? () => { const next = route(); if (next) props.onOpen(next); } : undefined}
      cover={
        <If when={cover()} else={<Icon name="video" size={16} />}>
          {(source) => <Image src={source()} accessible={false} accessibilityElementsHidden class="absolute inset-0 size-full object-cover" />}
        </If>
      }
    >
      <View class="min-h-4 min-w-0 flex-row items-center gap-1.5">
        <If when={date()}>
          {(value) => <SidebarMetric label="发布时间" icon="calendar-days" value={value()} />}
        </If>
        <If when={date() && props.item.author}>
          <View class="h-2.5 w-px shrink-0 bg-border-subtle" />
        </If>
        <Text class={`min-w-0 shrink truncate ${cardMetaClass} leading-4 text-muted-foreground`}>{props.item.author}</Text>
      </View>
      <View class="min-h-4 min-w-0 flex-row items-center gap-1.5">
        <If when={views()}>
          {(value) => <SidebarMetric label="播放" icon="play" value={value()} />}
        </If>
        <If when={views() && danmaku() !== undefined}>
          <View class="h-2.5 w-px shrink-0 bg-border-subtle" />
        </If>
        <If when={displayCount(danmaku())}>
          {(value) => <SidebarMetric label="弹幕" icon="message-square-text" value={value()} />}
        </If>
      </View>
    </SidebarCoverCard>
  );
}

export function VideoRelatedPanel(props: VideoRelatedPanelProps) {
  const actions = createVideoCardActions();
  const related = computed(() => visibleVideoCards(props.work.related));
  const partIndex = computed(() => props.work.parts.findIndex((entry) => entry.id === props.part.id));
  const collectionIndex = computed(() => {
    const parts = props.work.collection?.parts;
    if (!parts?.length) return -1;
    const bvid = props.part.bvid || props.work.id;
    const exact = parts.findIndex((entry) => entry.bvid === bvid && entry.cid === props.part.cid);
    return exact >= 0 ? exact : parts.findIndex((entry) => entry.bvid === bvid);
  });

  return (
    <Scroll testID="video-related-panel" class="min-h-0 flex-1" contentClass={mediaSidebarStackClass}>
      <VideoInfoCard
        work={props.work} part={props.part} kind={props.kind} stats={props.stats}
        description={props.work.description} spans={props.work.descriptionSpans ?? []}
        onSeek={props.onSeek} onOpenUrl={props.onOpenUrl}
        followed={props.followed} followDisabled={props.followDisabled} following={props.following}
        onFollow={props.onFollow} onOpen={props.onOpen}
      />
      <If when={props.work.parts.length > 1}>
        <VideoSelectionSection
          id="parts" label={props.kind === "pgc" ? "分集" : "选集"} parts={props.work.parts}
          currentIndex={partIndex()} numberedParts={props.kind === "ugc"}
          open={props.partsOpen} onOpenChange={props.onPartsOpenChange} onSelect={props.onSelectPart}
        />
      </If>
      <If when={props.work.collection?.parts.length ? props.work.collection : null}>
        {(collection) => <VideoSelectionSection
          id="collection" label="合集" title={collection().title} parts={collection().parts}
          currentIndex={collectionIndex()}
          open={props.collectionOpen} onOpenChange={props.onCollectionOpenChange} onSelect={props.onSelectCollectionPart}
        />}
      </If>
      <If when={related().length > 0}>
        <List
          each={related()}
          keyExtractor={(item) => `${item.kind}:${item.id}`}
          viewport="parent"
          estimatedItemSize={mediaSidebarCoverCardHeight}
          class="-mx-3 -my-2"
          contentClass="gap-2 px-3 py-2"
        >
          {(item) => (
            <VideoCardMenu item={item} actions={actions} onAuthor={props.onOpen}
              trigger={<RelatedVideoCard item={item()} onOpen={props.onOpen} />} />
          )}
        </List>
      </If>
    </Scroll>
  );
}

export function VideoSidebarSkeleton() {
  return (
    <View accessible={false} accessibilityElementsHidden testID="video-related-skeleton" class="min-h-0 flex-1 overflow-hidden">
      <View class="h-11 shrink-0 flex-row items-center border-b border-border/80 px-2">
        <Each of={SIDEBAR_TABS} key={(tab) => tab.id}>
          {(tab) => <View class="flex-1 items-center justify-center"><SidebarSkeletonBlock class={tab().id === "related" ? "h-3.5 w-14" : "h-3.5 w-10"} /></View>}
        </Each>
      </View>
      <View class={mediaSidebarStackClass}>
        <SidebarInfoCard>
          <View class="h-10 flex-row items-start gap-2.5">
            <SidebarSkeletonBlock class="size-10 rounded-full ring-1 ring-border/80" />
            <View class="min-w-0 flex-1 gap-1 pt-0.5">
              <SidebarSkeletonBlock class="h-4 w-28" />
              <SidebarSkeletonBlock class="h-3 w-20" />
            </View>
            <SidebarSkeletonBlock class="mr-1 size-4 self-center" />
          </View>
          <View class="mt-1.5 h-6 justify-center"><SidebarSkeletonBlock class="h-4 w-3/4" /></View>
          <View class="mt-0.5 h-4 flex-row items-center gap-2">
            <SidebarSkeletonBlock class="h-3 w-12" />
            <SidebarSkeletonBlock class="h-3 w-10" />
            <SidebarSkeletonBlock class="h-3 w-24" />
          </View>
        </SidebarInfoCard>
        <Each of={SKELETON_CARDS}>
          {() => <SidebarCoverCard cover={<SidebarSkeletonBlock class="absolute inset-0 rounded-none" />}>
            <View class="h-4 justify-center"><SidebarSkeletonBlock class="h-3 w-4/5" /></View>
            <View class="h-4 justify-center"><SidebarSkeletonBlock class="h-3 w-3/5" /></View>
          </SidebarCoverCard>}
        </Each>
      </View>
    </View>
  );
}
