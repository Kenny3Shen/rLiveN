import { reduceMotion, signal } from "nsh";
import type { LiveRoomPreviewApi, LiveSiteId } from "./types";

export const LIVE_ROOM_PREVIEW_DELAY_MS = 600;
export const LIVE_ROOM_PREVIEW_TIMEOUT_MS = 12_000;
const LIVE_ROOM_PREVIEW_OPEN_TIMEOUT_MS = 35_000;

export type LiveRoomPreviewHandle = {
  stop: () => void;
  ready: () => boolean;
  onFirstFrame: () => void;
  updateMediaTime: (position: number) => void;
};

type PreviewRequest = {
  api: LiveRoomPreviewApi;
  siteId: LiveSiteId;
  roomId: string;
  onSnapshot: (snapshot: { url: string | null } | null) => void;
};

type PreviewSession = PreviewRequest & {
  stopped: boolean;
  url: string | null;
  position: number | null;
  delayTimer?: ReturnType<typeof setTimeout>;
  timeoutTimer?: ReturnType<typeof setTimeout>;
};

let activeSession: PreviewSession | null = null;
let bridgeQueue: Promise<void> = Promise.resolve();

function enqueueBridge(task: () => Promise<void> | void): Promise<void> {
  const run = bridgeQueue.then(task, task).catch(() => {});
  bridgeQueue = run;
  return run;
}

function clearTimers(session: PreviewSession) {
  if (session.delayTimer !== undefined) clearTimeout(session.delayTimer);
  if (session.timeoutTimer !== undefined) clearTimeout(session.timeoutTimer);
  session.delayTimer = undefined;
  session.timeoutTimer = undefined;
}

function resetPlaybackTimeout(session: PreviewSession) {
  if (session.timeoutTimer !== undefined) clearTimeout(session.timeoutTimer);
  session.timeoutTimer = setTimeout(() => stopSession(session), LIVE_ROOM_PREVIEW_TIMEOUT_MS);
}

function stopSession(session: PreviewSession) {
  if (session.stopped) return;
  session.stopped = true;
  clearTimers(session);
  if (activeSession === session) activeSession = null;

  const url = session.url;
  session.url = null;
  session.onSnapshot(null);
  if (url) void enqueueBridge(() => session.api.close(url));
}

export function dismissLiveRoomPreview() {
  if (activeSession !== null) stopSession(activeSession);
}

/**
 * 卡片悬停预览的唯一入口。请求会立即让上一张卡片退场，但真正的桥调用
 * 延后到指针停留满足延迟之后，并通过串行队列避免本机多媒体中继并发启动。
 */
export function requestLiveRoomPreview(request: PreviewRequest): LiveRoomPreviewHandle {
  if (activeSession !== null) stopSession(activeSession);

  const session: PreviewSession = {
    ...request,
    stopped: false,
    url: null,
    position: null,
  };
  activeSession = session;

  session.delayTimer = setTimeout(() => {
    session.delayTimer = undefined;
    if (session.stopped || activeSession !== session) return;
    if (reduceMotion()) {
      stopSession(session);
      return;
    }

    session.timeoutTimer = setTimeout(() => stopSession(session), LIVE_ROOM_PREVIEW_OPEN_TIMEOUT_MS);
    void enqueueBridge(async () => {
      if (session.stopped || activeSession !== session) return;

      let openedUrl: string | null = null;
      try {
        const enabled = await request.api.enabled();
        if (session.stopped || activeSession !== session) return;
        if (!enabled) {
          stopSession(session);
          return;
        }

        session.onSnapshot({ url: null });
        openedUrl = await request.api.open(request.siteId, request.roomId);
        if (!openedUrl) {
          if (!session.stopped && activeSession === session) stopSession(session);
          return;
        }
        if (session.stopped || activeSession !== session) {
          request.api.close(openedUrl);
          return;
        }

        session.url = openedUrl;
        resetPlaybackTimeout(session);
        session.onSnapshot({ url: openedUrl });
      } catch {
        if (openedUrl !== null && session.url !== openedUrl) {
          request.api.close(openedUrl);
        }
        if (!session.stopped && activeSession === session) stopSession(session);
      }
    });
  }, LIVE_ROOM_PREVIEW_DELAY_MS);

  const ready = signal(false);
  let presented = false;
  let advanced = false;
  function confirmPlayback() {
    if (!presented || !advanced) return;
    ready.set(true);
    resetPlaybackTimeout(session);
  }

  return {
    stop: () => stopSession(session),
    ready,
    onFirstFrame: () => {
      if (session.stopped || activeSession !== session || presented) return;
      presented = true;
      confirmPlayback();
    },
    updateMediaTime: (position) => {
      if (session.stopped || activeSession !== session || !Number.isFinite(position) || position < 0) return;
      const previous = session.position;
      session.position = position;
      if (previous === null || position <= previous) return;
      advanced = true;
      confirmPlayback();
    },
  };
}
