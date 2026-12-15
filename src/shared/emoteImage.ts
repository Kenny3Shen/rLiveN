import { effect, signal } from "nsh";
import { ImageCache } from "rlive-native";

const MAX_PENDING_IMAGES = 64;
const pendingImages = new Map<string, Promise<string | null>>();

function loadEmote(url: string): Promise<string | null> {
  const pending = pendingImages.get(url);
  if (pending) return pending;
  const request = Promise.resolve()
    .then(() => ImageCache.source(url))
    .then((value) => value?.trim() ? value : null, () => null)
    .finally(() => {
      if (pendingImages.get(url) === request) pendingImages.delete(url);
    });
  if (pendingImages.size < MAX_PENDING_IMAGES) pendingImages.set(url, request);
  return request;
}

export function createEmoteSource(url: () => string) {
  const source = signal<string | null | undefined>(undefined);
  effect(() => {
    let active = true;
    source.set(undefined);
    void loadEmote(url()).then((value) => {
      if (active) source.set(value);
    });
    return () => { active = false; };
  });
  return source;
}
