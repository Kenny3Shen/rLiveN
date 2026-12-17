import { batch, cleanup, effect, signal, untracked } from "nsh";
import { getDanmakuSendConfig } from "../features/room/danmaku/sending";
import { errorMessage, LIVE_SITE_LABELS } from "./liveModel";
import type {
  LiveDanmakuSendApi,
  LiveDanmakuSendStatus,
  LiveSiteId,
} from "./types";

function normalizedRoomId(value: string | null): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

/**
 * 发送结果所属的直播间已经失效。
 *
 * 调用方应忽略该错误，不把旧房间的回执或失败写到新房间的草稿和反馈里。
 */
export class LiveDanmakuSendStaleError extends Error {
  constructor() {
    super("直播间已切换，本次发送结果已忽略。");
    this.name = "LiveDanmakuSendStaleError";
  }
}

export type LiveDanmakuSendSession = {
  supported: () => boolean;
  ready: () => boolean;
  busy: () => boolean;
  availabilityPending: () => boolean;
  availabilityMessage: () => string;
  maxLength: () => number;
  /** 当前发送目标的代次；切房或销毁时推进，用于围栏异步回执。 */
  revision: () => number;
  send: (message: string) => Promise<void>;
};

/**
 * 房间级普通弹幕发送会话。
 *
 * 每次进入“平台 + 房间键 + 实际发送房间号”目标只查询一次凭据，切走后再
 * 返回会重新检查，不把过去房间的失败状态沿用一整个组件生命周期。同一会话
 * 只有一个在途闸门，切房时也不会让旧请求和新写入重叠。切房会推进代次并
 * 使迟到回执失效。会话在创建它的组件作用域内自行清理。
 */
export function createLiveDanmakuSendSession(props: {
  api?: LiveDanmakuSendApi;
  siteId: () => LiveSiteId;
  roomId: () => string | null;
  roomKey: () => string;
  live: () => boolean;
  roomTitle: () => string;
  roomUserName: () => string;
}): LiveDanmakuSendSession {
  const status = signal<LiveDanmakuSendStatus | null>(null);
  const checking = signal(false);
  const sending = signal(false);

  let disposed = false;
  let currentKey = "";
  let statusSequence = 0;
  let sendInFlight = false;
  let revision = 0;

  function targetKey(): string {
    return [
      props.siteId(),
      props.roomKey(),
      normalizedRoomId(props.roomId()) ?? "",
    ].join("\u0000");
  }

  function sendConfig() {
    return getDanmakuSendConfig(props.siteId());
  }

  function supported(): boolean {
    return props.api !== undefined && sendConfig() !== null;
  }

  function ready(): boolean {
    return (
      supported()
      && !checking()
      && currentKey === targetKey()
      && normalizedRoomId(props.roomId()) !== null
      && props.live()
      && status()?.available === true
    );
  }

  function availabilityMessage(): string {
    if (props.api === undefined) return "当前版本暂不支持发送弹幕。";
    if (sendConfig() === null) return "当前平台暂不支持发送弹幕。";
    if (normalizedRoomId(props.roomId()) === null) {
      return "正在读取直播间资料…";
    }
    if (checking() || currentKey !== targetKey()) {
      return "正在检查登录状态…";
    }
    const result = status();
    if (result === null) return "正在检查登录状态…";
    if (!result.available) {
      return result.message.trim() || "暂不可发送弹幕，请检查账号登录状态。";
    }
    if (!props.live()) return "主播尚未开播，暂不能发送弹幕。";
    return result.message.trim() || "可发送弹幕。";
  }

  function maxLength(): number {
    return sendConfig()?.maxLength ?? 0;
  }

  effect(() => {
    const siteId = props.siteId();
    const roomId = normalizedRoomId(props.roomId());
    const key = targetKey();
    if (key === currentKey) return;

    untracked(() => {
      currentKey = key;
      revision++;
      const request = ++statusSequence;

      const api = props.api;
      if (api === undefined || sendConfig() === null || roomId === null) {
        batch(() => {
          status.set(null);
          checking.set(false);
        });
        return;
      }

      batch(() => {
        status.set(null);
        checking.set(true);
      });

      const isCurrent = () =>
        !disposed
        && request === statusSequence
        && currentKey === key
        && targetKey() === key;

      void (async () => {
        try {
          const next = await api.status(siteId);
          if (!isCurrent()) return;
          batch(() => {
            status.set(next);
            checking.set(false);
          });
        } catch (error) {
          if (!isCurrent()) return;
          const next: LiveDanmakuSendStatus = {
            available: false,
            message: `无法确认${LIVE_SITE_LABELS[siteId]}登录状态：${errorMessage(
              error,
              "请稍后重新进入房间后再试。",
            )}`,
          };
          batch(() => {
            status.set(next);
            checking.set(false);
          });
        }
      })();
    });
  });

  cleanup(() => {
    disposed = true;
    statusSequence++;
    revision++;
  });

  async function send(message: string): Promise<void> {
    if (disposed) throw new Error("弹幕会话已结束，请重新进入房间。");
    if (sendInFlight) throw new Error("上一条弹幕仍在发送，请稍候。");

    const api = props.api;
    const siteId = props.siteId();
    const roomId = normalizedRoomId(props.roomId());
    const config = getDanmakuSendConfig(siteId);
    const key = targetKey();
    if (api === undefined || config === null) {
      throw new Error("当前平台暂不支持发送弹幕。");
    }
    if (roomId === null) {
      throw new Error("正在读取直播间资料，请稍候。");
    }
    if (currentKey !== key || checking()) {
      throw new Error("正在检查登录状态，请稍候。");
    }
    if (!props.live()) {
      throw new Error("主播尚未开播，暂不能发送弹幕。");
    }
    const currentStatus = status();
    if (currentStatus?.available !== true) {
      throw new Error(
        currentStatus?.message.trim() || "暂不可发送弹幕，请检查账号登录状态。",
      );
    }

    const outgoing = message.trim();
    if (outgoing.length === 0) throw new Error("弹幕内容不能为空。");

    const requestRevision = revision;
    const title = props.roomTitle().trim();
    const userName = props.roomUserName().trim();
    sendInFlight = true;
    sending.set(true);

    const stale = () =>
      disposed || revision !== requestRevision || targetKey() !== key;

    try {
      await api.send(
        siteId,
        roomId,
        outgoing,
        title || undefined,
        userName || undefined,
      );
      if (stale()) throw new LiveDanmakuSendStaleError();
    } catch (error) {
      if (stale()) throw new LiveDanmakuSendStaleError();
      throw error;
    } finally {
      sendInFlight = false;
      if (!disposed) sending.set(false);
    }
  }

  return {
    supported,
    ready,
    busy: () => sending(),
    availabilityPending: () => checking() || status() === null || currentKey !== targetKey(),
    availabilityMessage,
    maxLength,
    revision: () => revision,
    send,
  };
}
