import type {
  AnchorFollowItem as NativeFollow,
  AnchorFollowRefreshStatus,
  AnchorFollowsModule,
} from "rlive-native";
import type { IptvFavorite, IptvFavoriteGroup } from "../features/iptv/types";

export type { AnchorTagItem as AnchorTag } from "rlive-native";
export type { IptvFavorite, IptvFavoriteGroup } from "../features/iptv/types";

export type FollowView = "anchors" | "recording" | "iptv" | "iptv-recording" | "video" | "downloads" | "favorites";

export type AnchorFollowPageState = {
  platform: string;
  status: "all" | "live" | "offline";
  group: string;
  scrollTop: number;
};

export type AnchorFollowItem = Omit<NativeFollow, "face" | "autoRecord"> & {
  face?: string;
  autoRecord?: boolean;
  liveStatus: boolean | null;
};

export type AnchorFollowStatusRefresh = Pick<AnchorFollowRefreshStatus, "attempted" | "refreshed">;

export type AnchorFollowApi = Pick<AnchorFollowsModule,
  "add" | "remove" | "listTags" | "saveTag" | "removeTag" | "setTags"
> & {
  list: () => Promise<AnchorFollowItem[]>;
  refreshStatuses: () => Promise<AnchorFollowStatusRefresh>;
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
