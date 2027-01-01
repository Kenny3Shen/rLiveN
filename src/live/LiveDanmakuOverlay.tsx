import {
  Canvas,
  Easing,
  Image,
  OffscreenCanvas,
  cleanup,
  computed,
  createAnimatedValue,
  effect,
  pixelRatio,
  platform,
  reduceMotion,
  signal,
  Text,
  token,
  untracked,
  View,
} from "nsh";
import type { AnimatedValue, CanvasRenderingContext2D, Signal, ViewStyle } from "nsh";
import type { DanmakuAppearance } from "rlive-native";
import { NativeDanmaku, overlayColor } from "../player/NativeDanmaku";
import {
  createDanmakuContentAggregator,
  DANMAKU_COUNT_SLOT_CH,
  danmakuCountSuffix,
} from "../shared/danmakuAggregation";
import { safeDanmuColor } from "../shared/danmakuColor";
import { DEFAULT_DANMAKU_APPEARANCE } from "../settings/danmakuAppearance";
import { reserveFixedTrack } from "./danmakuTracks";
import {
  DANMAKU_IMAGE_HORIZONTAL_GAP,
  DANMAKU_IMAGE_SCALE,
  DanmakuImageAttachment,
  danmakuContentParts,
  type DanmakuContentPart,
} from "./danmakuContent";
import {
  DANMAKU_TEXT_SHADOW,
  danmakuCanvasFont,
  danmakuTextStyle,
  fitCanvasText,
  paintCanvasText,
} from "./danmakuCanvasText";
import type { LiveChatMessage } from "./types";

const STATIC_MS = 4_000;
const SELF_DISPLAY_MS = 15_000;
const TRACK_GAP = 4;
const BITMAP_PADDING = 6;
const ANDROID_MOUNTS_PER_FRAME = 8;

type DanmakuItem = {
  id: number;
  text: string;
  track: number;
  pinned: boolean;
  startX: number;
  speed: number;
  exitAt: number;
  offset: AnimatedValue | null;
  color: string | null;
  parts: readonly DanmakuContentPart[] | null;
  group: { key: string; count: Signal<number>; slotWidth: number } | null;
  timer?: number;
  removed: boolean;
  queuedAt?: number;
};

const overlayStyle: ViewStyle = {
  position: "absolute",
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  zIndex: 1,
  overflow: "hidden",
  pointerEvents: "none",
};

