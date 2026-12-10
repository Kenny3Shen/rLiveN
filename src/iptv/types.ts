import type { IptvChannel } from "../features/iptv/types";
import type { RecordingController } from "../recording/recordingController";
import type {
  IptvChannelAvailability,
  IptvChannelCheck,
} from "../features/iptv/availability";

export type { IptvChannel } from "../features/iptv/types";
export type { PlaybackProtocol } from "../shared/types/live";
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
  loadPlaylist: (url: string) => Promise<IptvChannel[]>;
  /** 检测一批频道的网络可达性；结果顺序与 `checks` 一致。 */
  checkChannels: (checks: IptvChannelCheck[]) => Promise<IptvChannelAvailability[]>;
  /** 当前频道源的全部频道与已关注快照；缺省时不显示关注入口。 */
  favorites?: IptvPageFavorites;
  mediaPreview: {
    open: (channel: IptvChannel) => Promise<string>;
    close: (url: string) => void;
  };
  getCustomM3uUrl?: () => Promise<string | null>;
  setCustomM3uUrl?: (url: string | null) => Promise<void>;
  /** 测试观察原生播放器的真实进度；生产调用方不传。 */
  onMediaProgress?: (progress: { currentTime: number; duration: number }) => void;
};
