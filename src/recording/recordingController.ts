import { cleanup, signal } from "nsh";
import { AnchorFollows, Recording, type NativeRecordingItem } from "rlive-native";
import type { AnchorFollowItem } from "../follow/types";
import type { IptvChannel } from "../iptv/types";
import { playbackHeaders } from "../iptvNative";
import { isSiteId } from "../shared/siteId";
import { readLivePlaybackLine } from "../live/playbackLinePreference";
import type { LiveRoomTarget } from "../live/types";

const ACTIVE_REFRESH_MS = 1000;
const AUTO_REFRESH_MS = 60_000;

export type RecordingTarget =
  | { kind: "live"; room: LiveRoomTarget; canonicalRoomId?: string; quality?: string; sourceId?: string }
  | { kind: "iptv"; channel: IptvChannel };

type RecordingStartOptions = {
  includeDanmaku?: boolean;
  continueOnLeave?: boolean;
  automatic?: boolean;
};

type RecordingLeave = { target: RecordingTarget; navigate: () => void };
type LeaveChoice = "continue" | "stop";

export function recordingSource(item: NativeRecordingItem): RecordingTarget["kind"] {
  return item.siteId ? "live" : "iptv";
}

export function recordingMessage(error: unknown): string {
  if (typeof error === "string" && error.trim()) return error.trim();
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return "操作未完成，请重试。";
}

function sourceKey(target: RecordingTarget) {
  return target.kind === "live"
    ? `live:${target.room.siteId}:${target.room.roomId.trim()}`
    : `iptv:${target.channel.id}`;
}

function sameRecording(left: NativeRecordingItem, right: NativeRecordingItem | undefined) {
  return right !== undefined &&
    left.id === right.id &&
    left.sourceKey === right.sourceKey &&
    left.siteId === right.siteId &&
    left.roomId === right.roomId &&
    left.title === right.title &&
    left.userName === right.userName &&
    left.cover === right.cover &&
    left.userAvatar === right.userAvatar &&
    left.protocol === right.protocol &&
    left.status === right.status &&
    left.startedAt === right.startedAt &&
    left.durationMs === right.durationMs &&
    left.sizeBytes === right.sizeBytes &&
    left.includeDanmaku === right.includeDanmaku &&
    left.continueOnLeave === right.continueOnLeave &&
    left.danmakuCount === right.danmakuCount &&
    left.error === right.error;
}

