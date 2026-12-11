import { Canvas, cleanup, effect, reduceMotion, signal, token } from "nsh";
import type { CanvasRenderingContext2D } from "nsh";
import { ImageCache, type DanmakuAppearance } from "rlive-native";
import { normalizeDanmakuImageUrl } from "../shared/danmakuContent";
import { safeDanmuColor } from "../shared/danmakuColor";
import type { DanmakuContentSpan } from "../shared/types/live";
import {
  DANMAKU_IMAGE_FALLBACK_TEXT,
  DANMAKU_IMAGE_HORIZONTAL_GAP,
  DANMAKU_IMAGE_SCALE,
} from "../live/danmakuContent";
import type { RecordedDanmakuEntry } from "../features/recording/recordedDanmaku";
import {
  layoutRecordedDanmaku,
  visibleRecordedDanmaku,
  type RecordedDanmakuLayout,
} from "./recordedDanmakuLayout";

const REDUCED_MOTION_LIFETIME_MS = 4_000;
const MIN_DANMAKU_LIFETIME_MS = 3_500;
const MAX_DANMAKU_LIFETIME_MS = 30_000;
const HORIZONTAL_PADDING = 20;
const FADE_OUT_MS = 500;
const LANE_GAP_RATIO = 0.6;
const LINE_HEIGHT_RATIO = 1.4;

type RecordedDanmakuSegment =
  | { readonly type: "text"; readonly text: string; readonly width: number }
  | {
      readonly type: "image";
      readonly url: string;
      readonly size: number;
      readonly width: number;
    };

type CachedImage =
  | { readonly state: "loading" }
  | { readonly state: "failed" }
  | { readonly state: "ready"; readonly source: string };

type LayoutCache = {
  width: number;
  height: number;
  entries: readonly RecordedDanmakuEntry[];
  fontSize: number;
  area: number;
  speed: number;
  fontStroke: number;
  mergeWindowMs: number;
  reducedMotion: boolean;
  layout: RecordedDanmakuLayout;
};

/**
 * 由真实媒体时间驱动的录制回放飘屏。
 *
 * `mediaTime` 必须来自播放器的 `onProgress.currentTime`；播放中只在两个进度
 * 事件之间按墙钟和倍率短暂外推，每次收到真实时间都会重新对齐。暂停、缓冲或
 * 结束时调用方把 `playing` 置为 false，画面冻结在最近的媒体时间。
 */
