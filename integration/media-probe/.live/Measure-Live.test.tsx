import { open, test } from "nsh/test";
import type { App } from "nsh/test";

const PREFIX = "RLIVE ";

type Probe = {
  seq: number;
  media: number;
  duration: number | null;
  eventAt: number;
  firstEventAt: number;
  firstMedia: number;
  openedAt: number;
  status: string;
  buffering: boolean;
  ended: boolean;
  error: string;
};

type Sample = Probe & { wallMs: number };

const env = process.env;
const url = env.RLIVE_NSH_LIVE_URL ?? "";
const seconds = Number(env.RLIVE_NSH_LIVE_SECONDS ?? "660");
const sampleMs = Number(env.RLIVE_NSH_LIVE_SAMPLE_MS ?? "1000");
const firstTimeoutMs = Number(env.RLIVE_NSH_LIVE_FIRST_TIMEOUT_MS ?? "60000");
const staleMs = Number(env.RLIVE_NSH_LIVE_STALE_MS ?? "3000");
const shotPrefix = env.RLIVE_NSH_LIVE_SHOT_PREFIX ?? "";
const continueOnError = env.RLIVE_NSH_LIVE_CONTINUE_ON_ERROR === "1";
const allowShort = env.RLIVE_NSH_LIVE_ALLOW_SHORT === "1";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function roundOrNull(value: number | null): number | null {
  return value !== null && Number.isFinite(value) ? Number(value.toFixed(3)) : null;
}

function log(stage: string, data: Record<string, unknown>): void {
  console.log(`@@rlive ${JSON.stringify({ stage, ...data })}`);
}

function numberField(fields: Record<string, string>, key: string): number {
  const raw = fields[key];
  if (raw === undefined) throw new Error(`probe 缺少 ${key}`);
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`probe 的 ${key} 不是数字：${raw}`);
  return value;
}

function readProbe(app: App): Probe {
  const line = app.texts().find((text) => text.startsWith(PREFIX));
  if (!line) throw new Error(`找不到观测文本：${JSON.stringify(app.texts())}`);
  const fields: Record<string, string> = {};
  for (const item of line.slice(PREFIX.length).split(" ")) {
    const at = item.indexOf("=");
    if (at > 0) fields[item.slice(0, at)] = item.slice(at + 1);
  }
  const duration = fields.duration;
  return {
    seq: numberField(fields, "seq"),
    media: numberField(fields, "media"),
    duration: duration === "null" ? null : numberField(fields, "duration"),
    eventAt: numberField(fields, "eventAt"),
    firstEventAt: numberField(fields, "firstEventAt"),
    firstMedia: numberField(fields, "firstMedia"),
    openedAt: numberField(fields, "openedAt"),
    status: fields.status ?? "",
    buffering: fields.buffering === "1",
    ended: fields.ended === "1",
    error: decodeURIComponent(fields.error ?? ""),
  };
}

async function screenshot(app: App, name: string): Promise<void> {
  if (!shotPrefix) return;
  const bytes = await app.screenshot(`${shotPrefix}-${name}.png`);
  log("screenshot", { name, bytes: bytes.length });
}

