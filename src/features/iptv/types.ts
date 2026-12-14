import type { IptvChannel as NativeIptvChannel } from "rlive-iptv-native";

export type { IptvFavoriteGroup } from "rlive-iptv-native";

/** 页面使用的 IPTV 频道记录：logo 归一为 null，请求头归一为 headers 映射。 */
export type IptvChannel = Omit<NativeIptvChannel, "logo" | "userAgent" | "referer"> & {
  logo: string | null;
  headers: Record<string, string>;
};

export type IptvFavorite = IptvChannel & {
  source_id: string;
  favorite_group_id: string | null;
  updated_at: number;
};
