import { createSearchHistoryStore } from "../shared/searchHistoryStore";

const history = createSearchHistoryStore("live_search_history");

export function initializeLiveSearchHistory(): void {
  history.initialize();
}

export function liveSearchHistoryEntries(): readonly string[] {
  return history.entries();
}

export function rememberLiveSearch(keyword: string): void {
  history.remember(keyword);
}

export function removeLiveSearch(keyword: string): void {
  history.remove(keyword);
}

export function clearLiveSearchHistory(): void {
  history.clear();
}
