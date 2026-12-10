import { mount, signal, Text, View } from "nsh";
import { Button } from "../ui";
import { IptvPage } from "./IptvPage";
import type {
  IptvChannel,
  IptvChannelAvailability,
  IptvChannelCheck,
  IptvPageFavorites,
  IptvPageProps,
} from "./types";

const CHINESE_CHANNELS: IptvChannel[] = [
  {
    id: "news",
    name: "新闻直播",
    group: "新闻",
    logo: null,
    url: "https://example.com/news.m3u8",
    protocol: "hls",
    headers: {},
  },
  {
    id: "sports",
    name: "体育直播",
    group: "体育",
    logo: null,
    url: "https://example.com/sports.m3u8",
    protocol: "hls",
    headers: {},
  },
];

const MAINLAND_CHANNELS: IptvChannel[] = [
  {
    id: "mainland-news",
    name: "大陆新闻",
    group: "新闻",
    logo: null,
    url: "https://example.com/mainland-news.m3u8",
    protocol: "hls",
    headers: {},
  },
];

const CUSTOM_CHANNELS: IptvChannel[] = [
  {
    id: "custom-news",
    name: "自定义频道",
    group: "自定义",
    logo: null,
    url: "https://example.com/custom-news.m3u8",
    protocol: "hls",
    headers: {},
  },
];

const mediaPreview: IptvPageProps["mediaPreview"] = {
  open: () => new Promise<string>(() => {}),
  close: () => {},
};

function TestEntry() {
  const calls = signal<string[]>([]);
  const favorites = signal<Record<string, IptvChannel[]>>({
    mainland: MAINLAND_CHANNELS,
  });
  const holdNextAdd = signal(false);
  const failHeldAdd = signal(false);
  const addFinished = signal(false);
  let releaseAdd: () => void = () => {};
  let addGate = Promise.resolve();

  function record(call: string) {
    calls.update((current) => [...current, call]);
  }

  function channelsFor(sourceId: string): IptvChannel[] {
    return favorites()[sourceId] ?? [];
  }

  function setChannelsFor(sourceId: string, channels: IptvChannel[]) {
    favorites.update((current) => ({ ...current, [sourceId]: channels }));
  }

  async function loadPlaylist(url: string): Promise<IptvChannel[]> {
    record(`load:${url}`);
    if (url.includes("custom")) return CUSTOM_CHANNELS;
    if (url.includes("countries/cn")) return MAINLAND_CHANNELS;
    return CHINESE_CHANNELS;
  }

  async function checkChannels(checks: IptvChannelCheck[]): Promise<IptvChannelAvailability[]> {
    record(`check:${checks.length}`);
    return checks.map((check) => ({
      url: check.url,
      available: true,
      latencyMs: 80,
      httpStatus: 200,
      message: null,
    }));
  }

  const favoritesApi: IptvPageFavorites = {
    list: async (sourceId) => {
      record(`list:${sourceId}`);
      return channelsFor(sourceId);
    },
    add: async (sourceId, channel) => {
      record(`add:${sourceId}:${channel.url}`);
      if (holdNextAdd()) {
        addGate = new Promise<void>((resolve) => {
          releaseAdd = resolve;
        });
        holdNextAdd.set(false);
        await addGate;
        addFinished.set(true);
        if (failHeldAdd()) throw new Error("add failed");
      }
      setChannelsFor(sourceId, [
        channel,
        ...channelsFor(sourceId).filter((item) => item.url !== channel.url),
      ]);
    },
    remove: async (sourceId, channelUrl) => {
      record(`remove:${sourceId}:${channelUrl}`);
      setChannelsFor(
        sourceId,
        channelsFor(sourceId).filter((item) => item.url !== channelUrl),
      );
    },
  };

  return (
    <View class="min-h-0 flex-1 flex-col">
      <View class="flex-row items-center gap-2 border-b border-border px-5 py-2">
        <Text
          testID="iptv-favorites-test-calls"
          class="min-w-0 flex-1 text-sm text-muted-foreground"
        >
          {calls().join(" || ")}
        </Text>
        <Button
          label="延迟关注成功"
          size="sm"
          testID="iptv-favorites-test-hold-success"
          onPress={() => {
            holdNextAdd.set(true);
            failHeldAdd.set(false);
            addFinished.set(false);
          }}
        />
        <Button
          label="模拟关注延迟失败"
          size="sm"
          testID="iptv-favorites-test-hold-add"
          onPress={() => {
            holdNextAdd.set(true);
            failHeldAdd.set(true);
            addFinished.set(false);
          }}
        />
        <Button
          label="完成关注请求"
          size="sm"
          testID="iptv-favorites-test-release-add"
          onPress={() => releaseAdd()}
        />
      </View>
      <If when={addFinished()}>
        <Text testID="iptv-favorites-test-add-finished" class="px-5 py-1 text-sm text-primary">
          关注请求已结束
        </Text>
      </If>
      <IptvPage
        loadPlaylist={loadPlaylist}
        checkChannels={checkChannels}
        favorites={favoritesApi}
        mediaPreview={mediaPreview}
        getCustomM3uUrl={async () => "https://example.test/custom.m3u"}
        setCustomM3uUrl={async () => {}}
      />
    </View>
  );
}

mount(() => <TestEntry />);
