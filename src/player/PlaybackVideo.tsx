import { Image, nativeComponent, platform, signal, split, Video, type NativeComponentRef, type VideoProps, type VideoRef } from "nsh";

export type PlaybackProgress = Parameters<NonNullable<VideoProps["onProgress"]>>[0] & {
  cacheAheadSeconds?: number;
};

type PlaybackVideoProps = VideoProps & {
  mode: "live" | "iptv" | "vod" | "short" | "preview" | "multi";
};

type PlaybackEvents = {
  loadStart: {};
  firstFrame: {};
  load: { duration: number; size: { width: number; height: number } };
  progress: PlaybackProgress;
  buffer: { isBuffering: boolean };
  end: {};
  error: { message: string; code?: string };
};

type NativePlaybackProps = Pick<PlaybackVideoProps,
  "mode" | "src" | "paused" | "muted" | "volume" | "rate" | "repeat" | "progressUpdateInterval" | "audioSession"
>;

const playbackSpec = {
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
} as const;

const Media3Video = nativeComponent<NativePlaybackProps, PlaybackEvents>("rlive/Media3Video", playbackSpec);
const MpvVideo = nativeComponent<NativePlaybackProps, PlaybackEvents>("rlive/MpvVideo", playbackSpec);

export function PlaybackVideo(props: PlaybackVideoProps) {
  if (platform.os === "android") return NativePlayback(props);
  if (platform.os !== "windows") {
    const [, videoProps] = split(props, ["mode"]);
    return <Video {...videoProps} />;
  }

  const role = () => props.role ?? (props.accessibilityLabel ? "region" : undefined);
  return (
    <Each of={[props.src]} key={(url) => url}>
      {(url) => <NativePlayback {...props} src={url()} role={role()} />}
    </Each>
  );
}

function NativePlayback(props: PlaybackVideoProps) {
  const [own, nativeProps] = split(props, ["ref", "poster", "controls", "onLoadStart"]);
  const Player = platform.os === "windows" ? MpvVideo : Media3Video;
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
      <Player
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
