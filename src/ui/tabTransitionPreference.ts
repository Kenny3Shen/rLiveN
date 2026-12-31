import { platform, signal, Storage } from "nsh";

type TabTransition = "slide" | "fade";
const storageKey = "appearance.tabTransition";
const selected = signal<TabTransition>(platform.os === "windows" ? "slide" : "fade");
const writeFailed = signal(false);
let revision = 0;

export const tabTransitionPreference = () => selected();
export const tabTransitionWriteFailed = () => writeFailed();

export async function initializeTabTransitionPreference() {
  if (platform.os !== "windows") return;
  const saved = await Storage.getItem(storageKey).catch(() => null);
  if (revision === 0) selected.set(saved === "fade" ? "fade" : "slide");
}

export async function setTabTransitionPreference(value: TabTransition) {
  const current = ++revision;
  selected.set(value);
  writeFailed.set(false);
  try {
    await Storage.setItem(storageKey, value);
  } catch {
    if (current === revision) writeFailed.set(true);
  }
}
