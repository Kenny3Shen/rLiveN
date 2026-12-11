import {
  batch,
  cleanup,
  effect,
  Image,
  signal,
  Text,
  Video,
  View,
  type ViewStyle,
} from "nsh";
import { Slider } from "nsh/base";
import { errorMessage } from "../live/liveModel";
import type {
  LiveApi,
  LiveRoomItem,
  LiveRoomSession,
  LiveSiteId,
} from "../live/types";
import { holdDisplayAwake } from "../player/displayAwake";
import { Popover } from "../ui/Popover";
import { Badge, Button, Icon, IconButton } from "../ui";
import { formatMediaClock, type MultiRoomSwapTarget } from "./multiRoomModel";

type TileStatus =
  | "idle"
  | "loading"
  | "waiting-clock"
  | "playing"
  | "paused"
  | "buffering"
  | "error";

export type MultiRoomTileProps = {
  api: LiveApi;
  roomKey: string;
  siteId: LiveSiteId;
  roomId: string;
  style: ViewStyle;
  slotLabel: () => string;
  title: () => string;
  userName: () => string;
  cover: () => string;
  volume: () => number;
  muted: () => boolean;
  main: () => boolean;
  filled: () => boolean;
  energySaving: () => boolean;
  syncEpoch: () => number;
  swapTargets: () => MultiRoomSwapTarget[];
  onAudio: (volume: number, muted: boolean) => void;
  onSwap: (targetIndex: number) => void;
  onRemove: () => void;
  onMetadata: (room: LiveRoomItem) => void;
  onStarted: (started: boolean) => void;
  onFill: () => void;
};

function statusLabel(status: TileStatus, clock: number, started: boolean): string {
  switch (status) {
    case "loading":
      return "正在取流";
    case "waiting-clock":
      return "等待媒体时钟";
    case "buffering":
      return "正在缓冲";
    case "paused":
      return `已暂停，媒体时钟 ${formatMediaClock(clock)}`;
    case "error":
      return "播放失败";
    case "playing":
      return started
        ? `媒体时钟 ${formatMediaClock(clock)}`
        : "等待媒体时钟";
    case "idle":
      return "准备中";
  }
}

