import type { IptvChannel } from "../features/iptv/types";
import type { RecordingController } from "../recording/recordingController";
import type {
  IptvChannelAvailability,
  IptvChannelCheck,
} from "../features/iptv/availability";

export type { IptvChannel } from "../features/iptv/types";
export type {
  IptvChannelAvailability,
  IptvChannelCheck,
} from "../features/iptv/availability";

export type IptvPageFavorites = {
  /** 读取某个频道源已关注频道的本机快照。 */
  list: (sourceId: string) => Promise<IptvChannel[]>;
  /** 关注一个频道。 */
  add: (sourceId: string, channel: IptvChannel) => Promise<void>;
  /** 取消关注一个频道。 */
  remove: (sourceId: string, channelUrl: string) => Promise<void>;
};

export type IptvPageProps = {
  recording?: RecordingController;
  /** 载入并解析 M3U 播放列表；失败时 reject。 */
  loadPlaylist: (url: string, forceRefresh?: boolean) => Promise<IptvChannel[]>;
  /** 检测一批频道的网络可达性；结果顺序与 `checks` 一致。 */
  checkChannels: (checks: IptvChannelCheck[]) => Promise<IptvChannelAvailability[]>;
  /** 当前频道源的已关注频道；缺省时不显示关注入口。 */
  favorites?: IptvPageFavorites;
  mediaPreview: {
    open: (channel: IptvChannel) => Promise<string>;
    close: (url: string) => void;
  };
  /** 已保存的自定义 M3U 地址；空值表示暂无自定义源。 */
  customSourceUrl?: string | null;
  /** 自定义源设置尚未读取完成时为 true，此时不应把已选自定义源视为已移除。 */
  customSourceLoading?: boolean;
  /** 测试观察原生播放器的真实进度；生产调用方不传。 */
  onMediaProgress?: (progress: { currentTime: number; duration: number }) => void;
};
