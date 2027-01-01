import {
  cleanup, computed, effect, ErrorBoundary, lifecycle, nativeComponent, pixelRatio, platform, reduceMotion, signal, token,
  type JSX, type NativeComponentRef,
} from "nsh";
import { currentWindow } from "nsh/desktop";
import { DanmakuDisplay, type DanmakuAppearance, type OverlayClock, type OverlayMessage, type OverlayUpdate } from "rlive-native";

const Surface = nativeComponent<{ config: number; density: number }, { ready: {}; error: {} }>(
  "rlive/DanmakuOverlay", { props: ["config", "density"], events: ["ready", "error"] },
);

type Submit = (update: OverlayUpdate) => void;
type OverlayProps = {
  appearance: () => DanmakuAppearance;
  mergeWindowSeconds?: () => number;
  video?: boolean;
  visible?: () => boolean;
  testID?: string;
  clock: () => OverlayClock;
  connect: (submit: Submit) => void;
  fallback: () => JSX.Element;
};

function argb(value: string) {
  const parts = value.match(/[\d.]+/g);
  if (value.startsWith("rgb") && parts && parts.length >= 3) {
    return (Math.round(Number(parts[3] ?? 1) * 255) << 24 | Number(parts[0]) << 16 | Number(parts[1]) << 8 | Number(parts[2])) >>> 0;
  }
  const hex = value.slice(1);
  const full = hex.length === 3 || hex.length === 4 ? [...hex].map((digit) => digit + digit).join("") : hex;
  return Number.parseInt((full.slice(6, 8) || "ff") + full.slice(0, 6), 16);
}

export function overlayColor(value?: string | null) {
  const color = value && /^(#[0-9a-f]{3,8}|rgba?\([\d,. ]+\))$/i.test(value) ? value : token("media-danmaku-text");
  return argb(color) & 0xffffff;
}

export function NativeDanmaku(props: OverlayProps) {
  if (!DanmakuDisplay?.enabled?.()) return props.fallback();
  const failed = signal(false);
  return (
    <If when={!failed()} else={props.fallback()}>
      <ErrorBoundary fallback={() => {
        console.log("danmaku-fallback", "exception");
        return props.fallback();
      }}>
        <ConnectedOverlay {...props} fail={() => failed.set(true)} />
      </ErrorBoundary>
    </If>
  );
}

function ConnectedOverlay(props: OverlayProps & { fail: () => void }) {
  const id = DanmakuDisplay.open();
  if (!id) {
    console.log("danmaku-fallback", "open");
    return props.fallback();
  }
  const window = platform.os === "windows" ? currentWindow() : undefined;
  let node: NativeComponentRef | undefined;
  let active = true;
  const ready = signal(false);
  function close() {
    if (!active) return;
    active = false;
    DanmakuDisplay.close(id);
  }
  function fail(reason: "timeout" | "surface" | "queue") {
    if (!active) return;
    close();
    console.log("danmaku-fallback", reason);
    props.fail();
  }
  cleanup(close);
  const waiting = computed(() => !ready() && lifecycle() !== "background" && (props.visible?.() ?? true));
  effect(() => {
    if (!waiting()) return;
    const timeout = setTimeout(() => { if (active && waiting()) fail("timeout"); }, 3000);
    return () => clearTimeout(timeout);
  });
  const surface = (
    <Surface
      ref={(ref) => { node = ref; }} testID={props.testID} config={id}
      density={window?.state()?.scaleFactor ?? pixelRatio()}
      class="absolute inset-0" style={{
        pointerEvents: "none", display: props.visible && !props.visible() ? "none" : "flex",
        top: props.video && window ? 36 : 0, bottom: props.video ? 72 : 0,
      }} accessibilityElementsHidden
      onReady={() => { if (active) ready.set(true); }} onError={() => fail("surface")}
    />
  );
  const submit: Submit = (update) => {
    if (!active) return;
    if (!node || !DanmakuDisplay.submit(id, update)) {
      fail("queue");
      return;
    }
    node.command("drain", id);
  };
  effect(() => submit({ style: {
    appearance: props.appearance(), mergeWindowMs: Math.round((props.mergeWindowSeconds?.() ?? 0) * 1000),
    reducedMotion: reduceMotion(), video: !!props.video, maxFps: 240,
    shadow: argb(token("media-danmaku-shadow")), outline: argb(token("media-danmaku-stroke")),
  } }));
  effect(() => submit({ clock: props.clock() }));
  props.connect(submit);
  return surface;
}

export function connectTimeline<Entry>(
  submit: Submit,
  entries: () => readonly Entry[],
  time: (entry: Entry) => number,
  convert: (entry: Entry) => OverlayMessage,
  position: () => number,
) {
  const span = 30_000;
  let previous = new Map<number, readonly Entry[]>();
  let initialized = false;
  let lastSegment = -1;
  let lastEntries: readonly Entry[] | undefined;
  effect(() => {
    const source = entries();
    const current = Math.floor(position() / span);
    if (current === lastSegment && source === lastEntries) return;
    lastSegment = current;
    lastEntries = source;
    const next = new Map<number, readonly Entry[]>();
    const lowerBound = (at: number) => {
      let low = 0;
      let high = source.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (time(source[middle]!) < at) low = middle + 1;
        else high = middle;
      }
      return low;
    };
    for (let segment = Math.max(0, current - 1); segment <= current + 1; segment++) {
      const start = segment * span;
      next.set(start, source.slice(lowerBound(start), lowerBound(start + span)));
    }
    if (!initialized) {
      initialized = true;
      submit({ batch: { live: false, items: [...next.values()].flatMap((items) => items.map(convert)) } });
    } else {
      for (const start of new Set([...previous.keys(), ...next.keys()])) {
        const before = previous.get(start) ?? [];
        const after = next.get(start) ?? [];
        if (before.length === after.length && after.every((item, index) => item === before[index])) continue;
        submit({ batch: { live: false, startMs: start, endMs: start + span, items: after.map(convert) } });
      }
    }
    previous = next;
  });
}
