import { nativeComponent, platform, split, Video, type NativeComponentRef, type VideoProps, type VideoRef } from "nsh";

type Media3VideoEvents = {
  load: { duration: number; size: { width: number; height: number } };
  progress: { currentTime: number; duration: number };
  buffer: { isBuffering: boolean };
  end: {};
  error: { message: string };
};

type Media3VideoProps = Omit<VideoProps, "ref" | "onLoadStart" | "onProgress" | "onLoad" | "onError" | "onEnd" | "onBuffer">;

const Media3Video = nativeComponent<Media3VideoProps, Media3VideoEvents>("rlive/Media3Video", {
  props: [
    "src",
    "poster",
    "paused",
    "muted",
    "volume",
    "rate",
    "repeat",
    "progressUpdateInterval",
    "audioSession",
  ],
  events: ["load", "progress", "buffer", "end", "error"],
});

function AndroidPlaybackVideo(props: VideoProps) {
  const [own, nativeProps] = split(props, ["ref"]);
  const setRef = (node: NativeComponentRef | undefined) => {
    const requestedRef = own.ref;
    const callback = typeof requestedRef === "function"
      ? requestedRef as (ref: VideoRef | undefined) => void
      : undefined;
    if (!callback) return;
    if (!node) {
      callback(undefined);
      return;
    }
    const ref = Object.create(node) as VideoRef;
    ref.seek = (seconds: number) => node.command("seek", seconds);
    callback(ref);
  };
  return <Media3Video {...nativeProps} ref={setRef} />;
}

export const PlaybackVideo = platform.os === "android" ? AndroidPlaybackVideo : Video;
