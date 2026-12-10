import type { IptvFavorite, IptvFavoriteGroup } from "../features/iptv/types";

export type { IptvFavorite, IptvFavoriteGroup } from "../features/iptv/types";

export type FollowView = "anchors" | "iptv" | "recording";

export type AnchorTag = {
  id: string;
  name: string;
};

export type AnchorFollowItem = {
  siteId: string;
  roomId: string;
  userName: string;
  /** 旧版缓存的主播头像 URL；旧库没有记录时为空。 */
  face?: string;
  tagIds: string[];
  autoRecord?: boolean;
  liveStatus: boolean | null;
  /** 开播确认时记录的时间戳；未知或旧数据缺失时为空。 */
  liveStartedAt?: number | null;
};

export type AnchorFollowStatusRefresh = {
  attempted: number;
  refreshed: number;
};

export type AnchorFollowApi = {
  list: () => Promise<AnchorFollowItem[]>;
  add: (
    siteId: string,
    roomId: string,
    userName: string,
    face?: string | null,
    groupId?: string | null,
  ) => Promise<void>;
  remove: (siteId: string, roomId: string) => Promise<void>;
  listTags: () => Promise<AnchorTag[]>;
  saveTag: (name: string, id: string | null) => Promise<AnchorTag>;
  removeTag: (id: string) => Promise<void>;
  setTags: (siteId: string, roomId: string, tagIds: string[]) => Promise<void>;
  refreshStatuses: () => Promise<AnchorFollowStatusRefresh>;
  refreshStatusesIfStale?: () => Promise<AnchorFollowStatusRefresh>;
  statusRevision?: () => number;
};

export type IptvFollowLibrarySnapshot = {
  favorites: IptvFavorite[];
  groups: IptvFavoriteGroup[];
};

export type IptvFollowLibraryApi = {
  load: () => Promise<IptvFollowLibrarySnapshot>;
  saveGroup: (name: string, id: string | null) => Promise<IptvFavoriteGroup>;
  removeGroup: (id: string) => Promise<void>;
  move: (sourceId: string, channelUrl: string, groupId: string | null) => Promise<void>;
  remove: (sourceId: string, channelUrl: string) => Promise<void>;
};
