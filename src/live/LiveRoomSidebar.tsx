import { Text, View, type JSX } from "nsh";
import { Tab, Tabs } from "nsh/base";
import { AnchorAvatar } from "../follow/AnchorAvatar";
import { Icon, IconButton } from "../ui";
import { createHorizontalSwipe } from "../ui/horizontalSwipe";
import { colorMotion, createDrawerMotion, createSidebarReveal, skeletonMotion } from "../ui/motion";
import { SiteLogo } from "../ui/SiteLogo";
import { formatOnline, LIVE_SITE_LABELS } from "./liveModel";
import { RoomEntryImage, RoomTransition } from "./roomTransition";
import type { LiveRoomItem, LiveSiteId } from "./types";
import { isMobile } from "../shell/device";

const roomTabs = [
  { id: "chat", label: "弹幕" },
  { id: "follow", label: "关注" },
  { id: "settings", label: "设置" },
] as const;

export type LiveRoomSideTab = (typeof roomTabs)[number]["id"];
export type LiveRoomSidebarOverlay = () => JSX.Element;

type FollowControl = { label: string; selected: boolean; disabled: boolean; onPress: () => void };

export function LiveRoomSidebar(props: {
  visible: boolean;
  mode?: "sidebar" | "stacked" | "drawer";
  tab: LiveRoomSideTab;
  onSelect: (tab: LiveRoomSideTab) => void;
  host: JSX.Element;
  children: JSX.Element;
  overlay?: LiveRoomSidebarOverlay | null;
  onClose?: () => void;
}) {
  const mode = () => props.mode ?? (isMobile ? "drawer" : "sidebar");
  const overlayOpen = () => props.overlay !== undefined && props.overlay !== null;
  const reveal = isMobile ? undefined : createSidebarReveal(() => props.visible);
  const drawerMotion = isMobile ? createDrawerMotion({
    enabled: () => mode() === "drawer",
    visible: () => props.visible,
    canSwipe: () => !overlayOpen() && props.tab === "chat",
    onClose: () => props.onClose?.(),
  }) : undefined;
  const tabSwipe = createHorizontalSwipe({
    enabled: () => isMobile && props.visible && !overlayOpen() && props.tab !== "settings",
    count: () => roomTabs.length,
    index: () => roomTabs.findIndex((tab) => tab.id === props.tab),
    direction: () => (mode() === "drawer" && props.tab === "chat" ? "left" : undefined),
    onIndexChange: (index) => {
      const target = roomTabs[index];
      if (target && target.id !== props.tab) props.onSelect(target.id);
    },
  });
  const transition = RoomTransition();
  const clip = () => transition?.moving() && transition.current()?.avatar ? "" : "overflow-hidden";

  return (
    <>
      <If when={drawerMotion?.rendered()}>
        <View
          testID="live-room-sidebar-backdrop"
          class="absolute inset-0 z-20 bg-media-stage/45"
          style={{ ...drawerMotion?.backdropStyle(), pointerEvents: props.visible ? "auto" : "none" }}
          accessible={false}
          onPress={() => props.onClose?.()}
        />
      </If>
      <View
        testID="live-room-sidebar"
        role={mode() === "sidebar" ? "group" : mode() === "drawer" ? "dialog" : "region"}
        accessibilityLabel={mode() === "sidebar" ? "直播间右栏" : "直播间面板"}
        accessibilityElementsHidden={!props.visible}
        importantForAccessibility={props.visible ? "auto" : "no-hide-descendants"}
        style={mode() === "drawer"
          ? { ...drawerMotion?.style(), display: drawerMotion?.rendered() ? "flex" : "none", pointerEvents: props.visible ? "auto" : "none" }
          : { ...reveal, display: props.visible ? "flex" : "none" }}
        pan={drawerMotion?.pan()}
        panActivation={drawerMotion?.panActivation()}
        onPanEnd={drawerMotion?.onPanEnd()}
        class={`flex-col ${clip()} bg-sidebar ${
          mode() === "drawer"
            ? "absolute inset-y-0 right-0 z-30 w-[88%] max-w-[360px] rounded-l-2xl border-l border-border/80 shadow-xl"
            : mode() === "stacked"
              ? "relative min-h-0 w-full flex-1 border-t border-border/80"
              : "relative min-h-0 w-80 shrink-0 border-l border-border/80 xl:w-[340px]"
        }`}
      >
        <View
          class={`min-h-0 flex-1 flex-col ${clip()}`}
          disabled={overlayOpen()}
          accessibilityElementsHidden={overlayOpen()}
          importantForAccessibility={overlayOpen() ? "no-hide-descendants" : "auto"}
        >
          {props.host}
          <View class={`${mode() !== "sidebar" ? "h-12" : "h-11"} shrink-0 flex-row items-stretch border-b border-border/80 px-2`}>
            <Tabs
              testID="live-room-side-tabs"
              accessibilityLabel="直播间面板"
              orientation="horizontal"
              class="min-w-0 flex-1 flex-row items-stretch gap-1"
              indicatorClass="bottom-0 h-0.5 bg-foreground"
            >
              {roomTabs.map((tab) => (
                <Tab
                  selected={props.tab === tab.id}
                  accessibilityLabel={tab.label}
                  testID={`live-room-tab-${tab.id}`}
                  class={`group relative min-w-0 flex-1 items-center justify-center rounded-[9.6px] hover:bg-muted/45 active:bg-muted/75 focus-visible:ring-2 focus-visible:ring-ring ${colorMotion}`}
                  onPress={() => props.onSelect(tab.id)}
                >
                  <Text class={`text-sm font-medium leading-5 text-muted-foreground group-hover:text-foreground group-selected:text-foreground ${colorMotion}`}>
                    {tab.label}
                  </Text>
                </Tab>
              ))}
            </Tabs>
            <If when={mode() === "drawer" && props.onClose}>
              <IconButton
                icon="x"
                label="关闭直播间侧栏"
                size="iconSm"
                testID="live-room-sidebar-close"
                onPress={() => props.onClose?.()}
              />
            </If>
          </View>
          <View {...tabSwipe} panActivation={tabSwipe.panActivation} class="relative min-h-0 min-w-0 flex-1 overflow-hidden">{props.children}</View>
        </View>
        <If when={overlayOpen()}>
          {() => {
            const overlay = props.overlay;
            return overlay ? overlay() : null;
          }}
        </If>
      </View>
    </>
  );
}

