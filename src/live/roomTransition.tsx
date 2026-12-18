import { cleanup, computed, context, effect, Image, reduceMotion, signal, View, windowSize, type ViewRef } from "nsh";
import { fadeMotion, motionDuration } from "../ui/motion";
import type { LiveRoomTarget } from "./types";

export type RoomImage = {
  key: string;
  src: string;
  avatar: boolean;
  room?: LiveRoomTarget;
  source?: () => ViewRef | null;
  sourceClip?: () => ViewRef | null;
};
type Frame = { left: number; top: number; width: number; height: number };
type FrameLookup =
  | { kind: "frame"; frame: Frame }
  | { kind: "outside" }
  | { kind: "pending" };
type ReturnTrip = { image: RoomImage; from: Frame; to?: Frame };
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

export function createRoomTransition() {
  const current = signal<RoomImage | undefined>(undefined);
  const moving = signal(false);
  const returning = signal<ReturnTrip | undefined>(undefined);
  let frame: Frame | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let arrival = 0;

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

  function reset(image?: RoomImage) {
    clearTimeout(timer);
    returning.set(undefined);
    frame = undefined;
    current.set(reduceMotion() ? undefined : image);
    moving.set(!!current());
  }

  function settleEntry(image: RoomImage) {
    if (current() === image && moving()) moving.set(false);
  }

  function back(target?: LiveRoomTarget | null) {
    const image = current();
    const from = frame;
    const entering = moving();
    reset();
    if (!image || !from || reduceMotion()) return;
    if (image.room && (!target || image.room.siteId !== target.siteId || image.room.roomId !== target.roomId)) return;
    if (image.source && entering) return;
    const trip = { image, from };
    returning.set(trip);
    timer = setTimeout(() => finish(trip), motionDuration.base);
  }

  function arrive(trip: ReturnTrip, to: Frame) {
    if (returning() !== trip || trip.to || reduceMotion()) return;
    clearTimeout(timer);
    const active = { ...trip, to };
    returning.set(active);
    timer = setTimeout(() => finish(active), motionDuration.base);
  }

  function finish(trip: ReturnTrip) {
    if (returning() === trip) reset();
  }

  function cancelOnScroll() {
    if (returning()?.to) reset();
  }

  cleanup(() => clearTimeout(timer));
  return {
    current, moving, returning, reset, back, arriveFrom, finish, settleEntry, cancelOnScroll,
    returningKey: computed(() => returning()?.image.key),
    remember(image: RoomImage, bounds: Frame | undefined) {
      if (current() === image && bounds) frame = bounds;
    },
  };
}

export const RoomTransition = context<ReturnType<typeof createRoomTransition> | null>(null);

export function createRoomSource(
  origin: "follow" | "history",
  siteId: () => string,
  roomId: () => string,
  src: () => string | null | undefined,
  clip?: () => ViewRef | null | undefined,
) {
  const session = RoomTransition();
  const key = () => `room:${origin}:${siteId()}:${roomId()}`;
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
    image(): RoomImage | undefined {
      const url = src()?.trim();
      if (url && !reduceMotion()) return {
        key: key(), src: url, avatar: origin === "follow",
        room: { siteId: siteId() as LiveRoomTarget["siteId"], roomId: roomId() },
      };
    },
  };
}

export type RoomSource = ReturnType<typeof createRoomSource>;

export function RoomEntryImage(props: {
  avatar?: boolean;
  finished: boolean;
}) {
  const session = RoomTransition();
  const image = session?.current();
  if (!session || !image || image.avatar !== !!props.avatar) return null;
  const activeSession = session;
  const activeImage = image;
  let node: ViewRef;
  let measurement = 0;
  effect(() => {
    if (session.current() !== image || !session.moving() || reduceMotion()) return;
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
        testID={image.avatar ? "room-entry-avatar-bounds" : "room-entry-cover-bounds"}
        class="absolute inset-0"
        onLayout={remember}
        accessible={false}
        accessibilityElementsHidden
        style={{ pointerEvents: "none" }}
      >
        <If when={!released()}>
          <Image
            testID={image.avatar ? "room-entry-avatar" : "room-entry-cover"}
            src={image.src}
            sharedElement={session.moving() ? image.key : undefined}
            sharedTransition={transition}
            onError={() => { if (session.current() === image) session.reset(); }}
            accessible={false}
            class={`size-full object-cover ${image.avatar ? "rounded-full" : ""} ${fadeMotion} ${hidden() ? "opacity-0" : "opacity-100"}`}
          />
        </If>
      </View>
    </If>
  );
}

export function RoomReturnImage() {
  const session = RoomTransition();
  let initialSize: ReturnType<typeof windowSize> | undefined;
  effect(() => {
    const trip = session?.returning();
    if (!session || !trip) {
      initialSize = undefined;
      return;
    }
    const size = windowSize();
    initialSize ??= size;
    if (reduceMotion() || size.width !== initialSize.width || size.height !== initialSize.height) session.finish(trip);
    else if (!trip.to && trip.image.source) session.arriveFrom(trip, trip.image.source, trip.image.sourceClip);
  });
  if (!session) return null;
  return (
    <If when={reduceMotion() ? undefined : session.returning()}>
      {(trip) => (
        <Each of={[trip()]} key={(entry) => entry.to ? "end" : "start"}>
          {(entry) => (
            <Image
              testID={entry().to ? "room-return-image" : "room-return-image-start"}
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
