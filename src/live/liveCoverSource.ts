import { resource } from "nsh";
import { ImageCache } from "rlive-native";
import type { LiveSiteId } from "./types";

export function createLiveCoverSource(siteId: () => LiveSiteId, cover: () => string) {
  const needsProxy = () => siteId() === "twitch" || siteId() === "youtube";
  const source = resource(
    () => needsProxy() ? cover() || null : null,
    async (url) => ({ url, src: await ImageCache.source(url).catch(() => null) }),
  );

  return () => {
    if (!needsProxy()) return cover() || null;
    const result = source();
    return result && result.url === cover() ? result.src : null;
  };
}
