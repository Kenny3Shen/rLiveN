import { Iptv, type IptvChannel as NativeChannel } from "rlive-iptv-native";
import { diagnose } from "./diagnostics";
import type { IptvFollowLibraryApi } from "./follow/types";
import type { IptvChannel, IptvPageProps } from "./iptv/types";

export function playbackHeaders(headers: IptvChannel["headers"]) {
  const result: { userAgent?: string; referer?: string } = {};
  for (const [key, value] of Object.entries(headers)) {
    const name = key.toLowerCase();
    if (name === "user-agent") result.userAgent = value;
    if (name === "referer") result.referer = value;
  }
  return result;
}

function fromNative({ userAgent, referer, ...channel }: NativeChannel): IptvChannel {
  const headers: IptvChannel["headers"] = {};
  if (userAgent) headers["user-agent"] = userAgent;
  if (referer) headers.referer = referer;
  return { ...channel, logo: channel.logo ?? null, headers };
}

export const mediaPreview: IptvPageProps["mediaPreview"] = {
  open: ({ url, headers, protocol }) =>
    diagnose("iptv-source", Iptv.openPreview({ url, ...playbackHeaders(headers) }, protocol)),
  close: (url) => Iptv.closePreview(url),
};

export const favorites: NonNullable<IptvPageProps["favorites"]> = {
  list: async (sourceId) => (await Iptv.listFavorites(sourceId)).map(fromNative),
  add: (sourceId, { headers, ...channel }) =>
    Iptv.addFavorite(sourceId, { ...channel, ...playbackHeaders(headers) }),
  remove: (sourceId, url) => Iptv.removeFavorite(sourceId, url),
};

export const favoriteLibrary: IptvFollowLibraryApi = {
  load: async () => {
    const { favorites, groups } = await Iptv.listFavoriteLibrary();
    return {
      favorites: favorites.map(({ sourceId, favoriteGroupId, updatedAt, channel }) => ({
        ...fromNative(channel),
        source_id: sourceId,
        favorite_group_id: favoriteGroupId ?? null,
        updated_at: updatedAt,
      })),
      groups,
    };
  },
  saveGroup: (name, id) => Iptv.saveFavoriteGroup(name, id),
  removeGroup: (id) => Iptv.removeFavoriteGroup(id),
  move: (sourceId, url, groupId) => Iptv.setFavoriteGroup(sourceId, url, groupId),
  remove: favorites.remove,
};

export const loadPlaylist: IptvPageProps["loadPlaylist"] = async (sourceUrl) =>
  (await diagnose("iptv-playlist", Iptv.loadPlaylist(sourceUrl))).map(fromNative);

export const checkChannels: IptvPageProps["checkChannels"] = async (checks) => {
  const results = await Iptv.checkChannels(checks.map(({ url, headers }) => ({
    url, ...playbackHeaders(headers),
  })));
  return results.map((result) => ({
    ...result, httpStatus: result.httpStatus ?? null, message: result.message ?? null,
  }));
};
