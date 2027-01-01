import { Image, nativeComponent, platform, signal, split, Video, type NativeComponentRef, type VideoProps, type VideoRef } from "nsh";

export type PlaybackProgress = Parameters<NonNullable<VideoProps["onProgress"]>>[0] & {
  cacheAheadSeconds?: number;
};

type PlaybackVideoProps = VideoProps & {
  mode: "live" | "iptv" | "vod" | "short" | "preview" | "multi";
  recording?: boolean;
  onDirectBackendError?: () => void;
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
const MpvVideo = nativeComponent<NativePlaybackProps, PlaybackEvents & { backendError: { message: string } }>(
  "rlive/MpvVideo", { ...playbackSpec, events: [...playbackSpec.events, "backendError"] },
);

export function PlaybackVideo(props: PlaybackVideoProps) {
  if (platform.os === "android") return NativePlayback(props);
  const [source, videoProps] = split(props, ["mode", "recording", "onDirectBackendError"]);
  const useMpv = source.recording || source.mode === "live" || source.mode === "iptv" || source.mode === "preview";
  if (platform.os !== "windows" || !useMpv) {
    return <Video {...videoProps} />;
  }

  const role = () => props.role ?? (props.accessibilityLabel ? "region" : undefined);
  return (
    <Each of={[props.src]} key={(url) => url}>
      {(url) => {
        const src = url();
        const fallback = signal(false);
        return (
          <If when={!fallback()} else={<Video {...videoProps} src={src} role={role()} />}>
            <NativePlayback
              {...props}
              src={src}
              role={role()}
              onBackendError={({ message }) => {
                if (source.onDirectBackendError) {
                  source.onDirectBackendError();
                  return;
                }
                console.warn("Windows 播放器回退至 NSH Video：", message);
                fallback.set(true);
              }}
            />
          </If>
        );
      }}
    </Each>
  );
}

function NativePlayback(props: PlaybackVideoProps & { onBackendError?: (event: { message: string }) => void }) {
  const [own, nativeProps] = split(props, ["ref", "poster", "controls", "onLoadStart", "recording", "onDirectBackendError"]);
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
