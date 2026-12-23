import { openUrl, platform, signal } from "nsh";
import {
  checkForPackage,
  checkForUpdate,
  downloadPackage,
  downloadUpdate,
  installAndRestart,
  restartToPackage,
  type AppUpdate,
  type PackageUpdate,
} from "nsh/updater";

export type UpdateCandidate =
  | { kind: "package"; update: PackageUpdate }
  | { kind: "app"; update: AppUpdate };

export type UpdateStatus = "idle" | "checking" | "available" | "downloading" | "ready" | "error";
export type UpdateCheckResult = "package" | "app" | "none" | "error";
export type UpdateActionResult = "downloaded" | "opened" | "restarted" | "deferred" | "error";

type UpdateNotice = { kind: "package" | "app"; version: string };

const status = signal<UpdateStatus>("idle");
const candidate = signal<UpdateCandidate | null>(null);
const progress = signal<number | null>(null);
const error = signal<string | null>(null);
const notice = signal<UpdateNotice | null>(null);

let runningCheck: Promise<UpdateCheckResult> | null = null;
let initialized = false;

export const updateStatus = () => status();
export const updateCandidate = () => candidate();
export const updateProgress = () => progress();
export const updateError = () => error();
export const updateNotice = () => notice();

function message(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function setDownloadProgress(received: number, total?: number | null) {
  progress.set(total ? Math.min(100, Math.floor(received * 100 / total)) : null);
}

export function initializeUpdateCheck() {
  if (initialized) return;
  initialized = true;
  void checkUpdates({ notify: true, silent: true });
}

export function checkUpdates(options: { notify?: boolean; silent?: boolean } = {}): Promise<UpdateCheckResult> {
  if (runningCheck) return runningCheck;
  status.set("checking");
  error.set(null);
  progress.set(null);
  const run = (async (): Promise<UpdateCheckResult> => {
    try {
      let packageError: unknown;
      let packageFailed = false;
      try {
        const pkg = await checkForPackage({ locale: "zh-CN" });
        if (pkg) {
          candidate.set({ kind: "package", update: pkg });
          status.set("available");
          if (options.notify) notice.set({ kind: "package", version: pkg.version });
          return "package";
        }
      } catch (reason) {
        packageFailed = true;
        packageError = reason;
      }

      const app = await checkForUpdate({ locale: "zh-CN" });
      if (app) {
        candidate.set({ kind: "app", update: app });
        status.set("available");
        if (options.notify) notice.set({ kind: "app", version: app.version });
        return "app";
      }

      if (packageFailed) throw packageError;
      candidate.set(null);
      status.set("idle");
      return "none";
    } catch (reason) {
      candidate.set(null);
      if (options.silent) {
        status.set("idle");
        error.set(null);
      } else {
        status.set("error");
        error.set(message(reason, "检查更新失败，请稍后重试"));
      }
      return "error";
    }
  })();
  runningCheck = run;
  void run.finally(() => {
    if (runningCheck === run) runningCheck = null;
  });
  return run;
}

export async function downloadFoundUpdate(): Promise<UpdateActionResult> {
  const found = candidate();
  if (!found || status() !== "available") return "error";
  status.set("downloading");
  progress.set(0);
  error.set(null);
  try {
    if (found.kind === "package") {
      await downloadPackage(({ received, total }) => setDownloadProgress(received, total));
      progress.set(100);
      status.set("ready");
      return "downloaded";
    }
    if (!found.update.canInstall) {
      const result = await openUrl(found.update.url);
      if (!result.opened) throw new Error("未能打开更新页面，请稍后重试");
      progress.set(null);
      status.set("available");
      return "opened";
    }
    await downloadUpdate(({ received, total }) => setDownloadProgress(received, total));
    progress.set(100);
    status.set("ready");
    return "downloaded";
  } catch (reason) {
    progress.set(null);
    status.set("available");
    error.set(message(reason, "下载更新失败，请稍后重试"));
    return "error";
  }
}

export async function applyReadyUpdate(): Promise<UpdateActionResult> {
  const found = candidate();
  if (!found || status() !== "ready") return "error";
  if (found.kind === "package" && (platform.os === "android" || platform.os === "ios")) return "deferred";
  try {
    if (found.kind === "package") await restartToPackage();
    else await installAndRestart();
    return "restarted";
  } catch (reason) {
    error.set(message(reason, found.kind === "package" ? "重启应用以启用更新失败" : "安装更新失败，请稍后重试"));
    return "error";
  }
}
