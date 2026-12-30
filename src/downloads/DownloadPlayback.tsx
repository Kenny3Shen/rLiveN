import { cleanup, resource, signal, View } from "nsh";
import { currentWindow } from "nsh/desktop";
import { PlayerActionBar, PlayerActionButton } from "../player/PlayerActionBar";
import { SeekablePlayer, type PlaybackClock } from "../player/SeekablePlayer";
import { VideoDanmakuToggle, createVideoDanmaku } from "../video/VideoDanmaku";
import { VideoOverlays } from "../video/VideoOverlays";
import { downloadsApi, downloadMessage } from "./api";
import type { DownloadItem } from "./types";

const REPORT_INTERVAL_MS = 8_000;
const MIN_PROGRESS_SECONDS = 3;

function DownloadDanmaku(props: { item: DownloadItem; clock: () => PlaybackClock; visible: boolean }) {
  const danmaku = createVideoDanmaku({
    kind: props.item.kind,
    clock: props.clock,
    initialPosition: props.item.watchProgress,
    active: () => props.visible,
    loadSegment: (segment) => downloadsApi.danmaku(props.item.id, segment),
  });
  return <VideoOverlays clock={props.clock} danmaku={props.visible ? danmaku.items() : []} appearance={danmaku.appearance()} captions={[]} />;
}

export function DownloadPlayback(props: {
  item: DownloadItem;
  onBack: () => void;
  onMessage?: (message: string, error?: boolean) => void;
}) {
  const busy = signal(false);
  const showDanmaku = signal(true);
  const attempt = signal(0);
  const retryAt = signal<number | null>(null);
  const window = currentWindow();
  let lastReportAt = 0;
  let lastPosition = props.item.watchProgress;
  let lastDuration = props.item.watchDuration || props.item.duration;
  let reportFailureShown = false;
  const media = resource(() => downloadsApi.playbackInfo(props.item.id));
  const error = () =>
    media.state() === "errored" ? downloadMessage(media.error()) : null;
  const currentUrl = () => {
    const current = media.state() === "ready" ? media() : undefined;
    if (!current) return undefined;
    const url = current.url;
    return `${url}?attempt=${attempt()}`;
  };
  const resume = () =>
    retryAt() ??
    (media.state() === "ready" ? media()?.progress ?? 0 : 0);
  const duration = () =>
    media.state() === "ready"
      ? media()?.duration || props.item.duration
      : props.item.duration;

  function report(position: number, length: number, force = false) {
    if (!Number.isFinite(position) || position < MIN_PROGRESS_SECONDS) return;
    if (!force && Date.now() - lastReportAt < REPORT_INTERVAL_MS) return;
    lastReportAt = Date.now();
    void downloadsApi
      .reportWatchProgress(props.item.id, position, length)
      .catch((reason) => {
        if (reportFailureShown) return;
        reportFailureShown = true;
        props.onMessage?.(downloadMessage(reason), true);
      });
  }

  async function action(operation: () => Promise<void>) {
    if (busy()) return;
    busy.set(true);
    try {
      await operation();
    } catch (reason) {
      props.onMessage?.(downloadMessage(reason), true);
    } finally {
      busy.set(false);
    }
  }

  cleanup(() => {
    report(lastPosition, lastDuration, true);
  });

  return (
    <View class="min-h-0 flex-1 bg-player-page">
      <SeekablePlayer
        controls="offline"
        title={props.item.title}
        mediaArtist={props.item.author}
        mediaAlbum="离线缓存"
        src={currentUrl()}
        resume={resume()}
        duration={duration()}
        renderOverlay={(clock) => (
          <If when={props.item.cacheDanmaku}>
            <DownloadDanmaku item={props.item} clock={clock} visible={showDanmaku()} />
          </If>
        )}
        overlayAction={
          <If when={props.item.cacheDanmaku}>
            <VideoDanmakuToggle visible={showDanmaku()} onToggle={() => showDanmaku.update((value) => !value)} />
          </If>
        }
        error={error()}
        onBack={props.onBack}
        onRetry={(position) => {
          retryAt.set(position);
          attempt.update((value) => value + 1);
          void media.refetch();
        }}
        onClock={({ position, duration: length, advanced }) => {
          lastPosition = position;
          lastDuration = length || lastDuration;
          if (advanced) report(position, lastDuration);
        }}
        onEnded={() => report(lastDuration, lastDuration, true)}
      />
      <If when={window.state()?.mode !== "fullScreen"}>
        <PlayerActionBar testID="download-playback-actions">
          <PlayerActionButton
            icon="external-link"
            label="用系统播放器打开"
            disabled={busy()}
            onPress={() =>
              void action(() => downloadsApi.openExternal(props.item.id))
            }
          />
          <PlayerActionButton
            icon="folder-open"
            label="在文件夹中显示"
            disabled={busy()}
            onPress={() =>
              void action(() => downloadsApi.reveal(props.item.id))
            }
          />
        </PlayerActionBar>
      </If>
    </View>
  );
}
