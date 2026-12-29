import { signal, Storage } from "nsh";
import {
  addSearchHistoryEntry,
  MAX_SEARCH_HISTORY_ITEMS,
  parseSearchHistory,
  removeSearchHistoryEntry,
} from "./searchHistory";

type PendingMutation =
  | { type: "remember"; keyword: string }
  | { type: "remove"; keyword: string }
  | { type: "clear" };

export interface SearchHistoryStore {
  initialize(): void;
  entries(): readonly string[];
  remember(keyword: string): void;
  remove(keyword: string): void;
  clear(): void;
}

function sameEntries(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function normalizeLoadedHistory(raw: string | null): string[] {
  const normalized: string[] = [];
  for (const item of parseSearchHistory(raw)) {
    const keyword = item.trim();
    if (!keyword || normalized.includes(keyword)) continue;
    normalized.push(keyword);
    if (normalized.length >= MAX_SEARCH_HISTORY_ITEMS) break;
  }
  return normalized;
}

function applyMutation(history: readonly string[], mutation: PendingMutation): string[] {
  if (mutation.type === "remember") {
    return addSearchHistoryEntry(history, mutation.keyword);
  }
  if (mutation.type === "remove") {
    return removeSearchHistoryEntry(history, mutation.keyword);
  }
  return [];
}

export function createSearchHistoryStore(storageKey: string): SearchHistoryStore {
  const entries = signal<readonly string[]>([]);
  let initialized = false;
  let loaded = false;
  let pendingMutations: PendingMutation[] = [];
  let pendingWrite = Promise.resolve();

  function persist(next: readonly string[]) {
    const serialized = JSON.stringify(next);
    pendingWrite = pendingWrite
      .then(() => Storage.setItem(storageKey, serialized))
      .catch(() => undefined);
  }

  async function load() {
    let raw: string | null = null;
    try {
      raw = await Storage.getItem(storageKey);
    } catch {}
    const operations = pendingMutations;
    pendingMutations = [];
    loaded = true;
    const merged = operations.reduce(applyMutation, normalizeLoadedHistory(raw));
    if (operations.length > 0) persist(merged);
    entries.set(merged);
  }

  function initialize(): void {
    if (initialized) return;
    initialized = true;
    void load();
  }

  function mutate(mutation: PendingMutation) {
    initialize();
    const current = entries();
    const next = applyMutation(current, mutation);
    const changed = !sameEntries(current, next);
    if (!loaded) {
      pendingMutations.push(mutation);
    } else if (changed || mutation.type === "clear") {
      persist(next);
    }
    if (changed) entries.set(next);
  }

  return {
    initialize,
    entries: () => entries(),
    remember(keyword) {
      if (keyword.trim()) mutate({ type: "remember", keyword });
    },
    remove(keyword) {
      mutate({ type: "remove", keyword });
    },
    clear() {
      mutate({ type: "clear" });
    },
  };
}
