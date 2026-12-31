import { cleanup, host, mount, MediaSession, signal, Text, View, type MediaMetadata, type MediaSessionAction, type MediaSessionPlaybackState } from "nsh";
import { Button } from "../ui";
import { holdDisplayAwake } from "./displayAwake";
import { bindPlayerMediaSession, setMediaSessionSinkForTest } from "./mediaSession";

function ChildPlayer(props: {
  id: string;
  title: string;
  artist?: string;
  album?: string;
  onAction: (action: string) => void;
}) {
  const active = signal(true);
  const paused = signal(false);

  holdDisplayAwake(() => active() && !paused(), () => props.onAction(`${props.id}:recreate`));
  bindPlayerMediaSession({
    active,
    paused,
    title: () => props.title,
    artist: () => props.artist,
    album: () => props.album,
    onPlay: () => {
      paused.set(false);
      props.onAction(`${props.id}:play`);
    },
    onPause: () => {
      paused.set(true);
      props.onAction(`${props.id}:pause`);
    },
    onStop: () => {
      paused.set(true);
      props.onAction(`${props.id}:stop`);
    },
  });

  return (
    <View class="flex-row gap-2">
      <Button
        label={`切换暂停-${props.id}`}
        testID={`toggle-pause-${props.id}`}
        size="sm"
        onPress={() => paused.update((v) => !v)}
      />
      <Button
        label={`切换激活-${props.id}`}
        testID={`toggle-active-${props.id}`}
        size="sm"
        onPress={() => active.update((v) => !v)}
      />
    </View>
  );
}

function TestEntry() {
  const showPrimary = signal(true);
  const showSecondary = signal(false);
  const log = signal<string[]>([]);
  const params = host.params as { artist?: string };

  let currentMetadata: MediaMetadata | null = null;
  let currentState: MediaSessionPlaybackState = "none";
  const handlers = new Map<MediaSessionAction, (() => void) | null>();

  function buildSnapshot() {
    return JSON.stringify({
      metadata: currentMetadata,
      nativeMetadata: MediaSession.metadata,
      playbackState: currentState,
      nativePlaybackState: MediaSession.playbackState,
      hasPlay: typeof handlers.get("play") === "function",
      hasPause: typeof handlers.get("pause") === "function",
      hasStop: typeof handlers.get("stop") === "function",
    });
  }

  const snapshot = signal("");

  setMediaSessionSinkForTest({
    get metadata() {
      return currentMetadata;
    },
    set metadata(value: MediaMetadata | null) {
      currentMetadata = value;
      MediaSession.metadata = value;
    },
    get playbackState() {
      return currentState;
    },
    set playbackState(value: MediaSessionPlaybackState) {
      currentState = value;
      MediaSession.playbackState = value;
    },
    setActionHandler(action, handler) {
      handlers.set(action, handler);
      MediaSession.setActionHandler(action, handler);
    },
  });

  cleanup(() => setMediaSessionSinkForTest(null));

  const record = (action: string) => log.update((items) => [...items, action]);

  return (
    <View class="gap-2 p-4">
      <Button
        label="挂载次级播放器"
        testID="toggle-secondary"
        size="sm"
        onPress={() => showSecondary.update((v) => !v)}
      />
      <Button
        label="卸载主播放器"
        testID="toggle-primary"
        size="sm"
        onPress={() => showPrimary.update((v) => !v)}
      />
      <Button
        label="系统播放"
        testID="system-play"
        size="sm"
        onPress={() => handlers.get("play")?.()}
      />
      <Button
        label="系统暂停"
        testID="system-pause"
        size="sm"
        onPress={() => handlers.get("pause")?.()}
      />
      <Button
        label="系统停止"
        testID="system-stop"
        size="sm"
        onPress={() => handlers.get("stop")?.()}
      />
      <Button
        label="读取快照"
        testID="read-snapshot"
        size="sm"
        onPress={() => snapshot.set(buildSnapshot())}
      />
      <If when={showPrimary()}>
        <ChildPlayer
          id="primary"
          title="直播间测试"
          artist={params.artist ?? "测试主播"}
          album="哔哩哔哩"
          onAction={record}
        />
      </If>
      <If when={showSecondary()}>
        <ChildPlayer
          id="secondary"
          title="短视频测试"
          artist="次级作者"
          album="短视频"
          onAction={record}
        />
      </If>
      <Text testID="media-session-snapshot">{snapshot()}</Text>
      <Text testID="media-action-log">{log().join(",")}</Text>
    </View>
  );
}

mount(() => <TestEntry />);