export function LiveRoomHostCard(props: {
  siteId: LiveSiteId;
  room: LiveRoomItem | null;
  loading: boolean;
  follow?: FollowControl;
}) {
  return (
    <View testID="live-room-host" role="group" accessibilityLabel="主播信息" class="shrink-0 border-b border-border px-2.5 py-2">
      <View class="flex-row items-center gap-2.5 rounded-xl border border-border-subtle bg-card/75 px-2.5 py-2">
        <View class="relative size-11 shrink-0">
          <If when={props.room} else={<View class={`size-11 rounded-full bg-muted ${skeletonMotion}`} />}>
            {(room) => (
              <AnchorAvatar
                testID="live-room-host-avatar"
                accessibilityLabel={`${room().userName.trim() || "未知主播"} 的头像`}
                class="size-11"
                name={() => room().userName.trim() || "未知主播"}
                face={() => room().userAvatar}
              />
            )}
          </If>
          <RoomEntryImage avatar finished={!props.loading || !!props.room} />
        </View>
        <If
          when={props.room}
          else={
            <If
              when={props.loading}
              else={
                <View class="min-h-11 min-w-0 flex-1 justify-center">
                  <Text accessibilityLiveRegion="polite" class="text-sm leading-5 text-muted-foreground">
                    暂时无法读取主播信息
                  </Text>
                </View>
              }
            >
              <LiveRoomHostSkeleton showFollow={props.follow !== undefined} />
            </If>
          }
        >
          {(room) => <LiveRoomHostDetails siteId={props.siteId} room={room} follow={props.follow} />}
        </If>
      </View>
    </View>
  );
}

function LiveRoomHostSkeleton(props: { showFollow: boolean }) {
  return (
    <View
      testID="live-room-host-loading"
      accessible
      accessibilityLabel="正在读取主播信息"
      accessibilityLiveRegion="polite"
      class={`min-w-0 flex-1 flex-row items-center gap-2.5 ${skeletonMotion}`}
    >
      <View class="min-w-0 flex-1 gap-1.5">
        <View class="h-5 justify-center">
          <View class="h-3.5 w-3/5 rounded-full bg-muted" />
        </View>
        <View class="h-4 flex-row items-center gap-2.5">
          <View class="h-3 w-1/3 rounded-full bg-muted" />
          <View class="h-3 w-1/4 rounded-full bg-muted" />
        </View>
      </View>
      <If when={props.showFollow}>
        <View class="ml-1 size-7 shrink-0 rounded-[9.6px] bg-muted" />
      </If>
    </View>
  );
}

function LiveRoomHostDetails(props: {
  siteId: LiveSiteId;
  room: () => LiveRoomItem;
  follow?: FollowControl;
}) {
  const name = () => props.room().userName.trim() || "未知主播";
  const online = () => Number.isFinite(props.room().online) && props.room().online >= 0
    ? formatOnline(props.room().online)
    : "—";

  return (
    <>
      <View class="min-w-0 flex-1 gap-1.5">
        <Text testID="live-room-host-name" class="truncate text-sm font-semibold leading-5 text-foreground">
          {name()}
        </Text>
        <View class="min-w-0 flex-row items-center gap-2.5">
          <View class="min-w-0 shrink flex-row items-center gap-1.5">
            <SiteLogo siteId={props.siteId} className="size-3.5" />
            <Text
              testID="live-room-host-id"
              accessibilityLabel={`${LIVE_SITE_LABELS[props.siteId]}房间号：${props.room().roomId}`}
              class="min-w-0 shrink truncate text-xs font-semibold leading-4 tabular-nums text-foreground"
            >
              {props.room().roomId}
            </Text>
          </View>
          <View class="shrink-0 flex-row items-center gap-1">
            <Icon name="flame" size={14} tone="accent" />
            <Text accessibilityLabel={`当前热度：${online()}`} class="text-xs font-semibold leading-4 tabular-nums text-foreground">
              {online()}
            </Text>
          </View>
        </View>
      </View>
      <If when={props.follow}>
        {(follow) => (
          <IconButton
            icon={follow().selected ? "heart-filled" : "follow"}
            swap
            label={follow().label}
            placement="left"
            size="iconSm"
            class="ml-1 size-7 rounded-[9.6px] selected:bg-secondary selected:ring-0"
            tone="foreground"
            selected={follow().selected}
            disabled={follow().disabled}
            testID="live-room-follow-toggle"
            onPress={follow().onPress}
          />
        )}
      </If>
    </>
  );
}
