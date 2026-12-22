import { batch, cleanup, computed, context, effect, Image, linkedSignal, reduceMotion, signal, untracked, View, windowSize, type ViewRef } from "nsh";
import { fadeMotion, motionDuration } from "./motion";

export type SharedImage = {
  key: string;
  src: string;
  avatar: boolean;
  video?: boolean;
  source?: () => ViewRef | null;
  sourceClip?: () => ViewRef | null;
};
export type VideoImage = SharedImage & { video: true };
type Frame = { left: number; top: number; width: number; height: number };
type FrameLookup =
  | { kind: "frame"; frame: Frame }
  | { kind: "outside" }
  | { kind: "pending" };
type ReturnTrip = { image: SharedImage; from: Frame; to?: Frame };
const transition = { type: "easeInEaseOut", duration: motionDuration.base } as const;

async function boundsOf(node: ViewRef | null | undefined): Promise<Frame | undefined> {
  if (!node) return;
  const layout = await node.measure().catch(() => null);
  if (!layout) return;
  const { width, height } = layout.bounds.size;
  const { x: left, y: top } = layout.pagePosition;
  if (width <= 0 || height <= 0) return;
  return { left, top, width, height };
}

function intersect(first: Frame, second: Frame): Frame | undefined {
  const left = Math.max(first.left, second.left);
  const top = Math.max(first.top, second.top);
  const right = Math.min(first.left + first.width, second.left + second.width);
  const bottom = Math.min(first.top + first.height, second.top + second.height);
  return right > left && bottom > top
    ? { left, top, width: right - left, height: bottom - top }
    : undefined;
}

async function frameOf(node: ViewRef | null | undefined, clip?: ViewRef | null): Promise<FrameLookup> {
  const [bounds, clipBounds] = await Promise.all([
    boundsOf(node),
    clip ? boundsOf(clip) : undefined,
  ]);
  if (!bounds || (clip && !clipBounds)) return { kind: "pending" };
  const window = { left: 0, top: 0, width: windowSize().width, height: windowSize().height };
  const clipped = clipBounds ? intersect(bounds, clipBounds) : bounds;
  const frame = clipped ? intersect(clipped, window) : undefined;
  return frame ? { kind: "frame", frame } : { kind: "outside" };
}

export function createImageTransition() {
  const entry = signal<{ image: SharedImage; moving: boolean }>();
  const current = computed(() => entry()?.image);
  const moving = computed(() => entry()?.moving ?? false);
  const returning = linkedSignal<ReturnTrip | undefined>(() => {
    windowSize();
    reduceMotion();
    return undefined;
  });
  let frame: Frame | undefined;
  let arrival = 0;

  effect(() => {
    const trip = returning();
    if (!trip) return;
    const timer = setTimeout(() => finish(trip), motionDuration.base);
    return () => clearTimeout(timer);
  });

  effect(() => {
    const active = entry();
    if (!active?.image.video || !active.moving) return;
    const timer = setTimeout(() => settleEntry(active.image), motionDuration.base);
    return () => clearTimeout(timer);
  });

  function arriveFrom(
    trip: ReturnTrip,
    source: () => ViewRef | null | undefined,
    clip?: () => ViewRef | null | undefined,
  ) {
    if (returning() !== trip || trip.to || reduceMotion()) return;
    const request = ++arrival;
    const node = source();
    if (!node) {
      finish(trip);
      return;
    }
    void frameOf(node, clip?.()).then((result) => {
      if (request !== arrival || returning() !== trip || trip.to) return;
      if (source() !== node) finish(trip);
      else if (result.kind === "frame") arrive(trip, result.frame);
      else if (result.kind === "outside") finish(trip);
    });
  }

  function reset(image?: SharedImage) {
    frame = undefined;
    batch(() => {
      returning.set(undefined);
      entry.set(image && !reduceMotion() ? { image, moving: true } : undefined);
    });
  }

  function discardEntry(image: SharedImage) {
    if (current() !== image) return;
    frame = undefined;
    entry.set(undefined);
  }

  function settleEntry(image: SharedImage) {
    if (current() === image && moving()) entry.set({ image, moving: false });
  }

  function back() {
    const active = entry();
    const from = frame;
    if (!active || !from || reduceMotion() || (active.moving && (active.image.source || active.image.video))) {
      reset();
      return;
    }
    frame = undefined;
    batch(() => {
      entry.set(undefined);
      returning.set({ image: active.image, from });
    });
  }

  function arrive(trip: ReturnTrip, to: Frame) {
    if (returning() !== trip || trip.to || reduceMotion()) return;
    returning.set({ ...trip, to });
  }

  function finish(trip: ReturnTrip) {
    if (returning() === trip) returning.set(undefined);
  }

  function cancelOnScroll() {
    if (returning()?.to) returning.set(undefined);
  }

  cleanup(() => { arrival++; });
  return {
    current, moving, returning: () => returning(),
    reset, back, arriveFrom, finish, settleEntry, discardEntry, cancelOnScroll,
    returningKey: computed(() => returning()?.image.key),
    remember(image: SharedImage, bounds: Frame | undefined) {
      if (current() === image && bounds) frame = bounds;
    },
  };
}

