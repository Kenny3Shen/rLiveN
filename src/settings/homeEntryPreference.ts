import { resource, signal } from "nsh";
import { Settings } from "rlive-native";

type HomeEntryState = "loading" | "ready" | "error";

export type HomeEntryControls = {
  iptvVisible(): boolean;
  state(): HomeEntryState;
  pending(): boolean;
  error(): string | null;
  retry(): void;
  reload(): void;
  setIptvVisible(visible: boolean): void;
};

export function createHomeEntryControls(): HomeEntryControls {
  const saved = resource(async () => Settings.getIptvEntryVisible());
  const pending = signal(false);
  const failedWrite = signal<boolean | null>(null);
  const iptvVisible = () => saved() ?? true;
  const state = (): HomeEntryState => {
    if (saved.state() === "errored") return "error";
    return saved() === undefined ? "loading" : "ready";
  };

  function retry() {
    if (state() === "error") {
      void saved.refetch();
      return;
    }
    const next = failedWrite();
    if (next !== null) void setIptvVisible(next);
  }

  function reload() {
    failedWrite.set(null);
    void saved.refetch();
  }

  async function setIptvVisible(next: boolean) {
    if (pending() || state() !== "ready" || next === iptvVisible()) return;
    pending.set(true);
    failedWrite.set(null);
    try {
      saved.mutate(await Settings.setIptvEntryVisible(next));
    } catch {
      failedWrite.set(next);
    } finally {
      pending.set(false);
    }
  }

  return {
    iptvVisible,
    state,
    pending,
    error: () => {
      if (state() === "error") return "主页入口设置读取失败，请重试。";
      return failedWrite() === null ? null : "保存失败，请确认本机数据库可写。";
    },
    retry,
    reload,
    setIptvVisible,
  };
}