export function MultiRoomTile(props: MultiRoomTileProps) {
  const testKey = () => props.roomKey.replace("\u0000", ":");
  const session = signal<LiveRoomSession | null>(null);
  const mediaUrl = signal<string | null>(null);
  const playbackKey = signal(0);
  const status = signal<TileStatus>("loading");
  const error = signal<string | null>(null);
  const paused = signal(false);
  const started = signal(false);
  const clock = signal(0);
  const buffering = signal(false);
  const desiredQuality = signal<string | null>(null);
  const refreshEpoch = signal(0);
  const volumeOpen = signal(false);
  const swapOpen = signal(false);

  let request = 0;
  let activeUrl: string | null = null;
  let disposed = false;
  let lastProgress: number | null = null;

  const controlsOpen = () => volumeOpen() || swapOpen();
  const playerLabel = () => {
    const role = props.main() ? "主画面" : "副画面";
    return `${role}，${props.title()}，${statusLabel(status(), clock(), started())}`;
  };

  function closeActiveUrl() {
    const url = activeUrl;
    activeUrl = null;
    if (url) props.api.closeRoom(url);
  }

  function resetClock() {
    lastProgress = null;
    batch(() => {
      started.set(false);
      clock.set(0);
      buffering.set(false);
    });
    props.onStarted(false);
  }

  function retry() {
    if (disposed) return;
    batch(() => {
      error.set(null);
      status.set("loading");
    });
    refreshEpoch.update((epoch) => epoch + 1);
  }

  function togglePause() {
    if (status() === "error" || status() === "loading") return;
    paused.update((value) => !value);
    if (paused()) {
      status.set(started() ? "paused" : "waiting-clock");
    } else {
      status.set(started() ? "playing" : "waiting-clock");
    }
  }

  function toggleMute() {
    if (props.muted()) {
      props.onAudio(props.volume() > 0 ? props.volume() : 80, false);
    } else {
      props.onAudio(props.volume(), true);
    }
  }

  function changeVolume(value: number) {
    const normalized = Math.min(100, Math.max(0, Math.round(value)));
    props.onAudio(normalized, normalized === 0);
  }

  effect(() => {
    const sync = props.syncEpoch();
    const refresh = refreshEpoch();
    const quality = desiredQuality();
    void sync;
    void refresh;

    const generation = ++request;
    const previousUrl = activeUrl;
    activeUrl = null;
    if (previousUrl) props.api.closeRoom(previousUrl);

    batch(() => {
      session.set(null);
      mediaUrl.set(null);
      error.set(null);
      paused.set(false);
      status.set("loading");
    });
    resetClock();

    void (async () => {
      try {
        const next = await props.api.openRoom(
          { siteId: props.siteId, roomId: props.roomId },
          quality,
        );
        if (generation !== request || disposed) {
          if (next.playbackUrl) props.api.closeRoom(next.playbackUrl);
          return;
        }
        session.set(next);
        props.onMetadata(next.room);
        if (!next.playbackUrl) {
          error.set("没有可播放的直播流。");
          status.set("error");
          return;
        }
        activeUrl = next.playbackUrl;
        batch(() => {
          playbackKey.set(generation);
          mediaUrl.set(next.playbackUrl);
          status.set("waiting-clock");
        });
      } catch (cause) {
        if (generation !== request || disposed) return;
        error.set(errorMessage(cause, "当前直播流不可用。"));
        status.set("error");
      }
    })();

    return () => {
      if (generation === request) request += 1;
      const url = activeUrl;
      activeUrl = null;
      if (url) props.api.closeRoom(url);
      props.onStarted(false);
    };
  });

  effect(() => {
    const saving = props.energySaving();
    const main = props.main();
    const current = session();
    if (!saving || main) {
      if (desiredQuality() !== null) desiredQuality.set(null);
      return;
    }
    if (!current || current.qualities.length === 0) return;
    const lowest = current.qualities[current.qualities.length - 1] ?? null;
    if (
      lowest &&
      lowest !== current.selectedQuality &&
      desiredQuality() !== lowest
    ) {
      desiredQuality.set(lowest);
    }
  });

  holdDisplayAwake(
    () => started() && !paused() && error() === null && !disposed,
  );

  cleanup(() => {
    disposed = true;
    request += 1;
    closeActiveUrl();
    props.onStarted(false);
  });

  const mediaEntries = () => {
    const url = mediaUrl();
    return url ? [{ key: playbackKey(), url }] : [];
  };

  const overlayText = () => {
    if (error()) return null;
    if (buffering() && started()) return "正在缓冲";
    switch (status()) {
      case "loading":
        return "正在取流…";
      case "waiting-clock":
        return "等待媒体时钟";
      default:
        return null;
    }
  };

  const controlsVisibilityClass = () =>
    controlsOpen()
      ? "opacity-100"
      : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100";

  const hudClass = () =>
    `pointer-events-none absolute inset-x-0 top-0 z-20 flex-row items-center gap-1.5 bg-gradient-to-b from-media-stage/75 to-transparent px-1.5 pb-4 pt-1.5 transition-opacity duration-150 ease-out motion-reduce:transition-none ${controlsVisibilityClass()}`;

  const footerClass = () =>
    `pointer-events-none absolute inset-x-0 bottom-0 z-20 flex-row items-center gap-2 bg-gradient-to-t from-media-stage/70 to-transparent px-2 pb-1.5 pt-5 text-media-controls-foreground transition-opacity duration-150 ease-out motion-reduce:transition-none ${controlsVisibilityClass()}`;

  return (
    <View
      testID={`multi-room-tile:${testKey()}`}
      role="group"
      accessibilityLabel={playerLabel()}
      class="group relative min-h-0 min-w-0 overflow-hidden bg-media-stage"
      style={props.style}
    >
      <If when={!mediaUrl() && props.cover() !== ""}>
        <View class="absolute inset-0 bg-media-stage">
          <Image
            src={props.cover()}
            accessible={false}
            accessibilityElementsHidden
            class="absolute inset-0 size-full object-cover opacity-20"
          />
        </View>
      </If>

      <Each of={mediaEntries()} key={(entry) => entry.key}>
        {(entry) => (
          <Video
            testID={`multi-room-video:${testKey()}`}
            accessibilityLabel={playerLabel()}
            src={entry().url}
            poster={props.cover() || undefined}
            controls={false}
            paused={paused()}
            muted={props.muted()}
            volume={props.volume() / 100}
            progressUpdateInterval={400}
            onLoadStart={() => {
              resetClock();
              if (error() === null) status.set("loading");
            }}
            onLoad={() => {
              if (error() === null && !started()) {
                status.set("waiting-clock");
              }
            }}
            onProgress={({ currentTime }) => {
              if (disposed || error()) return;
              if (!Number.isFinite(currentTime) || currentTime < 0) return;
              clock.set(currentTime);
              const advanced =
                lastProgress !== null && currentTime > lastProgress + 0.01;
              if (!started()) {
                if (advanced) {
                  batch(() => {
                    started.set(true);
                    buffering.set(false);
                    status.set(paused() ? "paused" : "playing");
                  });
                  props.onStarted(true);
                }
              } else if (advanced && !paused()) {
                status.set("playing");
              }
              lastProgress = currentTime;
            }}
            onBuffer={({ isBuffering }) => {
              if (error()) return;
              buffering.set(isBuffering);
              if (isBuffering) {
                status.set("buffering");
              } else {
                status.set(
                  paused()
                    ? started()
                      ? "paused"
                      : "waiting-clock"
                    : started()
                      ? "playing"
                      : "waiting-clock",
                );
              }
            }}
            onEnd={() => {
              if (disposed) return;
              error.set("直播播放已结束。");
              status.set("error");
              props.onStarted(false);
            }}
            onError={(event) => {
              if (disposed) return;
              error.set(event.message.trim() || "播放器无法播放此直播流。");
              status.set("error");
              props.onStarted(false);
            }}
            class="absolute inset-0 size-full bg-media-stage object-contain"
          />
        )}
      </Each>

      <If when={overlayText()}>
        {(message) => (
          <View
            class="pointer-events-none absolute inset-0 z-10 items-center justify-center gap-1.5"
          >
            <Icon
              name={status() === "buffering" ? "loader-circle" : "radio"}
              size={18}
              tone="media"
              class={
                status() === "buffering"
                  ? "animate-spin motion-reduce:animate-none"
                  : undefined
              }
            />
            <Text
              accessibilityLiveRegion="polite"
              class="text-xs leading-4 text-media-controls-foreground/80"
            >
              {message()}
            </Text>
          </View>
        )}
      </If>

      <If when={error()}>
        {(message) => (
          <View
            class="z-10 items-center justify-center gap-2 bg-media-stage/75 px-4"
            style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
          >
            <Icon name="circle-alert" size={20} tone="media" />
            <Text
              role="alert"
              class="max-w-64 text-center text-xs leading-4 text-media-controls-foreground/85"
            >
              {message()}
            </Text>
            <Button
              variant="media"
              size="sm"
              label="重试"
              accessibilityLabel={`重试${props.title()}`}
              testID={`multi-room-tile-retry:${testKey()}`}
              onPress={retry}
            />
          </View>
        )}
      </If>

      <View
        class={hudClass()}
        style={{ pointerEvents: "none" }}
      >
        <View
          class="min-w-0 flex-1 flex-row items-center gap-1.5"
          style={{ pointerEvents: "auto" }}
        >
          <Badge
            label={props.main() ? "主" : "副"}
            tone={props.main() ? "primary" : "secondary"}
            pill
            class="shrink-0"
          />
          <Text
            class="min-w-0 flex-1 truncate text-xs font-medium leading-4 text-media-controls-foreground"
            accessibilityLabel={`${props.slotLabel()}：${props.title()}`}
          >
            {props.title()}
          </Text>
        </View>
        <View
          class="shrink-0 flex-row items-center gap-0.5"
          style={{ pointerEvents: "auto" }}
        >
          <IconButton
            icon={props.muted() || props.volume() === 0 ? "volume-x" : "volume-2"}
            label={
              props.muted()
                ? `取消静音${props.title()}`
                : `静音${props.title()}`
            }
            tooltip={props.muted() ? "取消静音" : "静音"}
            size="mediaCompact"
            selected={props.muted() || props.volume() === 0}
            testID={`multi-room-tile-mute:${testKey()}`}
            onPress={toggleMute}
          />
          <Popover
            open={volumeOpen()}
            placement="bottom"
            align="end"
            offset={6}
            onOpenChange={({ open }) => volumeOpen.set(open)}
            trigger={
              <IconButton
                icon="media-settings"
                label={`${props.title()}音量`}
                tooltip="音量"
                size="mediaCompact"
                selected={volumeOpen()}
                testID={`multi-room-tile-volume:${testKey()}`}
              />
            }
          >
            <View class="w-56 gap-2 p-1">
              <View class="flex-row items-center justify-between gap-2">
                <Text role="header" class="text-sm font-medium text-foreground">
                  音量
                </Text>
                <Text class="text-xs text-muted-foreground tabular-nums">
                  {props.muted() ? "已静音" : `${props.volume()}%`}
                </Text>
              </View>
              <Slider
                value={props.muted() ? 0 : props.volume()}
                min={0}
                max={100}
                step={5}
                accessibilityLabel={`${props.title()}音量`}
                testID={`multi-room-tile-volume-slider:${testKey()}`}
                class="w-full"
                trackClass="h-6 w-full justify-center px-1.5"
                indicatorClass="h-1.5 rounded-full bg-muted"
                rangeClass="rounded-full bg-primary"
                thumbClass="size-3.5 rounded-full border border-ring bg-primary-foreground hover:ring-2 hover:ring-ring/50 focus-visible:ring-2 focus-visible:ring-ring"
                onChange={({ value }) => {
                  if (typeof value === "number") changeVolume(value);
                }}
              />
            </View>
          </Popover>

          <Popover
            open={swapOpen()}
            placement="bottom"
            align="end"
            offset={6}
            onOpenChange={({ open }) => swapOpen.set(open)}
            trigger={
              <IconButton
                icon="panels"
                label={`${props.title()}换位`}
                tooltip="移动或换位"
                size="mediaCompact"
                selected={swapOpen()}
                disabled={props.filled()}
                testID={`multi-room-tile-move:${testKey()}`}
              />
            }
          >
            <View class="w-64 gap-0.5 p-1">
              <Text role="header" class="px-2 py-1 text-xs text-muted-foreground">
                移动或换位
              </Text>
              <If
                when={props.swapTargets().length === 0}
                else={
                  <Each
                    of={props.swapTargets()}
                    key={(target) => target.slotIndex}
                  >
                    {(target) => (
                      <Button
                        variant="row"
                        size="sm"
                        class="w-full justify-start"
                        testID={`multi-room-move-target:${testKey()}:${target().slotIndex}`}
                        onPress={() => {
                          props.onSwap(target().slotIndex);
                          swapOpen.set(false);
                        }}
                      >
                        <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                          {target().label}
                        </Text>
                        <If when={target().main}>
                          <Badge label="主" tone="primary" pill />
                        </If>
                      </Button>
                    )}
                  </Each>
                }
              >
                <Text class="px-2 py-2 text-sm text-muted-foreground">
                  没有可换位画面
                </Text>
              </If>
            </View>
          </Popover>

          <IconButton
            icon="refresh-cw"
            label={`刷新${props.title()}`}
            tooltip="刷新此路"
            size="mediaCompact"
            testID={`multi-room-tile-refresh:${testKey()}`}
            onPress={retry}
          />
          <IconButton
            icon={paused() ? "play" : "pause"}
            label={paused() ? `继续${props.title()}` : `暂停${props.title()}`}
            tooltip={paused() ? "继续" : "暂停"}
            size="mediaCompact"
            disabled={status() === "error" || status() === "loading"}
            testID={`multi-room-tile-pause:${testKey()}`}
            onPress={togglePause}
          />
          <If when={props.main()}>
            <IconButton
              icon={props.filled() ? "minimize-2" : "maximize-2"}
              label={props.filled() ? "退出铺满窗口" : "铺满窗口"}
              tooltip={props.filled() ? "退出铺满" : "铺满窗口"}
              size="mediaCompact"
              selected={props.filled()}
              testID={`multi-room-tile-fill:${testKey()}`}
              onPress={props.onFill}
            />
          </If>
          <IconButton
            icon="x"
            label={`移除${props.title()}`}
            tooltip="移除此路"
            size="mediaCompact"
            testID={`multi-room-tile-remove:${testKey()}`}
            onPress={props.onRemove}
          />
        </View>
      </View>

      <View class={footerClass()} style={{ pointerEvents: "none" }}>
        <Text class="text-xs font-medium leading-4 text-media-controls-foreground/90">
          {statusLabel(status(), clock(), started())}
        </Text>
        <Text class="min-w-0 flex-1 truncate text-right text-xs leading-4 text-media-controls-foreground/65">
          {props.slotLabel()}
        </Text>
      </View>
    </View>
  );
}
