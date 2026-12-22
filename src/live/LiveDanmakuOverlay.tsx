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
  safeArea,
  signal,
  Text,
  token,
  untracked,
  View,
} from "nsh";
import type { AnimatedValue, Signal, ViewStyle } from "nsh";
import type { DanmakuAppearance } from "rlive-native";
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
  rowWidth: Signal<number>;
  textWidth: Signal<number>;
  parts: readonly DanmakuContentPart[] | null;
  partWidths: Signal<Readonly<Record<number, number>>>;
  group: { key: string; count: Signal<number>; slotWidth: number } | null;
  timer?: number;
  removed: boolean;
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

function createScrollingBitmap(item: DanmakuItem, appearance: () => DanmakuAppearance) {
  const source = signal("");
  const loaded = signal("");
  const width = () => item.textWidth() + BITMAP_PADDING * 2;
  const height = () => Math.max(16, Math.round(appearance().fontSize * 1.4)) + BITMAP_PADDING * 2;
  effect(() => {
    const available = item.textWidth();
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

export function LiveDanmakuOverlay(props: {
  fixedTracks: Set<number>;
  messages: () => readonly LiveChatMessage[];
  appearance: () => DanmakuAppearance | undefined;
  mergeWindowSeconds: () => number;
}) {
  const items = signal<readonly DanmakuItem[]>([]);
  const zeroWidth = signal(0);
  const appearance = () => props.appearance() ?? DEFAULT_DANMAKU_APPEARANCE;
  const trackHeight = () => Math.max(16, Math.round(appearance().fontSize * 1.4));
  const countSlotWidth = () => (zeroWidth() || appearance().fontSize * 0.6) * DANMAKU_COUNT_SLOT_CH;
  const targets = new Map<string, DanmakuItem>();
  let aggregator = createDanmakuContentAggregator(false);
  const stageWidth = signal(0);
  let overlayHeight = 0;
  let laidOut = false;
  let nextTrack = 0;
  let nextKey = 0;
  let disposed = false;

  const textStyle = computed(() => danmakuTextStyle(appearance().fontSize));

  function clearAll(updateItems = true) {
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

  function admitBatch(batch: readonly LiveChatMessage[]) {
    const { area, opacity, speed } = appearance();
    const overlayWidth = stageWidth();
    if (overlayWidth <= 0 || overlayHeight <= 0 || opacity <= 0) return;
    const reduced = reduceMotion();
    const trackCount = Math.max(1, Math.floor((overlayHeight * area) / trackHeight()));
    const fixedCount = Math.max(1, Math.floor(overlayHeight / trackHeight()));
    const cap = reduced ? trackCount : trackCount * 2;
    const current = items();
    const times = Array<number>(trackCount).fill(0);
    let scrolling = 0;
    for (const item of current) {
      if (item.pinned || item.track >= trackCount) continue;
      scrolling++;
      const readyAt = item.exitAt - ((overlayWidth - TRACK_GAP) / Math.max(speed, item.speed)) * 1_000;
      times[item.track] = Math.max(times[item.track]!, readyAt);
    }
    const now = performance.now();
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
        existing.count.set(count);
        continue;
      }
      const pinned = message.isSelf === true;
      const track = pinned ? reserveFixedTrack(props.fixedTracks, fixedCount)
        : scrolling < cap ? availableTrack(times, nextTrack, now) : null;
      if (track === null) {
        if (key) forgetTarget(key);
        continue;
      }
      if (text.length > 0) parts = danmakuContentParts(message);
      const item: DanmakuItem = {
        id: nextKey++,
        text,
        track,
        pinned,
        startX: overlayWidth,
        speed,
        exitAt: Number.POSITIVE_INFINITY,
        offset: pinned || reduced ? null : createAnimatedValue(overlayWidth),
        color: message.color ?? null,
        rowWidth: signal(0),
        textWidth: signal(0),
        parts,
        partWidths: signal<Readonly<Record<number, number>>>({}),
        group: key ? { key, count: signal(1), slotWidth: Math.min(countSlotWidth(), overlayWidth / 3) } : null,
        removed: false,
      };
      if (key) targets.set(key, item);
      (list ??= current.slice()).push(item);
      if (pinned) continue;
      scrolling++;
      nextTrack = (track + 1) % trackCount;
      times[track] = Number.POSITIVE_INFINITY;
    }
    if (list !== null) items.set(list);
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
      style={platform.desktop ? overlayStyle : { ...overlayStyle, top: 48 + safeArea().top }}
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
          const maxWidth = () => current.offset ? current.startX : stageWidth();
          const stroke = () => appearance().fontStroke;
          const color = () => safeDanmuColor(current.color, token("media-danmaku-text"));
          const leadingSpace = current.pinned ? current.group?.slotWidth ?? 0 : 0;
          const rowWidth = current.rowWidth;
          const textWidth = current.textWidth;
          const bitmap = current.offset && !current.parts ? createScrollingBitmap(current, appearance) : null;
          const imageSize = () => appearance().fontSize * DANMAKU_IMAGE_SCALE;
          const contentMaxWidth = () =>
            Math.max(0, maxWidth() - leadingSpace - (current.group?.slotWidth ?? 0));
          const contentWidth = () => {
            const parts = current.parts;
            if (!parts) return textWidth();
            const widths = current.partWidths();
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
                left: current.pinned
                  ? Math.max(0, (stageWidth() - rowWidth()) / 2)
                  : 0,
                zIndex: current.pinned ? 1 : 0,
                top: current.track * trackHeight(),
                height: trackHeight(),
                maxWidth: maxWidth(),
                paddingLeft: leadingSpace,
                opacity: current.pinned && !rowWidth() ? 0 : appearance().opacity,
                translate: current.offset ?? 0,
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
                              current.partWidths.update((previous) =>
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
              <If when={current.group}>
                {(group) => (
                  <Text
                    style={[
                      textStyle(),
                      {
                        width: group().slotWidth,
                        color: color(),
                        flexShrink: 0,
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
                      if (!current.group) return;
                      const count = danmakuCountSuffix(current.group.count());
                      context.save();
                      context.beginPath();
                      context.rect(x + availableWidth, 0, current.group.slotWidth, height);
                      context.clip();
                      paintCanvasText(
                        context,
                        count,
                        x + availableWidth,
                        baseline,
                        strokeWidth,
                        color(),
                      );
                      context.restore();
                      return;
                    }

                    const widths = current.partWidths();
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
                    if (!current.group) return;
                    const count = danmakuCountSuffix(current.group.count());
                    const groupX = strokeWidth + clipWidth;
                    context.save();
                    context.beginPath();
                    context.rect(groupX, 0, current.group.slotWidth, height);
                    context.clip();
                    paintCanvasText(context, count, groupX, baseline, strokeWidth, color());
                    context.restore();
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