export function createRecordingController() {
  const active = signal<NativeRecordingItem[]>([]);
  const activeCount = (source?: RecordingTarget["kind"]) => source
    ? active().filter((item) => recordingSource(item) === source).length
    : active().length;
  const pending = signal<ReadonlySet<string>>(new Set());
  const revision = signal(0);
  const notices = signal<{ text: string; error: boolean } | null>(null);
  const exiting = signal(false);
  const leaveRequest = signal<RecordingLeave | null>(null);
  const leaveChoice = signal<LeaveChoice | null>(null);
  const leaveError = signal<string | null>(null);
  const attempted = new Map<string, number | null>();
  let playbackTarget: (() => RecordingTarget | null) | undefined;
  let activeTimer: ReturnType<typeof setTimeout> | undefined;
  let autoTimer: ReturnType<typeof setTimeout> | undefined;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let pollingAuto = false;
  let immediateAuto = false;
  let disposed = false;

  function refreshActive() {
    clearTimeout(activeTimer);
    if (disposed || exiting()) return;
    const next = Recording.active().filter((item) => item.status === "recording");
    const before = active();
    if (before.length !== next.length || before.some((item, index) => !sameRecording(item, next[index]))) {
      active.set(next);
    }
    if (before.length !== next.length || before.some((item, index) => item.id !== next[index]?.id)) {
      revision.update((value) => value + 1);
    }
    const request = leaveRequest();
    if (request && !leaveChoice() && !leaveError() && !activeFor(request.target)) finishLeave(request);
    if (next.length) activeTimer = setTimeout(refreshActive, ACTIVE_REFRESH_MS);
  }

  function activeFor(target: RecordingTarget) {
    const key = sourceKey(target);
    return active().find((item) => item.sourceKey === key || (
      target.kind === "live" && item.siteId === target.room.siteId &&
      item.roomId === (target.canonicalRoomId ?? target.room.roomId)
    ));
  }

  function trackPlayback(readTarget: () => RecordingTarget | null) {
    playbackTarget = readTarget;
    cleanup(() => {
      if (playbackTarget !== readTarget) return;
      playbackTarget = undefined;
      leaveRequest.set(null);
    });
  }

  function guardLeave(navigate: () => void) {
    if (leaveRequest() || exiting()) return;
    const target = playbackTarget?.();
    if (!target || activeFor(target)?.continueOnLeave !== false) {
      navigate();
      return;
    }
    leaveError.set(null);
    leaveRequest.set({ target, navigate });
  }

  function cancelLeave() {
    if (!leaveChoice()) leaveRequest.set(null);
  }

  function finishLeave(request: RecordingLeave) {
    if (leaveRequest() !== request) return;
    leaveRequest.set(null);
    request.navigate();
  }

  function leaveItem() {
    const request = leaveRequest();
    return request ? activeFor(request.target) : undefined;
  }

  function notify(text: string, error = false) {
    if (disposed) return;
    clearTimeout(noticeTimer);
    notices.set({ text, error });
    noticeTimer = setTimeout(() => notices.set(null), error ? 6500 : 3500);
  }

  async function recordingAction(key: string, action: () => Promise<NativeRecordingItem>) {
    if (exiting() || pending().has(key)) return null;
    pending.update((current) => new Set([...current, key]));
    try {
      const item = await action();
      revision.update((value) => value + 1);
      return item;
    } finally {
      pending.update((current) => new Set([...current].filter((entry) => entry !== key)));
      refreshActive();
    }
  }

  async function start(target: RecordingTarget, options: RecordingStartOptions = {}) {
    if (activeFor(target)) return null;
    return recordingAction(sourceKey(target), async () => {
      if (target.kind === "iptv") {
        const channel = target.channel;
        return Recording.startIptv({
          channelId: channel.id,
          title: channel.name,
          cover: channel.logo,
          url: channel.url,
          protocol: channel.protocol,
          ...playbackHeaders(channel.headers),
          continueOnLeave: options.continueOnLeave,
        });
      }
      const remembered = target.quality === undefined ? await readLivePlaybackLine(target.room) : null;
      return Recording.startLive({
        ...target.room,
        quality: target.quality,
        sourceId: target.sourceId ?? remembered?.sourceId,
        rememberedIndex: remembered?.index,
        includeDanmaku: options.includeDanmaku,
        continueOnLeave: options.continueOnLeave,
        automatic: options.automatic,
      });
    });
  }

  async function saveRecording(item: NativeRecordingItem) {
    const saved = await recordingAction(item.sourceKey, () => Recording.stop(item.id));
    if (saved) notify(saved.sizeBytes > 0 ? `已保存「${saved.title}」` : (saved.error ?? "录制未生成文件"), saved.sizeBytes === 0);
    return saved;
  }

  async function stop(item: NativeRecordingItem) {
    try {
      await saveRecording(item);
    } catch (error) {
      notify(`停止录制失败：${recordingMessage(error)}`, true);
    }
  }

  async function confirmLeave(choice: LeaveChoice) {
    const request = leaveRequest();
    const item = leaveItem();
    if (!request || !item || leaveChoice() || pending().has(item.sourceKey)) return;
    leaveChoice.set(choice);
    leaveError.set(null);
    try {
      const changed = choice === "stop"
        ? await saveRecording(item)
        : await recordingAction(item.sourceKey, () => Recording.continueAfterLeave(item.id));
      if (changed) finishLeave(request);
    } catch (error) {
      if (leaveRequest() === request) {
        const action = choice === "stop" ? "停止录制" : "切换后台录制";
        leaveError.set(`${action}失败：${recordingMessage(error)}`);
      }
    } finally {
      leaveChoice.set(null);
    }
  }

  function targetForFollow(item: Pick<AnchorFollowItem, "siteId" | "roomId">): RecordingTarget | null {
    if (!isSiteId(item.siteId)) return null;
    return { kind: "live", room: { siteId: item.siteId, roomId: item.roomId } };
  }

  async function startFollow(item: AnchorFollowItem) {
    const target = targetForFollow(item);
    if (!target || item.liveStatus !== true) return;
    try {
      const result = await start(target);
      if (result) notify(`正在后台录制「${result.title}」`);
    } catch (error) {
      notify(`开始录制失败：${recordingMessage(error)}`, true);
    }
  }

  function requestAutoPoll() {
    clearTimeout(autoTimer);
    if (disposed || exiting()) return;
    if (pollingAuto) immediateAuto = true;
    else autoTimer = setTimeout(() => void pollAuto(), 0);
  }

  async function pollAuto() {
    if (disposed || exiting()) return;
    pollingAuto = true;
    try {
      const targets = await Recording.pollAutoTargets();
      const armed = new Set(targets.map((item) => targetForFollow(item)).filter((item) => item !== null).map(sourceKey));
      for (const key of attempted.keys()) {
        if (!armed.has(key)) attempted.delete(key);
      }
      for (const item of targets) {
        if (disposed || exiting()) break;
        const target = targetForFollow(item);
        if (!target) continue;
        const key = sourceKey(target);
        if (item.live === false) attempted.delete(key);
        if (item.live !== true) continue;
        const startedAt = item.liveStartedAt ?? null;
        const previous = attempted.get(key);
        if (previous !== undefined && (startedAt === null || previous === null || previous === startedAt)) {
          if (previous === null && startedAt !== null) attempted.set(key, startedAt);
          continue;
        }
        if (activeFor(target)) {
          attempted.set(key, startedAt);
          continue;
        }
        try {
          const result = await start(target, { automatic: true });
          if (result) {
            attempted.set(key, startedAt);
            notify(`已自动开始录制「${result.title}」`);
          }
        } catch {
          continue;
        }
      }
    } catch {
      return;
    } finally {
      pollingAuto = false;
      if (!disposed && !exiting()) {
        const delay = immediateAuto ? 0 : AUTO_REFRESH_MS;
        immediateAuto = false;
        autoTimer = setTimeout(() => void pollAuto(), delay);
      }
    }
  }

  async function toggleAuto(item: AnchorFollowItem) {
    const next = !item.autoRecord;
    await AnchorFollows.setAutoRecord(item.siteId, item.roomId, next);
    requestAutoPoll();
  }

  async function shutdown() {
    exiting.set(true);
    clearTimeout(autoTimer);
    clearTimeout(activeTimer);
    await Recording.shutdown();
  }

  requestAutoPoll();
  cleanup(() => {
    disposed = true;
    clearTimeout(activeTimer);
    clearTimeout(autoTimer);
    clearTimeout(noticeTimer);
  });

  return {
    active, activeCount, activeFor, pending, revision, notices, notify, start, stop, shutdown,
    targetForFollow, startFollow, toggleAuto,
    trackPlayback, guardLeave, leaveRequest, leaveItem, leaveChoice, leaveError, cancelLeave, confirmLeave,
    busy: (target: RecordingTarget) => pending().has(activeFor(target)?.sourceKey ?? sourceKey(target)),
    hasWork: () => pending().size > 0 || Recording.active().some((item) => item.status === "recording"),
  };
}

export type RecordingController = ReturnType<typeof createRecordingController>;
