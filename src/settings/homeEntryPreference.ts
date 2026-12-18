import { resource, signal } from "nsh";
import { Settings } from "rlive-native";
import { initialReader, type StartupRead } from "./startupPreferences";

type HomeEntryState = "loading" | "ready" | "error";

type EntryPreference = {
  visible(): boolean;
  state(): HomeEntryState;
  pending(): boolean;
  error(): string | null;
  retry(): void;
  reload(): void;
  setVisible(visible: boolean): void;
};

export type HomeEntryControls = { iptv: EntryPreference; video?: EntryPreference; reload(): void };

function createEntryPreference(
  load: () => Promise<boolean>, save: (visible: boolean) => Promise<boolean>,
): EntryPreference {
  const saved = resource(async () => load());
  const pending = signal(false);
  const failedWrite = signal<boolean | null>(null);
  const visible = () => saved() ?? true;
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
    if (next !== null) void setVisible(next);
  }

  function reload() {
    failedWrite.set(null);
    void saved.refetch();
  }

  async function setVisible(next: boolean) {
    if (pending() || state() !== "ready" || next === visible()) return;
    pending.set(true);
    failedWrite.set(null);
    try {
      saved.mutate(await save(next));
    } catch {
      failedWrite.set(next);
    } finally {
      pending.set(false);
    }
  }

  return {
    visible,
    state,
    pending,
    error: () => {
      if (state() === "error") return "主页入口设置读取失败，请重试。";
      return failedWrite() === null ? null : "保存失败，请确认本机数据库可写。";
    },
    retry,
    reload,
    setVisible,
  };
}

export function createHomeEntryControls(video: boolean, startup?: StartupRead): HomeEntryControls {
  const iptv = createEntryPreference(
    initialReader(startup, "iptvEntryVisible", () => Settings.getIptvEntryVisible()),
    (value) => Settings.setIptvEntryVisible(value),
  );
  const videoEntry = video
    ? createEntryPreference(
        initialReader(startup, "videoEntryVisible", () => Settings.getVideoEntryVisible()),
        (value) => Settings.setVideoEntryVisible(value),
      )
    : undefined;
  return {
    iptv,
    video: videoEntry,
    reload: () => { iptv.reload(); videoEntry?.reload(); },
  };
}
