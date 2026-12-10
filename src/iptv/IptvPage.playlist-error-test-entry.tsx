import { mount, Text, View } from "nsh";
import { IptvPage } from "./IptvPage";
import type { IptvChannel, IptvPageFavorites, IptvPageProps } from "./types";

const FAVORITE_CHANNEL: IptvChannel = {
  id: "favorite-news",
  name: "已关注快照频道",
  group: "关注",
  logo: null,
  url: "https://example.com/favorite-news.m3u8",
  protocol: "hls",
  headers: {},
};

const mediaPreview: IptvPageProps["mediaPreview"] = {
  open: () => new Promise<string>(() => {}),
  close: () => {},
};

const favorites: IptvPageFavorites = {
  list: async () => [FAVORITE_CHANNEL],
  add: async () => {},
  remove: async () => {},
};

function TestEntry() {
  return (
    <View class="min-h-0 flex-1 flex-col">
      <Text class="px-5 py-2 text-sm text-muted-foreground">
        播放列表网络失败时，已关注快照仍可浏览。
      </Text>
      <IptvPage
        loadPlaylist={async () => {
          throw new Error("playlist network failed");
        }}
        checkChannels={async () => []}
        favorites={favorites}
        mediaPreview={mediaPreview}
      />
    </View>
  );
}

mount(() => <TestEntry />);