export const ImageTransition = context<ReturnType<typeof createImageTransition> | null>(null);

export function createImageSource<T extends SharedImage>(
  key: () => string,
  src: () => string | null | undefined,
  image: (key: string, src: string) => T,
  clip?: () => ViewRef | null | undefined,
) {
  const session = ImageTransition();
  let node: ViewRef | null = null;
  const returning = () => session?.returningKey() === key();
  function onLayout() {
    const trip = session?.returning();
    if (trip && !trip.to && trip.image.key === key()) {
      session?.arriveFrom(trip, () => trip.image.key === key() ? node : null, clip);
    }
  }
  return {
    key: () => !reduceMotion() && src() ? key() : undefined,
    returning,
    ref: (view: ViewRef) => { node = view; },
    get onLayout() { return returning() ? onLayout : undefined; },
    image(): T | undefined {
      const url = src()?.trim();
      if (url && !reduceMotion()) return image(key(), url);
    },
  };
}

export function createVideoSource(
  origin: "catalog" | "history",
  identity: () => string,
  src: () => string | null | undefined,
  clip?: () => ViewRef | null | undefined,
) {
  return createImageSource<VideoImage>(() => `video:${origin}:${identity()}`, src,
    (key, url) => ({ key, src: url, video: true, avatar: false }), clip);
}

export type VideoSource = ReturnType<typeof createVideoSource>;

export function EntryImage(props: {
  avatar?: boolean;
  finished: boolean;
}) {
  const session = ImageTransition();
  const image = session?.current();
  if (!session || !image || image.avatar !== !!props.avatar) return null;
  const activeSession = session;
  const activeImage = image;
  const id = image.video ? "video-entry-cover" : image.avatar ? "room-entry-avatar" : "room-entry-cover";
  let node: ViewRef;
  let measurement = 0;
  effect(() => {
    if (image.video || session.current() !== image || !session.moving() || reduceMotion()) return;
    const timer = setTimeout(() => session.settleEntry(image), motionDuration.base);
    return () => clearTimeout(timer);
  });
  function remember() {
    const request = ++measurement;
    void frameOf(node).then((result) => {
      if (request === measurement && result.kind === "frame") {
        activeSession.remember(activeImage, result.frame);
      }
    });
  }
  const hidden = computed((done: boolean | undefined): boolean =>
    !!done || reduceMotion() || (props.finished && (!image.avatar || !session.moving())));
  const released = signal(false);
  effect(() => {
    if (!hidden()) return;
    const timer = setTimeout(() => released.set(true), motionDuration.instant);
    return () => clearTimeout(timer);
  });
  return (
    <If when={session.current() === image}>
      <View
        ref={(view) => { node = view; }}
        testID={`${id}-bounds`}
        class="absolute inset-0"
        onLayout={remember}
        accessible={false}
        accessibilityElementsHidden
        style={{ pointerEvents: "none" }}
      >
        <If when={!released()}>
          <Image
            testID={id}
            src={image.src}
            sharedElement={session.moving() ? image.key : undefined}
            sharedTransition={transition}
            onError={() => session.discardEntry(image)}
            accessible={false}
            class={`size-full object-cover ${image.avatar ? "rounded-full" : ""} ${fadeMotion} ${hidden() ? "opacity-0" : "opacity-100"}`}
          />
        </If>
      </View>
    </If>
  );
}

export function ReturnImage() {
  const session = ImageTransition();
  if (!session) return null;
  effect(() => {
    const trip = session.returning();
    const source = trip?.image.source;
    if (trip && !trip.to && source) untracked(() => session.arriveFrom(trip, source, trip.image.sourceClip));
  });
  return (
    <If when={reduceMotion() ? undefined : session.returning()}>
      {(trip) => (
        <Each of={[trip()]} key={(entry) => entry.to ? "end" : "start"}>
          {(entry) => (
            <Image
              testID={`${entry().image.video ? "video" : "room"}-return-image${entry().to ? "" : "-start"}`}
              src={entry().image.src}
              accessible={false}
              accessibilityElementsHidden
              sharedElement={`back:${entry().image.key}`}
              sharedTransition={transition}
              onError={() => session.finish(entry())}
              class={`absolute object-cover ${entry().image.avatar ? "rounded-full" : "rounded-[16.8px]"}`}
              style={{ ...(entry().to ?? entry().from), pointerEvents: "none" }}
            />
          )}
        </Each>
      )}
    </If>
  );
}