export function RecordedDanmakuOverlay(props: {
  entries: () => readonly RecordedDanmakuEntry[];
  appearance: () => DanmakuAppearance;
  mergeWindowSeconds: () => number;
  mediaTime: () => number;
  playing: () => boolean;
  playbackRate: () => number;
}) {
  const frameTick = signal(0);
  const imageRevision = signal(0);
  const images = new Map<string, CachedImage>();
  const segmentCache = new Map<string, readonly RecordedDanmakuSegment[] | null>();
  let layoutCache: LayoutCache | null = null;
  let anchorMediaMs = 0;
  let anchorWallMs = performance.now();
  let disposed = false;

  cleanup(() => {
    disposed = true;
    images.clear();
    segmentCache.clear();
    layoutCache = null;
  });

  effect(() => {
    const media = props.mediaTime();
    anchorMediaMs = Number.isFinite(media) ? Math.max(0, media * 1_000) : 0;
    anchorWallMs = performance.now();
    frameTick.update((value) => value + 1);

    if (!props.playing()) return;
    let active = true;
    let animationFrame = 0;
    const tick = () => {
      if (!active || disposed) return;
      frameTick.update((value) => value + 1);
      animationFrame = requestAnimationFrame(tick);
    };
    animationFrame = requestAnimationFrame(tick);
    return () => {
      active = false;
      cancelAnimationFrame(animationFrame);
    };
  });

  function mediaNowMs(): number {
    if (!props.playing()) return Math.max(0, anchorMediaMs);
    const rate = props.playbackRate();
    return Math.max(
      0,
      anchorMediaMs + (performance.now() - anchorWallMs) * (rate > 0 ? rate : 1),
    );
  }

  function imageSource(url: string): CachedImage {
    const existing = images.get(url);
    if (existing) return existing;
    images.set(url, { state: "loading" });
    void ImageCache.source(url)
      .then((source) => {
        if (disposed) return;
        images.set(
          url,
          source?.trim()
            ? { state: "ready", source: source.trim() }
            : { state: "failed" },
        );
        imageRevision.update((value) => value + 1);
      })
      .catch(() => {
        if (disposed) return;
        images.set(url, { state: "failed" });
        imageRevision.update((value) => value + 1);
      });
    return { state: "loading" };
  }

  function richSpans(entry: RecordedDanmakuEntry, count: number): readonly DanmakuContentSpan[] | null {
    const raw = entry.event.spans;
    if (!Array.isArray(raw) || raw.length === 0) return null;
    const spans: DanmakuContentSpan[] = [];
    let hasImage = false;
    for (const span of raw) {
      if (span.type === "text") {
        if (span.text) spans.push({ type: "text", text: span.text });
        continue;
      }
      const imageUrl = normalizeDanmakuImageUrl(span.image_url);
      if (!imageUrl) continue;
      spans.push({ type: "image", image_url: imageUrl, large: span.large === true });
      hasImage = true;
    }
    if (!hasImage || spans.length === 0) return null;

    const first = spans[0];
    if (
      entry.event.kind === "super_chat" &&
      !(first?.type === "text" && first.text.trimStart().startsWith("【SC】"))
    ) {
      spans.unshift({ type: "text", text: "【SC】" });
    }
    if (count > 1) {
      const suffix = ` ×${count}`;
      const last = spans.at(-1);
      if (last?.type === "text") {
        spans[spans.length - 1] = { type: "text", text: `${last.text}${suffix}` };
      } else {
        spans.push({ type: "text", text: suffix });
      }
    }
    return spans;
  }

  function segmentsFor(
    context: CanvasRenderingContext2D,
    entry: RecordedDanmakuEntry,
    count: number,
    fontSize: number,
  ): readonly RecordedDanmakuSegment[] | null {
    const key = `${entry.sequence}:${count}`;
    const cached = segmentCache.get(key);
    if (cached !== undefined) return cached;
    const spans = richSpans(entry, count);
    if (spans === null) {
      segmentCache.set(key, null);
      return null;
    }
    const imageSize = Math.max(1, fontSize * DANMAKU_IMAGE_SCALE);
    const segments: RecordedDanmakuSegment[] = [];
    for (const span of spans) {
      if (span.type === "text") {
        if (span.text) {
          segments.push({
            type: "text",
            text: span.text,
            width: context.measureText(span.text).width,
          });
        }
        continue;
      }
      segments.push({
        type: "image",
        url: span.image_url,
        size: imageSize,
        width: imageSize + DANMAKU_IMAGE_HORIZONTAL_GAP,
      });
    }
    segmentCache.set(key, segments);
    return segments;
  }

  function applyTextStyle(
    context: CanvasRenderingContext2D,
    fontSize: number,
    fontStroke: number,
  ) {
    context.font = `700 ${fontSize}px ${token("font-sans")}`;
    context.textBaseline = "middle";
    context.lineJoin = "round";
    if (fontStroke > 0) {
      context.lineWidth = fontStroke * 2;
    }
  }

  function segmentsWidth(segments: readonly RecordedDanmakuSegment[]): number {
    let width = 0;
    for (const segment of segments) width += segment.width;
    return width;
  }

  function scrollingLifetime(width: number, stageWidth: number, speed: number): number {
    const travelDistance = stageWidth + width + HORIZONTAL_PADDING * 2;
    return Math.min(
      MAX_DANMAKU_LIFETIME_MS,
      Math.max(MIN_DANMAKU_LIFETIME_MS, (travelDistance / Math.max(1, speed)) * 1_000),
    );
  }

  function buildLayout(
    context: CanvasRenderingContext2D,
    width: number,
    height: number,
    entries: readonly RecordedDanmakuEntry[],
    appearance: DanmakuAppearance,
    mergeWindowMs: number,
    reduced: boolean,
  ): RecordedDanmakuLayout {
    applyTextStyle(context, appearance.fontSize, appearance.fontStroke);
    segmentCache.clear();
    const lineHeight = Math.max(16, Math.round(appearance.fontSize * LINE_HEIGHT_RATIO));
    const usableHeight = Math.max(lineHeight, height * appearance.area);
    const laneCount = Math.max(1, Math.floor((usableHeight - HORIZONTAL_PADDING) / lineHeight));
    const maxLifetime = reduced
      ? REDUCED_MOTION_LIFETIME_MS
      : scrollingLifetime(width + appearance.fontSize * 8, width, appearance.speed);
    const strokePadding = appearance.fontStroke > 0 ? appearance.fontStroke * 2 : 0;
    return layoutRecordedDanmaku(entries, {
      laneCount,
      stageWidth: width,
      padding: HORIZONTAL_PADDING,
      laneGap: appearance.fontSize * LANE_GAP_RATIO,
      measure: (text, entry, count) => {
        const segments = segmentsFor(context, entry, count, appearance.fontSize);
        const measured =
          segments === null ? context.measureText(text).width : segmentsWidth(segments);
        return measured + strokePadding;
      },
      lifetimeFor: (textWidth) =>
        reduced
          ? REDUCED_MOTION_LIFETIME_MS
          : scrollingLifetime(textWidth, width, appearance.speed),
      staticLayout: reduced,
      mergeWindowMs,
      maxGroupSpanMs: maxLifetime,
    });
  }

  function paintSegments(
    context: CanvasRenderingContext2D,
    segments: readonly RecordedDanmakuSegment[],
    x: number,
    y: number,
    fontSize: number,
    fontStroke: number,
    color: string,
  ) {
    let cursor = x;
    for (const segment of segments) {
      if (segment.type === "text") {
        if (fontStroke > 0) {
          context.strokeStyle = "rgba(0,0,0,.92)";
          context.strokeText(segment.text, cursor, y);
        }
        context.fillStyle = color;
        context.fillText(segment.text, cursor, y);
        cursor += segment.width;
        continue;
      }

      const image = imageSource(segment.url);
      if (image.state === "ready") {
        context.drawImage(
          image.source,
          cursor + DANMAKU_IMAGE_HORIZONTAL_GAP / 2,
          y - segment.size / 2,
          segment.size,
          segment.size,
        );
      } else {
        const previousAlign = context.textAlign;
        context.textAlign = "center";
        context.fillStyle = color;
        context.font = `700 ${Math.max(8, fontSize * 0.45)}px ${token("font-sans")}`;
        context.fillText(
          DANMAKU_IMAGE_FALLBACK_TEXT,
          cursor + segment.width / 2,
          y,
        );
        context.textAlign = previousAlign;
        context.font = `700 ${fontSize}px ${token("font-sans")}`;
      }
      cursor += segment.width;
    }
  }

  function draw(context: CanvasRenderingContext2D, size: { width: number; height: number }) {
    const width = size.width;
    const height = size.height;
    frameTick();
    imageRevision();
    context.clearRect(0, 0, width, height);
    if (width <= 1 || height <= 1) return;

    const entries = props.entries();
    const appearance = props.appearance();
    const mergeWindowMs = Math.max(0, Math.round(props.mergeWindowSeconds() * 1_000));
    const reduced = reduceMotion();
    if (entries.length === 0 || appearance.opacity <= 0) {
      layoutCache = null;
      return;
    }

    const cache = layoutCache;
    let layout: RecordedDanmakuLayout;
    if (
      cache === null ||
      cache.width !== width ||
      cache.height !== height ||
      cache.entries !== entries ||
      cache.fontSize !== appearance.fontSize ||
      cache.area !== appearance.area ||
      cache.speed !== appearance.speed ||
      cache.fontStroke !== appearance.fontStroke ||
      cache.mergeWindowMs !== mergeWindowMs ||
      cache.reducedMotion !== reduced
    ) {
      layout = buildLayout(context, width, height, entries, appearance, mergeWindowMs, reduced);
      layoutCache = {
        width,
        height,
        entries,
        fontSize: appearance.fontSize,
        area: appearance.area,
        speed: appearance.speed,
        fontStroke: appearance.fontStroke,
        mergeWindowMs,
        reducedMotion: reduced,
        layout,
      };
    } else {
      layout = cache.layout;
    }
    const lineHeight = Math.max(16, Math.round(appearance.fontSize * LINE_HEIGHT_RATIO));
    const defaultColor = token("media-danmaku-text");
    const superChatColor = token("media-heat");
    applyTextStyle(context, appearance.fontSize, appearance.fontStroke);

    for (const bullet of visibleRecordedDanmaku(layout, mediaNowMs())) {
      const { placement } = bullet;
      const x = reduced
        ? Math.max(HORIZONTAL_PADDING, width - placement.width - HORIZONTAL_PADDING)
        : width +
          HORIZONTAL_PADDING -
          (width + placement.width + HORIZONTAL_PADDING * 2) * bullet.progress;
      const y = HORIZONTAL_PADDING + appearance.fontSize / 2 + placement.lane * lineHeight;
      const remaining = placement.lifetimeMs - bullet.ageMs;
      const fade = Math.min(1, Math.max(0, remaining / FADE_OUT_MS));
      context.globalAlpha = appearance.opacity * fade;
      const color = safeDanmuColor(
        placement.entry.event.color,
        placement.entry.event.kind === "super_chat" ? superChatColor : defaultColor,
      );
      const segments = segmentsFor(context, placement.entry, bullet.count, appearance.fontSize);
      if (segments === null) {
        if (appearance.fontStroke > 0) {
          context.strokeStyle = "rgba(0,0,0,.92)";
          context.strokeText(bullet.text, x, y);
        }
        context.fillStyle = color;
        context.fillText(bullet.text, x, y);
      } else {
        paintSegments(
          context,
          segments,
          x,
          y,
          appearance.fontSize,
          appearance.fontStroke,
          color,
        );
      }
    }
    context.globalAlpha = 1;
  }

  return (
    <Canvas
      testID="recording-danmaku-overlay"
      accessible={false}
      accessibilityElementsHidden
      class="pointer-events-none absolute inset-0 size-full"
      draw={draw}
    />
  );
}
