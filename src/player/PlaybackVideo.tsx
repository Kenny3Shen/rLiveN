import { cleanup, Image, nativeComponent, platform, signal, split, Video, type NativeComponentRef, type VideoProps, type VideoRef } from "nsh";
import { Video as NativeVideo } from "rlive-native";

export type PlaybackProgress = Parameters<NonNullable<VideoProps["onProgress"]>>[0] & {
  cacheAheadSeconds?: number;
};

type PlaybackVideoProps = Omit<VideoProps, "repeat" | "audioSession"> & {
  mode: "live" | "iptv" | "vod" | "short" | "preview" | "multi";
  onFirstFrame?: () => void;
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

const playbackSpec = {
  props: ["playerId", "mode", "src", "paused", "muted", "volume", "rate", "progressUpdateInterval"],
  events: ["loadStart", "firstFrame", "load", "progress", "buffer", "end", "error"],
} as const;

type NativePlaybackProps = Pick<PlaybackVideoProps & { playerId?: number }, (typeof playbackSpec.props)[number]>;

const Media3Video = nativeComponent<NativePlaybackProps, PlaybackEvents>("rlive/Media3Video", playbackSpec);
const MpvVideo = nativeComponent<NativePlaybackProps, PlaybackEvents>("rlive/MpvVideo", playbackSpec);

export function PlaybackVideo(props: PlaybackVideoProps) {
  if (platform.os !== "windows" && platform.os !== "android") {
    const [, videoProps] = split(props, ["mode", "onFirstFrame"]);
    return <Video {...videoProps} />;
  }

  if (platform.os === "android" && props.mode !== "vod" && props.mode !== "short") return NativePlayback(props);
  const role = () => props.role ?? (platform.os === "windows" && props.accessibilityLabel ? "region" : undefined);
  return (
    <Each of={[props.src]} key={(url) => url}>
      {(url) => {
        const handle = url();
        return handle?.startsWith("rlive-vod:")
          ? <DirectPlayback {...props} handle={handle} role={role()} />
          : <NativePlayback {...props} src={handle} role={role()} />;
      }}
    </Each>
  );
}

function DirectPlayback(props: PlaybackVideoProps & { handle: string }) {
  const [own, shared] = split(props, ["handle", "src", "ref", "onError", "onLoad", "onProgress"]);
  const source = signal(own.handle);
  let disposed = false;
  let switching = false;
  let position = 0;
  cleanup(() => { disposed = true; });

  return (
    <Each of={[source()]} key={(url) => url}>
      {(url) => {
        const src = url();
        const direct = src === own.handle;
        let restore = !direct;
        let video: VideoRef | undefined;
        const current = () => !disposed && !switching && own.src === own.handle && src === source();
        return (
          <NativePlayback
            {...shared}
            src={src}
            ref={(node) => {
              video = node;
              if (typeof own.ref === "function") own.ref(node);
            }}
            onProgress={(event) => {
              if (!current()) return;
              if (direct && Number.isFinite(event.currentTime)) position = event.currentTime;
              own.onProgress?.(event);
            }}
            onLoad={(event) => {
              if (!current()) return;
              if (restore && position > 0) video?.seek(position);
              restore = false;
              own.onLoad?.(event);
            }}
            onError={(event) => {
              if (!current()) return;
              if (!direct) return own.onError?.(event);
              switching = true;
              shared.onBuffer?.({ isBuffering: true });
              void NativeVideo.fallback(src).then((relay) => {
                if (disposed || own.src !== src) return;
                switching = false;
                source.set(relay);
              }, () => {
                if (!disposed && own.src === src) own.onError?.(event);
              });
            }}
          />
        );
      }}
    </Each>
  );
}

function NativePlayback(props: PlaybackVideoProps) {
  const [own, nativeProps] = split(props, ["ref", "poster", "controls", "onLoadStart", "onFirstFrame"]);
  const Player = platform.os === "windows" ? MpvVideo : Media3Video;
  const playerId = NativeVideo?.createPlayer?.();
  if (playerId !== undefined) cleanup(() => NativeVideo.stopPlayer?.(playerId));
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
        playerId={playerId}
        {...nativeProps}
        ref={setRef}
        onLoadStart={() => {
          firstFrame.set(false);
          own.onLoadStart?.();
        }}
        onFirstFrame={() => {
          firstFrame.set(true);
          own.onFirstFrame?.();
        }}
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
