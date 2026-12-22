import { batch, cleanup, Clipboard, linkedSignal, Scroll, signal, Text, View, type ClipboardWrite } from "nsh";
import { isMobile } from "../shell/device";
import { Button, Icon, IconButton, MediaActionTile, Sheet } from "../ui";
import { MediaPopover } from "../ui/MediaPopup";
import { LiveAutoDanmakuSendPanel, type LiveAutoDanmakuSend } from "./LiveAutoDanmakuSend";
import { normalizePublicRoomUrl } from "./liveModel";
import type { LiveRoomFeedbackMessage } from "./LiveRoomFeedback";
import type { LiveRoomPlayback } from "./liveRoomPlayback";
import { LiveRoomCastPanel } from "./LiveRoomCastPanel";
import { LiveRoomSleepTimerPanel, type LiveRoomSleepTimer } from "./LiveRoomSleepTimer";
import type { LiveApi, LiveCastApi, LiveCastTarget } from "./types";

function clipboardFeedback(result: ClipboardWrite, label: string): LiveRoomFeedbackMessage {
  switch (result) {
    case "written":
      return { kind: "success", text: `${label}已复制` };
    case "requested":
      return { kind: "info", text: "复制请求已发送，请确认剪贴板内容" };
    case "failed":
      return { kind: "error", text: `复制${label}失败，请重试。` };
  }
}

export function createLiveRoomLinks(options: {
  playback: LiveRoomPlayback;
  playbackLink: LiveApi["playbackLink"];
  notify: (message: LiveRoomFeedbackMessage | null) => void;
}) {
  const { playback, playbackLink, notify } = options;
  const pending = linkedSignal<symbol | null>(() => { playback.target(); return null; });
  const roomUrl = () => normalizePublicRoomUrl(playback.details()?.roomUrl);
  const shareablePlayback = () =>
    playback.session()?.canCopyPlaybackUrl && playbackLink && playback.pendingKind() === null
      ? playback.playableUrl() : null;
  let disposed = false;
  cleanup(() => { disposed = true; });

  function directLink(relay: string) {
    try {
      const url = normalizePublicRoomUrl(playbackLink?.(relay));
      return url === relay ? null : url;
    } catch {
      return null;
    }
  }

  async function copy(kind: "room" | "playback") {
    const candidate = kind === "room" ? roomUrl : shareablePlayback;
    const url = candidate();
    if (disposed || !url || pending()) return;
    const stream = playback.stream();
    const value = kind === "room" ? url : directLink(url);
    if (!value) {
      notify({ kind: "error", text: "当前播放直链不可用，请刷新播放后重试。" });
      return;
    }
    const request = Symbol(kind);
    pending.set(request);
    notify(null);
    let feedback: LiveRoomFeedbackMessage;
    try {
      const result = await Clipboard.writeText(value);
      feedback = clipboardFeedback(result, kind === "room" ? "房间链接" : "播放直链");
    } catch {
      feedback = { kind: "error", text: "无法访问剪贴板，请重试。" };
    }
    if (disposed || pending() !== request) return;
    batch(() => {
      pending.set(null);
      if (kind === "playback" && stream !== playback.stream()) return;
      if (candidate() === url) notify(feedback);
    });
  }

  return {
    roomDisabled: () => !roomUrl() || pending() !== null,
    directDisabled: () => !shareablePlayback() || pending() !== null,
    copyRoom: () => void copy("room"),
    copyDirect: () => void copy("playback"),
  };
}

type CopyActionsProps = { links: ReturnType<typeof createLiveRoomLinks> };

type LiveRoomMoreActionsProps = CopyActionsProps & {
  follow?: { label: string; selected: boolean; disabled: boolean; onPress: () => void };
  timer: LiveRoomSleepTimer;
  cast?: LiveCastApi;
  castTarget?: LiveCastTarget | null;
  autoDanmakuSend?: LiveAutoDanmakuSend;
  onOpenChange: (open: boolean) => void;
};

const COPY_BUTTON_CLASS = "h-7 w-[87.2px] gap-1 rounded-[9.6px] pl-1.5 pr-2.5";

function CopyButton(props: {
  label: string;
  accessibleName: string;
  icon: "link-2" | "share-2";
  disabled: boolean;
  testID: string;
  onPress: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="compact"
      disabled={props.disabled}
      accessibilityLabel={props.accessibleName}
      testID={props.testID}
      class={COPY_BUTTON_CLASS}
      onPress={props.onPress}
    >
      <Icon name={props.icon} size={14} />
      <Text class="text-[12.8px] font-medium leading-[19.2px] text-foreground">
        {props.label}
      </Text>
    </Button>
  );
}

export function LiveRoomLinkBar(props: CopyActionsProps) {
  return (
    <View
      testID="live-room-link-bar"
      class="h-[41px] shrink-0 flex-row items-center justify-end gap-1.5 border-t border-border/80 bg-sidebar/90 px-3 py-1.5"
    >
      <CopyButton
        label="复制链接"
        accessibleName="复制房间链接"
        icon="link-2"
        disabled={props.links.roomDisabled()}
        testID="live-copy-room-url"
        onPress={props.links.copyRoom}
      />
      <CopyButton
        label="复制直链"
        accessibleName="复制播放直链"
        icon="share-2"
        disabled={props.links.directDisabled()}
        testID="live-copy-playback-url"
        onPress={props.links.copyDirect}
      />
    </View>
  );
}

