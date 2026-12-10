import { mount } from "nsh";
import { IptvPage } from "./IptvPage";
import type { IptvChannel, IptvPageFavorites, IptvPageProps } from "./types";

const CHANNELS: IptvChannel[] = [
  {
    id: "news",
    name: "新闻直播",
    group: "新闻",
    logo: null,
    url: "https://example.com/news.m3u8",
    protocol: "hls",
    headers: {},
  },
];

const mediaPreview: IptvPageProps["mediaPreview"] = {
  open: () => new Promise<string>(() => {}),
  close: () => {},
};

const favorites: IptvPageFavorites = {
  list: async () => {
    throw new Error("database unavailable");
  },
  add: async () => {},
  remove: async () => {},
};

function TestEntry() {
  return (
    <IptvPage
      loadPlaylist={async () => CHANNELS}
      checkChannels={async () => []}
      favorites={favorites}
      mediaPreview={mediaPreview}
    />
  );
}

mount(() => <TestEntry />);
