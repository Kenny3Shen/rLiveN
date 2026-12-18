import type { ViewRef } from "nsh";
import { createImageSource, type SharedImage } from "../ui/imageTransition";
import type { LiveRoomTarget } from "./types";

export { EntryImage as RoomEntryImage, ImageTransition as RoomTransition } from "../ui/imageTransition";

export type RoomImage = SharedImage & { room: LiveRoomTarget };

export function createRoomSource(
  origin: "follow" | "history",
  siteId: () => string,
  roomId: () => string,
  src: () => string | null | undefined,
  clip?: () => ViewRef | null | undefined,
) {
  return createImageSource<RoomImage>(
    () => `room:${origin}:${siteId()}:${roomId()}`, src,
    (key, url) => ({
      key, src: url, avatar: origin === "follow",
      room: { siteId: siteId() as LiveRoomTarget["siteId"], roomId: roomId() },
    }), clip,
  );
}

export type RoomSource = ReturnType<typeof createRoomSource>;
