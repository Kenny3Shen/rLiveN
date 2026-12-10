import { Storage } from "nsh";

const KEY = "rlive-recording-positions";
const LIMIT = 100;
type WatchPosition = [string, number];
let pending = Promise.resolve();

async function read(): Promise<WatchPosition[]> {
  try {
    const parsed: unknown = JSON.parse(await Storage.getItem(KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((item): item is WatchPosition => (
      Array.isArray(item) && typeof item[0] === "string" && Number.isFinite(item[1]) && item[1] > 0
    )).slice(0, LIMIT) : [];
  } catch {
    return [];
  }
}

export async function replayPosition(id: string): Promise<number> {
  await pending;
  return (await read()).find(([key]) => key === id)?.[1] ?? 0;
}

export function rememberReplayPosition(id: string, seconds: number, duration: number) {
  const position = seconds >= 3 && seconds < duration - 5 ? Math.floor(seconds) : 0;
  pending = pending.then(async () => {
    const entries = (await read()).filter(([key]) => key !== id);
    if (position) entries.unshift([id, position]);
    await Storage.setItem(KEY, JSON.stringify(entries.slice(0, LIMIT)));
  }).catch(() => undefined);
}
