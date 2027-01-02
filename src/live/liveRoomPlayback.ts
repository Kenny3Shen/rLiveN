import { batch, cleanup, effect, signal, untracked } from "nsh";
import type { PixelSize, VideoHostProps } from "nsh";
import { reportFailure } from "../diagnostics";
import type { PlaybackProgress } from "../player/PlaybackVideo";
import { BILIBILI_NETWORK_ERROR, LIVE_NETWORK_ERROR, createLiveMediaClock, errorMessage, nextLiveMediaPosition, targetKey } from "./liveModel";
import type { LiveRoomPrefetch } from "./liveRoomPrefetch";
import type { LiveApi, LivePreparedRoom, LiveRoomItem, LiveRoomSession, LiveRoomTarget } from "./types";

const MAX_DANMAKU_CATCH_UP_RATE = 1.25;
const STARTUP_FALLBACK_TIMEOUT_MS = 20_000;
const DIRECT_FMP4_STARTUP_TIMEOUT_MS = 8_000;
const FLV_STALL_TIMEOUT_MS = 12_000;
const HLS_STALL_TIMEOUT_MS = 20_000;
const NETWORK_RETRY_DELAYS_MS = [2_000, 5_000, 10_000];
const CATCH_UP_START_MS = 6_000;
const CATCH_UP_STOP_MS = 3_500;

type PlaybackFallback = "directHls" | "relayHls" | "relay";
type StreamRequest =
  | { kind: "open" }
  | { kind: "quality"; quality: string }
  | { kind: "source"; quality: string | null; sourceId: string; refresh?: boolean }
  | { kind: "reconnect"; quality: string | null; sourceId: string | null; automatic: boolean; fallback?: PlaybackFallback; directRetry?: boolean };

type RoomStatus = "idle" | "preparing" | "opening" | "ready" | "request-error";
type SwitchFailure = { value: string; message: string };
type PlaybackApi = Pick<LiveApi,
  "roomPreparation" | "openRoom" | "closeRoom" | "waitForRoomEnd" | "closeRoomsForExit" |
  "recordWatch" | "rememberSource" | "liveSegmentStartMs" | "liveRemuxTimeMs" | "liveRemuxAheadMs" | "liveStage"
>;
type LiveStream = {
  id: number;
  session: LiveRoomSession;
  pendingStop?: { message: string; canReconnect: boolean; retryDirect: boolean; networkRetry: boolean };
  fallback?: PlaybackFallback;
  pendingSourceId?: string;
  startupTimeoutMs: number;
  onProgress: (event: PlaybackProgress) => void;
  onStartupTimeout?: () => void;
  stallTimeoutMs?: number;
  onStallTimeout?: () => void;
  onClockDiagnostic?: () => void;
  onDirectRetry?: () => void;
  onDirectFallback?: (route: PlaybackFallback) => void;
} & Required<Pick<VideoHostProps, "onLoadStart" | "onLoad" | "onBuffer" | "onEnd" | "onError">>;

function scheduleNetworkRetry(run: () => void, delay: number) {
  const timer = setTimeout(run, delay);
  return () => clearTimeout(timer);
}

