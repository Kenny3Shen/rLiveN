import { cleanup, computed, context, effect, Image, reduceMotion, signal, View, windowSize, type ViewRef } from "nsh";
import { fadeMotion, motionDuration } from "../ui/motion";

export type RoomImage = { key: string; src: string; avatar: boolean };
type Frame = { left: number; top: number; width: number; height: number };
type ReturnTrip = { image: RoomImage; from: Frame; to?: Frame };
const transition = { type: "easeInEaseOut", duration: motionDuration.base } as const;

async function frameOf(node: ViewRef): Promise<Frame | undefined> {
  const layout = await node.measure().catch(() => null);
  if (!layout) return;
  const { width, height } = layout.bounds.size;
  const { x: left, y: top } = layout.pagePosition;
  if (width <= 0 || height <= 0 || left + width <= 0 || top + height <= 0 ||
      left >= windowSize().width || top >= windowSize().height) return;
  return { left, top, width, height };
}

export function createRoomTransition() {
  const current = signal<RoomImage | undefined>(undefined);
  const moving = signal(false);
  const returning = signal<ReturnTrip | undefined>(undefined);
  let frame: Frame | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function reset(image?: RoomImage) {
    clearTimeout(timer);
    returning.set(undefined);
    frame = undefined;
    current.set(reduceMotion() ? undefined : image);
    moving.set(!!current());
    if (current()) timer = setTimeout(() => moving.set(false), motionDuration.base);
  }

  function back() {
    const image = current();
    const from = frame;
    reset();
    if (!image || !from || reduceMotion()) return;
    returning.set({ image, from });
    timer = setTimeout(reset, motionDuration.base);
  }

  function arrive(trip: ReturnTrip, to: Frame) {
    if (returning() !== trip || trip.to || reduceMotion()) return;
    clearTimeout(timer);
    returning.set({ ...trip, to });
    timer = setTimeout(reset, motionDuration.base);
  }

  cleanup(() => clearTimeout(timer));
  return {
    current, moving, returning, reset, back, arrive,
    remember(image: RoomImage, bounds: Frame | undefined) {
      if (current() === image) frame = bounds;
    },
  };
}

export const RoomTransition = context<ReturnType<typeof createRoomTransition> | null>(null);

export function createRoomSource(
  origin: "live" | "follow" | "history",
  siteId: () => string,
  roomId: () => string,
  src: () => string | null | undefined,
) {
  const session = RoomTransition();
  const key = () => `room:${origin}:${siteId()}:${roomId()}`;
  let node: ViewRef;
  effect(() => {
    const trip = session?.returning();
    if (!trip || trip.to || trip.image.key !== key()) return;
    let active = true;
    void frameOf(node).then((frame) => {
      if (active && frame && trip.image.key === key()) session?.arrive(trip, frame);
    });
    return () => { active = false; };
  });
  return {
    key: () => session?.returning() || reduceMotion() ? undefined : key(),
    ref: (view: ViewRef) => { node = view; },
    image(): RoomImage | undefined {
      const url = src()?.trim();
      if (url && !reduceMotion()) return { key: key(), src: url, avatar: origin === "follow" };
    },
  };
}

export type RoomSource = ReturnType<typeof createRoomSource>;

export function RoomEntryImage(props: { avatar?: boolean; finished: boolean }) {
  const session = RoomTransition();
  const image = session?.current();
  if (!session || !image || image.avatar !== !!props.avatar) return null;
  let node: ViewRef;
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
        class="absolute inset-0"
        onLayout={() => { void frameOf(node).then((bounds) => session.remember(image, bounds)); }}
        accessible={false}
        accessibilityElementsHidden
        style={{ pointerEvents: "none" }}
      >
        <If when={!released()}>
          <Image
            testID={image.avatar ? "room-entry-avatar" : "room-entry-cover"}
            src={image.src}
            sharedElement={image.key}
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
  if (!session) return null;
  return (
    <If when={reduceMotion() ? undefined : session.returning()}>
      {(trip) => (
        <Each of={[trip()]} key={(entry) => entry.to ? "end" : "start"}>
          {(entry) => (
            <Image
              testID={entry().to ? "room-return-image" : undefined}
              src={entry().image.src}
              accessible={false}
              accessibilityElementsHidden
              sharedElement={`back:${entry().image.key}`}
              sharedTransition={transition}
              class={`absolute object-cover ${entry().image.avatar ? "rounded-full" : "rounded-[16.8px]"} ${entry().to ? "" : "opacity-0"}`}
              style={{ ...(entry().to ?? entry().from), pointerEvents: "none" }}
            />
          )}
        </Each>
      )}
    </If>
  );
}