export function LiveRoomMoreActions(props: LiveRoomMoreActionsProps) {
  const open = signal(false);
  const expanded = signal<"timer" | "cast" | "auto-danmaku" | null>(null);
  let disposed = false;

  cleanup(() => {
    if (disposed) return;
    disposed = true;
    if (open()) props.onOpenChange(false);
  });

  function setOpen(next: boolean) {
    if (disposed || open() === next) return;
    open.set(next);
    if (!next) expanded.set(null);
    props.onOpenChange(next);
  }

  function runAndClose(action: () => void) {
    setOpen(false);
    action();
  }

  const timerLabel = () => (props.timer.active() ? "定时中" : "定时关闭");
  const timerAccessibleName = () => (props.timer.active() ? "定时关闭，正在计时" : "定时关闭");

  const trigger = (
    <IconButton
      icon="ellipsis"
      label="更多房间操作"
      accessibilityHint="打开直播间工具"
      size="media"
      selected={open()}
      testID="live-room-more-actions"
      onPress={isMobile ? () => setOpen(true) : undefined}
    />
  );
  const gridClass = isMobile ? "grid w-full grid-cols-3 gap-1.5" : "grid w-full grid-cols-4 gap-1.5";
  function Actions() {
    return (
      <View testID="live-room-more-actions-menu" accessibilityLabel="房间操作" class="flex-col">
        <View class="flex-row items-center justify-between">
          <Text role="header" class={isMobile ? "text-lg font-semibold text-media-controls-foreground" : "text-sm font-semibold leading-5 text-media-controls-foreground"}>
            房间操作
          </Text>
          <If when={isMobile}>
            <IconButton icon="x" size="media" label="关闭房间操作" onPress={() => setOpen(false)} />
          </If>
        </View>

        <View
          role="group"
          accessibilityLabel="房间操作"
          class={`mt-2 ${gridClass}`}
        >
          <MediaActionTile
            label="复制链接"
            accessibleName="复制房间链接"
            icon="link-2"
            disabled={props.links.roomDisabled()}
            testID="live-room-more-copy-room-url"
            onPress={() => runAndClose(props.links.copyRoom)}
          />
          <MediaActionTile
            label="复制直链"
            accessibleName="复制播放直链"
            icon="share-2"
            disabled={props.links.directDisabled()}
            testID="live-room-more-copy-playback-url"
            onPress={() => runAndClose(props.links.copyDirect)}
          />
          <If when={props.follow}>
            {(follow) => (
              <MediaActionTile
                variant="follow"
                label={follow().selected ? "取消关注" : "关注"}
                accessibleName={follow().label}
                icon={follow().selected ? "heart-filled" : "follow"}
                selected={follow().selected}
                disabled={follow().disabled}
                testID="live-room-more-follow"
                onPress={() => runAndClose(follow().onPress)}
              />
            )}
          </If>
        </View>

        <View class="my-2 h-px w-full bg-media-controls-foreground/15" />
        <View class={gridClass}>
          <MediaActionTile
            label={timerLabel()}
            accessibleName={timerAccessibleName()}
            icon="timer"
            selected={expanded() === "timer" || props.timer.active()}
            testID="live-room-more-sleep-timer"
            onPress={() => expanded.update((current) => current === "timer" ? null : "timer")}
          />
          <If when={props.cast}>
            <MediaActionTile
              label="投屏到电视"
              accessibleName="投屏到电视"
              icon="iptv"
              selected={expanded() === "cast"}
              testID="live-cast-open"
              onPress={() => expanded.update((current) => current === "cast" ? null : "cast")}
            />
          </If>
          <If when={props.autoDanmakuSend}>
            {(autoSend) => (
              <MediaActionTile
                label="自动发送弹幕"
                accessibleName={autoSend().enabled() ? "自动发送弹幕，已开启" : "自动发送弹幕"}
                icon="message-square-text"
                selected={expanded() === "auto-danmaku" || autoSend().enabled()}
                testID="live-room-more-auto-danmaku"
                onPress={() => expanded.update((current) => current === "auto-danmaku" ? null : "auto-danmaku")}
              />
            )}
          </If>
        </View>

        <If when={expanded() === "timer"}>
          <LiveRoomSleepTimerPanel timer={props.timer} />
        </If>
        <If when={expanded() === "cast" ? props.cast : undefined}>
          {(api) => <LiveRoomCastPanel api={api()} target={props.castTarget} />}
        </If>
        <If when={expanded() === "auto-danmaku" ? props.autoDanmakuSend : undefined}>
          {(autoSend) => <LiveAutoDanmakuSendPanel autoSend={autoSend()} />}
        </If>
      </View>
    );
  }

  if (isMobile) {
    return (
      <>
        {trigger}
        <Sheet
          open={open()}
          onOpenChange={({ open: next }) => setOpen(next)}
          accessibilityLabel="房间操作"
          grabber
          grabberAccessibilityLabel="调整房间操作面板高度"
          closeOnSwipe
          detents={[{ fraction: 0.6 }, "large"]}
          popupClass="rounded-t-2xl bg-media-popover pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
        >
          <Scroll class="min-h-0 flex-1" contentClass="px-4 pb-4">
            <Actions />
          </Scroll>
        </Sheet>
      </>
    );
  }
  return (
    <MediaPopover
      open={open()}
      placement="bottom"
      align="end"
      offset={6}
      margin={8}
      closeOnEscape
      closeOnPressOutside
      onOpenChange={({ open: next }) => setOpen(next)}
      radiusClass="rounded-[12px]"
      popupClass="w-[512px] p-1.5"
      trigger={trigger}
    >
      <Actions />
    </MediaPopover>
  );
}