export function createLiveRoomPlayback(options: {
  api: PlaybackApi;
  prefetch?: LiveRoomPrefetch;
  scheduleRetry?: typeof scheduleNetworkRetry;
}) {
  const { api } = options;
  const currentTarget = signal<LiveRoomTarget | null>(null);
  const initialStatus = api.roomPreparation ? "preparing" : "opening";
  const status = signal<RoomStatus>(initialStatus);
  const prepared = signal<Omit<LivePreparedRoom, "playbackToken"> | null>(null);
  const stream = signal<LiveStream | null>(null);
  const retired = signal(false);
  const activeStream = () => retired() ? null : stream();
  const session = () => stream()?.session ?? null;
  const details = () => session() ?? prepared();
  const currentRoom = () => details()?.room ?? null;
  const offline = () => currentRoom()?.liveStatus === false;
  const playbackUrl = () => session()?.playbackUrl ?? null;
  const playableUrl = () => status() === "ready" && !offline() ? playbackUrl() : null;
  const pendingKind = signal<Exclude<StreamRequest["kind"], "open"> | null>(null);
  const networkRetry = signal<{ delay: number; resume: () => void } | null>(null);
  const requestError = signal<string | null>(null);
  const qualityFailure = signal<SwitchFailure | null>(null);
  const sourceFailure = signal<SwitchFailure | null>(null);
  const playerError = signal<string | null>(null);
  const failureDismissed = signal(false);
  const paused = signal(false);
  const audioOnly = signal(false);
  const buffering = signal(false);
  const mediaLoaded = signal(false);
  const mediaSize = signal<PixelSize | null>(null);
  const playbackConfirmed = signal(false);
  const mediaPosition = signal<number | null>(null);
  const progressRevision = signal(0);
  const catchingUp = signal(false);

  let disposed = false;
  let requestSequence = 0;
  let nextStreamId = 0;
  let watchRecorded = false;
  let captionsEnabled = () => false;
  let progressListener: ((unixMs: number, reset: boolean, positionMs: number) => void) | undefined;

  effect(() => {
    const retry = networkRetry();
    if (!retry || paused()) return;
    const schedule = options.scheduleRetry ?? scheduleNetworkRetry;
    return schedule(() => {
      if (networkRetry() !== retry || paused()) return;
      networkRetry.set(null);
      retry.resume();
    }, retry.delay);
  });

  effect(() => {
    const confirmed = playbackConfirmed();
    const media = activeStream();
    const onTimeout = confirmed ? media?.onStallTimeout : media?.onStartupTimeout;
    const timeoutMs = confirmed ? media?.stallTimeoutMs : media?.startupTimeoutMs;
    if (!onTimeout || !timeoutMs || !playableUrl() || paused() || pendingKind() || playerError()) return;
    if (confirmed) progressRevision();
    const timer = setTimeout(onTimeout, timeoutMs);
    return () => clearTimeout(timer);
  });

  effect(() => {
    const onDiagnostic = activeStream()?.onClockDiagnostic;
    if (!onDiagnostic || !mediaLoaded() || playbackConfirmed() || paused() || pendingKind() || playerError()) return;
    const timer = setTimeout(onDiagnostic, 5000);
    return () => clearTimeout(timer);
  });

  function onMediaProgress(listener: (unixMs: number, reset: boolean, positionMs: number) => void) {
    progressListener = listener;
    cleanup(() => { if (progressListener === listener) progressListener = undefined; });
  }

  function isCurrentTarget(key: string) {
    const target = currentTarget();
    return target !== null && targetKey(target) === key;
  }

  function recordWatch(target: LiveRoomTarget, room: LiveRoomItem) {
    const record = api.recordWatch;
    if (watchRecorded || !record) return;
    watchRecorded = true;
    void Promise.resolve().then(() => record(target.siteId, room)).catch(() => undefined);
  }

  function resetMedia(loading = false) {
    catchingUp.set(false);
    playbackConfirmed.set(false);
    mediaLoaded.set(false);
    if (!loading) mediaSize.set(null);
    buffering.set(loading);
    mediaPosition.set(null);
  }

  function clearRequestState() {
    retired.set(false);
    pendingKind.set(null);
    requestError.set(null);
    qualityFailure.set(null);
    sourceFailure.set(null);
    playerError.set(null);
    resetMedia();
  }

  function settleStoppedStream() {
    const media = activeStream();
    const pending = media?.pendingStop;
    if (!media || !pending || pendingKind() || (paused() && !playerError())) return;
    batch(() => {
      retired.set(true);
      void closeLater(media.session.playbackUrl);
      resetMedia();
      if (playerError()) return;
      if (pending.retryDirect) {
        media.onDirectRetry?.();
        void reconnect(true, true);
      } else if (pending.canReconnect) void reconnect(true);
      else playerError.set(pending.message);
    });
  }

  function createStream(target: LiveRoomTarget, next: LiveRoomSession, request: StreamRequest): LiveStream {
    const recovering = request.kind === "reconnect" && request.automatic;
    const clock = createLiveMediaClock(recovering);
    const direct = next.directProtocol;
    const bilibili = target.siteId === "bilibili";
    const directTs = bilibili && direct === "hls" && !next.preferFmp4;
    const refreshedDirect = request.kind === "reconnect" && request.directRetry === true;
    const canRetryDirect = bilibili && direct === "hls" && next.preferFmp4 === true && !refreshedDirect;
    const relay = bilibili ? "relayHls" : "relay";
    const relayUrl = direct ? null : next.playbackUrl;
    const fallback = request.kind === "reconnect" && request.fallback;
    const startupFallback = (request.kind === "open" || request.kind === "quality") && next.startupFallback;
    const shortFlv = !direct && startupFallback && (target.siteId === "douyu" || target.siteId === "huya");
    const hlsWatchdog = direct === "hls" || next.hlsWatchdog === true || (!direct && !!fallback);
    const stallTimeoutMs = hlsWatchdog ? HLS_STALL_TIMEOUT_MS : direct || shortFlv ? FLV_STALL_TIMEOUT_MS : undefined;
    const requestedSourceId = request.kind === "source" && !request.refresh ? request.sourceId
      : fallback === relay ? stream()?.pendingSourceId : undefined;
    const rotated = request.kind === "source" && !request.refresh &&
      next.sources.some((line) => line.id === next.selectedSourceId && (line.protocol || line.hlsFormat || line.flvDirect));
    let loadStartedAt = Date.now();
    let previousTime: number | null = null;
    let firstMediaMs = 0;
    let mappedMs = 0;
    let followRemux = false;
    let stopped = false;
    let everConfirmed = false;
    let hlsStableBeforeReload = false;
    let clockStallReported = false;
    const current = () => !disposed && !stopped && stream() === media;
    const stage = (phase: string) => api.liveStage?.(phase, Date.now() - loadStartedAt, loadStartedAt);

    function stop(message: string, failure?: "decode" | "backend") {
      if (!current()) return;
      stopped = true;
      if (failure) reportFailure("live-render");
      if (failure === "backend") {
        batch(() => {
          retired.set(true);
          resetMedia();
          playerError.set(message);
        });
        void closeLater(next.playbackUrl);
        return;
      }
      if (direct || fallback) {
        media.pendingStop = {
          message,
          canReconnect: !!direct || clock.canReconnect(),
          retryDirect: canRetryDirect && everConfirmed,
          networkRetry: everConfirmed || refreshedDirect,
        };
        settleStoppedStream();
        return;
      }
      const canReplace = pendingKind() === null && playableUrl() !== null;
      const failedLoad = canReplace && startupFallback && !playbackConfirmed() && !paused();
      const recoverHls = canReplace && hlsWatchdog && !paused() &&
        ((!everConfirmed && !recovering) || hlsStableBeforeReload || clock.canReconnect());
      batch(() => {
        resetMedia();
        if (failedLoad && !everConfirmed) {
          void requestStream({
            kind: "reconnect",
            quality: next.selectedQuality,
            sourceId: shortFlv ? next.selectedSourceId : null,
            automatic: false,
          });
        } else if (hlsWatchdog ? recoverHls : failedLoad || (canReplace && clock.canReconnect())) {
          if (hlsWatchdog) stage("hls-reconnect");
          reconnect(true);
        } else playerError.set(message);
      });
    }

    const media: LiveStream = {
      id: ++nextStreamId,
      session: next,
      fallback: direct === "flv" && (bilibili || (target.siteId === "douyin" && next.hlsSourceId)) ? "directHls" : direct || fallback ? relay : undefined,
      pendingSourceId: rotated || requestedSourceId === next.selectedSourceId ? next.selectedSourceId ?? undefined : undefined,
      onDirectRetry: canRetryDirect ? () => stage("hls-reconnect") : undefined,
      onDirectFallback: direct ? (route) => stage(bilibili ? `direct-${direct}-fallback`
        : route === "directHls" ? "douyin-flv-fallback" : "direct-relay-fallback") : undefined,
      startupTimeoutMs: bilibili && direct === "hls" && next.preferFmp4 ? DIRECT_FMP4_STARTUP_TIMEOUT_MS : STARTUP_FALLBACK_TIMEOUT_MS,
      onStartupTimeout: stallTimeoutMs || startupFallback ? () => {
        if (!current() || playbackConfirmed() || paused() || pendingKind() !== null) return;
        if (hlsWatchdog) stage("hls-startup-timeout");
        stop("等待直播起播超时。");
      } : undefined,
      stallTimeoutMs,
      onStallTimeout: stallTimeoutMs ? () => {
        if (!current() || !playbackConfirmed() || paused() || pendingKind() !== null) return;
        if (hlsWatchdog) stage("hls-stall-timeout");
        stop("直播播放进度长时间未更新。");
      } : undefined,
      onClockDiagnostic: api.liveStage ? () => {
        if (clockStallReported || !current() || !mediaLoaded() || playbackConfirmed() || paused() || pendingKind() !== null) return;
        clockStallReported = true;
        stage("clock-stalled");
      } : undefined,
      onLoadStart() {
        if (!current()) return;
        loadStartedAt = Date.now();
        clockStallReported = false;
        if (hlsWatchdog && clock.canReconnect()) hlsStableBeforeReload = true;
        previousTime = null;
        clock.reset();
        resetMedia(true);
        stage("player-load-start");
      },
      onLoad({ size }) {
        if (!current()) return;
        mediaSize.set(size);
        mediaLoaded.set(true);
        buffering.set(false);
        stage("player-loaded");
      },
      onProgress(event) {
        if (!current() || !Number.isFinite(event.currentTime) || event.currentTime < 0) return;
        mediaPosition.update((position) => nextLiveMediaPosition(position, event));
        const currentMs = event.currentTime * 1_000;
        const priorMs = previousTime;
        if (priorMs === null) stage("clock-first");
        const reset = priorMs === null || currentMs < priorMs;
        if (reset) {
          catchingUp.set(false);
          firstMediaMs = currentMs;
          const remux = relayUrl ? api.liveRemuxTimeMs?.(relayUrl, loadStartedAt, 0) : null;
          const start = remux ?? (relayUrl ? api.liveSegmentStartMs?.(relayUrl, loadStartedAt) : null);
          mappedMs = start ?? loadStartedAt;
          followRemux = remux != null || start == null;
        } else if (currentMs > priorMs) {
          const delta = currentMs - priorMs;
          const remuxTime = followRemux && relayUrl
            ? api.liveRemuxTimeMs?.(relayUrl, loadStartedAt, Math.round(currentMs - firstMediaMs)) ?? null
            : null;
          mappedMs = remuxTime == null ? mappedMs + delta
            : Math.max(mappedMs, Math.min(remuxTime, mappedMs + delta * MAX_DANMAKU_CATCH_UP_RATE));
        }
        previousTime = currentMs;
        progressListener?.(mappedMs, reset, Math.round(currentMs));
        if (!clock.advance(event.currentTime)) return;
        if (stallTimeoutMs) progressRevision.update((revision) => revision + 1);
        if (shortFlv || directTs) {
          let ahead: number | null | undefined;
          if (!reset && !paused() && !buffering() && !pendingKind()) {
            if (directTs && event.cacheAheadSeconds != null && Number.isFinite(event.cacheAheadSeconds)) {
              ahead = event.cacheAheadSeconds * 1_000;
            } else if (shortFlv && relayUrl) {
              ahead = api.liveRemuxAheadMs?.(relayUrl, loadStartedAt, Math.round(currentMs - firstMediaMs));
            }
          }
          catchingUp.set(ahead != null && ahead >= (catchingUp() ? CATCH_UP_STOP_MS : CATCH_UP_START_MS));
        }
        if (!playbackConfirmed()) stage("clock-advanced");
        everConfirmed = true;
        playbackConfirmed.set(true);
        buffering.set(false);
        if (media.pendingSourceId) {
          media.pendingSourceId = undefined;
          api.rememberSource?.(target.siteId, next);
        }
      },
      onBuffer({ isBuffering }) {
        if (!current()) return;
        if (isBuffering) catchingUp.set(false);
        buffering.set(isBuffering);
      },
      onEnd: () => stop("直播播放已结束。"),
      onError: ({ message, code }) => code === "MPV_BACKEND"
        ? stop(message.trim() || "播放器不可用。", "backend")
        : stop(message.trim() || "播放器无法播放此直播流。", "decode"),
    };
    if (relayUrl) void watchRelayEnd(relayUrl, stop);
    return media;
  }

  async function watchRelayEnd(url: string, stop: (message: string) => void) {
    if (!api.waitForRoomEnd) return;
    let ended: boolean;
    try {
      ended = await api.waitForRoomEnd(url);
    } catch {
      return;
    }
    if (ended) stop("本机直播中继已关闭。");
  }

  function closeLater(url: string | null) {
    if (url) return Promise.resolve().then(() => api.closeRoom(url)).catch(() => undefined);
  }

  function discard(token: string | null) {
    if (token === null) return;
    try {
      api.roomPreparation?.discard(token);
    } catch {
      return;
    }
  }

  async function fetchSession(
    target: LiveRoomTarget,
    request: StreamRequest,
    current: () => boolean,
  ): Promise<LiveRoomSession | null> {
    const preparation = request.kind === "open" ? api.roomPreparation : undefined;
    if (!preparation) {
      const quality = request.kind === "open" ? null : request.quality;
      const active = session();
      if (request.kind === "source" && request.refresh && active) {
        return api.openRoom(target, quality, request.sourceId, false, "switchDirect", active.sources);
      }
      if (request.kind === "reconnect" && request.directRetry) {
        const pinned = active?.directHlsSourcePinned === true;
        let retry: LiveRoomSession | undefined;
        if (!captionsEnabled()) {
          try {
            retry = pinned
              ? await api.openRoom(target, quality, request.sourceId, true, "directHls", active.sources)
              : await api.openRoom(target, quality, request.sourceId, true, "directHls");
          } catch {}
        }
        if (!current()) {
          if (retry?.playbackUrl) void closeLater(retry.playbackUrl);
          return null;
        }
        if (retry?.room.liveStatus === false) return retry;
        const candidate = retry?.playbackUrl && retry.selectedQuality === quality ? retry : null;
        if (candidate && pinned && candidate.selectedSourceId &&
            candidate.sources.some((line) => line.id === candidate.selectedSourceId && line.hlsFormat === "fmp4")) {
          request.sourceId = candidate.selectedSourceId;
        }
        if (candidate?.directProtocol === "hls" && !captionsEnabled() &&
            candidate.preferFmp4 === true && candidate.selectedSourceId === request.sourceId) {
          return pinned ? candidate : { ...candidate, directHlsSourcePinned: false };
        }
        request.directRetry = false;
        request.sourceId = pinned ? request.sourceId : null;
        request.fallback = "relayHls";
        if (candidate && !candidate.directProtocol && (!pinned || candidate.selectedSourceId === request.sourceId)) {
          stream()?.onDirectFallback?.(request.fallback);
          return candidate;
        }
        if (retry?.playbackUrl) void closeLater(retry.playbackUrl);
      }
      if (request.kind === "reconnect" && request.fallback) {
        stream()?.onDirectFallback?.(request.fallback);
        const preferFmp4 = target.siteId === "bilibili" && active?.directProtocol === "flv";
        return api.openRoom(target, quality, request.sourceId, preferFmp4, request.fallback);
      }
      if (target.siteId !== "bilibili" && (request.kind === "quality" || request.kind === "source")) {
        if (request.kind === "source" && active?.sources.some((line) => line.id === request.sourceId && line.protocol)) {
          return api.openRoom(target, quality, request.sourceId, false, captionsEnabled() ? "relay" : "switchDirect", active.sources);
        }
        const sourceId = request.kind === "source" ? request.sourceId : null;
        return api.openRoom(target, quality, sourceId, false, captionsEnabled() ? "relay" : "preferDirect");
      }
      if (request.kind === "source" && target.siteId === "bilibili" && active) {
        const line = active.sources.find((item) => item.id === request.sourceId);
        if (line?.hlsFormat || line?.flvDirect) {
          const route = active.directProtocol
            ? captionsEnabled() ? "relayHls" : "switchDirect"
            : stream()?.fallback;
          return api.openRoom(target, quality, request.sourceId, false, route, active.sources);
        }
      }
      if (target.siteId === "bilibili" && active?.directProtocol) {
        if (request.kind === "source") {
          return api.openRoom(target, quality, request.sourceId, false, captionsEnabled() ? "relayHls" : "preferDirect");
        }
        if (request.kind === "quality") {
          const flv = active.directProtocol === "flv";
          const sourceId = active.directHlsSourcePinned ? active.selectedSourceId : null;
          const route = captionsEnabled() ? "relayHls" : flv ? "preferDirect" : "directHls";
          return api.openRoom(target, quality, sourceId, flv || active.preferFmp4 === true, route);
        }
      }
      if (request.kind === "quality" && target.siteId === "bilibili" && active?.retryDirectOnQuality &&
          !stream()?.fallback && !captionsEnabled()) {
        return active.directHlsSourcePinned
          ? api.openRoom(target, quality, active.selectedSourceId, false, "directHls")
          : api.openRoom(target, quality, null, true, "preferDirect");
      }
      if (request.kind === "quality" && active?.preferFmp4) {
        return api.openRoom(target, quality, null, true);
      }
      return "sourceId" in request
        ? api.openRoom(target, quality, request.sourceId)
        : api.openRoom(target, quality);
    }
    const prefetched = options.prefetch?.take(target);
    let next: LivePreparedRoom;
    try {
      next = await (prefetched ?? preparation.prepare(target));
    } catch (error) {
      if (!prefetched) throw error;
      if (!current()) return null;
      next = await preparation.prepare(target);
    }
    const { playbackToken: token, ...roomDetails } = next;
    if (!current()) {
      discard(token);
      return null;
    }
    batch(() => {
      prepared.set(roomDetails);
      status.set(token === null ? "ready" : "opening");
      recordWatch(target, roomDetails.room);
    });
    if (token === null) return null;
    if (!current()) {
      discard(token);
      return null;
    }
    try {
      const room = { siteId: target.siteId, roomId: roomDetails.room.roomId };
      return await preparation.play(token, room, captionsEnabled());
    } catch (error) {
      discard(token);
      throw error;
    }
  }

  function failRequest(request: StreamRequest, message: string) {
    batch(() => {
      pendingKind.set(null);
      switch (request.kind) {
        case "open":
          status.set("request-error");
          requestError.set(message);
          break;
        case "quality":
          qualityFailure.set({ value: request.quality, message });
          break;
        case "source":
          sourceFailure.set({ value: request.sourceId, message });
          break;
        case "reconnect":
          playerError.set(message);
          break;
      }
      settleStoppedStream();
    });
  }

  async function requestStream(request: StreamRequest) {
    const target = currentTarget();
    if (disposed || !target || pendingKind() !== null) return;
    const sequence = ++requestSequence;
    const current = () => !disposed && sequence === requestSequence;
    failureDismissed.set(false);
    if (request.kind === "open") {
      status.set(initialStatus);
      clearRequestState();
    } else {
      pendingKind.set(request.kind);
      if (request.kind === "quality") qualityFailure.set(null);
      if (request.kind === "source") sourceFailure.set(null);
      if (request.kind === "reconnect") playerError.set(null);
    }

    let next: LiveRoomSession | null;
    for (let attempt = 0; ; attempt++) {
      try {
        next = await fetchSession(target, request, current);
        if (next?.directProtocol && request.kind === "reconnect" && request.directRetry && current() && captionsEnabled()) {
          if (next.playbackUrl !== playbackUrl()) void closeLater(next.playbackUrl);
          const pinned = stream()?.session.directHlsSourcePinned === true;
          request.directRetry = false;
          request.sourceId = pinned ? request.sourceId : null;
          request.fallback = "relayHls";
          next = await fetchSession(target, request, current);
        }
        break;
      } catch (error) {
        if (!current()) return;
        const delay = NETWORK_RETRY_DELAYS_MS[attempt];
        const networkCode = target.siteId === "bilibili" ? BILIBILI_NETWORK_ERROR : LIVE_NETWORK_ERROR;
        if (delay === undefined || request.kind !== "reconnect" || !request.automatic || !request.fallback ||
            !stream()?.pendingStop?.networkRetry || offline() ||
            !(error instanceof Error && "code" in error && error.code === networkCode)) {
          const fallback = status() === "preparing" ? "读取直播间资料失败。" : "请求直播流失败。";
          failRequest(request, errorMessage(error, fallback));
          return;
        }
        await new Promise<void>((resume) => networkRetry.set({ delay, resume }));
        if (!current()) return;
        if (request.fallback === "directHls" && captionsEnabled()) request.fallback = target.siteId === "bilibili" ? "relayHls" : "relay";
      }
    }
    if (!next) return;
    const previousUrl = playbackUrl();
    if (!current()) {
      if (next.playbackUrl !== previousUrl) void closeLater(next.playbackUrl);
      return;
    }
    if (request.kind !== "open" && previousUrl && !next.playbackUrl) {
      failRequest(request, "未取得新的播放地址。");
      return;
    }
    if (request.kind === "source" && request.refresh) {
      const active = session();
      if (!active || next.selectedQuality !== request.quality || next.directProtocol !== active.directProtocol ||
          (target.siteId === "bilibili" && !!next.preferFmp4 !== !!active.preferFmp4)) {
        if (next.playbackUrl !== previousUrl) void closeLater(next.playbackUrl);
        failRequest(request, "无法取得当前画质和格式的直连线路。");
        return;
      }
      next = { ...next, directHlsSourcePinned: active.directHlsSourcePinned };
    }
    const directRetry = request.kind === "reconnect" && request.directRetry === true;
    if (request.kind === "reconnect" && request.fallback &&
      (next.directProtocol === "flv" || (!directRetry && request.fallback !== "directHls" && next.directProtocol) ||
        (directRetry && next.preferFmp4 !== true) ||
        next.selectedQuality !== request.quality || (request.sourceId !== null && next.selectedSourceId !== request.sourceId))) {
      if (next.playbackUrl !== previousUrl) void closeLater(next.playbackUrl);
      failRequest(request, request.fallback === "relay" ? "无法取得当前画质的中继线路。" : "无法取得当前画质的 HLS 线路。");
      return;
    }
    const previous = activeStream();
    batch(() => {
      stream.set(createStream(target, next, request));
      prepared.set(null);
      status.set("ready");
      clearRequestState();
      if (request.kind === "open" && !api.roomPreparation) recordWatch(target, next.room);
    });
    if (previous && previousUrl !== next.playbackUrl) void closeLater(previousUrl);
  }

  function chooseQuality(quality: string | null) {
    const current = session();
    if (!quality || !current || current.selectedQuality === quality) return;
    return requestStream({ kind: "quality", quality });
  }

  function chooseSource(sourceId: string | null) {
    const current = session();
    if (!sourceId || !current || current.selectedSourceId === sourceId) return;
    return requestStream({ kind: "source", quality: current.selectedQuality, sourceId });
  }

  function retryRequest() {
    if (status() === "request-error") return requestStream({ kind: "open" });
  }

  function reconnect(automatic: boolean, directRetry = false) {
    if (status() !== "ready") return;
    const current = session();
    if (!current) return requestStream({ kind: "open" });
    const media = activeStream();
    if (!automatic && current.directProtocol && current.selectedSourceId &&
        media && !media.pendingStop && !playerError() && !captionsEnabled()) {
      return requestStream({ kind: "source", quality: current.selectedQuality, sourceId: current.selectedSourceId, refresh: true });
    }
    const siteId = currentTarget()?.siteId;
    const fallback = stream()?.fallback;
    const bilibili = siteId === "bilibili";
    const sourceId = siteId === "douyin" ? current.hlsSourceId ?? current.selectedSourceId : current.selectedSourceId;
    if (directRetry && bilibili && current.directProtocol === "hls" && current.preferFmp4 === true) {
      return requestStream({
        kind: "reconnect",
        quality: current.selectedQuality,
        sourceId: current.selectedSourceId,
        automatic: true,
        fallback,
        directRetry: true,
      });
    }
    return requestStream({
      kind: "reconnect",
      quality: current.selectedQuality,
      sourceId: bilibili && current.directProtocol && !current.directHlsSourcePinned ? null : sourceId,
      automatic,
      fallback: fallback === "directHls" && captionsEnabled() ? bilibili ? "relayHls" : "relay" : fallback,
    });
  }

  function bindCaptions(enabled: () => boolean) {
    captionsEnabled = enabled;
    effect(() => {
      if (!enabled() || !session()?.directProtocol || !playableUrl() || paused() || pendingKind() || playerError()) return;
      untracked(() => { void reconnect(false); });
    });
  }

  function detach() {
    const url = activeStream()?.session.playbackUrl ?? null;
    requestSequence++;
    networkRetry()?.resume();
    networkRetry.set(null);
    currentTarget.set(null);
    stream.set(null);
    prepared.set(null);
    status.set("idle");
    clearRequestState();
    return url;
  }

  function stop() {
    const url = batch(detach);
    if (url) api.closeRoom(url);
  }

  async function closeForExit() {
    const url = batch(detach);
    try {
      if (api.closeRoomsForExit) await api.closeRoomsForExit();
      else await closeLater(url);
    } catch {
      await closeLater(url);
    }
  }

  function open(target: LiveRoomTarget) {
    if (disposed || isCurrentTarget(targetKey(target))) return;
    return batch(() => {
      if (currentTarget()) stop();
      currentTarget.set(target);
      watchRecorded = false;
      paused.set(false);
      audioOnly.set(false);
      return requestStream({ kind: "open" });
    });
  }

  cleanup(() => {
    disposed = true;
    stop();
  });

  return {
    currentRoom,
    target: () => currentTarget(),
    details,
    session,
    stream: activeStream,
    status: () => status(),
    offline,
    playbackUrl,
    playableUrl,
    captionUrl: () => retired() || session()?.directProtocol ? null : playbackUrl(),
    bindCaptions,
    pendingKind: () => pendingKind(),
    requestError: () => requestError(),
    qualityError: () => qualityFailure()?.message,
    sourceError: () => sourceFailure()?.message,
    playerError: () => playerError(),
    failureDismissed: () => failureDismissed(),
    paused: () => paused(),
    audioOnly: () => audioOnly(),
    buffering: () => buffering(),
    mediaLoaded: () => mediaLoaded(),
    mediaSize: () => mediaSize(),
    playbackConfirmed: () => playbackConfirmed(),
    mediaPosition: () => mediaPosition(),
    rate: () => catchingUp() && !paused() && !pendingKind() ? 1.05 : 1,
    onMediaProgress,
    isCurrentTarget,
    open,
    stop,
    closeForExit,
    chooseQuality,
    chooseSource,
    retryQuality: () => chooseQuality(qualityFailure()?.value ?? null),
    retrySource: () => {
      const id = sourceFailure()?.value;
      if (id && id === session()?.selectedSourceId) return reconnect(false);
      return chooseSource(id ?? null);
    },
    retryRequest,
    reconnect: () => reconnect(false),
    dismissFailure: () => failureDismissed.set(true),
    togglePause: () => batch(() => {
      catchingUp.set(false);
      paused.update((value) => !value);
      settleStoppedStream();
    }),
    toggleAudioOnly: () => audioOnly.update((value) => !value),
  };
}

export type LiveRoomPlayback = ReturnType<typeof createLiveRoomPlayback>;
