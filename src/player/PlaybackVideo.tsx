import { Image, nativeComponent, platform, signal, split, Video, type NativeComponentRef, type VideoProps, type VideoRef } from "nsh";

type PlaybackVideoProps = VideoProps & {
  mode: "live" | "iptv" | "vod" | "short" | "preview" | "multi";
};

type Media3VideoEvents = {
  loadStart: {};
  firstFrame: {};
  load: { duration: number; size: { width: number; height: number } };
  progress: { currentTime: number; duration: number };
  buffer: { isBuffering: boolean };
  end: {};
  error: { message: string; code?: string };
};

type Media3VideoProps = Pick<PlaybackVideoProps,
  "mode" | "src" | "paused" | "muted" | "volume" | "rate" | "repeat" | "progressUpdateInterval" | "audioSession"
>;

const Media3Video = nativeComponent<Media3VideoProps, Media3VideoEvents>("rlive/Media3Video", {
  props: [
    "mode",
    "src",
    "paused",
    "muted",
    "volume",
    "rate",
    "repeat",
    "progressUpdateInterval",
    "audioSession",
  ],
  events: ["loadStart", "firstFrame", "load", "progress", "buffer", "end", "error"],
});

export function PlaybackVideo(props: PlaybackVideoProps) {
  if (platform.os !== "android") {
    const [, videoProps] = split(props, ["mode"]);
    return <Video {...videoProps} />;
  }

  const [own, nativeProps] = split(props, ["ref", "poster", "controls", "onLoadStart"]);
  const firstFrame = signal(false);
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
  return (
    <>
      <Media3Video
        {...nativeProps}
        ref={setRef}
        onLoadStart={() => {
          firstFrame.set(false);
          own.onLoadStart?.();
        }}
        onFirstFrame={() => firstFrame.set(true)}
      />
      <If when={firstFrame() ? undefined : own.poster}>
        {(poster) => (
          <Image
            src={poster()}
            accessible={false}
            accessibilityElementsHidden
            class="absolute inset-0 size-full object-contain"
            style={{ pointerEvents: "none" }}
          />
        )}
      </If>
    </>
  );
}