test(
  "Windows NSH 本机 HLS 长时播放观测",
  async () => {
    log("start", {
      clock: "system",
      seconds,
      sampleMs,
      firstTimeoutMs,
      hasUrl: Boolean(url),
      allowShort,
    });
    if (!url) throw new Error("RLIVE_NSH_LIVE_URL 未设置；请通过 Measure-Live.ps1 运行。");
    if (!(seconds > 0)) throw new Error(`观测时长无效：${seconds}`);
    if (!allowShort && !(seconds > 600)) {
      throw new Error(`观测时长必须大于 600 秒，当前 ${seconds}`);
    }
    if (!(sampleMs >= 250)) throw new Error(`采样间隔过小：${sampleMs}ms`);
    if (!(firstTimeoutMs > 0)) throw new Error(`首进度超时无效：${firstTimeoutMs}ms`);
    if (!(staleMs > 0)) throw new Error(`新鲜度阈值无效：${staleMs}ms`);

    const timerStart = Date.now();
    await sleep(300);
    const realSleepMs = Date.now() - timerStart;
    if (realSleepMs < 250) {
      throw new Error(`测试 runner 计时器不是真实时间：sleep(300) 只经过 ${realSleepMs}ms`);
    }
    log("timer", { clock: "system", sleepMs: realSleepMs });

    const startedAt = Date.now();
    const app = await open("./MeasureLive.tsx", {
      network: "live",
      width: 960,
      height: 640,
      host: { params: { url } },
    });
    if (app.clock !== null) {
      throw new Error("检测到手动时钟；本观测要求 runner 使用系统真实时间。");
    }

    const opened = readProbe(app);
    const openedWallMs = Date.now();
    log("opened", {
      ...opened,
      wallMs: openedWallMs,
      startedAt,
      openMs: openedWallMs - startedAt,
      clock: "system",
    });

    let first: Sample | undefined;
    const firstDeadline = Date.now() + firstTimeoutMs;
    while (Date.now() < firstDeadline) {
      const probe = readProbe(app);
      const wallMs = Date.now();
      if (probe.error) {
        log("error", { ...probe, wallMs, phase: "first" });
        await screenshot(app, "error");
        throw new Error(`首进度前播放错误：${probe.error}`);
      }
      if (probe.ended) {
        log("ended", { ...probe, wallMs, phase: "first" });
        await screenshot(app, "ended");
        throw new Error("首进度前播放结束。");
      }
      if (probe.media > 0 && probe.firstEventAt > 0) {
        first = { ...probe, wallMs };
        log("first", {
          ...probe,
          wallMs,
          firstProgressMs: probe.firstEventAt - startedAt,
          sinceOpenMs: probe.firstEventAt - probe.openedAt,
          eventAgeMs: wallMs - probe.eventAt,
        });
        break;
      }
      await sleep(100);
    }
    if (!first) {
      await screenshot(app, "first-timeout");
      throw new Error(`在 ${firstTimeoutMs}ms 内没有收到正向媒体进度。`);
    }
    await screenshot(app, "first");

    const deadline = first.wallMs + seconds * 1000;
    let last = first;
    let sampleCount = 0;
    let staleCount = 0;
    let frozenCount = 0;
    let bufferingCount = 0;
    let maxEventAgeMs = 0;
    let maxMediaLag = Number.NEGATIVE_INFINITY;
    let minMediaLag = Number.POSITIVE_INFINITY;
    let minWallRate = Number.POSITIVE_INFINITY;
    let maxWallRate = Number.NEGATIVE_INFINITY;
    let lastPeriodicShot = first.wallMs;
    let errorShot = false;
    let endedShot = false;

    while (true) {
      const wallNow = Date.now();
      const left = deadline - wallNow;
      if (left <= 0) break;
      await sleep(Math.min(sampleMs, left));

      const wallMs = Date.now();
      const probe = readProbe(app);
      const wallDeltaMs = wallMs - last.wallMs;
      const mediaDelta = probe.media - last.media;
      const eventDeltaMs = probe.eventAt - last.eventAt;
      const wallRate = wallDeltaMs > 0 ? mediaDelta / (wallDeltaMs / 1000) : null;
      const eventRate = eventDeltaMs > 0 ? mediaDelta / (eventDeltaMs / 1000) : null;
      const eventAgeMs = probe.eventAt > 0 ? wallMs - probe.eventAt : null;
      const mediaLag =
        probe.eventAt > 0
          ? first.firstMedia + (probe.eventAt - first.firstEventAt) / 1000 - probe.media
          : null;
      const fresh = probe.seq > last.seq;
      const stale =
        !fresh &&
        !probe.buffering &&
        !probe.ended &&
        !probe.error &&
        eventAgeMs !== null &&
        eventAgeMs > staleMs;
      const frozen =
        mediaDelta === 0 &&
        wallDeltaMs >= Math.max(1000, sampleMs * 1.5) &&
        !probe.buffering &&
        !probe.ended &&
        !probe.error;

      const sample: Sample = { ...probe, wallMs };
      log("sample", {
        ...sample,
        wallDeltaMs,
        mediaDelta,
        eventDeltaMs,
        wallRate: roundOrNull(wallRate),
        eventRate: roundOrNull(eventRate),
        eventAgeMs,
        mediaLagSec: roundOrNull(mediaLag),
        fresh,
        stale,
        frozen,
      });

      sampleCount += 1;
      if (stale) staleCount += 1;
      if (frozen) frozenCount += 1;
      if (probe.buffering) bufferingCount += 1;
      if (eventAgeMs !== null) maxEventAgeMs = Math.max(maxEventAgeMs, eventAgeMs);
      if (mediaLag !== null) {
        maxMediaLag = Math.max(maxMediaLag, mediaLag);
        minMediaLag = Math.min(minMediaLag, mediaLag);
      }
      if (wallRate !== null) {
        minWallRate = Math.min(minWallRate, wallRate);
        maxWallRate = Math.max(maxWallRate, wallRate);
      }

      if (probe.error && !errorShot) {
        errorShot = true;
        await screenshot(app, "error");
        if (!continueOnError) throw new Error(`播放错误：${probe.error}`);
      }
      if (probe.ended && !endedShot) {
        endedShot = true;
        log("ended", { ...probe, wallMs });
        await screenshot(app, "ended");
        if (!continueOnError) throw new Error("播放结束；直播观测提前终止。");
      }
      if (wallMs - lastPeriodicShot >= 180_000) {
        lastPeriodicShot = wallMs;
        await screenshot(app, `t${Math.round((wallMs - first.wallMs) / 1000)}`);
      }
      last = sample;
    }

    const finalProbe = readProbe(app);
    const finalWallMs = Date.now();
    log("final", {
      ...finalProbe,
      wallMs: finalWallMs,
      observedMs: finalWallMs - first.wallMs,
      sampleCount,
      staleCount,
      frozenCount,
      bufferingCount,
      maxEventAgeMs,
      maxMediaLagSec: roundOrNull(maxMediaLag),
      minMediaLagSec: roundOrNull(minMediaLag),
      minWallRate: roundOrNull(minWallRate),
      maxWallRate: roundOrNull(maxWallRate),
    });
    await screenshot(app, "final");
    log("done", { observedMs: finalWallMs - first.wallMs, sampleCount });
  },
  (seconds + 300) * 1000 + firstTimeoutMs,
);