function normalizeText(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

function createScrollingBitmap(
  item: DanmakuItem,
  textWidth: () => number,
  appearance: () => DanmakuAppearance,
) {
  const source = signal("");
  const loaded = signal("");
  const width = () => textWidth() + BITMAP_PADDING * 2;
  const height = () => Math.max(16, Math.round(appearance().fontSize * 1.4)) + BITMAP_PADDING * 2;
  effect(() => {
    const available = textWidth();
    const { fontSize, fontStroke } = appearance();
    untracked(() => {
      source.set("");
      loaded.set("");
    });
    if (available <= 0 || fontStroke > 0) return;
    const canvas = new OffscreenCanvas(width(), height());
    const context = canvas.getContext("2d");
    context.font = danmakuCanvasFont(fontSize);
    context.textBaseline = "middle";
    const text = fitCanvasText(context, item.text, available);
    if (!text) return;
    const color = safeDanmuColor(item.color, token("media-danmaku-text"));
    paintCanvasText(context, text, BITMAP_PADDING, canvas.height / 2, 0, color);
    let active = true;
    let url = "";
    void canvas.convertToBlob({ scale: pixelRatio() }).then((blob) => {
      if (!active) return;
      url = URL.createObjectURL(blob);
      source.set(url);
    }).catch(() => undefined);
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  });
  return { source, loaded, width, height, ready: () => !!source() && loaded() === source() };
}

function availableTrack(times: readonly number[], start: number, now: number) {
  for (let distance = 0; distance < times.length; distance += 1) {
    const track = (start + distance) % times.length;
    if (times[track]! <= now) return track;
  }
  return null;
}

type LiveOverlayProps = {
  fixedTracks: Set<number>;
  messages: () => readonly LiveChatMessage[];
  appearance: () => DanmakuAppearance | undefined;
  mergeWindowSeconds: () => number;
  positionMs?: () => number;
  playing?: () => boolean;
  benchmark?: boolean;
  rate?: () => number;
  reservedLanes?: () => number[];
};

export function LiveDanmakuOverlay(props: LiveOverlayProps) {
  if (!props.positionMs) return CanvasOverlay(props);
  const position = props.positionMs;
  return (
    <View style={overlayStyle} accessibilityElementsHidden>
      <NativeDanmaku
        testID="live-danmaku-overlay"
        appearance={() => props.appearance() ?? DEFAULT_DANMAKU_APPEARANCE}
        mergeWindowSeconds={props.mergeWindowSeconds}
        clock={() => ({ positionMs: position(), rate: props.rate?.() ?? 1, playing: props.playing?.() ?? true, seek: false })}
        connect={(submit) => {
          let sequence = 0;
          effect(() => submit({ reservedLanes: props.reservedLanes?.() ?? [] }));
          effect(() => {
            const batch = props.messages();
            if (!batch.length) return;
            untracked(() => {
              const timeMs = position();
              submit({ batch: { live: true, items: batch.map((message) => ({
                id: ++sequence, timeMs, text: normalizeText(message.text), color: overlayColor(message.color),
                own: !!message.isSelf, mode: message.isSelf ? 5 : 1, mergeable: message.kind === "chat",
                spans: danmakuContentParts(message)?.map((part) => part.type === "text" ? { text: part.text } : { image: part.url }),
              })) } });
            });
          });
        }}
        fallback={() => <If when={props.playing?.() ?? true}><CanvasOverlay {...props} /></If>}
      />
    </View>
  );
}

function CanvasOverlay(props: LiveOverlayProps) {
  const items = signal<readonly DanmakuItem[]>([]);
  const waiting: DanmakuItem[] = [];
  const stats = props.benchmark ? {
    admitted: 0, merged: 0, droppedCapacity: 0, droppedCollision: 0, started: 0, totalWaitMs: 0, maxWaitMs: 0,
  } : undefined;
  if (stats) {
    const report = setInterval(() => {
      console.log("danmaku-canvas", JSON.stringify({ ...stats, mounted: items().length, waiting: waiting.length }));
    }, 10_000);
    cleanup(() => clearInterval(report));
  }
  let mountFrame: number | undefined;
  const zeroWidth = signal(0);
  const appearance = () => props.appearance() ?? DEFAULT_DANMAKU_APPEARANCE;
  const trackHeight = () => Math.max(16, Math.round(appearance().fontSize * 1.4));
  const countSlotWidth = () => (zeroWidth() || appearance().fontSize * 0.6) * DANMAKU_COUNT_SLOT_CH;
  const targets = new Map<string, DanmakuItem>();
  let aggregator = createDanmakuContentAggregator(false);
  const stageWidth = signal(0);
  let measure: CanvasRenderingContext2D | undefined;
  let overlayHeight = 0;
  let laidOut = false;
  let nextTrack = 0;
  let nextKey = 0;
  let disposed = false;

  const textStyle = computed(() => danmakuTextStyle(appearance().fontSize));

  function clearAll(updateItems = true) {
    cancelAnimationFrame(mountFrame);
    mountFrame = undefined;
    waiting.length = 0;
    const list = untracked(items);
    for (const item of list) {
      item.removed = true;
      if (item.pinned) props.fixedTracks.delete(item.track);
      clearTimeout(item.timer);
      void item.offset?.stop().catch(() => undefined);
    }
    targets.clear();
    aggregator.clear();
    if (updateItems && list.length > 0) items.set([]);
    nextTrack = 0;
  }

  function forgetTarget(key: string) {
    targets.delete(key);
    aggregator.forget(key);
  }

  function removeItem(item: DanmakuItem) {
    if (disposed || item.removed) return;
    item.removed = true;
    if (item.pinned) props.fixedTracks.delete(item.track);
    if (item.group && targets.get(item.group.key) === item) forgetTarget(item.group.key);
    items.update((list) => list.filter((entry) => entry !== item));
  }

  function startItem(item: DanmakuItem, width: number) {
    if (disposed || item.removed || item.timer !== undefined || Number.isFinite(item.exitAt) || width <= 0) return;
    if (stats && item.queuedAt !== undefined) {
      const wait = Math.round(performance.now() - item.queuedAt);
      stats.started++;
      stats.totalWaitMs += wait;
      stats.maxWaitMs = Math.max(stats.maxWaitMs, wait);
    }
    const finish = () => removeItem(item);
    if (!item.offset) {
      item.timer = setTimeout(finish, item.pinned ? SELF_DISPLAY_MS : STATIC_MS);
      return;
    }
    const duration = ((item.startX + width) / item.speed) * 1_000;
    item.exitAt = performance.now() + duration;
    void item.offset.timing(-width, { duration, easing: Easing.linear, frameRate: 120 })
      .then(finish, finish);
  }

  function mountWaiting() {
    mountFrame = undefined;
    if (disposed || !waiting.length) return;
    const next = waiting.splice(0, ANDROID_MOUNTS_PER_FRAME);
    items.update((list) => list.concat(next));
    if (waiting.length) mountFrame = requestAnimationFrame(mountWaiting);
  }

  function admitBatch(batch: readonly LiveChatMessage[]) {
    const { area, opacity, speed } = appearance();
    const overlayWidth = stageWidth();
    if (overlayWidth <= 0 || overlayHeight <= 0 || opacity <= 0) return;
    const startX = Math.max(0, overlayWidth - 1);
    const reduced = reduceMotion();
    const trackCount = Math.max(1, Math.floor((overlayHeight * area) / trackHeight()));
    const fixedCount = Math.max(1, Math.floor(overlayHeight / trackHeight()));
    const cap = reduced ? trackCount : trackCount * 2;
    const current = items();
    const times = Array<number>(trackCount).fill(0);
    let scrolling = 0;
    const reserved = waiting.length ? current.concat(waiting) : current;
    for (const item of reserved) {
      if (item.pinned || item.track >= trackCount) continue;
      scrolling++;
      const readyAt = item.exitAt - ((overlayWidth - TRACK_GAP) / Math.max(speed, item.speed)) * 1_000;
      times[item.track] = Math.max(times[item.track]!, readyAt);
    }
    const now = performance.now();
    const stagger = platform.os === "android" && !reduced;
    let immediate = 0;
    let list: DanmakuItem[] | null = null;
    for (const message of batch) {
      const text = normalizeText(message.text);
      let parts: readonly DanmakuContentPart[] | null = null;
      if (text.length === 0) {
        parts = danmakuContentParts(message);
        if (!parts) continue;
      }
      const { key, count } =
        message.kind === "chat"
          ? aggregator.aggregate({ kind: "chat", content: message.text, is_self: message.isSelf, ts: message.ts })
          : { key: null, count: 1 };
      const existing = key ? targets.get(key)?.group : null;
      if (existing && count > 1) {
        if (stats) stats.merged++;
        existing.count.set(count);
        continue;
      }
      const pinned = message.isSelf === true;
      const track = pinned ? reserveFixedTrack(props.fixedTracks, fixedCount)
        : scrolling < cap ? availableTrack(times, nextTrack, now) : null;
      if (track === null) {
        if (stats) {
          if (!pinned && scrolling >= cap) stats.droppedCapacity++;
          else stats.droppedCollision++;
        }
        if (key) forgetTarget(key);
        continue;
      }
      if (text.length > 0) parts = danmakuContentParts(message);
      const item: DanmakuItem = {
        id: nextKey++,
        text,
        track,
        pinned,
        startX,
        speed,
        exitAt: Number.POSITIVE_INFINITY,
        offset: pinned || reduced ? null : createAnimatedValue(startX),
        color: message.color ?? null,
        parts,
        group: key ? { key, count: signal(1), slotWidth: Math.min(countSlotWidth(), overlayWidth / 3) } : null,
        removed: false,
      };
      if (stats) {
        stats.admitted++;
        item.queuedAt = now;
      }
      if (key) targets.set(key, item);
      if (!pinned && stagger && (waiting.length > 0 || immediate >= ANDROID_MOUNTS_PER_FRAME)) {
        waiting.push(item);
      } else {
        (list ??= current.slice()).push(item);
        if (!pinned) immediate++;
      }
      if (pinned) continue;
      scrolling++;
      nextTrack = (track + 1) % trackCount;
      times[track] = Number.POSITIVE_INFINITY;
    }
    if (list !== null) items.set(list);
    if (waiting.length && mountFrame === undefined) mountFrame = requestAnimationFrame(mountWaiting);
  }

  function handleLayout(bounds: { size: { width: number; height: number } }) {
    const width = Number.isFinite(bounds.size.width) ? Math.max(0, bounds.size.width) : 0;
    const height = Number.isFinite(bounds.size.height) ? Math.max(0, bounds.size.height) : 0;
    stageWidth.set(width);
    overlayHeight = height;
    if (!laidOut && width > 0 && height > 0) {
      laidOut = true;
      const batch = props.messages();
      if (batch.length > 0) admitBatch(batch);
    }
  }

  let layoutFontSize: number | null = null;
  let layoutArea: number | null = null;
  effect(() => {
    const { fontSize, area } = appearance();
    if (layoutFontSize === fontSize && layoutArea === area) return;
    const initialized = layoutFontSize !== null;
    layoutFontSize = fontSize;
    layoutArea = area;
    if (initialized) untracked(() => clearAll());
  });

  effect(() => {
    reduceMotion();
    const window = props.mergeWindowSeconds();
    untracked(() => clearAll());
    aggregator = createDanmakuContentAggregator(window > 0, window * 1_000);
  });

  effect(() => {
    const batch = props.messages();
    if (batch.length > 0) untracked(() => admitBatch(batch));
  });

  cleanup(() => {
    disposed = true;
    clearAll(false);
  });

  return (
    <View
      testID="live-danmaku-overlay"
      accessibilityElementsHidden
      style={overlayStyle}
      onLayout={(event) => handleLayout(event.bounds)}
    >
      <Text
        style={[textStyle(), { position: "absolute", left: 0, top: 0, opacity: 0 }]}
        onLayout={({ bounds }) => zeroWidth.set(bounds.size.width)}
      >
        0
      </Text>
      <Each of={items()} key={(item) => item.id}>
        {(item) => {
          const current = item();
          const offset = computed(() => {
            if (!current.offset) return 0;
            const width = stageWidth();
            if (width >= current.startX || width <= 0) return current.offset;
            return current.offset.interpolate({
              inputRange: [0, current.startX], outputRange: [0, width - 1], extrapolateLeft: "extend",
            });
          });
          const maxWidth = () => current.offset ? current.startX : stageWidth();
          const stroke = () => appearance().fontStroke;
          const color = () => safeDanmuColor(current.color, token("media-danmaku-text"));
          const leadingSpace = current.pinned ? current.group?.slotWidth ?? 0 : 0;
          const imageSize = () => appearance().fontSize * DANMAKU_IMAGE_SCALE;
          const contentMaxWidth = () =>
            Math.max(0, maxWidth() - leadingSpace - (current.group?.slotWidth ?? 0));
          function drawCount(context: CanvasRenderingContext2D, start: number, height: number) {
            const group = current.group;
            if (!group || group.count() <= 1) return;
            context.save();
            context.beginPath();
            context.rect(start, 0, group.slotWidth, height);
            context.clip();
            paintCanvasText(context, danmakuCountSuffix(group.count()), start, height / 2, stroke(), color());
            context.restore();
          }
          if (platform.os === "android" && current.offset && !current.parts) {
            const font = danmakuCanvasFont(appearance().fontSize);
            if (measure?.font !== font) {
              measure = new OffscreenCanvas(1, 1).getContext("2d");
              measure.font = font;
            }
            const limit = contentMaxWidth();
            const measured = Math.max(1, Math.ceil(measure.measureText(current.text).width));
            const text = measured > limit ? fitCanvasText(measure, current.text, limit) : current.text;
            const width = Math.min(measured, limit);
            const row = width + (current.group?.slotWidth ?? 0);
            return (
              <Canvas
                testID={`live-danmaku-item:${current.id}`}
                accessible={false}
                style={{
                  position: "absolute",
                  left: -BITMAP_PADDING,
                  top: current.track * trackHeight(),
                  width: row + BITMAP_PADDING * 2,
                  height: trackHeight(),
                  opacity: appearance().opacity,
                  translate: offset(),
                }}
                onLayout={() => startItem(current, row)}
                draw={(context) => {
                  context.font = font;
                  context.textBaseline = "middle";
                  context.lineCap = "round";
                  context.lineJoin = "round";
                  paintCanvasText(context, text, BITMAP_PADDING, trackHeight() / 2, stroke(), color());
                  drawCount(context, BITMAP_PADDING + width, trackHeight());
                }}
              />
            );
          }
          const rowWidth = signal(0);
          const textWidth = signal(0);
          const partWidths = signal<Readonly<Record<number, number>>>({});
          const bitmap = current.offset && !current.parts
            ? createScrollingBitmap(current, textWidth, appearance)
            : null;
          const contentWidth = () => {
            const parts = current.parts;
            if (!parts) return textWidth();
            const widths = partWidths();
            let width = 0;
            for (let index = 0; index < parts.length; index += 1) {
              const part = parts[index]!;
              width +=
                part.type === "text"
                  ? widths[index] ?? 0
                  : imageSize() + DANMAKU_IMAGE_HORIZONTAL_GAP;
            }
            return Math.min(width, contentMaxWidth());
          };
          return (
            <View
              testID={`live-danmaku-item:${current.id}`}
              class="absolute flex-row items-center"
              style={{
                alignSelf: current.pinned ? "center" : "auto",
                left: current.pinned ? undefined : 0,
                zIndex: current.pinned ? 1 : 0,
                top: current.track * trackHeight(),
                height: trackHeight(),
                maxWidth: maxWidth(),
                paddingLeft: leadingSpace,
                paddingRight: current.group?.slotWidth ?? 0,
                opacity: current.pinned && !rowWidth() ? 0 : appearance().opacity,
                translate: offset(),
              }}
              onLayout={({ bounds }) => {
                rowWidth.set(bounds.size.width);
                startItem(current, bounds.size.width);
              }}
            >
              <If
                when={current.parts}
                else={
                  <Text
                    testID={`live-danmaku-text:${current.id}`}
                    style={[
                      textStyle(),
                      { color: color(), flexShrink: 1 },
                      stroke() > 0 || bitmap?.ready() ? { opacity: 0 } : null,
                    ]}
                    onLayout={({ bounds }) => textWidth.set(bounds.size.width)}
                  >
                    {current.text}
                  </Text>
                }
              >
                {(parts) => (
                  <View
                    class="flex-row items-center overflow-hidden"
                    style={{ height: trackHeight(), maxWidth: contentMaxWidth() }}
                  >
                    <Each of={parts()} key="index">
                      {(part, index) => {
                        const value = part();
                        return value.type === "text" ? (
                          <Text
                            style={[
                              textStyle(),
                              { color: color(), flexShrink: 1, minWidth: 0 },
                              stroke() > 0 ? { opacity: 0 } : null,
                            ]}
                            onLayout={({ bounds }) => {
                              const width = bounds.size.width;
                              const partIndex = index();
                              partWidths.update((previous) =>
                                previous[partIndex] === width
                                  ? previous
                                  : { ...previous, [partIndex]: width },
                              );
                            }}
                          >
                            {value.text}
                          </Text>
                        ) : (
                          <DanmakuImageAttachment
                            url={value.url}
                            size={imageSize()}
                            fallbackColor={color()}
                            fallbackTextShadow={DANMAKU_TEXT_SHADOW}
                            testID={`live-danmaku-image:${current.id}:${index()}`}
                          />
                        );
                      }}
                    </Each>
                  </View>
                )}
              </If>
              {bitmap?.source() ? (
                <Image
                  src={bitmap.source()}
                  fadeDuration={0}
                  onLoad={() => bitmap.loaded.set(bitmap.source())}
                  onError={() => bitmap.loaded.set("")}
                  style={{
                    position: "absolute", left: -BITMAP_PADDING, top: -BITMAP_PADDING,
                    width: bitmap.width(), height: bitmap.height(), objectFit: "fill",
                    opacity: bitmap.ready() ? 1 : 0,
                  }}
                />
              ) : null}
              <If when={current.group && current.group.count() > 1 ? current.group : null}>
                {(group) => (
                  <Text
                    style={[
                      textStyle(),
                      {
                        position: "absolute",
                        right: 0,
                        width: group().slotWidth,
                        color: color(),
                        textOverflow: "clip",
                      },
                      stroke() > 0 ? { opacity: 0 } : null,
                    ]}
                  >
                    {danmakuCountSuffix(group().count())}
                  </Text>
                )}
              </If>
              <If when={stroke() > 0}>
                <Canvas
                  accessible={false}
                  style={{
                    position: "absolute",
                    left: leadingSpace - stroke(),
                    top: 0,
                    width: Math.max(0, rowWidth() - leadingSpace + stroke() * 2),
                    height: trackHeight(),
                    pointerEvents: "none",
                  }}
                  draw={(context) => {
                    const strokeWidth = stroke();
                    if (strokeWidth <= 0) return;
                    const height = trackHeight();
                    const baseline = height / 2;
                    context.font = danmakuCanvasFont(appearance().fontSize);
                    context.textBaseline = "middle";
                    context.lineCap = "round";
                    context.lineJoin = "round";
                    const parts = current.parts;
                    if (!parts) {
                      const availableWidth = textWidth();
                      if (availableWidth <= 0) return;
                      const x = strokeWidth;
                      paintCanvasText(
                        context,
                        fitCanvasText(context, current.text, availableWidth),
                        x,
                        baseline,
                        strokeWidth,
                        color(),
                      );
                      drawCount(context, x + availableWidth, height);
                      return;
                    }

                    const widths = partWidths();
                    for (let index = 0; index < parts.length; index += 1) {
                      if (parts[index]!.type === "text" && widths[index] === undefined) return;
                    }
                    const clipWidth = contentWidth();
                    if (clipWidth <= 0) return;
                    context.save();
                    context.beginPath();
                    context.rect(strokeWidth, 0, clipWidth, height);
                    context.clip();
                    let x = strokeWidth;
                    for (let index = 0; index < parts.length; index += 1) {
                      const part = parts[index]!;
                      if (part.type === "text") {
                        const width = widths[index]!;
                        paintCanvasText(
                          context,
                          fitCanvasText(context, part.text, width),
                          x,
                          baseline,
                          strokeWidth,
                          color(),
                        );
                        x += width;
                      } else {
                        x += imageSize() + DANMAKU_IMAGE_HORIZONTAL_GAP;
                      }
                    }
                    context.restore();
                    drawCount(context, strokeWidth + clipWidth, height);
                  }}
                />
              </If>
            </View>
          );
        }}
      </Each>
    </View>
  );
}
